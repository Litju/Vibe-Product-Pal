import { globRegExp } from './glob';
import { randomUUID, createHash } from 'node:crypto';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WORKSPACE_LIMITS } from '@vibeproductpal/domain';
import {
  normalizeSandboxPath,
  sha256FileContent,
  workspaceFingerprintFor,
  type CanonicalSourceFile,
  type AcceptanceTarget,
  type CleanroomQualificationResult,
  type ExecutionSandboxPort,
  type PrototypeSandboxIdentity,
  type RunningApp,
  type SandboxDiagnostics,
  type SandboxHandle,
  type SandboxInspectionRequest,
  type SandboxInspectionResult,
  type SandboxTask,
  type SandboxTaskResult,
  type SandboxWorkingTreeDiff,
} from '@vibeproductpal/application';
import {
  CONTAINMENT_PROBE_SCRIPT,
  EGRESS_GATE_ALIAS,
  EGRESS_GATE_PORT,
  EGRESS_GATE_SCRIPT,
  NETWORK_PROBE_SCRIPT,
  PREVIEW_FORWARDER_PORT,
  PREVIEW_FORWARDER_SCRIPT,
  RUNTIME_DOCKERFILE,
  RUNTIME_IMAGE_TAG,
  SANDBOX_BASE_IMAGE,
  SANDBOX_GID,
  SANDBOX_HANDLE_LABEL,
  SANDBOX_INSTANCE_LABEL,
  SANDBOX_OWNER_HOST_LABEL,
  SANDBOX_OWNER_LOCK_LABEL,
  SANDBOX_OWNER_LABEL,
  SANDBOX_OWNER_PID_LABEL,
  SANDBOX_OWNER_VALUE,
  SANDBOX_ROLE_LABEL,
  SANDBOX_UID,
  WORKSPACE_WALK_SCRIPT,
} from './container-assets';
import {
  holdOwnerLock,
  isLocalDocker,
  ownerHost,
  ownerHostIsGone,
  ownerLockIsHeld,
} from './owner-lock';
import {
  previewPlanFor,
  packageScriptsFor,
  redactSandboxOutput,
  waitForHttpReady,
  type PreviewPlan,
} from './preview-profile';

/* -------------------------------------------------------------------------- */
/* Runtime seam                                                               */
/* -------------------------------------------------------------------------- */

export interface ContainerRuntimeOptions {
  readonly timeoutMs?: number;
  readonly stdin?: Buffer;
}

export interface ContainerRuntimeResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

/**
 * The only way this module touches a container engine. `args` is always an
 * argument array for the Docker CLI; nothing is ever passed through a shell.
 * Tests inject a fake runtime and never start Docker.
 */
export interface ContainerRuntime {
  invoke(
    args: readonly string[],
    options?: ContainerRuntimeOptions,
  ): Promise<ContainerRuntimeResult>;
}

const MAX_CAPTURE_BYTES = 16 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 64 * 1024;

const dockerClientEnvironment = (): Record<string, string> => {
  const keys = [
    'PATH',
    'PATHEXT',
    'SystemRoot',
    'SYSTEMROOT',
    'USERPROFILE',
    'HOME',
    'ProgramData',
    'LOCALAPPDATA',
    'APPDATA',
    'DOCKER_HOST',
    'DOCKER_CONFIG',
    'DOCKER_CONTEXT',
    'DOCKER_TLS_VERIFY',
    'DOCKER_CERT_PATH',
  ];
  const environment: Record<string, string> = {};
  for (const key of keys) {
    const value = process.env[key];
    if (value !== undefined) environment[key] = value;
  }
  return environment;
};

/** The production runtime: the Docker CLI as a child process, with no shell. */
export class DockerCliRuntime implements ContainerRuntime {
  public invoke(
    args: readonly string[],
    options: ContainerRuntimeOptions = {},
  ): Promise<ContainerRuntimeResult> {
    return new Promise((resolveInvoke, reject) => {
      const child: ChildProcessWithoutNullStreams = spawn('docker', [...args], {
        shell: false,
        windowsHide: true,
        env: dockerClientEnvironment() as NodeJS.ProcessEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      let captured = 0;
      const take = (target: Buffer[]) => (chunk: Buffer) => {
        if (captured < MAX_CAPTURE_BYTES) {
          captured += chunk.length;
          target.push(chunk);
        }
      };
      child.stdout.on('data', take(out));
      child.stderr.on('data', take(err));
      child.stdin.on('error', () => undefined);
      child.once('error', reject);
      let timedOut = false;
      const timer =
        options.timeoutMs === undefined
          ? null
          : setTimeout(() => {
              timedOut = true;
              child.kill();
            }, options.timeoutMs);
      child.once('close', (code) => {
        if (timer !== null) clearTimeout(timer);
        resolveInvoke({
          exitCode: code ?? 1,
          stdout: Buffer.concat(out).toString('utf8'),
          stderr: Buffer.concat(err).toString('utf8').slice(-MAX_OUTPUT_BYTES),
          timedOut,
        });
      });
      child.stdin.end(options.stdin ?? undefined);
    });
  }
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * No route out, and with `isolated` no address of this computer on it either, so nothing on it
 * can reach a service that runs here. Docker 28 or newer is needed for that.
 */
const OLDEST_DOCKER = 28;
const INTERNAL_NETWORK = [
  '--internal',
  '--opt',
  'com.docker.network.bridge.gateway_mode_ipv4=isolated',
] as const;
/** The files that decide what is installed. */
const PACKAGE_FILES: ReadonlySet<string> = new Set(['package.json', 'pnpm-lock.yaml']);
const INSTALL_TIMEOUT_MS = 300_000;
const BUILD_TIMEOUT_MS = 180_000;
// The generated test suite alone needs about a minute on an idle computer.
const TASK_TIMEOUT_MS = 180_000;
const PREVIEW_READY_TIMEOUT_MS = 90_000;
const PREVIEW_MAX_LIFETIME_MS = 30 * 60_000;
const WATCHDOG_RETRY_MS = 60_000;
/** A container ends itself this long after this program should have ended it. */
const LIFETIME_MARGIN_MS = 60_000;
const MAX_EDITS = WORKSPACE_LIMITS.maxOperations * 2;
const MAX_DIFF_FILES = WORKSPACE_LIMITS.maxFiles;
const RUNTIME_ENV: Readonly<Record<string, string>> = {
  HOME: '/tmp',
  TMPDIR: '/tmp',
  XDG_CACHE_HOME: '/tmp',
  CI: '1',
  NO_COLOR: '1',
  NODE_ENV: 'production',
  npm_config_update_notifier: 'false',
};

const sha = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

const pidAlive = (pid: number): boolean => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return true; // unknown owner: never reap
  try {
    process.kill(pid, 0);
    return true;
  } catch (caught) {
    return (caught as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const parseLabels = (value: string): Readonly<Record<string, string>> =>
  Object.fromEntries(
    value
      .split(',')
      .map((pair) => pair.split('='))
      .filter((parts): parts is [string, string] => parts.length >= 2)
      .map(([key, ...rest]) => [key, rest.join('=')]),
  );

/* --- Tar writer: files are copied into a volume with docker cp (no bind mounts) --- */

const octal = (buffer: Buffer, offset: number, length: number, value: number): void => {
  buffer.write(`${value.toString(8).padStart(length - 1, '0')}\0`, offset, length, 'ascii');
};

const splitTarName = (name: string): { readonly name: string; readonly prefix: string } => {
  if (Buffer.byteLength(name) <= 100) return { name, prefix: '' };
  const parts = name.split('/');
  for (let index = parts.length - 1; index > 0; index -= 1) {
    const prefix = parts.slice(0, index).join('/');
    const rest = parts.slice(index).join('/');
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(rest) <= 100)
      return { name: rest, prefix };
  }
  throw new Error('Sandbox path is too long to copy into the workspace.');
};

const tarHeader = (name: string, size: number, type: '0' | '5', mode: number): Buffer => {
  const split = splitTarName(name);
  const header = Buffer.alloc(512, 0);
  header.write(split.name, 0, 100, 'utf8');
  octal(header, 100, 8, mode);
  octal(header, 108, 8, SANDBOX_UID);
  octal(header, 116, 8, SANDBOX_GID);
  octal(header, 124, 12, size);
  octal(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header.write(type, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  header.write(split.prefix, 345, 155, 'utf8');
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
};

/** Archive of regular files owned by the sandbox user, rooted at `workspace/`. */
export const createWorkspaceTar = (
  files: readonly { readonly path: string; readonly content: string }[],
): Buffer => {
  const blocks: Buffer[] = [];
  const directories = new Set<string>();
  for (const file of files) {
    const parts = `workspace/${file.path}`.split('/');
    for (let index = 1; index < parts.length; index += 1)
      directories.add(parts.slice(0, index).join('/'));
  }
  for (const directory of [...directories].sort())
    blocks.push(tarHeader(`${directory}/`, 0, '5', 0o755));
  for (const file of files) {
    const content = Buffer.from(file.content, 'utf8');
    blocks.push(tarHeader(`workspace/${file.path}`, content.length, '0', 0o644));
    blocks.push(content);
    const padding = (512 - (content.length % 512)) % 512;
    if (padding > 0) blocks.push(Buffer.alloc(padding, 0));
  }
  blocks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(blocks);
};

/* -------------------------------------------------------------------------- */
/* Port                                                                       */
/* -------------------------------------------------------------------------- */

interface ServedApp {
  readonly network: string;
  readonly app: string;
  readonly forwarder: string;
  readonly hostPort: number;
}

interface Preview extends ServedApp {
  readonly plan: PreviewPlan;
  watchdog: ReturnType<typeof setTimeout>;
  readonly startedAt: string;
  /** What it was started from, prepared changes included. */
  readonly sourceFingerprint: string;
}

interface ContainerSession {
  readonly handle: SandboxHandle;
  readonly prefix: string;
  files: Map<string, string>;
  base: Map<string, string>;
  generation: number;
  installed: boolean;
  preview: Preview | null;
  previewState: 'idle' | 'starting' | 'ready' | 'crashed' | 'stopped';
  previewExitCode: number | null;
  /** Raised by every stop, so a start that was asked for before one does not begin after it. */
  stops: number;
  starting: { stopped: boolean } | null;
  /** The containers that run a step now. */
  readonly active: Set<string>;
  /** Being removed: nothing may be started for it any more. */
  ending: boolean;
  /** Files are being written, or could not all be written: the folder matches no known source. */
  unsettled: boolean;
}

class StartStopped extends Error {
  public constructor() {
    super('The app was stopped while it was starting.');
  }
}

interface RunSpec {
  readonly name: string;
  readonly role: string;
  readonly labels: readonly string[];
  readonly network: string;
  readonly volumes: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly memory: string;
  readonly cpus: string;
  readonly pids: number;
  readonly detach: boolean;
  readonly lifetimeMs: number;
  readonly aliases?: readonly string[];
  readonly publish?: readonly string[];
  readonly tmpfsSize?: string;
  readonly command: readonly string[];
}

/**
 * Every container this port starts goes through here. The flags are the
 * containment contract: non-root, read-only root, no capabilities, no new
 * privileges, bounded processes, memory and lifetime, no host paths, explicit environment.
 */
const runArguments = (spec: RunSpec): string[] => [
  'run',
  ...(spec.detach ? ['-d'] : ['--rm']),
  '--name',
  spec.name,
  ...spec.labels.flatMap((label) => ['--label', label]),
  '--init',
  '--read-only',
  '--user',
  `${SANDBOX_UID}:${SANDBOX_GID}`,
  '--cap-drop',
  'ALL',
  '--security-opt',
  'no-new-privileges',
  '--pids-limit',
  String(spec.pids),
  '--memory',
  spec.memory,
  '--memory-swap',
  spec.memory,
  '--cpus',
  spec.cpus,
  '--tmpfs',
  `/tmp:rw,noexec,nosuid,nodev,size=${spec.tmpfsSize ?? '128m'}`,
  '--network',
  spec.network,
  '--workdir',
  '/workspace',
  ...spec.volumes.flatMap((volume) => ['-v', volume]),
  ...(spec.aliases ?? []).flatMap((alias) => ['--network-alias', alias]),
  ...(spec.publish ?? []).flatMap((port) => ['-p', port]),
  ...Object.entries(spec.env).flatMap(([key, value]) => ['-e', `${key}=${value}`]),
  RUNTIME_IMAGE_TAG,
  // Ends with nobody left to stop it: this program may be gone by then.
  'timeout',
  '--kill-after=10',
  String(Math.ceil((spec.lifetimeMs + Math.min(LIFETIME_MARGIN_MS, spec.lifetimeMs)) / 1_000)),
  ...spec.command,
];

/**
 * Runs a package script and fails it when the kernel killed any of its processes for
 * memory. A tool whose worker was killed can still exit 0, so its exit code alone would
 * report work that never happened as a pass.
 */
const PACKAGE_SCRIPT_RUNNER = [
  'pnpm run "$1"; code=$?',
  // cgroup v2, then v1. Both list the count of processes killed for memory in this container.
  'if grep -hs "^oom_kill " /sys/fs/cgroup/memory.events /sys/fs/cgroup/memory/memory.oom_control | grep -qv " 0$"; then',
  'echo "The script ran out of memory and part of it was stopped, so its result cannot be trusted." >&2',
  '[ "$code" -ne 0 ] || code=137',
  'fi',
  'exit "$code"',
].join('\n');

interface PnpmRun {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly output: string;
  readonly timedOut: boolean;
}

export class ContainerExecutionSandboxPort implements ExecutionSandboxPort {
  private readonly instance = randomUUID().replaceAll('-', '').slice(0, 8);
  private readonly sessions = new Map<string, ContainerSession>();
  private readonly prototypes = new Map<string, string>();
  private readonly queues = new Map<string, Promise<void>>();
  private ownership: Promise<void> | null = null;
  private locked = false;
  private host = '';
  private closing = false;

  public constructor(
    private readonly runtime: ContainerRuntime,
    private readonly options: {
      readonly taskTimeoutMs?: number;
      readonly previewLifetimeMs?: number;
    } = {},
  ) {}

  private get previewLifetimeMs(): number {
    return this.options.previewLifetimeMs ?? PREVIEW_MAX_LIFETIME_MS;
  }

  /* ---------------------------- engine plumbing --------------------------- */

  private invoke(args: readonly string[], options?: ContainerRuntimeOptions) {
    return this.runtime.invoke(args, options);
  }

  private async must(args: readonly string[], options?: ContainerRuntimeOptions): Promise<string> {
    const result = await this.invoke(args, options);
    if (result.exitCode !== 0 || result.timedOut)
      throw new Error(
        `Container engine refused ${args[0]} ${args[1] ?? ''}: ${redactSandboxOutput(result.stderr || result.stdout)}`.trim(),
      );
    return result.stdout;
  }

  /** Before anything is created, so whatever has the label also had an owner with the lock. */
  private own(): Promise<void> {
    return (this.ownership ??= Promise.all([holdOwnerLock(this.instance), ownerHost()]).then(
      ([held, host]) => {
        this.locked = held;
        this.host = host;
      },
    ));
  }

  private labelsFor(handleId: string, role: string): string[] {
    return [
      `${SANDBOX_OWNER_LABEL}=${SANDBOX_OWNER_VALUE}`,
      `${SANDBOX_INSTANCE_LABEL}=${this.instance}`,
      `${SANDBOX_OWNER_PID_LABEL}=${process.pid}`,
      `${SANDBOX_OWNER_HOST_LABEL}=${this.host}`,
      ...(this.locked ? [`${SANDBOX_OWNER_LOCK_LABEL}=held`] : []),
      `${SANDBOX_HANDLE_LABEL}=${handleId}`,
      `${SANDBOX_ROLE_LABEL}=${role}`,
    ];
  }

  private labelFlags(handleId: string, role: string): string[] {
    return this.labelsFor(handleId, role).flatMap((label) => ['--label', label]);
  }

  private async ensureVolume(session: ContainerSession, name: string, role: string): Promise<void> {
    await this.must(['volume', 'create', ...this.labelFlags(session.handle.id, role), name]);
  }

  private async ensureNetwork(
    session: ContainerSession,
    name: string,
    role: string,
  ): Promise<void> {
    await this.must([
      'network',
      'create',
      ...INTERNAL_NETWORK,
      ...this.labelFlags(session.handle.id, role),
      name,
    ]);
  }

  private async removeContainer(name: string): Promise<void> {
    await this.invoke(['rm', '-f', name], { timeoutMs: 30_000 }).catch(() => undefined);
  }

  private async removeHandleResources(handleId: string): Promise<void> {
    const filter = `label=${SANDBOX_HANDLE_LABEL}=${handleId}`;
    const containers = await this.invoke(['ps', '-aq', '--filter', filter], { timeoutMs: 30_000 });
    for (const id of containers.stdout.split(/\s+/u).filter(Boolean))
      await this.invoke(['rm', '-f', id], { timeoutMs: 30_000 }).catch(() => undefined);
    const networks = await this.invoke(
      ['network', 'ls', '--filter', filter, '--format', '{{.Name}}'],
      { timeoutMs: 30_000 },
    );
    for (const name of networks.stdout.split(/\r?\n/u).filter(Boolean))
      await this.invoke(['network', 'rm', name], { timeoutMs: 30_000 }).catch(() => undefined);
    const volumes = await this.invoke(
      ['volume', 'ls', '--filter', filter, '--format', '{{.Name}}'],
      { timeoutMs: 30_000 },
    );
    for (const name of volumes.stdout.split(/\r?\n/u).filter(Boolean))
      await this.invoke(['volume', 'rm', '-f', name], { timeoutMs: 30_000 }).catch(() => undefined);
    const left = await this.invoke(['ps', '-aq', '--filter', filter], { timeoutMs: 30_000 });
    if (left.exitCode !== 0 || left.timedOut || left.stdout.trim() !== '')
      throw new Error(
        'Docker did not remove every container of the sandbox. If Docker was closed, start it and try again.',
      );
  }

  /**
   * Start one hardened container and wait for it. When the CLI call is killed on
   * timeout or fails, the named container is removed so nothing keeps running.
   */
  private async runContainer(
    session: ContainerSession,
    spec: Omit<RunSpec, 'name' | 'labels' | 'detach' | 'lifetimeMs'>,
    timeoutMs: number,
  ): Promise<ContainerRuntimeResult> {
    const name = `${session.prefix}-${spec.role}-${randomUUID().slice(0, 8)}`;
    const args = runArguments({
      ...spec,
      name,
      labels: this.labelsFor(session.handle.id, spec.role),
      detach: false,
      lifetimeMs: timeoutMs,
    });
    let result: ContainerRuntimeResult | null = null;
    session.active.add(name);
    try {
      result = await this.invoke(args, { timeoutMs });
      return result;
    } finally {
      session.active.delete(name);
      if (result === null || result.timedOut) await this.removeContainer(name);
    }
  }

  private workVolume(session: ContainerSession, generation: number): string {
    return `${session.prefix}-work-${generation}`;
  }

  private dataVolume(session: ContainerSession): string {
    return `${session.prefix}-data`;
  }

  private cacheVolume(session: ContainerSession): string {
    return `${session.prefix}-cache`;
  }

  /* ----------------------------- image & probe ---------------------------- */

  public async probe(): Promise<{
    readonly ok: boolean;
    readonly backend: string;
    readonly detail: string;
  }> {
    const backend = 'container-docker-cli';
    const engine = await this.invoke(
      ['version', '--format', '{{.Server.Os}} {{.Server.Version}}'],
      {
        timeoutMs: 15_000,
      },
    );
    if (engine.exitCode !== 0 || engine.timedOut)
      return {
        ok: false,
        backend,
        detail: 'docker-engine-unavailable: start Docker Desktop and retry.',
      };
    const [system, version = ''] = engine.stdout.trim().split(' ');
    if (system !== 'linux')
      return {
        ok: false,
        backend,
        detail: 'docker-engine-not-linux: the sandbox needs Linux containers.',
      };
    // An older one ignores or refuses the setting that keeps an app away from this computer.
    if (!(Number.parseInt(version, 10) >= OLDEST_DOCKER))
      return {
        ok: false,
        backend,
        detail: `docker-too-old: this computer has Docker ${version === '' ? 'of an unknown version' : version}, and ${OLDEST_DOCKER} is the oldest that can isolate the network of an app.`,
      };
    const image = await this.invoke(
      ['image', 'inspect', '--format', '{{.Id}}', RUNTIME_IMAGE_TAG],
      {
        timeoutMs: 15_000,
      },
    );
    if (image.exitCode !== 0)
      return {
        ok: false,
        backend,
        detail:
          'runtime-image-missing: this computer needs a one-time setup before it can run apps.',
      };
    await this.own();
    const refused = (detail: string) => ({
      ok: false,
      backend,
      detail: `containment-self-check-failed: ${detail}`,
    });
    const own = await this.selfCheck('containment', 'none', CONTAINMENT_PROBE_SCRIPT);
    if (own === null) return refused('the container could not start as specified.');
    if (own.uid === 0 || own.rootReadonly !== true || own.egressBlocked !== true)
      return refused(
        `uid=${String(own.uid)} rootReadonly=${String(own.rootReadonly)} egressBlocked=${String(own.egressBlocked)}`,
      );
    const network = `vpp-sbx-${this.instance}-probe-${randomUUID().slice(0, 8)}`;
    const made = await this.invoke(
      [
        'network',
        'create',
        ...INTERNAL_NETWORK,
        ...this.labelFlags(`probe-${this.instance}`, 'containment-probe'),
        network,
      ],
      { timeoutMs: 30_000 },
    );
    if (made.exitCode !== 0 || made.timedOut)
      return refused('this Docker did not create the isolated network of an app.');
    const joined = await this.selfCheck('network', network, NETWORK_PROBE_SCRIPT).finally(() =>
      this.invoke(['network', 'rm', network], { timeoutMs: 30_000 }).catch(() => undefined),
    );
    if (joined?.egressBlocked !== true || joined.hostBlocked !== true)
      return refused(
        `on the network of an app, egressBlocked=${String(joined?.egressBlocked)} hostBlocked=${String(joined?.hostBlocked)}`,
      );
    return {
      ok: true,
      backend,
      detail: `container-isolated: uid=${String(own.uid)}, read-only root, no egress in runtime phases, and no way from an app to this computer (self-check passed). Limits: containers share the Docker Desktop Linux VM kernel; install egress is a proxy allow-list for registry.npmjs.org; the preview forwarder keeps bridge egress.`,
    };
  }

  /** What a container with the usual settings measures of itself, or null when it did not run. */
  private async selfCheck(
    kind: string,
    network: string,
    script: string,
  ): Promise<Readonly<Record<string, unknown>> | null> {
    const name = `vpp-sbx-${this.instance}-${kind}-${randomUUID().slice(0, 8)}`;
    const check = await this.invoke(
      runArguments({
        name,
        role: 'containment-probe',
        labels: this.labelsFor(`probe-${this.instance}`, 'containment-probe'),
        network,
        volumes: [],
        env: {},
        memory: '128m',
        cpus: '0.5',
        pids: 64,
        detach: false,
        lifetimeMs: 60_000,
        command: ['node', '-e', script],
      }),
      { timeoutMs: 60_000 },
    );
    if (check.exitCode !== 0 || check.timedOut) {
      await this.removeContainer(name);
      return null;
    }
    return JSON.parse(check.stdout.trim().split(/\r?\n/u).at(-1) || '{}') as Readonly<
      Record<string, unknown>
    >;
  }

  /**
   * Explicit image preparation. Both names are exact, one by digest and one by the hash of its
   * Dockerfile, so an image that is already here is the right one and needs no download.
   */
  public static async prepareImage(runtime: ContainerRuntime): Promise<string> {
    const present = async (image: string): Promise<boolean> =>
      (await runtime.invoke(['image', 'inspect', image], { timeoutMs: 30_000 })).exitCode === 0;
    if (await present(RUNTIME_IMAGE_TAG)) return RUNTIME_IMAGE_TAG;
    if (!(await present(SANDBOX_BASE_IMAGE))) {
      const pull = await runtime.invoke(['pull', SANDBOX_BASE_IMAGE], { timeoutMs: 600_000 });
      if (pull.exitCode !== 0)
        throw new Error(
          `Pulling ${SANDBOX_BASE_IMAGE} failed: ${redactSandboxOutput(pull.stderr).trim().slice(-300)}`,
        );
    }
    const directory = await mkdtemp(join(tmpdir(), 'vpp-sandbox-image-'));
    try {
      await writeFile(join(directory, 'Dockerfile'), RUNTIME_DOCKERFILE, 'utf8');
      const build = await runtime.invoke(
        [
          'build',
          '--tag',
          RUNTIME_IMAGE_TAG,
          '--label',
          `${SANDBOX_OWNER_LABEL}=${SANDBOX_OWNER_VALUE}`,
          '--file',
          join(directory, 'Dockerfile'),
          directory,
        ],
        { timeoutMs: 900_000 },
      );
      if (build.exitCode !== 0)
        throw new Error(`Building the sandbox image failed: ${redactSandboxOutput(build.stderr)}`);
      return RUNTIME_IMAGE_TAG;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  /** Removes labelled leftovers whose owner is gone. Never touches others. */
  public async reapAbandonedResources(): Promise<number> {
    const filter = `label=${SANDBOX_OWNER_LABEL}=${SANDBOX_OWNER_VALUE}`;
    const rows: {
      readonly kind: 'container' | 'network' | 'volume';
      readonly id: string;
      readonly labels: Readonly<Record<string, string>>;
    }[] = [];
    const collect = async (
      kind: 'container' | 'network' | 'volume',
      args: readonly string[],
    ): Promise<void> => {
      const result = await this.invoke(args, { timeoutMs: 30_000 });
      for (const line of result.stdout.split(/\r?\n/u).filter(Boolean)) {
        const [id = '', labels = ''] = line.split('|');
        rows.push({ kind, id, labels: parseLabels(labels) });
      }
    };
    await collect('container', ['ps', '-a', '--filter', filter, '--format', '{{.ID}}|{{.Labels}}']);
    await collect('network', [
      'network',
      'ls',
      '--filter',
      filter,
      '--format',
      '{{.Name}}|{{.Labels}}',
    ]);
    await collect('volume', [
      'volume',
      'ls',
      '--filter',
      filter,
      '--format',
      '{{.Name}}|{{.Labels}}',
    ]);
    const here = await ownerHost();
    // Docker's own answer covers DOCKER_HOST, DOCKER_CONTEXT and the context a person chose.
    const engine = await this.invoke(
      ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
      { timeoutMs: 15_000 },
    );
    const local = engine.exitCode === 0 && isLocalDocker(engine.stdout);
    const owners = new Map<string, boolean>();
    for (const { labels } of rows) {
      const instance = labels[SANDBOX_INSTANCE_LABEL];
      const pid = Number(labels[SANDBOX_OWNER_PID_LABEL]);
      if (instance === undefined || owners.has(`${instance}:${pid}`)) continue;
      const host = labels[SANDBOX_OWNER_HOST_LABEL];
      const gone = host === undefined ? null : ownerHostIsGone(host, here, local);
      // Only a process of this very place can be asked. Up to v1.1.0 there was no such label.
      const held =
        gone !== null
          ? !gone
          : labels[SANDBOX_OWNER_LOCK_LABEL] === 'held'
            ? await ownerLockIsHeld(instance)
            : null;
      owners.set(`${instance}:${pid}`, held ?? pidAlive(pid));
    }
    let reaped = 0;
    for (const kind of ['container', 'network', 'volume'] as const) {
      for (const row of rows) {
        if (row.kind !== kind) continue;
        const pid = Number(row.labels[SANDBOX_OWNER_PID_LABEL]);
        const key = `${row.labels[SANDBOX_INSTANCE_LABEL] ?? ''}:${pid}`;
        if (owners.get(key) !== false) continue;
        const command =
          kind === 'container'
            ? ['rm', '-f', row.id]
            : kind === 'network'
              ? ['network', 'rm', row.id]
              : ['volume', 'rm', '-f', row.id];
        const removed = await this.invoke(command, { timeoutMs: 30_000 });
        if (removed.exitCode === 0) reaped += 1;
      }
    }
    return reaped;
  }

  /* ---------------------------- session lifecycle ------------------------- */

  public async ensurePrototypeSession(input: PrototypeSandboxIdentity): Promise<SandboxHandle> {
    const key = `${input.projectId}:${input.sessionId}`;
    const existingId = this.prototypes.get(key);
    const existing = existingId === undefined ? undefined : this.sessions.get(existingId);
    if (existing !== undefined) return existing.handle;
    await this.own();
    return this.createSession(input, 'prototype', key);
  }

  private createSession(
    identity: PrototypeSandboxIdentity,
    kind: SandboxHandle['kind'],
    key: string | null,
  ): SandboxHandle {
    if (this.closing) throw new Error('This program is closing, so no sandbox is opened.');
    const handle: SandboxHandle = {
      id: randomUUID(),
      projectId: identity.projectId,
      sessionId: identity.sessionId,
      kind,
      canonicalRevision: null,
      workspaceFingerprint: null,
    };
    const session: ContainerSession = {
      handle,
      prefix: `vpp-sbx-${this.instance}-${handle.id.replaceAll('-', '').slice(0, 12)}`,
      files: new Map(),
      base: new Map(),
      generation: 0,
      installed: false,
      preview: null,
      previewState: 'idle',
      previewExitCode: null,
      stops: 0,
      starting: null,
      active: new Set(),
      ending: false,
      unsettled: false,
    };
    this.sessions.set(handle.id, session);
    if (key !== null) this.prototypes.set(key, handle.id);
    return handle;
  }

  public async syncCanonicalWorkspace(input: {
    readonly sandbox: SandboxHandle;
    readonly projectId: string;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly files: readonly CanonicalSourceFile[];
  }): Promise<void> {
    await this.serialized(input.sandbox.id, async () => {
      const session = this.session(input.sandbox);
      if (input.projectId !== session.handle.projectId)
        throw new Error('Container sandbox project mismatch.');
      const unique = new Map(
        input.files.map((file) => [normalizeSandboxPath(file.path), file.content]),
      );
      if (unique.size !== input.files.length)
        throw new Error('Container sandbox source contains duplicate paths.');
      if (workspaceFingerprintFor(input.files) !== input.workspaceFingerprint)
        throw new Error('Container sandbox workspace fingerprint is invalid.');
      await this.stopPreview(session);
      const previous = session.generation;
      const generation = previous + 1;
      await this.ensureVolume(session, this.workVolume(session, generation), 'work');
      await this.copyIn(session, this.workVolume(session, generation), [...unique]);
      if (previous > 0)
        await this.invoke(['volume', 'rm', '-f', this.workVolume(session, previous)], {
          timeoutMs: 30_000,
        });
      session.generation = generation;
      session.files = new Map(unique);
      session.base = new Map(unique);
      session.installed = false;
      session.unsettled = false;
      input.sandbox.canonicalRevision = input.canonicalRevision;
      input.sandbox.workspaceFingerprint = input.workspaceFingerprint;
    });
  }

  private async copyIn(
    session: ContainerSession,
    volume: string,
    files: readonly (readonly [string, string])[],
  ): Promise<void> {
    if (files.length === 0) return;
    const loader = `${session.prefix}-loader-${randomUUID().slice(0, 8)}`;
    await this.must([
      'create',
      '--name',
      loader,
      ...this.labelFlags(session.handle.id, 'loader'),
      '--network',
      'none',
      '--user',
      `${SANDBOX_UID}:${SANDBOX_GID}`,
      '-v',
      `${volume}:/workspace`,
      RUNTIME_IMAGE_TAG,
      'node',
      '-e',
      '0',
    ]);
    try {
      await this.must(['cp', '-', `${loader}:/`], {
        stdin: createWorkspaceTar(files.map(([path, content]) => ({ path, content }))),
        timeoutMs: 120_000,
      });
    } finally {
      await this.removeContainer(loader);
    }
  }

  public async stopPrototypeSession(projectId: string): Promise<void> {
    await this.endAll(this.sessionsOf(projectId));
  }

  /** For a program that is about to end: nothing it started may go on without it. */
  public async close(): Promise<void> {
    this.closing = true;
    await this.endAll([...this.sessions.values()]);
  }

  private async endAll(sessions: readonly ContainerSession[]): Promise<void> {
    const ended = await Promise.allSettled(sessions.map(({ handle }) => this.destroy(handle)));
    const failed = ended.find((result) => result.status === 'rejected');
    if (failed !== undefined) throw failed.reason;
  }

  /**
   * The app goes first, then whatever step is under way: its containers are taken away until it
   * has ended, because a step that goes on would create containers nobody owns afterwards. The
   * session is forgotten only when nothing of it is left.
   */
  public async destroy(handle: SandboxHandle): Promise<void> {
    const known = this.sessions.get(handle.id);
    if (known === undefined) return;
    known.stops += 1;
    known.ending = true;
    if (known.starting !== null) known.starting.stopped = true;
    // Everything the handle owns is removed below, including an app that would not stop.
    await this.stopPreview(known).catch(() => undefined);
    let ended = false;
    const removed = this.serialized(handle.id, async () => {
      ended = true;
      if (!this.sessions.has(handle.id)) return;
      await this.stopPreview(known).catch(() => undefined);
      await this.removeHandleResources(handle.id);
      if (known.preview !== null) clearTimeout(known.preview.watchdog);
      this.sessions.delete(handle.id);
      for (const [key, id] of this.prototypes) if (id === handle.id) this.prototypes.delete(key);
    });
    removed.catch(() => undefined);
    while (!ended) {
      await Promise.all([...known.active].map((name) => this.removeContainer(name)));
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    try {
      await removed;
    } catch (caught) {
      known.ending = false;
      throw caught;
    }
  }

  private sessionsOf(projectId: string): readonly ContainerSession[] {
    return [...this.sessions.values()].filter(
      ({ handle }) => handle.projectId === projectId && handle.kind === 'prototype',
    );
  }

  public async runningApps(projectId: string): Promise<readonly RunningApp[]> {
    const apps: RunningApp[] = [];
    for (const session of this.sessionsOf(projectId)) {
      const { handle, preview } = session;
      if (preview !== null && (await this.isRunning(preview.app)))
        apps.push({
          runId: preview.app,
          sandboxId: handle.id,
          sessionId: handle.sessionId,
          url: `http://127.0.0.1:${preview.hostPort}`,
          sourceFingerprint: this.shownBy(session, preview),
          startedAt: preview.startedAt,
        });
    }
    return apps.sort((left, right) => (left.startedAt < right.startedAt ? -1 : 1));
  }

  /** A development server shows the files as they are now, a built app those it was built from. */
  private shownBy(session: ContainerSession, preview: Preview): string {
    if (preview.plan.kind !== 'script') return preview.sourceFingerprint;
    // Two looks during one edit must not agree on what they saw.
    if (session.unsettled) return `changing:${randomUUID()}`;
    return workspaceFingerprintFor(
      [...session.files].map(([path, content]) => ({ path, content })),
    );
  }

  public async appCrashed(projectId: string): Promise<boolean> {
    return this.sessionsOf(projectId).some(
      ({ preview }) =>
        preview !== null && Date.parse(preview.startedAt) + this.previewLifetimeMs > Date.now(),
    );
  }

  /** Does not wait for a check or an install: only the app's own containers are touched. */
  public async stopApps(projectId: string): Promise<number> {
    let stopped = 0;
    for (const session of this.sessionsOf(projectId)) {
      session.stops += 1;
      await this.giveUpStart(session);
      const { preview } = session;
      if (preview === null) continue;
      const wasRunning = await this.isRunning(preview.app);
      await this.stopPreview(session);
      if (wasRunning) stopped += 1;
    }
    return stopped;
  }

  /** Takes the containers away from under a start until it has ended. */
  private async giveUpStart(session: ContainerSession): Promise<void> {
    const { starting } = session;
    if (starting === null) return;
    starting.stopped = true;
    const deadline = Date.now() + 60_000;
    while (session.starting === starting) {
      if (Date.now() >= deadline) throw new Error('The app that is starting did not stop.');
      await Promise.all([...session.active].map((name) => this.removeContainer(name)));
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  /* ----------------------------- install & run --------------------------- */

  private async install(
    session: ContainerSession,
    lockOnly: boolean,
  ): Promise<ContainerRuntimeResult> {
    const work = this.workVolume(session, session.generation);
    await this.ensureVolume(session, work, 'work');
    await this.ensureVolume(session, this.cacheVolume(session), 'cache');
    const egress = `${session.prefix}-egress`;
    const gate = `${session.prefix}-gate-${randomUUID().slice(0, 8)}`;
    await this.ensureNetwork(session, egress, 'egress');
    try {
      // The gate is the only container that can reach the internet, and it refuses
      // every destination except the npm registry.
      await this.must(
        runArguments({
          name: gate,
          role: 'egress-gate',
          labels: this.labelsFor(session.handle.id, 'egress-gate'),
          network: 'bridge',
          volumes: [],
          env: {},
          memory: '128m',
          cpus: '0.25',
          pids: 64,
          detach: true,
          lifetimeMs: INSTALL_TIMEOUT_MS,
          command: ['node', '-e', EGRESS_GATE_SCRIPT],
        }),
      );
      await this.must(['network', 'connect', '--alias', EGRESS_GATE_ALIAS, egress, gate]);
      const projectLockfile = session.files.has('pnpm-lock.yaml');
      const args = lockOnly
        ? [
            'install',
            '--lockfile-only',
            '--ignore-scripts',
            '--ignore-pnpmfile',
            '--store-dir=/cache/store',
          ]
        : [
            'install',
            '--frozen-lockfile',
            '--ignore-scripts',
            '--ignore-pnpmfile',
            '--store-dir=/cache/store',
          ];
      if (!projectLockfile) args.push('--lockfile-dir=/cache/lock');
      return await this.runContainer(
        session,
        {
          role: 'install',
          network: egress,
          volumes: [`${work}:/workspace`, `${this.cacheVolume(session)}:/cache`],
          env: {
            HOME: '/cache/home',
            TMPDIR: '/tmp',
            CI: '1',
            NO_COLOR: '1',
            NODE_ENV: 'development',
            npm_config_store_dir: '/cache/store',
            npm_config_update_notifier: 'false',
            npm_config_audit: 'false',
            npm_config_fund: 'false',
            HTTPS_PROXY: `http://${EGRESS_GATE_ALIAS}:${EGRESS_GATE_PORT}`,
            https_proxy: `http://${EGRESS_GATE_ALIAS}:${EGRESS_GATE_PORT}`,
          },
          memory: '2g',
          cpus: '1',
          pids: 512,
          tmpfsSize: '512m',
          command: ['pnpm', ...args],
        },
        INSTALL_TIMEOUT_MS,
      );
    } finally {
      await this.removeContainer(gate);
      await this.invoke(['network', 'rm', egress], { timeoutMs: 30_000 }).catch(() => undefined);
    }
  }

  private async installPackages(
    session: ContainerSession,
    stillWanted: () => void = () => undefined,
  ): Promise<ContainerRuntimeResult> {
    if (!session.files.has('pnpm-lock.yaml')) {
      const lock = await this.install(session, true);
      if (lock.exitCode !== 0 || lock.timedOut) return lock;
      stillWanted();
    }
    return this.install(session, false);
  }

  private async runScript(
    session: ContainerSession,
    script: string,
    timeoutMs: number,
  ): Promise<PnpmRun> {
    const result = await this.runContainer(
      session,
      {
        role: 'run',
        network: 'none',
        volumes: [`${this.workVolume(session, session.generation)}:/workspace`],
        // React's production build has no act(), so component tests cannot run under it.
        env: script === 'test' ? { ...RUNTIME_ENV, NODE_ENV: 'test' } : RUNTIME_ENV,
        memory: '2g',
        cpus: '2',
        pids: 256,
        // A test file holds a template database and a copy per test, about 40 MB apiece.
        tmpfsSize: '512m',
        command: ['sh', '-c', PACKAGE_SCRIPT_RUNNER, 'sh', script],
      },
      timeoutMs,
    );
    return {
      ok: result.exitCode === 0 && !result.timedOut,
      exitCode: result.exitCode,
      output: redactSandboxOutput(`${result.stdout}${result.stderr}`),
      timedOut: result.timedOut,
    };
  }

  public async executeTask(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly task: SandboxTask;
  }): Promise<SandboxTaskResult> {
    return this.serialized(input.sandbox.id, async () => {
      const session = this.session(input.sandbox);
      this.assertSynchronized(input.sandbox, input.canonicalRevision, input.workspaceFingerprint);
      const base = {
        task: input.task.task,
        canonicalRevision: input.canonicalRevision,
        workspaceFingerprint: input.workspaceFingerprint,
      };
      if (input.task.task === 'install_dependencies' || input.task.task === 'lock_dependencies') {
        const result = await this.install(session, input.task.task === 'lock_dependencies');
        if (input.task.task === 'install_dependencies' && result.exitCode === 0)
          session.installed = true;
        return {
          ...base,
          ok: result.exitCode === 0 && !result.timedOut,
          exitCode: result.exitCode,
          output: redactSandboxOutput(`${result.stdout}${result.stderr}`),
          timedOut: result.timedOut,
        };
      }
      const scripts = packageScriptsFor(
        [...session.files].map(([path, content]) => ({ path, content })),
      );
      if (input.task.task === 'package_script' && !/^[A-Za-z0-9:_-]{1,128}$/u.test(input.task.name))
        throw new Error('The canonical package script name is invalid.');
      const script =
        input.task.task === 'package_script'
          ? input.task.name
          : input.task.task === 'typecheck'
            ? scripts.typecheck === undefined
              ? null
              : 'typecheck'
            : input.task.task;
      if (script === null || scripts[script] === undefined)
        return {
          ...base,
          ok: false,
          exitCode: 2,
          output: `Canonical package script '${script ?? 'typecheck'}' is unavailable.`,
          timedOut: false,
        };
      if (!session.installed) {
        const install = await this.installPackages(session);
        if (install.exitCode !== 0 || install.timedOut)
          return {
            ...base,
            ok: false,
            exitCode: install.exitCode === 0 ? 1 : install.exitCode,
            output: `The packages could not be installed, so this did not run. ${redactSandboxOutput(`${install.stdout}${install.stderr}`)}`,
            timedOut: install.timedOut,
          };
        session.installed = true;
      }
      const run = await this.runScript(
        session,
        script,
        this.options.taskTimeoutMs ?? TASK_TIMEOUT_MS,
      );
      return {
        ...base,
        ok: run.ok,
        exitCode: run.exitCode,
        output: run.output,
        timedOut: run.timedOut,
      };
    });
  }

  /* -------------------------------- preview ------------------------------ */

  public async preview(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly action: 'start' | 'restart' | 'stop';
  }): Promise<{
    readonly status: string;
    readonly url?: string;
    readonly profile?: string;
    readonly ready?: boolean;
  }> {
    const { stops } = this.session(input.sandbox);
    return this.serialized(input.sandbox.id, async () => {
      const session = this.session(input.sandbox);
      this.assertSynchronized(input.sandbox, input.canonicalRevision, input.workspaceFingerprint);
      if (input.action !== 'stop' && session.stops !== stops) throw new StartStopped();
      if (input.action === 'stop') {
        await this.stopPreview(session);
        return { status: 'stopped' };
      }
      if (
        input.action === 'start' &&
        session.preview !== null &&
        (await this.isRunning(session.preview.app))
      )
        return {
          status: 'running',
          url: `http://127.0.0.1:${session.preview.hostPort}`,
          profile: session.preview.plan.profile,
          ready: true,
        };
      const starting = { stopped: false };
      session.starting = starting;
      try {
        await this.stopPreview(session);
        return await this.startPreview(session, starting);
      } catch (caught) {
        session.previewState = 'idle';
        throw starting.stopped ? new StartStopped() : caught;
      } finally {
        session.starting = null;
      }
    });
  }

  private async isRunning(container: string): Promise<boolean> {
    const state = await this.invoke(['inspect', '-f', '{{.State.Running}}', container], {
      timeoutMs: 30_000,
    });
    // An engine that is slow or away has not said that the container is gone.
    if (state.timedOut || (state.exitCode !== 0 && !/no such/iu.test(state.stderr)))
      throw new Error(
        'Docker did not say whether the app still runs. If Docker was closed, start it and try again.',
      );
    return state.exitCode === 0 && state.stdout.trim() === 'true';
  }

  private async startPreview(
    session: ContainerSession,
    starting: { readonly stopped: boolean },
  ): Promise<{
    readonly status: string;
    readonly url: string;
    readonly profile: string;
    readonly ready: boolean;
  }> {
    const source = [...session.files].map(([path, content]) => ({ path, content }));
    const plan = previewPlanFor(source);
    const sourceFingerprint = workspaceFingerprintFor(source);
    session.previewState = 'starting';
    const stillWanted = (): void => {
      if (starting.stopped) throw new StartStopped();
    };
    await this.buildFor(session, plan, stillWanted);
    await this.ensureVolume(session, this.dataVolume(session), 'data');
    stillWanted();
    const served = await this.serve(session, plan, {
      data: this.dataVolume(session),
      stopped: () => starting.stopped,
    });
    session.preview = {
      plan,
      ...served,
      watchdog: this.watch(session.handle.id, this.previewLifetimeMs),
      startedAt: new Date().toISOString(),
      sourceFingerprint,
    };
    session.previewState = 'ready';
    session.previewExitCode = null;
    return {
      status: 'running',
      url: `http://127.0.0.1:${served.hostPort}`,
      profile: plan.profile,
      ready: true,
    };
  }

  /** Ends the app when its time is up, and goes on trying when Docker does not do it. */
  private watch(handleId: string, delay: number): ReturnType<typeof setTimeout> {
    const watchdog = setTimeout(() => {
      const session = this.sessions.get(handleId);
      const preview = session?.preview;
      if (session === undefined || preview?.watchdog !== watchdog) return;
      void this.stopPreview(session).catch(() => {
        if (session.preview === preview) preview.watchdog = this.watch(handleId, WATCHDOG_RETRY_MS);
      });
    }, delay);
    watchdog.unref();
    return watchdog;
  }

  private async buildFor(
    session: ContainerSession,
    plan: PreviewPlan,
    stillWanted: () => void = () => undefined,
  ): Promise<void> {
    if (!session.installed) {
      const install = await this.installPackages(session, stillWanted);
      if (install.exitCode !== 0 || install.timedOut)
        throw new Error(
          `Preview dependencies failed to install: ${redactSandboxOutput(install.stderr || install.stdout)}`,
        );
      session.installed = true;
      stillWanted();
    }
    if (plan.buildScript === null) return;
    const build = await this.runScript(session, plan.buildScript, BUILD_TIMEOUT_MS);
    if (!build.ok) throw new Error(`Preview build failed: ${build.output}`);
  }

  private async unserve(served: ServedApp): Promise<void> {
    await this.removeContainer(served.forwarder);
    await this.removeContainer(served.app);
    await this.invoke(['network', 'rm', served.network], { timeoutMs: 30_000 }).catch(
      () => undefined,
    );
  }

  /** Starts the built app on its own network and waits until it answers. */
  private async serve(
    session: ContainerSession,
    plan: PreviewPlan,
    options: {
      readonly data: string;
      readonly sourceReadOnly?: boolean;
      readonly stopped?: () => boolean;
    },
  ): Promise<ServedApp> {
    const port = plan.kind === 'fullstack' ? 3000 : 4173;
    const token = randomUUID().slice(0, 8);
    const network = `${session.prefix}-net-${token}`;
    const app = `${session.prefix}-app-${token}`;
    const forwarder = `${session.prefix}-fwd-${token}`;
    session.active.add(app).add(forwarder);
    await this.ensureNetwork(session, network, 'preview');
    const env =
      plan.kind === 'fullstack'
        ? { ...RUNTIME_ENV, PORT: String(port), HOST: '0.0.0.0', DATA_DIR: '/data' }
        : { ...RUNTIME_ENV, HOST: '0.0.0.0' };
    const command =
      plan.kind === 'fullstack'
        ? ['node', 'server/index.ts']
        : ['pnpm', 'run', plan.script ?? 'dev', '--', '--host', '0.0.0.0', '--port', String(port)];
    try {
      await this.must(
        runArguments({
          name: app,
          role: 'app',
          labels: this.labelsFor(session.handle.id, 'app'),
          network,
          aliases: ['app'],
          volumes: [
            `${this.workVolume(session, session.generation)}:/workspace${options.sourceReadOnly === true ? ':ro' : ''}`,
            `${options.data}:/data`,
          ],
          env,
          // PGlite peaks near 1.1 GB while it creates a new database, then settles near 650 MB.
          memory: plan.kind === 'fullstack' ? '2g' : '512m',
          cpus: '1',
          pids: 256,
          detach: true,
          lifetimeMs: this.previewLifetimeMs,
          command,
        }),
      );
      await this.must(
        runArguments({
          name: forwarder,
          role: 'forwarder',
          labels: this.labelsFor(session.handle.id, 'forwarder'),
          network: 'bridge',
          volumes: [],
          env: { VPP_TARGET: `app:${port}` },
          memory: '64m',
          cpus: '0.25',
          pids: 64,
          detach: true,
          lifetimeMs: this.previewLifetimeMs,
          publish: [`127.0.0.1::${PREVIEW_FORWARDER_PORT}`],
          command: ['node', '-e', PREVIEW_FORWARDER_SCRIPT],
        }),
      );
      await this.must(['network', 'connect', network, forwarder]);
      const published = await this.must(['port', forwarder, `${PREVIEW_FORWARDER_PORT}/tcp`]);
      const match = /127\.0\.0\.1:(\d+)/u.exec(published);
      if (match === null) throw new Error('The preview port did not bind to 127.0.0.1.');
      const hostPort = Number(match[1]);
      let alive = true;
      void this.invoke(['wait', app], { timeoutMs: PREVIEW_READY_TIMEOUT_MS })
        .then((result) => {
          if (!result.timedOut) alive = false;
        })
        .catch(() => undefined);
      const ready = await waitForHttpReady(`http://127.0.0.1:${hostPort}${plan.healthPath}`, {
        stillAlive: () => alive && options.stopped?.() !== true,
        requireStatus200: plan.requireStatus200,
        timeoutMs: PREVIEW_READY_TIMEOUT_MS,
      });
      if (options.stopped?.() === true) throw new StartStopped();
      if (!ready) {
        const logs = await this.invoke(['logs', '--tail', '200', app], { timeoutMs: 30_000 });
        // A process killed for memory leaves no log line, so its exit state is the only clue.
        const state = await this.invoke(
          [
            'inspect',
            '--format',
            '{{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}}',
            app,
          ],
          { timeoutMs: 30_000 },
        );
        throw new Error(
          `Preview did not answer ${plan.healthPath} before the readiness timeout (${state.stdout.trim()}). ${redactSandboxOutput(`${logs.stdout}${logs.stderr}`)}`,
        );
      }
      return { network, app, forwarder, hostPort };
    } catch (caught) {
      await this.unserve({ network, app, forwarder, hostPort: 0 });
      throw caught;
    } finally {
      session.active.delete(app);
      session.active.delete(forwarder);
    }
  }

  /**
   * A second copy of the app for the evaluator: a fresh build, a new empty database and a
   * read-only source, next to any app a person has open. Its containers and data carry the
   * session's label, so they go with the session even when nobody closes it.
   */
  public async openAcceptance(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
  }): Promise<AcceptanceTarget> {
    return this.serialized(input.sandbox.id, async () => {
      const session = this.session(input.sandbox);
      this.assertSynchronized(input.sandbox, input.canonicalRevision, input.workspaceFingerprint);
      const plan = previewPlanFor([...session.files].map(([path, content]) => ({ path, content })));
      await this.buildFor(session, plan);
      const data = `${session.prefix}-acceptance-${randomUUID().slice(0, 8)}`;
      await this.ensureVolume(session, data, 'acceptance');
      let served: ServedApp | null = null;
      const close = async (): Promise<void> => {
        if (served !== null) await this.unserve(served);
        served = null;
        await this.invoke(['volume', 'rm', '-f', data], { timeoutMs: 30_000 });
      };
      const open = async (): Promise<string> => {
        const stopped = () => session.ending || this.closing;
        if (stopped()) throw new Error('The sandbox is being ended, so the app was not started.');
        served = await this.serve(session, plan, { data, sourceReadOnly: true, stopped });
        return `http://127.0.0.1:${served.hostPort}`;
      };
      try {
        return {
          environment: `container ${RUNTIME_IMAGE_TAG}`,
          url: await open(),
          restart: () =>
            // In its turn, so that ending the session waits for it and removes what it made.
            this.serialized(input.sandbox.id, async () => {
              this.session(input.sandbox);
              if (served !== null) {
                // Asked to stop first, so what is checked is what a normal restart keeps.
                await this.invoke(['stop', '--time', '10', served.app], { timeoutMs: 30_000 });
                await this.unserve(served);
                served = null;
              }
              return open();
            }),
          close,
        };
      } catch (caught) {
        await close();
        throw caught;
      }
    });
  }

  private async stopPreview(session: ContainerSession): Promise<void> {
    const preview = session.preview;
    if (preview === null) return;
    await this.removeContainer(preview.forwarder);
    await this.removeContainer(preview.app);
    // Forgetting a container that is still up would leave it running with no owner.
    if (await this.isRunning(preview.app))
      throw new Error('The app container is still running. Docker did not stop it. Try again.');
    clearTimeout(preview.watchdog);
    // Two stops can overlap, and a new app may have started after the first of them.
    if (session.preview === preview) {
      session.preview = null;
      session.previewState = 'stopped';
    }
    await this.invoke(['network', 'rm', preview.network], { timeoutMs: 30_000 }).catch(
      () => undefined,
    );
  }

  /** Explicit reset: the preview's data volume is removed and recreated empty. */
  public async resetPreviewData(sandbox: SandboxHandle): Promise<void> {
    await this.serialized(sandbox.id, async () => {
      const session = this.session(sandbox);
      await this.stopPreview(session);
      await this.invoke(['volume', 'rm', '-f', this.dataVolume(session)], { timeoutMs: 30_000 });
    });
  }

  public async readDiagnostics(input: {
    readonly sandbox: SandboxHandle;
    readonly limit: number;
  }): Promise<SandboxDiagnostics & { readonly previewState?: string; readonly exitCode?: number }> {
    const session = this.session(input.sandbox);
    const limit = Math.max(1, Math.min(200, Math.floor(input.limit)));
    const base = {
      canonicalRevision: input.sandbox.canonicalRevision,
      workspaceFingerprint: input.sandbox.workspaceFingerprint,
    };
    const preview = session.preview;
    if (preview === null)
      return { status: 'idle', ...base, lines: [], previewState: session.previewState };
    const state = await this.invoke(
      ['inspect', '-f', '{{.State.Running}} {{.State.ExitCode}}', preview.app],
      {
        timeoutMs: 15_000,
      },
    );
    const [running = 'false', exitCode = '0'] = state.stdout.trim().split(' ');
    const logs = await this.invoke(['logs', '--tail', String(limit), preview.app], {
      timeoutMs: 15_000,
    });
    const lines = redactSandboxOutput(`${logs.stdout}${logs.stderr}`)
      .split(/\r?\n/u)
      .filter(Boolean)
      .slice(-limit);
    if (running !== 'true') {
      session.previewState = 'crashed';
      session.previewExitCode = Number(exitCode);
      return {
        status: 'idle',
        ...base,
        lines,
        previewState: 'crashed',
        exitCode: Number(exitCode),
      };
    }
    return { status: 'running', ...base, lines, previewState: session.previewState };
  }

  /* ----------------------------- working tree ---------------------------- */

  private async snapshot(session: ContainerSession): Promise<Map<string, string>> {
    const result = await this.runContainer(
      session,
      {
        role: 'walk',
        network: 'none',
        volumes: [`${this.workVolume(session, session.generation)}:/workspace:ro`],
        env: RUNTIME_ENV,
        memory: '256m',
        cpus: '0.5',
        pids: 64,
        command: ['node', '-e', WORKSPACE_WALK_SCRIPT],
      },
      30_000,
    );
    let parsed: {
      readonly files?: { path: string; content: string }[];
      readonly problems?: string[];
      readonly error?: string;
    };
    try {
      parsed = JSON.parse(result.stdout) as typeof parsed;
    } catch {
      throw new Error('Container working tree could not be read.');
    }
    if (result.exitCode !== 0 || parsed.error !== undefined)
      throw new Error('Container working tree exceeds the bounded source-file limit.');
    if ((parsed.problems ?? []).length > 0)
      throw new Error(
        'Container working tree contains a symbolic link or an oversized file, which is not promotable.',
      );
    return new Map((parsed.files ?? []).map((file) => [file.path, file.content]));
  }

  public async inspectWorkingTree(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly request: SandboxInspectionRequest;
  }): Promise<readonly SandboxInspectionResult[]> {
    const session = this.session(input.sandbox);
    this.assertSynchronized(input.sandbox, input.canonicalRevision, input.workspaceFingerprint);
    const tree = await this.snapshot(session);
    if (input.request.operation === 'read') {
      const path = normalizeSandboxPath(input.request.path);
      const content = tree.get(path);
      if (content === undefined) throw new Error('Sandbox file does not exist.');
      return [{ path, content: content.slice(0, MAX_OUTPUT_BYTES) }];
    }
    if (input.request.operation === 'read_many')
      return input.request.paths.flatMap((requested) => {
        const content = tree.get(normalizeSandboxPath(requested));
        return content === undefined
          ? []
          : [{ path: requested, content: content.slice(0, MAX_OUTPUT_BYTES) }];
      });
    if (input.request.operation === 'glob') {
      const matcher = globRegExp(input.request.pattern);
      return [...tree.keys()]
        .sort()
        .filter((path) => matcher.test(path))
        .slice(0, 200)
        .map((path) => ({ path }));
    }
    const scope = input.request.operation === 'grep' ? input.request.path : undefined;
    const matcher = (() => {
      try {
        return new RegExp(input.request.pattern, 'u');
      } catch {
        return null;
      }
    })();
    const matches: SandboxInspectionResult[] = [];
    for (const path of [...tree.keys()].sort()) {
      if (scope !== undefined && !path.startsWith(scope)) continue;
      for (const [index, line] of (tree.get(path) ?? '').split(/\r?\n/u).entries()) {
        if (
          (matcher === null ? line.includes(input.request.pattern) : matcher.test(line)) &&
          matches.length < 200
        )
          matches.push({ path, line: `${path}:${index + 1}:${line}` });
      }
    }
    return matches;
  }

  public async editWorkingTree(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly edits: readonly {
      readonly path: string;
      readonly expectedSha256: string | null;
      readonly content: string | null;
    }[];
  }): Promise<void> {
    await this.serialized(input.sandbox.id, async () => {
      const session = this.session(input.sandbox);
      this.assertSynchronized(input.sandbox, input.canonicalRevision, input.workspaceFingerprint);
      if (input.edits.length === 0 || input.edits.length > MAX_EDITS)
        throw new Error('Container edit set is not bounded.');
      // Paths are validated before the engine is consulted at all.
      const edits = input.edits.map((edit) => ({ ...edit, path: normalizeSandboxPath(edit.path) }));
      const current = await this.snapshot(session);
      const seen = new Set<string>();
      const writes: [string, string][] = [];
      const deletes: string[] = [];
      for (const edit of edits) {
        const path = edit.path;
        if (seen.has(path)) throw new Error('Container edit set repeats a path.');
        seen.add(path);
        const existing = current.get(path);
        if ((existing === undefined ? null : sha256FileContent(existing)) !== edit.expectedSha256)
          throw new Error('Container edit base hash is stale.');
        if (edit.content === null) deletes.push(path);
        else writes.push([path, edit.content]);
      }
      const volume = this.workVolume(session, session.generation);
      session.unsettled = true;
      if (deletes.length > 0) {
        const removed = await this.runContainer(
          session,
          {
            role: 'edit-delete',
            network: 'none',
            volumes: [`${volume}:/workspace`],
            env: RUNTIME_ENV,
            memory: '128m',
            cpus: '0.25',
            pids: 32,
            command: ['rm', '-f', '--', ...deletes.map((path) => `/workspace/${path}`)],
          },
          30_000,
        );
        if (removed.exitCode !== 0) throw new Error('Container edit could not remove a file.');
      }
      await this.copyIn(session, volume, writes);
      for (const path of deletes) session.files.delete(path);
      for (const [path, content] of writes) session.files.set(path, content);
      // What is installed no longer matches, so the next check must install again.
      if (edits.some(({ path }) => PACKAGE_FILES.has(path))) session.installed = false;
      session.unsettled = false;
    });
  }

  public async extractWorkingTreeDiff(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
  }): Promise<SandboxWorkingTreeDiff> {
    const session = this.session(input.sandbox);
    this.assertSynchronized(input.sandbox, input.canonicalRevision, input.workspaceFingerprint);
    const current = await this.snapshot(session);
    const paths = [...new Set([...session.base.keys(), ...current.keys()])].sort();
    if (paths.length > MAX_DIFF_FILES)
      throw new Error('Container working tree exceeds the bounded source-file limit.');
    const files: SandboxWorkingTreeDiff['files'][number][] = [];
    for (const path of paths) {
      const base = session.base.get(path) ?? null;
      const next = current.get(path) ?? null;
      if (base === next) continue;
      files.push({
        path,
        baseSha256: base === null ? null : sha256FileContent(base),
        currentSha256: next === null ? null : sha256FileContent(next),
        content: next,
      });
    }
    return {
      projectId: input.sandbox.projectId,
      sandboxSessionId: input.sandbox.id,
      baseCanonicalRevision: input.canonicalRevision,
      baseWorkspaceFingerprint: input.workspaceFingerprint,
      files,
    };
  }

  /* ------------------------------- export -------------------------------- */

  public async qualifyExport(input: {
    readonly projectId: string;
    readonly sessionId: string;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly files: readonly CanonicalSourceFile[];
  }): Promise<CleanroomQualificationResult> {
    await this.own();
    const handle = this.createSession(
      { projectId: input.projectId, sessionId: input.sessionId },
      'export-cleanroom',
      null,
    );
    const checks: SandboxTaskResult[] = [];
    let manifestSha256 = '';
    let destroyed = false;
    try {
      await this.syncCanonicalWorkspace({ sandbox: handle, ...input });
      const revision = {
        sandbox: handle,
        canonicalRevision: input.canonicalRevision,
        workspaceFingerprint: input.workspaceFingerprint,
      };
      checks.push(await this.executeTask({ ...revision, task: { task: 'install_dependencies' } }));
      const scripts = packageScriptsFor(input.files);
      for (const task of ['typecheck', 'lint', 'test', 'build'] as const) {
        if (task === 'typecheck' ? scripts.typecheck === undefined : scripts[task] === undefined)
          continue;
        checks.push(await this.executeTask({ ...revision, task: { task } }));
      }
      const expected = new Map(
        input.files.map((file) => [normalizeSandboxPath(file.path), file.content]),
      );
      const actual = await this.snapshot(this.session(handle));
      const manifest = [...expected]
        .map(([path, content]) => `${sha(content)}  ${path}`)
        .sort()
        .join('\n');
      const matches =
        actual.size === expected.size &&
        [...expected].every(([path, content]) => actual.get(path) === content);
      checks.push({
        ok: matches,
        task: 'verify_checksums',
        canonicalRevision: input.canonicalRevision,
        workspaceFingerprint: input.workspaceFingerprint,
        exitCode: matches ? 0 : 1,
        output: matches
          ? 'working tree matches the canonical manifest'
          : 'working tree differs from the canonical manifest',
        timedOut: false,
      });
      manifestSha256 = sha(manifest);
    } finally {
      // What Docker did not remove now ends by itself, and is removed at the next start.
      destroyed = await this.destroy(handle).then(
        () => true,
        () => false,
      );
    }
    return {
      ok: checks.every((check) => check.ok),
      canonicalRevision: input.canonicalRevision,
      workspaceFingerprint: input.workspaceFingerprint,
      checks,
      manifestSha256,
      destroyed,
    };
  }

  /* ------------------------------ plumbing ------------------------------- */

  private session(handle: SandboxHandle): ContainerSession {
    const session = this.sessions.get(handle.id);
    if (
      session === undefined ||
      session.handle.projectId !== handle.projectId ||
      session.handle.sessionId !== handle.sessionId
    )
      throw new Error('Container sandbox identity is invalid.');
    return session;
  }

  private assertSynchronized(sandbox: SandboxHandle, revision: number, fingerprint: string): void {
    if (sandbox.canonicalRevision !== revision || sandbox.workspaceFingerprint !== fingerprint)
      throw new Error('Sandbox revision is stale and must be synchronized before execution.');
  }

  private async serialized<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolvePromise) => {
      release = resolvePromise;
    });
    this.queues.set(key, current);
    await previous.catch(() => undefined);
    try {
      return await work();
    } finally {
      release();
      if (this.queues.get(key) === current) this.queues.delete(key);
    }
  }
}
