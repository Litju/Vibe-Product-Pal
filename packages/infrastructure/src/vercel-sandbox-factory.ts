export const INSTALL_NETWORK = {
  allow: ['registry.npmjs.org', '*.npmjs.org', '*.npmjs.com'],
};
export type RemoteNetworkPolicy = 'deny-all' | { readonly allow: readonly string[] };
export type RemoteTags = Readonly<Record<string, string>>;

export const MAX_REMOTE_OUTPUT = 64 * 1024;

/** The sandbox has ended or was removed. Nothing in it can run any more. */
export class RemoteSandboxGoneError extends Error {
  public constructor(message = 'The remote sandbox has ended. Try again to open a new one.') {
    super(message);
  }
}

export interface RemoteCommandResult {
  readonly exitCode: number;
  /** Set when the command used up its time allowance and was cut off. */
  readonly timedOut?: boolean;
  output(): Promise<string>;
  kill?(): Promise<void>;
}

/**
 * One sandbox, whichever server instance opened it. Nothing here starts a sandbox that has
 * ended: it throws `RemoteSandboxGoneError` instead.
 */
export interface RemoteSandboxMachine {
  readonly id: string;
  readonly cwd: string;
  /** Still being created: nothing can run in it yet, but it can be labelled. */
  readonly pending?: boolean;
  readonly expiresAt?: number;
  /** Asks the service, not the sandbox. */
  alive(): Promise<boolean>;
  /** Labels kept by the service. The sandbox itself can neither read nor change them. */
  tags(): Promise<RemoteTags>;
  /** Replaces all of them; at most five, of up to 256 characters each. */
  setTags(tags: RemoteTags): Promise<void>;
  writeFiles(files: readonly { readonly path: string; readonly content: string }[]): Promise<void>;
  /** Null when there is no such file. Fails instead of reading more than the limit. */
  readFile(path: string, maxBytes?: number): Promise<string | null>;
  remove(path: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  run(input: {
    readonly cmd: string;
    readonly args: readonly string[];
    readonly cwd: string;
    readonly timeoutMs: number;
    readonly detached?: boolean;
    readonly env?: Readonly<Record<string, string>>;
    /** Stops waiting for the command. What it started must be ended separately. */
    readonly signal?: AbortSignal;
  }): Promise<RemoteCommandResult>;
  updateNetworkPolicy(policy: RemoteNetworkPolicy): Promise<void>;
  /** The public address of every port that has one, as the service knows it now. */
  routes(): Promise<ReadonlyMap<number, string>>;
  /**
   * Gives exactly these ports a public address and takes it away from all others, whatever runs
   * inside. Fails when that did not happen. An address can differ from an earlier one.
   */
  setPorts(ports: readonly number[]): Promise<void>;
  /** Ends the sandbox and removes it. */
  stop(): Promise<void>;
}

export interface RemoteSandboxFactory {
  create(input: {
    readonly name: string;
    readonly timeoutMs: number;
    readonly ports: readonly number[];
    readonly vcpus: number;
    readonly networkPolicy: RemoteNetworkPolicy;
    readonly tags: RemoteTags;
    /** Starts from this saved image instead of the plain Node one. */
    readonly snapshotId?: string;
  }): Promise<RemoteSandboxMachine>;
  /** The sandboxes that run, or are about to, and whose name starts with this. */
  running(namePrefix: string): Promise<readonly RemoteSandboxMachine[]>;
}

export interface VercelSandboxCredentials {
  readonly token: string;
  readonly teamId: string;
  readonly projectId: string;
}

/** The service may need a moment to show a change it accepted: about four seconds in all. */
const READ_BACKS = 9;
const READ_BACK_PAUSE_MS = 500;
type Pause = (ms: number) => Promise<void>;
const realPause: Pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

type Sdk = typeof import('@vercel/sandbox');
type SdkSandbox = Awaited<ReturnType<Sdk['Sandbox']['get']>>;

const isGone = (sdk: Sdk, caught: unknown): boolean => {
  if (caught instanceof sdk.StreamError) return /stop|gone|not_found/u.test(caught.code);
  if (!(caught instanceof sdk.APIError)) return false;
  const code = (caught.json as { readonly error?: { readonly code?: string } } | undefined)?.error
    ?.code;
  return (
    [404, 410].includes(caught.response.status) ||
    code === 'sandbox_stopping' ||
    code === 'sandbox_snapshotting'
  );
};

const machineOf = (
  sdk: Sdk,
  sandbox: SdkSandbox,
  credentials: VercelSandboxCredentials | undefined,
  pause: Pause,
): RemoteSandboxMachine => {
  // The methods of the sandbox start it again when it has ended. Those of its session do not.
  const session = sandbox.currentSession();
  const guarded = async <T>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } catch (caught) {
      throw isGone(sdk, caught) ? new RemoteSandboxGoneError() : caught;
    }
  };
  const now = () =>
    guarded(
      sdk.Sandbox.get({
        ...(credentials ?? {}),
        name: sandbox.name,
        resume: false,
        signal: AbortSignal.timeout(15_000),
      }),
    );
  const file = async (cmd: string, args: readonly string[]): Promise<void> => {
    const done = await guarded(session.runCommand({ cmd, args: [...args], timeoutMs: 60_000 }));
    if (done.exitCode !== 0) throw new Error(`The remote sandbox could not run ${cmd}.`);
  };
  const routes = async (): Promise<ReadonlyMap<number, string>> => {
    const known = await now();
    return new Map(known.routes.map(({ port }) => [port, new URL(known.domain(port)).origin]));
  };
  return {
    id: sandbox.name,
    cwd: session.cwd,
    pending: session.status === 'pending',
    ...(sandbox.expiresAt === undefined ? {} : { expiresAt: sandbox.expiresAt.getTime() }),
    alive: async () => {
      try {
        return ['pending', 'running'].includes((await now()).status);
      } catch (caught) {
        if (caught instanceof RemoteSandboxGoneError) return false;
        throw caught;
      }
    },
    tags: async () => (await now()).tags ?? {},
    setTags: async (tags) => void (await guarded(sandbox.update({ tags: { ...tags } }))),
    writeFiles: (files) => guarded(session.writeFiles(files.map((entry) => ({ ...entry })))),
    readFile: async (path, maxBytes = Infinity) => {
      const stream = await guarded(session.readFile({ path }));
      if (stream === null) return null;
      const parts: Buffer[] = [];
      let bytes = 0;
      // Leaving the loop closes the stream, so nothing past the limit is fetched.
      for await (const chunk of stream) {
        const part = Buffer.from(chunk);
        bytes += part.length;
        if (bytes > maxBytes) throw new Error('A file in the remote sandbox is too large.');
        parts.push(part);
      }
      return Buffer.concat(parts).toString('utf8');
    },
    remove: (path) => file('rm', ['-rf', '--', path]),
    mkdir: (path) => file('mkdir', ['-p', '--', path]),
    run: async (command) => {
      const startedAt = Date.now();
      const input = {
        cmd: command.cmd,
        args: [...command.args],
        cwd: command.cwd,
        timeoutMs: command.timeoutMs,
        ...(command.env === undefined ? {} : { env: { ...command.env } }),
        ...(command.signal === undefined ? {} : { signal: command.signal }),
      };
      const result = await guarded(
        command.detached === true
          ? session.runCommand({ ...input, detached: true })
          : session.runCommand(input),
      );
      const boundedOutput = async (): Promise<string> => {
        if (command.detached !== true) return result.output('both');
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5_000);
        let output = '';
        try {
          for await (const line of result.logs({ signal: controller.signal }))
            output = (output + line.data).slice(-MAX_REMOTE_OUTPUT);
        } catch (caught) {
          if (!controller.signal.aborted && !isGone(sdk, caught)) throw caught;
        } finally {
          clearTimeout(timer);
        }
        return output;
      };
      // The SDK reports a finished command without an exit code as 0. One that used up its
      // whole allowance was cut off, and must not read as a success.
      const timedOut =
        command.detached !== true && Date.now() - startedAt >= command.timeoutMs - 250;
      return {
        exitCode: timedOut ? 124 : (result.exitCode ?? 0),
        timedOut,
        output: boundedOutput,
        kill: async () => result.kill(),
      };
    },
    updateNetworkPolicy: (policy) =>
      guarded(
        session.update({
          networkPolicy: policy === 'deny-all' ? policy : { allow: [...policy.allow] },
        }),
      ),
    routes,
    setPorts: async (ports) => {
      await guarded(sandbox.update({ ports: [...ports] }));
      for (let look = 1; ; look += 1) {
        const known = await routes();
        if (known.size === ports.length && ports.every((port) => known.has(port))) return;
        if (look === READ_BACKS)
          throw new Error('The public addresses of the remote sandbox did not change.');
        await pause(READ_BACK_PAUSE_MS);
      }
    },
    stop: async () => {
      await guarded(session.stop()).catch((caught: unknown) => {
        if (!(caught instanceof RemoteSandboxGoneError)) throw caught;
      });
      // What is left is its name in a list.
      await sandbox.delete().catch(() => undefined);
    },
  };
};

export const createVercelSandboxFactory = (
  credentials?: VercelSandboxCredentials,
  pause: Pause = realPause,
): RemoteSandboxFactory => ({
  create: async (input) => {
    const sdk = await import('@vercel/sandbox');
    const common = {
      ...(credentials ?? {}),
      name: input.name,
      timeout: input.timeoutMs,
      ports: [...input.ports],
      resources: { vcpus: input.vcpus },
      networkPolicy:
        input.networkPolicy === 'deny-all'
          ? input.networkPolicy
          : { allow: [...input.networkPolicy.allow] },
      tags: { ...input.tags },
      env: { CI: '1', NO_COLOR: '1' },
      persistent: false,
    };
    const sandbox = await sdk.Sandbox.create(
      input.snapshotId === undefined
        ? { ...common, image: 'vercel/sandbox/node:24' }
        : { ...common, source: { type: 'snapshot', snapshotId: input.snapshotId } },
    );
    return machineOf(sdk, sandbox, credentials, pause);
  },
  running: async (namePrefix) => {
    const sdk = await import('@vercel/sandbox');
    const listed = await sdk.Sandbox.list({
      ...(credentials ?? {}),
      namePrefix,
      sortBy: 'name',
      limit: 50,
      signal: AbortSignal.timeout(20_000),
    });
    const machines: RemoteSandboxMachine[] = [];
    // Ended ones stay in the list for a while, so the running ones can be on a later page.
    for await (const { name, status } of listed) {
      if (status !== 'running' && status !== 'pending') continue;
      try {
        const sandbox = await sdk.Sandbox.get({ ...(credentials ?? {}), name, resume: false });
        if (sandbox.status === 'running' || sandbox.status === 'pending')
          machines.push(machineOf(sdk, sandbox, credentials, pause));
      } catch (caught) {
        if (!isGone(sdk, caught)) throw caught;
      }
    }
    return machines;
  },
});
