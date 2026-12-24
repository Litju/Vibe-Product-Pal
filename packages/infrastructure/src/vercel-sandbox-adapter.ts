import { createHash, randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { WORKSPACE_LIMITS } from '@vibeproductpal/domain';
import {
  normalizeSandboxPath,
  validateSandboxDiffPromotion,
  workspaceFingerprintFor,
} from '@vibeproductpal/application';
import {
  packageScriptsFor,
  previewPlanFor,
  readinessProbeScript,
  type PreviewPlan,
} from './preview-profile';
import type {
  AcceptanceTarget,
  CanonicalSourceFile,
  CleanroomQualificationResult,
  ExecutionSandboxPort,
  PrototypeSandboxIdentity,
  RunningApp,
  SandboxDiagnostics,
  SandboxHandle,
  SandboxInspectionRequest,
  SandboxTask,
  SandboxTaskResult,
  SandboxWorkingTreeDiff,
} from '@vibeproductpal/application';

const ROOT = '/vercel/sandbox/workspace';
const PACKAGE_MANAGER_OUTPUT = '/vercel/sandbox/workspace-pnpm-output';
// Fullstack DATA_DIR: outside the source root, so it can never appear in the diff.
const PREVIEW_DATA = '/vercel/sandbox/vpp-preview-data';
const PREVIEW_READY_TIMEOUT = 60_000;
/** As long as on a person's computer: the tests of an app with sign-in need about two minutes. */
const COMMAND_TIMEOUT = 180_000;
/** How long a started app may run. The sandbox itself ends after 45 minutes. */
const PREVIEW_LIFETIME = 30 * 60_000;
/** Ports are public only when they are declared at creation, so both kinds of app need theirs. */
const STATIC_PREVIEW_PORT = 4173;
const FULLSTACK_PREVIEW_PORT = 3000;
/** For the evaluator's own copy of an app, so it never touches the one a person has open. */
const ACCEPTANCE_PORT = 3001;
const ACCEPTANCE_DATA = '/vercel/sandbox/vpp-acceptance-data';
const INSTALL_TIMEOUT = 300_000;
const MAX_OUTPUT = 64 * 1024;
const sanitizeOutput = (value: string): string =>
  value
    .replace(
      /\beyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/gu,
      '[redacted-jwt]',
    )
    .replace(/((?:api[_-]?key|token|secret|password|credential)\s*[:=]\s*)\S+/giu, '$1[redacted]')
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}\b/gu, '[redacted]')
    .slice(-MAX_OUTPUT);
const INSTALL_NETWORK = {
  allow: ['registry.npmjs.org', '*.npmjs.org', '*.npmjs.com'],
};

interface RemoteCommandResult {
  readonly exitCode: number;
  /** Set when the command used up its time allowance and was cut off. */
  readonly timedOut?: boolean;
  output(): Promise<string>;
  kill?(): Promise<void>;
}

export interface RemoteSandboxMachine {
  readonly id: string;
  readonly cwd: string;
  writeFiles(files: readonly { readonly path: string; readonly content: string }[]): Promise<void>;
  readFile(path: string): Promise<string | null>;
  remove(path: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  run(input: {
    readonly cmd: string;
    readonly args: readonly string[];
    readonly cwd: string;
    readonly timeoutMs: number;
    readonly detached?: boolean;
    readonly env?: Readonly<Record<string, string>>;
  }): Promise<RemoteCommandResult>;
  updateNetworkPolicy(policy: 'deny-all' | typeof INSTALL_NETWORK): Promise<void>;
  domain(port: number): string;
  stop(): Promise<void>;
}

export interface RemoteSandboxFactory {
  create(input: {
    readonly name: string;
    readonly timeoutMs: number;
    readonly ports: readonly number[];
    readonly vcpus: number;
    readonly networkPolicy: 'deny-all';
    readonly tags: Readonly<Record<string, string>>;
  }): Promise<RemoteSandboxMachine>;
  /**
   * The running sandboxes whose name starts with this. A stopped one is never listed, because
   * attaching to it would start it again.
   */
  running(namePrefix: string): Promise<readonly RemoteSandboxCommands[]>;
}

/** What is needed of a sandbox another server instance opened. */
export interface RemoteSandboxCommands {
  readonly id: string;
  run(input: { readonly cmd: string; readonly args: readonly string[] }): Promise<number>;
}

export interface VercelSandboxCredentials {
  readonly token: string;
  readonly teamId: string;
  readonly projectId: string;
}

export const createVercelSandboxFactory = (
  credentials?: VercelSandboxCredentials,
): RemoteSandboxFactory => ({
  create: async (input) => {
    const { Sandbox } = await import('@vercel/sandbox');
    const sandbox = await Sandbox.create({
      ...(credentials ?? {}),
      name: input.name,
      image: 'vercel/sandbox/node:24',
      timeout: input.timeoutMs,
      ports: [...input.ports],
      resources: { vcpus: input.vcpus },
      networkPolicy: input.networkPolicy,
      tags: { ...input.tags },
      env: { CI: '1', NO_COLOR: '1' },
      persistent: false,
    });
    return {
      id: sandbox.name,
      cwd: sandbox.cwd,
      writeFiles: (files) => sandbox.writeFiles(files.map((file) => ({ ...file }))),
      readFile: async (path) => (await sandbox.fs.readFile(path, 'utf8').catch(() => null)) ?? null,
      remove: async (path) => sandbox.fs.rm(path, { recursive: true, force: true }),
      mkdir: async (path) => {
        await sandbox.fs.mkdir(path, { recursive: true });
      },
      run: async (command) => {
        const startedAt = Date.now();
        const result = await sandbox.runCommand({
          cmd: command.cmd,
          args: [...command.args],
          cwd: command.cwd,
          detached: command.detached ?? false,
          timeoutMs: command.timeoutMs,
          ...(command.env === undefined ? {} : { env: { ...command.env } }),
        });
        const boundedOutput = async (): Promise<string> => {
          if (command.detached !== true) return result.output('both');
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 5_000);
          let output = '';
          try {
            for await (const line of result.logs({ signal: controller.signal }))
              output = (output + line.data).slice(-MAX_OUTPUT);
          } catch (caught) {
            if (!controller.signal.aborted) throw caught;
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
      updateNetworkPolicy: async (policy) => {
        await sandbox.updateNetworkPolicy(policy);
      },
      domain: (port) => sandbox.domain(port),
      stop: async () => {
        await sandbox.stop();
      },
    };
  },
  running: async (namePrefix) => {
    const { Sandbox } = await import('@vercel/sandbox');
    const listed = await Sandbox.list({
      ...(credentials ?? {}),
      namePrefix,
      sortBy: 'name',
      limit: 20,
    });
    return listed.sandboxes
      .filter(({ status }) => status === 'running')
      .map(({ name }) => ({
        id: name,
        run: async ({ cmd, args }) => {
          const sandbox = await Sandbox.get({ ...(credentials ?? {}), name, resume: false });
          const result = await sandbox.runCommand({ cmd, args: [...args], timeoutMs: 10_000 });
          return result.exitCode ?? 0;
        },
      }));
  },
});

/** Lets any server instance find a project's sandboxes. Names hold no readable identity. */
const prototypeNamePrefix = (projectId: string): string =>
  `vpp-prototype-${sha(projectId).slice(0, 16)}-`;
/**
 * Ends the app a sandbox serves and leaves everything else in it alone, prepared changes
 * included. Exit code 0 means an app was ended, 3 that none was running.
 */
export const stopAppScript = (root: string): string => String.raw`
const { readdirSync, readFileSync, readlinkSync } = require('node:fs');
let ended = 0;
for (const pid of readdirSync('/proc')) {
  if (!/^\d+$/.test(pid) || Number(pid) === process.pid) continue;
  try {
    if (readlinkSync('/proc/' + pid + '/cwd') !== ${JSON.stringify(root)}) continue;
    const line = readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\0').join(' ');
    if (!/ server\/index\.ts\b| --port \d+/.test(line)) continue;
    process.kill(Number(pid), 'SIGTERM');
    ended += 1;
  } catch {
    // It ended by itself, or belongs to someone else.
  }
}
process.exitCode = ended > 0 ? 0 : 3;
`;

const sha = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

export const validateRemoteDiffPromotion = (input: {
  readonly projectId: string;
  readonly canonicalRevision: number;
  readonly workspaceFingerprint: string;
  readonly canonicalFiles: readonly CanonicalSourceFile[];
  readonly diff: SandboxWorkingTreeDiff;
}): readonly CanonicalSourceFile[] => {
  return validateSandboxDiffPromotion(input);
};
const safePath = (value: string): string => {
  return normalizeSandboxPath(value);
};
const assertBinding = (handle: SandboxHandle, revision: number, fingerprint: string): void => {
  if (handle.canonicalRevision !== revision || handle.workspaceFingerprint !== fingerprint)
    throw new Error('Remote sandbox binding is stale and must reconcile before execution.');
};
const handleFor = (
  machine: RemoteSandboxMachine,
  identity: PrototypeSandboxIdentity,
  kind: SandboxHandle['kind'],
): SandboxHandle => ({
  id: machine.id,
  projectId: identity.projectId,
  sessionId: identity.sessionId,
  kind,
  canonicalRevision: null,
  workspaceFingerprint: null,
});

interface RemoteState {
  readonly machine: RemoteSandboxMachine;
  readonly handle: SandboxHandle;
  base: Map<string, string>;
  /** The base with prepared changes on top: what an app is started from. */
  files: Map<string, string>;
  installed: boolean;
  preview: RemoteCommandResult | null;
  running?: RunningApp | undefined;
  diagnostics: string[];
  previewPlan?: PreviewPlan | undefined;
  previewPort?: number | undefined;
}

export class VercelSandboxExecutionAdapter implements ExecutionSandboxPort {
  private readonly prototypes = new Map<string, RemoteState>();
  private readonly byHandle = new Map<string, RemoteState>();

  public constructor(private readonly factory: RemoteSandboxFactory) {}

  public async probe(): Promise<{
    readonly ok: boolean;
    readonly backend: string;
    readonly detail: string;
  }> {
    return {
      ok: true,
      backend: 'vercel-sandbox-firecracker',
      detail: 'Remote Node 24 microVM; deny-by-default network; bounded resources and timeouts.',
    };
  }

  public async ensurePrototypeSession(input: PrototypeSandboxIdentity): Promise<SandboxHandle> {
    const key = `${input.projectId}:${input.sessionId}`;
    const existing = this.prototypes.get(key);
    if (existing !== undefined) return existing.handle;
    const machine = await this.factory.create({
      name: `${prototypeNamePrefix(input.projectId)}${sha(key).slice(0, 8)}-${randomUUID().slice(0, 8)}`,
      timeoutMs: 45 * 60_000,
      ports: [STATIC_PREVIEW_PORT, FULLSTACK_PREVIEW_PORT, ACCEPTANCE_PORT],
      vcpus: 2,
      networkPolicy: 'deny-all',
      tags: { owner: 'vpp', purpose: 'prototype' },
    });
    const state: RemoteState = {
      machine,
      handle: handleFor(machine, input, 'prototype'),
      base: new Map(),
      files: new Map(),
      installed: false,
      preview: null,
      diagnostics: [],
    };
    this.prototypes.set(key, state);
    this.byHandle.set(state.handle.id, state);
    return state.handle;
  }

  public async syncCanonicalWorkspace(input: {
    readonly sandbox: SandboxHandle;
    readonly projectId: string;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly files: readonly CanonicalSourceFile[];
  }): Promise<void> {
    const state = this.state(input.sandbox);
    if (input.projectId !== input.sandbox.projectId)
      throw new Error('Remote sandbox project mismatch.');
    const unique = new Map(input.files.map((file) => [safePath(file.path), file.content]));
    if (unique.size !== input.files.length)
      throw new Error('Remote sandbox contains duplicate paths.');
    if (workspaceFingerprintFor(input.files) !== input.workspaceFingerprint)
      throw new Error('Remote sandbox workspace fingerprint is invalid.');
    await state.machine.remove(PACKAGE_MANAGER_OUTPUT);
    await state.machine.remove(ROOT);
    await state.machine.mkdir(ROOT);
    await state.machine.writeFiles(
      [...unique].map(([path, content]) => ({ path: posix.join(ROOT, path), content })),
    );
    await state.machine.writeFiles([
      {
        path: posix.join(ROOT, '.vpp-sandbox-binding.json'),
        content: JSON.stringify({
          projectId: input.projectId,
          canonicalRevision: input.canonicalRevision,
          workspaceFingerprint: input.workspaceFingerprint,
          sandboxSessionId: input.sandbox.id,
        }),
      },
    ]);
    state.base = unique;
    state.files = new Map(unique);
    state.installed = false;
    input.sandbox.canonicalRevision = input.canonicalRevision;
    input.sandbox.workspaceFingerprint = input.workspaceFingerprint;
  }

  private async installPackages(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
  }): Promise<SandboxTaskResult> {
    const binding = {
      sandbox: input.sandbox,
      canonicalRevision: input.canonicalRevision,
      workspaceFingerprint: input.workspaceFingerprint,
    };
    const { base, machine } = this.state(input.sandbox);
    const locked =
      base.has('pnpm-lock.yaml') ||
      (await machine.readFile(posix.join(ROOT, 'pnpm-lock.yaml'))) !== null ||
      (await machine.readFile(posix.join(PACKAGE_MANAGER_OUTPUT, 'pnpm-lock.yaml'))) !== null;
    if (!locked) {
      const lock = await this.executeTask({ ...binding, task: { task: 'lock_dependencies' } });
      if (!lock.ok) return lock;
    }
    return this.executeTask({ ...binding, task: { task: 'install_dependencies' } });
  }

  public async executeTask(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly task: SandboxTask;
  }): Promise<SandboxTaskResult> {
    const state = this.state(input.sandbox);
    assertBinding(input.sandbox, input.canonicalRevision, input.workspaceFingerprint);
    const script = input.task.task === 'package_script' ? input.task.name : input.task.task;
    if (!/^[A-Za-z0-9:_-]+$/u.test(script)) throw new Error('Remote package script is invalid.');
    const installing =
      input.task.task === 'install_dependencies' || input.task.task === 'lock_dependencies';
    // A hosted request can reach an instance whose sandbox is new. Checks need the packages
    // whichever instance installed them first.
    if (!installing && !state.installed) {
      const install = await this.installPackages(input);
      if (!install.ok)
        return {
          ...install,
          task: input.task.task,
          output: `The packages could not be installed, so this did not run. ${install.output}`,
        };
    }
    const projectLockfile =
      installing &&
      (state.base.has('pnpm-lock.yaml') ||
        (await state.machine.readFile(posix.join(ROOT, 'pnpm-lock.yaml'))) !== null);
    if (installing && !projectLockfile) await state.machine.mkdir(PACKAGE_MANAGER_OUTPUT);
    if (installing) await state.machine.updateNetworkPolicy(INSTALL_NETWORK);
    try {
      const installArgs = [
        'install',
        input.task.task === 'lock_dependencies' ? '--lockfile-only' : '--frozen-lockfile',
        '--ignore-scripts',
        '--ignore-pnpmfile',
        ...(!projectLockfile
          ? [`--lockfile-dir=${posix.relative(ROOT, PACKAGE_MANAGER_OUTPUT)}`]
          : []),
      ];
      const command = await state.machine.run({
        cmd: 'pnpm',
        args: installing ? installArgs : ['run', script],
        cwd: ROOT,
        timeoutMs: installing ? INSTALL_TIMEOUT : COMMAND_TIMEOUT,
      });
      const output = sanitizeOutput(await command.output());
      state.diagnostics.push(output);
      if (input.task.task === 'install_dependencies') state.installed = command.exitCode === 0;
      return {
        ok: command.exitCode === 0,
        task: input.task.task,
        canonicalRevision: input.canonicalRevision,
        workspaceFingerprint: input.workspaceFingerprint,
        exitCode: command.exitCode,
        output,
        timedOut: command.timedOut === true,
      };
    } finally {
      if (installing) await state.machine.updateNetworkPolicy('deny-all');
    }
  }

  public async inspectWorkingTree(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly request: SandboxInspectionRequest;
  }): Promise<
    readonly { readonly path: string; readonly content?: string; readonly line?: string }[]
  > {
    const state = this.state(input.sandbox);
    assertBinding(input.sandbox, input.canonicalRevision, input.workspaceFingerprint);
    if (input.request.operation === 'read') {
      const path = safePath(input.request.path);
      const content = await state.machine.readFile(posix.join(ROOT, path));
      if (content === null) throw new Error('Remote sandbox file does not exist.');
      return [{ path, content: content.slice(0, MAX_OUTPUT) }];
    }
    if (input.request.operation === 'read_many') {
      const read = await Promise.all(
        input.request.paths.map(async (path) => ({
          path,
          content: await state.machine.readFile(posix.join(ROOT, safePath(path))),
        })),
      );
      return read.flatMap(({ path, content }) =>
        content === null ? [] : [{ path, content: content.slice(0, MAX_OUTPUT) }],
      );
    }
    const pattern = input.request.pattern;
    if (pattern.length === 0 || pattern.length > 240)
      throw new Error('Remote search pattern is invalid.');
    const grepScope =
      input.request.operation === 'grep' && input.request.path !== undefined
        ? safePath(input.request.path)
        : '.';
    const command = await state.machine.run({
      cmd: input.request.operation === 'glob' ? 'find' : 'grep',
      args:
        input.request.operation === 'glob'
          ? ['.', '-type', 'f', '-path', pattern]
          : ['-RIn', '--exclude=.vpp-sandbox-binding.json', '--', pattern, grepScope],
      cwd: ROOT,
      timeoutMs: 15_000,
    });
    const output = (await command.output()).slice(0, MAX_OUTPUT);
    return output
      .split(/\r?\n/u)
      .filter(Boolean)
      .slice(0, 200)
      .map((line) => ({
        path: safePath((line.split(':', 1)[0] ?? '').replace(/^\.\//u, '')),
        line,
      }));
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
    const state = this.state(input.sandbox);
    assertBinding(input.sandbox, input.canonicalRevision, input.workspaceFingerprint);
    if (input.edits.length === 0 || input.edits.length > WORKSPACE_LIMITS.maxOperations * 2)
      throw new Error('Remote edit set is not bounded.');
    for (const edit of input.edits) {
      const path = safePath(edit.path);
      const current = await state.machine.readFile(posix.join(ROOT, path));
      if ((current === null ? null : sha(current)) !== edit.expectedSha256)
        throw new Error('Remote edit base hash is stale.');
      if (edit.content === null) await state.machine.remove(posix.join(ROOT, path));
      else
        await state.machine.writeFiles([{ path: posix.join(ROOT, path), content: edit.content }]);
      if (edit.content === null) state.files.delete(path);
      else state.files.set(path, edit.content);
      // What is installed no longer matches, so the next check must install again.
      if (path === 'package.json' || path === 'pnpm-lock.yaml') state.installed = false;
    }
  }

  public async extractWorkingTreeDiff(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
  }): Promise<SandboxWorkingTreeDiff> {
    const state = this.state(input.sandbox);
    assertBinding(input.sandbox, input.canonicalRevision, input.workspaceFingerprint);
    const pathsCommand = await state.machine.run({
      cmd: 'find',
      args: [
        '.',
        '-path',
        './node_modules',
        '-prune',
        '-o',
        '-path',
        './dist',
        '-prune',
        '-o',
        '-path',
        './.git',
        '-prune',
        '-o',
        '-path',
        './data',
        '-prune',
        '-o',
        '-type',
        'f',
        '-not',
        '-path',
        './.vpp-sandbox-binding.json',
        '-exec',
        'sha256sum',
        '{}',
        '+',
      ],
      cwd: ROOT,
      timeoutMs: 15_000,
    });
    // Symbolic links are reported, never followed, and never promoted.
    const linkCommand = await state.machine.run({
      cmd: 'find',
      args: [
        '.',
        '-path',
        './node_modules',
        '-prune',
        '-o',
        '-path',
        './dist',
        '-prune',
        '-o',
        '-path',
        './.git',
        '-prune',
        '-o',
        '-path',
        './data',
        '-prune',
        '-o',
        '-type',
        'l',
        '-printf',
        'symlink\t%p\n',
      ],
      cwd: ROOT,
      timeoutMs: 15_000,
    });
    if ((await linkCommand.output()).split(/\r?\n/u).some((line) => line.startsWith('symlink\t')))
      throw new Error('Remote working tree contains a symbolic link, which cannot be promoted.');
    // One command hashes the whole tree, so only files that changed are read back.
    const listing = (await pathsCommand.output()).split(/\r?\n/u).filter(Boolean);
    const hashes = new Map(
      listing.map((line) => {
        const match = /^([a-f0-9]{64}) [ *](.+)$/u.exec(line);
        if (match === null) throw new Error('Remote working tree could not be read.');
        return [safePath(match[2]!.replace(/^\.\//u, '')), match[1]!] as const;
      }),
    );
    const currentPaths = [...hashes.keys()];
    if (currentPaths.length > WORKSPACE_LIMITS.maxFiles)
      throw new Error('Remote working tree exceeds the bounded source-file limit.');
    const paths = [...new Set([...state.base.keys(), ...currentPaths])].sort();
    const files = [];
    for (const path of paths) {
      const base = state.base.get(path) ?? null;
      if (base !== null && hashes.get(path) === sha(base)) continue;
      const current = await state.machine.readFile(posix.join(ROOT, path));
      if (base === current) continue;
      files.push({
        path,
        baseSha256: base === null ? null : sha(base),
        currentSha256: current === null ? null : sha(current),
        content: current,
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
    const state = this.state(input.sandbox);
    assertBinding(input.sandbox, input.canonicalRevision, input.workspaceFingerprint);
    if (state.preview !== null) {
      // Starting again must also end the earlier process, or it keeps the port.
      await state.preview.kill?.();
      state.diagnostics.push((await state.preview.output()).slice(-MAX_OUTPUT));
    }
    state.preview = null;
    state.running = undefined;
    state.previewPlan = undefined;
    if (input.action === 'stop') return { status: 'stopped' };
    const plan = previewPlanFor([...state.base].map(([path, content]) => ({ path, content })));
    if (!state.installed) {
      const install = await this.installPackages(input);
      if (!install.ok) throw new Error(`Preview dependencies failed to install: ${install.output}`);
    }
    if (plan.buildScript !== null) {
      const build = await state.machine.run({
        cmd: 'pnpm',
        args: ['run', plan.buildScript],
        cwd: ROOT,
        timeoutMs: COMMAND_TIMEOUT,
      });
      if (build.exitCode !== 0)
        throw new Error(`Preview build failed: ${sanitizeOutput(await build.output())}`);
    }
    const sourceFingerprint = workspaceFingerprintFor(
      [...state.files].map(([path, content]) => ({ path, content })),
    );
    const port = plan.kind === 'fullstack' ? FULLSTACK_PREVIEW_PORT : STATIC_PREVIEW_PORT;
    const address = new URL(state.machine.domain(port));
    const started = await state.machine.run(
      plan.kind === 'fullstack'
        ? {
            cmd: 'node',
            args: ['server/index.ts'],
            cwd: ROOT,
            timeoutMs: PREVIEW_LIFETIME,
            detached: true,
            // An app with sign-in is shown in a frame of another site here, on an address of its
            // own. An app without sign-in ignores the last two.
            env: {
              PORT: String(port),
              HOST: '0.0.0.0',
              DATA_DIR: PREVIEW_DATA,
              APP_ORIGIN: address.origin,
              SESSION_COOKIE: 'embedded',
            },
          }
        : {
            cmd: 'pnpm',
            args: ['run', plan.script ?? 'dev', '--host', '0.0.0.0', '--port', String(port)],
            cwd: ROOT,
            timeoutMs: PREVIEW_LIFETIME,
            detached: true,
            env: { __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: address.hostname },
          },
    );
    state.preview = started;
    state.previewPlan = plan;
    state.previewPort = port;
    // Readiness is measured inside the sandbox, on its own loopback, so it needs no
    // public route and cannot be satisfied by the host.
    const deadline = Date.now() + PREVIEW_READY_TIMEOUT;
    let ready = false;
    while (Date.now() < deadline && !ready) {
      ready = await this.answersInside(state, plan, port);
      if (!ready) await new Promise((resolveWait) => setTimeout(resolveWait, 1_000));
    }
    if (!ready) {
      await started.kill?.();
      state.preview = null;
      state.previewPlan = undefined;
      throw new Error(
        `Preview did not answer ${plan.healthPath} before the readiness timeout. ${sanitizeOutput(await started.output())}`,
      );
    }
    state.running = {
      runId: randomUUID(),
      sandboxId: state.handle.id,
      sessionId: state.handle.sessionId,
      url: address.origin,
      sourceFingerprint,
      startedAt: new Date().toISOString(),
    };
    return { status: 'running', url: address.origin };
  }

  /** Only what this server instance started: it cannot know what another one is serving. */
  public async runningApps(projectId: string): Promise<readonly RunningApp[]> {
    const apps: RunningApp[] = [];
    for (const state of this.prototypes.values()) {
      const { running, previewPlan, previewPort } = state;
      if (
        state.handle.projectId === projectId &&
        running !== undefined &&
        previewPlan !== undefined &&
        previewPort !== undefined &&
        (await this.answersInside(state, previewPlan, previewPort))
      )
        apps.push(running);
    }
    return apps.sort((left, right) => (left.startedAt < right.startedAt ? -1 : 1));
  }

  /**
   * A hosted request can reach an instance that did not start the app, so sandboxes other
   * instances opened are asked too. Their prepared changes stay.
   */
  public async stopApps(projectId: string): Promise<number> {
    let stopped = 0;
    const own = new Set<string>();
    for (const state of this.prototypes.values()) {
      if (state.handle.projectId !== projectId) continue;
      own.add(state.machine.id);
      if (state.preview === null) continue;
      await state.preview.kill?.();
      state.preview = null;
      state.running = undefined;
      state.previewPlan = undefined;
      stopped += 1;
    }
    for (const sandbox of await this.factory.running(prototypeNamePrefix(projectId))) {
      if (own.has(sandbox.id)) continue;
      const code = await sandbox.run({ cmd: 'node', args: ['-e', stopAppScript(ROOT)] });
      if (code !== 0 && code !== 3) throw new Error('A remote sandbox did not stop its app.');
      if (code === 0) stopped += 1;
    }
    return stopped;
  }

  /** The evaluator's own copy: a fresh build and an empty database on a port of its own. */
  public async openAcceptance(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
  }): Promise<AcceptanceTarget> {
    const state = this.state(input.sandbox);
    assertBinding(input.sandbox, input.canonicalRevision, input.workspaceFingerprint);
    const plan = previewPlanFor([...state.files].map(([path, content]) => ({ path, content })));
    if (!state.installed) {
      const install = await this.installPackages(input);
      if (!install.ok) throw new Error(`Dependencies failed to install: ${install.output}`);
    }
    const build = await state.machine.run({
      cmd: 'pnpm',
      args: ['run', 'build'],
      cwd: ROOT,
      timeoutMs: COMMAND_TIMEOUT,
    });
    if (build.exitCode !== 0)
      throw new Error(`The build failed: ${sanitizeOutput(await build.output())}`);
    let started: RemoteCommandResult | null = null;
    const stop = async (): Promise<void> => {
      await started?.kill?.();
      started = null;
      // The port must be free again, or the next start would be answered by this process.
      const deadline = Date.now() + 15_000;
      while (await this.answersInside(state, plan, ACCEPTANCE_PORT)) {
        if (Date.now() >= deadline) throw new Error('The observed copy of the app did not stop.');
        await new Promise((resolveWait) => setTimeout(resolveWait, 500));
      }
    };
    const open = async (): Promise<string> => {
      const running = await state.machine.run({
        cmd: 'node',
        args: ['server/index.ts'],
        cwd: ROOT,
        timeoutMs: PREVIEW_LIFETIME,
        detached: true,
        env: { PORT: String(ACCEPTANCE_PORT), HOST: '0.0.0.0', DATA_DIR: ACCEPTANCE_DATA },
      });
      started = running;
      const deadline = Date.now() + PREVIEW_READY_TIMEOUT;
      while (Date.now() < deadline) {
        if (await this.answersInside(state, plan, ACCEPTANCE_PORT))
          return new URL(state.machine.domain(ACCEPTANCE_PORT)).origin;
        await new Promise((resolveWait) => setTimeout(resolveWait, 1_000));
      }
      throw new Error(`The app did not answer. ${sanitizeOutput(await running.output())}`);
    };
    const close = async (): Promise<void> => {
      await stop();
      await state.machine.remove(ACCEPTANCE_DATA);
    };
    await state.machine.remove(ACCEPTANCE_DATA);
    try {
      return {
        environment: 'vercel-sandbox node24',
        url: await open(),
        restart: async () => {
          await stop();
          return open();
        },
        close,
      };
    } catch (caught) {
      await close();
      throw caught;
    }
  }

  private async answersInside(
    state: RemoteState,
    plan: PreviewPlan,
    port: number,
  ): Promise<boolean> {
    const probe = await state.machine.run({
      cmd: 'node',
      args: ['-e', readinessProbeScript(port, plan)],
      cwd: ROOT,
      timeoutMs: 10_000,
    });
    return probe.exitCode === 0;
  }

  /** Explicit reset: stops the preview and removes its data directory. Source is untouched. */
  public async resetPreviewData(sandbox: SandboxHandle): Promise<void> {
    const state = this.state(sandbox);
    if (state.preview !== null) {
      await state.preview.kill?.();
      state.preview = null;
      state.previewPlan = undefined;
    }
    await state.machine.remove(PREVIEW_DATA);
  }

  public async readDiagnostics(input: {
    readonly sandbox: SandboxHandle;
    readonly limit: number;
  }): Promise<SandboxDiagnostics> {
    const state = this.state(input.sandbox);
    if (state.preview !== null)
      state.diagnostics.push((await state.preview.output()).slice(-MAX_OUTPUT));
    // A preview that no longer answers inside the sandbox has crashed or stopped.
    const alive =
      state.preview !== null &&
      state.previewPlan !== undefined &&
      state.previewPort !== undefined &&
      (await this.answersInside(state, state.previewPlan, state.previewPort));
    const crashed = state.preview !== null && !alive;
    return {
      status: alive ? 'running' : 'idle',
      ...(crashed ? { previewState: 'crashed' as const } : {}),
      canonicalRevision: input.sandbox.canonicalRevision,
      workspaceFingerprint: input.sandbox.workspaceFingerprint,
      lines: state.diagnostics
        .flatMap((line) => line.split(/\r?\n/u))
        .slice(-Math.max(1, Math.min(input.limit, 200))),
    };
  }

  public async qualifyExport(input: {
    readonly projectId: string;
    readonly sessionId: string;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly files: readonly CanonicalSourceFile[];
  }): Promise<CleanroomQualificationResult> {
    const machine = await this.factory.create({
      name: `vpp-export-${randomUUID()}`,
      timeoutMs: 30 * 60_000,
      ports: [],
      vcpus: 2,
      networkPolicy: 'deny-all',
      tags: { owner: 'vpp', purpose: 'export-cleanroom' },
    });
    const handle = handleFor(machine, input, 'export-cleanroom');
    const state: RemoteState = {
      machine,
      handle,
      base: new Map(),
      files: new Map(),
      installed: false,
      preview: null,
      diagnostics: [],
    };
    this.byHandle.set(handle.id, state);
    const checks: SandboxTaskResult[] = [];
    let manifestSha256 = '';
    try {
      await this.syncCanonicalWorkspace({ sandbox: handle, ...input });
      for (const task of ['install_dependencies', 'typecheck', 'lint', 'test', 'build'] as const)
        checks.push(
          await this.executeTask({
            sandbox: handle,
            canonicalRevision: input.canonicalRevision,
            workspaceFingerprint: input.workspaceFingerprint,
            task: { task },
          }),
        );
      const manifest = [...input.files]
        .map((file) => `${sha(file.content)}  ${safePath(file.path)}`)
        .sort()
        .join('\n');
      manifestSha256 = sha(manifest);
      const qualificationManifest = posix.join(ROOT, '.vpp-qualification-SHA256SUMS.txt');
      await machine.writeFiles([{ path: qualificationManifest, content: `${manifest}\n` }]);
      const checksum = await machine.run({
        cmd: 'sha256sum',
        args: ['--check', qualificationManifest],
        cwd: ROOT,
        timeoutMs: 30_000,
      });
      const checksumOutput = sanitizeOutput(await checksum.output());
      await machine.remove(qualificationManifest);
      checks.push({
        ok: checksum.exitCode === 0,
        task: 'verify_checksums',
        canonicalRevision: input.canonicalRevision,
        workspaceFingerprint: input.workspaceFingerprint,
        exitCode: checksum.exitCode,
        output: checksumOutput,
        timedOut: false,
      });
      return {
        ok: checks.every((check) => check.ok),
        canonicalRevision: input.canonicalRevision,
        workspaceFingerprint: input.workspaceFingerprint,
        checks,
        manifestSha256,
        destroyed: true,
      };
    } finally {
      await machine.stop();
      this.byHandle.delete(handle.id);
    }
  }

  public async stopPrototypeSession(projectId: string): Promise<void> {
    const states = [...this.prototypes.entries()].filter(
      ([, state]) => state.handle.projectId === projectId,
    );
    for (const [key, state] of states) {
      await this.destroy(state.handle);
      this.prototypes.delete(key);
    }
  }

  public async destroy(handle: SandboxHandle): Promise<void> {
    const state = this.byHandle.get(handle.id);
    if (state === undefined) return;
    await state.machine.stop();
    this.byHandle.delete(handle.id);
    for (const [key, candidate] of this.prototypes)
      if (candidate === state) this.prototypes.delete(key);
  }

  private state(handle: SandboxHandle): RemoteState {
    const state = this.byHandle.get(handle.id);
    if (
      state === undefined ||
      state.handle.projectId !== handle.projectId ||
      state.handle.sessionId !== handle.sessionId
    )
      throw new Error('Remote sandbox identity is invalid.');
    return state;
  }
}

/** Gate 2C compatibility name; production ownership is now infrastructure. */
export const RemoteProductionSandboxBackend = VercelSandboxExecutionAdapter;
