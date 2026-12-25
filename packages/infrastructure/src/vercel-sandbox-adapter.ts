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
import { APP_RUN_ENV, appStateScript, stopAppScript, type ServedPorts } from './remote-app-process';
import {
  INSTALL_NETWORK,
  MAX_REMOTE_OUTPUT as MAX_OUTPUT,
  RemoteSandboxGoneError,
  type RemoteCommandResult,
  type RemoteSandboxFactory,
  type RemoteSandboxMachine,
  type RemoteTags,
} from './vercel-sandbox-factory';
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
const SANDBOX_LIFETIME = 45 * 60_000;
/** Ports are public only when they are declared at creation, so both kinds of app need theirs. */
const STATIC_PREVIEW_PORT = 4173;
const FULLSTACK_PREVIEW_PORT = 3000;
/** For the evaluator's own copy of an app, so it never touches the one a person has open. */
const ACCEPTANCE_PORT = 3001;
const ACCEPTANCE_DATA = '/vercel/sandbox/vpp-acceptance-data';
const INSTALL_TIMEOUT = 300_000;
/** The evaluator's port is as public as the others, so it is spared only while a check uses it. */
const portsDuring = (checking: boolean): ServedPorts =>
  checking
    ? { app: [STATIC_PREVIEW_PORT, FULLSTACK_PREVIEW_PORT], copy: ACCEPTANCE_PORT }
    : { app: [STATIC_PREVIEW_PORT, FULLSTACK_PREVIEW_PORT, ACCEPTANCE_PORT] };
const PURPOSE_TAG = 'purpose';
const CHECKING = 'prototype-checking.';
/** A little longer than the longest request, so a check whose server died does not go on for ever. */
const CHECK_LIMIT = 330_000;
const isChecking = (tags: RemoteTags): boolean => {
  const purpose = tags[PURPOSE_TAG] ?? '';
  return purpose.startsWith(CHECKING) && Number(purpose.slice(CHECKING.length)) > Date.now();
};
const ENDED_WITH_CHANGES =
  'The app could not be ended by itself, so its whole sandbox was ended, with any prepared change that was not approved yet. Try again.';
const sanitizeOutput = (value: string): string =>
  value
    .replace(
      /\beyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/gu,
      '[redacted-jwt]',
    )
    .replace(/((?:api[_-]?key|token|secret|password|credential)\s*[:=]\s*)\S+/giu, '$1[redacted]')
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}\b/gu, '[redacted]')
    .slice(-MAX_OUTPUT);
export {
  createVercelSandboxFactory,
  RemoteSandboxGoneError,
  type RemoteSandboxFactory,
  type RemoteSandboxMachine,
  type VercelSandboxCredentials,
} from './vercel-sandbox-factory';

/** Lets any server instance find a project's sandboxes. Names hold no readable identity. */
const prototypeNamePrefix = (projectId: string): string =>
  `vpp-prototype-${sha(projectId).slice(0, 16)}-`;

/** Set by whoever stops an app, so that a start on another server instance sees it. */
const STOP_TAG = 'stop';
const APP_TAG = 'app';
const SESSION_TAG = 'session';
/** The source is being written, so what the app shows now has no fingerprint. */
const CHANGING = 'changing';

interface AppRecord {
  readonly runId: string;
  readonly startedAt: number;
  readonly port: number;
  readonly fingerprint: string;
}

/** What every server instance can read about a running app. The app cannot write it. */
const recordTag = ({ runId, startedAt, port, fingerprint }: AppRecord): string =>
  [runId, startedAt, port, fingerprint.replace('sha256:', '')].join('_');
const recordFrom = (tag: string | undefined): AppRecord | null => {
  const match = /^([a-f0-9-]{36})_(\d+)_(\d+)_([a-f0-9]{64}|changing)$/u.exec(tag ?? '');
  if (match === null) return null;
  const [, runId = '', startedAt, port, fingerprint = ''] = match;
  return {
    runId,
    startedAt: Number(startedAt),
    port: Number(port),
    fingerprint: fingerprint === CHANGING ? CHANGING : `sha256:${fingerprint}`,
  };
};
const sessionTag = (sessionId: string): string =>
  /^[A-Za-z0-9._:-]{1,200}$/u.test(sessionId) ? sessionId : `sha.${sha(sessionId)}`;
/** How an app on this port is known to answer. */
const readinessOn = (port: number): Pick<PreviewPlan, 'healthPath' | 'requireStatus200'> =>
  port === FULLSTACK_PREVIEW_PORT
    ? { healthPath: '/api/health', requireStatus200: true }
    : { healthPath: '/', requireStatus200: false };

class StartStopped extends Error {
  public constructor() {
    super('The app was stopped while it was starting.');
  }
}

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
  running?: AppRecord | undefined;
  diagnostics: string[];
  /** Until when the evaluator's own copy may use its port. */
  checkingUntil: number;
  /** Whether code of the app ever ran in it. Before that there is nothing to end. */
  ran: boolean;
  /** The start under way, and how to give it up. */
  start?: { readonly abort: AbortController; readonly ended: Promise<void> } | undefined;
}

export class VercelSandboxExecutionAdapter implements ExecutionSandboxPort {
  public readonly shared = true;
  private readonly prototypes = new Map<string, RemoteState>();
  private readonly byHandle = new Map<string, RemoteState>();
  /** Projects whose app was found to have ended by itself when last asked. */
  private readonly crashed = new Set<string>();
  /** Projects of which a sandbox was ended with changes nobody had approved yet. */
  private readonly discarded = new Set<string>();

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
    if (existing !== undefined) {
      if (await this.isAlive(existing.machine)) return existing.handle;
      this.forget(existing);
    }
    const machine = await this.factory.create({
      name: `${prototypeNamePrefix(input.projectId)}${sha(key).slice(0, 8)}-${randomUUID().slice(0, 8)}`,
      timeoutMs: SANDBOX_LIFETIME,
      ports: [STATIC_PREVIEW_PORT, FULLSTACK_PREVIEW_PORT, ACCEPTANCE_PORT],
      vcpus: 2,
      networkPolicy: 'deny-all',
      tags: { owner: 'vpp', purpose: 'prototype', [SESSION_TAG]: sessionTag(input.sessionId) },
    });
    const state: RemoteState = {
      machine,
      handle: handleFor(machine, input, 'prototype'),
      base: new Map(),
      files: new Map(),
      installed: false,
      preview: null,
      checkingUntil: 0,
      ran: false,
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
    // An app whose folder is replaced under it would run on, from source nobody has any more.
    if (state.ran) await this.end(state);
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

  private async installPackages(
    input: {
      readonly sandbox: SandboxHandle;
      readonly canonicalRevision: number;
      readonly workspaceFingerprint: string;
    },
    signal?: AbortSignal,
  ): Promise<SandboxTaskResult> {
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
      const lock = await this.runTask({ ...binding, task: { task: 'lock_dependencies' } }, signal);
      if (!lock.ok) return lock;
    }
    return this.runTask({ ...binding, task: { task: 'install_dependencies' } }, signal);
  }

  public executeTask(
    input: Parameters<ExecutionSandboxPort['executeTask']>[0],
  ): Promise<SandboxTaskResult> {
    return this.runTask(input);
  }

  private async runTask(
    input: Parameters<ExecutionSandboxPort['executeTask']>[0],
    signal?: AbortSignal,
  ): Promise<SandboxTaskResult> {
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
    if (!installing) state.ran = true;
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
        ...(signal === undefined ? {} : { signal }),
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
    const currentOf = (path: string) => state.machine.readFile(posix.join(ROOT, path));
    const edits = input.edits.map((edit) => ({ ...edit, path: safePath(edit.path) }));
    if (new Set(edits.map(({ path }) => path)).size !== edits.length)
      throw new Error('Remote edit set repeats a path.');
    // Refused before anything is changed or marked, so a stale edit leaves no trace.
    for (const { path, expectedSha256 } of edits) {
      const current = await currentOf(path);
      if ((current === null ? null : sha(current)) !== expectedSha256)
        throw new Error('Remote edit base hash is stale.');
    }
    // A development server shows an edit at once, so its record follows the files.
    const live = state.running?.port === STATIC_PREVIEW_PORT ? state.running : undefined;
    if (live !== undefined) await this.record(state, { ...live, fingerprint: CHANGING });
    try {
      for (const { path, content } of edits) {
        // What is installed no longer matches, so the next check must install again.
        if (path === 'package.json' || path === 'pnpm-lock.yaml') state.installed = false;
        if (content === null) await state.machine.remove(posix.join(ROOT, path));
        else await state.machine.writeFiles([{ path: posix.join(ROOT, path), content }]);
        if (content === null) state.files.delete(path);
        else state.files.set(path, content);
      }
    } catch (caught) {
      // Some may be written and some not, so what is there now is read instead of guessed.
      for (const { path } of edits) {
        const current = await currentOf(path);
        if (current === null) state.files.delete(path);
        else state.files.set(path, current);
      }
      throw caught;
    } finally {
      if (live !== undefined) await this.recordEdited(state, live);
    }
  }

  /** The app may have been stopped by another server instance meanwhile. */
  private async recordEdited(state: RemoteState, live: AppRecord): Promise<void> {
    const record = { ...live, fingerprint: this.fingerprintOf(state) };
    await this.record(state, record);
    if ((await this.stateOf(state.machine, record)) !== 3) return;
    const { [APP_TAG]: _app, ...tags } = await state.machine.tags();
    await state.machine.setTags(tags);
    state.running = undefined;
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

  public async preview(input: Parameters<ExecutionSandboxPort['preview']>[0]): Promise<{
    readonly status: string;
    readonly url?: string;
    readonly profile?: string;
    readonly ready?: boolean;
  }> {
    const state = this.state(input.sandbox);
    assertBinding(input.sandbox, input.canonicalRevision, input.workspaceFingerprint);
    if (input.action === 'stop') {
      await this.end(state).catch((caught: unknown) => {
        if (!(caught instanceof RemoteSandboxGoneError)) throw caught;
      });
      return { status: 'stopped' };
    }
    const abort = new AbortController();
    const starting = this.start(state, input, abort.signal);
    state.start = {
      abort,
      ended: starting.then(
        () => undefined,
        () => undefined,
      ),
    };
    try {
      return { status: 'running', url: await starting };
    } finally {
      state.start = undefined;
    }
  }

  private async start(
    state: RemoteState,
    input: Parameters<ExecutionSandboxPort['preview']>[0],
    signal: AbortSignal,
  ): Promise<string> {
    const { machine } = state;
    const askedAt = input.askedAt ?? Date.now();
    // What an earlier start or stop cost has been told by now, or is no news any more.
    this.discarded.delete(state.handle.projectId);
    const before = (await machine.tags())[STOP_TAG];
    // Another server instance may have been asked to stop the app. Its mark is kept by the
    // service, so the app cannot remove it, and it is looked at before and after the launch.
    const stillWanted = async (): Promise<void> => {
      if (signal.aborted) throw new StartStopped();
      const stop = (await machine.tags())[STOP_TAG];
      if (stop !== undefined && (stop !== before || Number(stop) >= askedAt))
        throw new StartStopped();
      // Kept outside every sandbox, so it also holds a stop from before this one existed.
      if ((await input.stillWanted?.()) === false) throw new StartStopped();
    };
    try {
      if (state.ran) await this.end(state);
      const plan = previewPlanFor([...state.files].map(([path, content]) => ({ path, content })));
      await stillWanted();
      if (!state.installed) {
        const install = await this.installPackages(input, signal);
        if (!install.ok)
          throw new Error(`Preview dependencies failed to install: ${install.output}`);
        await stillWanted();
      }
      state.ran = true;
      if (plan.buildScript !== null) {
        const build = await machine.run({
          cmd: 'pnpm',
          args: ['run', plan.buildScript],
          cwd: ROOT,
          timeoutMs: COMMAND_TIMEOUT,
          signal,
        });
        if (build.exitCode !== 0)
          throw new Error(`Preview build failed: ${sanitizeOutput(await build.output())}`);
        await stillWanted();
      }
      const port = plan.kind === 'fullstack' ? FULLSTACK_PREVIEW_PORT : STATIC_PREVIEW_PORT;
      const address = new URL(await this.publish(state, port, stillWanted));
      const record: AppRecord = {
        runId: randomUUID(),
        startedAt: Date.now(),
        port,
        fingerprint: this.fingerprintOf(state),
      };
      const started = await machine.run({
        ...(plan.kind === 'fullstack'
          ? { cmd: 'node', args: ['server/index.ts'] }
          : {
              cmd: 'pnpm',
              args: ['run', plan.script ?? 'dev', '--host', '0.0.0.0', '--port', String(port)],
            }),
        cwd: ROOT,
        timeoutMs: PREVIEW_LIFETIME,
        detached: true,
        env: {
          [APP_RUN_ENV]: record.runId,
          ...(plan.kind === 'fullstack'
            ? {
                PORT: String(port),
                HOST: '0.0.0.0',
                DATA_DIR: PREVIEW_DATA,
                // An app with sign-in is shown in a frame of another site here, on an address
                // of its own. An app without sign-in ignores these two.
                APP_ORIGIN: address.origin,
                SESSION_COOKIE: 'embedded',
              }
            : { __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: address.hostname }),
        },
      });
      state.preview = started;
      // Readiness is measured inside the sandbox, on its own loopback, so it needs no
      // public route and cannot be satisfied by the host.
      const deadline = Date.now() + PREVIEW_READY_TIMEOUT;
      while ((await this.stateOf(machine, record)) !== 0) {
        if (signal.aborted) throw new StartStopped();
        if (Date.now() >= deadline)
          throw new Error(
            `Preview did not answer ${plan.healthPath} before the readiness timeout. ${sanitizeOutput(await started.output())}`,
          );
        await new Promise((resolveWait) => setTimeout(resolveWait, 1_000));
      }
      await stillWanted();
      state.running = record;
      await this.record(state, record);
      // Writing the record may have covered a mark made just now. The app is then gone.
      if (
        signal.aborted ||
        (await this.stateOf(machine, record)) === 3 ||
        !(await machine.routes()).has(port)
      )
        throw new StartStopped();
      return address.origin;
    } catch (caught) {
      const reason = signal.aborted ? new StartStopped() : caught;
      let ended: unknown = caught;
      if (caught instanceof RemoteSandboxGoneError) this.forget(state);
      else
        await this.end(state, { everything: true }).catch((failed: unknown) => {
          ended = failed;
          if (failed instanceof RemoteSandboxGoneError) return;
          throw new Error(
            `The app did not start, and the remote sandbox could not be cleaned up. ${failed instanceof Error ? failed.message : ''}`,
            { cause: reason },
          );
        });
      // Whoever asked for this start learns that its cleanup cost more than the app.
      if (ended !== reason && ended instanceof Error && ended.message === ENDED_WITH_CHANGES)
        throw new Error(
          `${reason instanceof Error ? reason.message : 'The app did not start.'} ${ENDED_WITH_CHANGES}`,
          { cause: reason },
        );
      throw reason;
    }
  }

  private fingerprintOf(state: RemoteState): string {
    return workspaceFingerprintFor([...state.files].map(([path, content]) => ({ path, content })));
  }

  private async record(state: RemoteState, record: AppRecord): Promise<void> {
    state.running = record;
    await state.machine.setTags({
      ...(await state.machine.tags()),
      [APP_TAG]: recordTag(record),
    });
  }

  private async isAlive(machine: RemoteSandboxMachine): Promise<boolean> {
    return (machine.expiresAt ?? Infinity) > Date.now() && (await machine.alive());
  }

  /** 0: this run answers. 3: no app runs there. 4: something runs, but not this, or silently. */
  private async stateOf(
    machine: RemoteSandboxMachine,
    record: AppRecord | null,
    checking = false,
  ): Promise<number> {
    const { exitCode } = await machine.run({
      cmd: 'node',
      args: [
        '-e',
        appStateScript(
          ROOT,
          portsDuring(checking),
          record === null
            ? null
            : { id: record.runId, port: record.port, plan: readinessOn(record.port) },
        ),
      ],
      cwd: machine.cwd,
      timeoutMs: 15_000,
    });
    return exitCode;
  }

  /** Gives a port its public address, and answers with it. */
  private async publish(
    state: RemoteState,
    port: number,
    stillWanted: () => Promise<void> = async () => undefined,
  ): Promise<string> {
    const { machine } = state;
    let routes = await machine.routes();
    if (!routes.has(port))
      try {
        await machine.setPorts([...routes.keys(), port]);
        routes = await machine.routes();
      } catch (caught) {
        if (caught instanceof RemoteSandboxGoneError) throw caught;
        // A stop on another server instance takes them away too, and that is no failure.
        await stillWanted();
        // A new sandbox has its addresses from the beginning.
        await this.endSandbox(machine);
        throw new RemoteSandboxGoneError(ENDED_WITH_CHANGES);
      }
    const address = routes.get(port);
    if (address === undefined) throw new Error('The remote sandbox has no public address.');
    return address;
  }

  /** For what cannot be ended by itself. Fails when even this did not work. */
  private async endSandbox(machine: RemoteSandboxMachine): Promise<'sandbox'> {
    await machine.stop();
    if (await machine.alive())
      throw new Error('The app in the remote sandbox did not stop. Try again.');
    const state = this.byHandle.get(machine.id);
    if (state !== undefined) {
      if (this.fingerprintOf(state) !== state.handle.workspaceFingerprint)
        this.discarded.add(state.handle.projectId);
      this.forget(state);
    }
    return 'sandbox';
  }

  /**
   * Ends the app in this sandbox. Its public addresses go first, which no process in there can
   * prevent: one that hides and takes the port over later serves nobody. An app that cannot be
   * ended, or that hides while its port stays open, ends with its whole sandbox.
   */
  private async endAppIn(
    machine: RemoteSandboxMachine,
    options: { readonly everything?: boolean; readonly checking?: boolean } = {},
  ): Promise<'none' | 'app' | 'sandbox'> {
    const checking = options.checking === true;
    const open = [...(await machine.routes()).keys()];
    const kept = open.filter((port) => checking && port === ACCEPTANCE_PORT);
    if (kept.length < open.length)
      try {
        await machine.setPorts(kept);
      } catch (caught) {
        if (caught instanceof RemoteSandboxGoneError) throw caught;
        return this.endSandbox(machine);
      }
    const { exitCode } = await machine.run({
      cmd: 'node',
      args: ['-e', stopAppScript(ROOT, portsDuring(checking), options)],
      cwd: machine.cwd,
      timeoutMs: 20_000,
    });
    if (exitCode === 0) return 'app';
    return exitCode === 3 ? 'none' : this.endSandbox(machine);
  }

  private async end(
    state: RemoteState,
    options: { readonly everything?: boolean } = {},
  ): Promise<void> {
    const ended = await this.endAppIn(state.machine, {
      ...options,
      checking: state.checkingUntil > Date.now(),
    });
    if (ended === 'sandbox') throw new RemoteSandboxGoneError(ENDED_WITH_CHANGES);
    if (state.preview !== null)
      state.diagnostics.push(sanitizeOutput(await state.preview.output().catch(() => '')));
    state.preview = null;
    state.running = undefined;
  }

  /** The project's sandboxes, from any server instance. One that has ended is forgotten. */
  private async machinesOf(projectId: string): Promise<{
    readonly machines: readonly RemoteSandboxMachine[];
    readonly own: readonly RemoteState[];
  }> {
    const own = new Map<string, RemoteState>();
    for (const state of [...this.prototypes.values()]) {
      if (state.handle.projectId !== projectId) continue;
      if (await this.isAlive(state.machine)) own.set(state.machine.id, state);
      else this.forget(state);
    }
    const elsewhere = (await this.factory.running(prototypeNamePrefix(projectId))).filter(
      ({ id }) => !own.has(id),
    );
    return {
      own: [...own.values()],
      machines: [...[...own.values()].map(({ machine }) => machine), ...elsewhere],
    };
  }

  /** One sandbox that fails does not keep the others from being asked. Ended ones count as done. */
  private async each(
    machines: readonly RemoteSandboxMachine[],
    work: (machine: RemoteSandboxMachine) => Promise<void>,
  ): Promise<void> {
    const failed: unknown[] = [];
    for (const machine of machines)
      try {
        await work(machine);
      } catch (caught) {
        const state = this.byHandle.get(machine.id);
        if (!(caught instanceof RemoteSandboxGoneError)) failed.push(caught);
        else if (state !== undefined) this.forget(state);
      }
    if (failed.length > 0) throw failed[0];
  }

  /** Read from the service's own record and checked in the sandbox, so any instance can answer. */
  public async runningApps(projectId: string): Promise<readonly RunningApp[]> {
    const apps: RunningApp[] = [];
    let unclear = 0;
    let crashed = false;
    const { machines } = await this.machinesOf(projectId);
    await this.each(machines, async (machine) => {
      if (machine.pending === true) return;
      const tags = await machine.tags();
      const record = recordFrom(tags[APP_TAG]);
      const checking = isChecking(tags);
      const routes = await machine.routes();
      // Without a public address nothing is served, whatever may still run in there.
      if (!portsDuring(checking).app.some((port) => routes.has(port))) return;
      const code = await this.stateOf(machine, record, checking);
      if (code === 3)
        crashed ||= record !== null && record.startedAt + PREVIEW_LIFETIME > Date.now();
      const url = record === null ? undefined : routes.get(record.port);
      if ((code !== 0 && code !== 3) || (code === 0 && url === undefined)) unclear += 1;
      if (code !== 0 || record === null || url === undefined) return;
      apps.push({
        runId: record.runId,
        sandboxId: machine.id,
        sessionId: this.byHandle.get(machine.id)?.handle.sessionId ?? tags[SESSION_TAG] ?? '',
        url,
        // Two looks during one edit must not agree on what they saw.
        sourceFingerprint:
          record.fingerprint === CHANGING ? `${CHANGING}:${randomUUID()}` : record.fingerprint,
        startedAt: new Date(record.startedAt).toISOString(),
      });
    });
    if (crashed) this.crashed.add(projectId);
    else this.crashed.delete(projectId);
    if (apps.length === 0 && unclear > 0)
      throw new Error('An app runs in the remote sandbox, but it does not answer yet.');
    return apps.sort((left, right) => (left.startedAt < right.startedAt ? -1 : 1));
  }

  public async appCrashed(projectId: string): Promise<boolean> {
    return this.crashed.has(projectId);
  }

  public async discardedChanges(projectId: string): Promise<boolean> {
    return this.discarded.delete(projectId);
  }

  /**
   * A hosted request can reach an instance that did not start the app, so sandboxes other
   * instances opened are asked too. Their prepared changes stay.
   */
  public async stopApps(projectId: string): Promise<number> {
    let stopped = 0;
    const marker = String(Date.now());
    const { machines, own } = await this.machinesOf(projectId);
    for (const { start } of own) start?.abort.abort();
    for (const { start } of own) await start?.ended;
    await this.each(machines, async (machine) => {
      const known = await machine.tags();
      await machine.setTags({ ...known, [STOP_TAG]: marker });
      // Nothing can run in it yet, and the mark is seen before anything is launched.
      if (machine.pending === true) return;
      const state = this.byHandle.get(machine.id);
      const ended = await this.endAppIn(machine, { checking: isChecking(known) });
      if (ended !== 'none') stopped += 1;
      if (ended === 'sandbox') {
        // What another instance prepared in its sandbox is not known here, so it may be lost.
        if (state === undefined) this.discarded.add(projectId);
        return;
      }
      if (state !== undefined) {
        state.preview = null;
        state.running = undefined;
      }
      // Only now is the record untrue. Writing it all again also restores a mark that another
      // instance covered by writing at the same moment.
      const { [APP_TAG]: _app, ...tags } = await machine.tags();
      await machine.setTags({ ...tags, [STOP_TAG]: marker });
    });
    this.crashed.delete(projectId);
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
    const check = async (until: number): Promise<void> => {
      state.checkingUntil = until;
      await state.machine.setTags({
        ...(await state.machine.tags()),
        [PURPOSE_TAG]: until === 0 ? 'prototype' : `${CHECKING}${until}`,
      });
    };
    const since = Date.now();
    const before = (await state.machine.tags())[STOP_TAG];
    /**
     * Changing one address writes the whole list, which can bring back what a stop on another
     * server instance took away in between. Its mark tells, and then only `kept` may stay.
     */
    const respectStop = async (kept: readonly number[]): Promise<void> => {
      const mark = (await state.machine.tags())[STOP_TAG];
      if (mark === undefined || (mark === before && Number(mark) < since)) return;
      try {
        await state.machine.setPorts(kept);
      } catch (caught) {
        if (!(caught instanceof RemoteSandboxGoneError)) await this.endSandbox(state.machine);
        throw new RemoteSandboxGoneError(ENDED_WITH_CHANGES);
      }
    };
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
      // The sandbox may have been ended since, and then nothing may start again for this check.
      this.state(input.sandbox);
      await check(Date.now() + CHECK_LIMIT);
      const address = await this.publish(state, ACCEPTANCE_PORT);
      await respectStop([ACCEPTANCE_PORT]);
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
        if (await this.answersInside(state, plan, ACCEPTANCE_PORT)) return address;
        await new Promise((resolveWait) => setTimeout(resolveWait, 1_000));
      }
      throw new Error(`The app did not answer. ${sanitizeOutput(await running.output())}`);
    };
    const close = async (): Promise<void> => {
      if (this.byHandle.get(state.machine.id) !== state) return;
      try {
        await stop();
      } catch (caught) {
        // Something holds the port that was not started here, or cannot be ended.
        if (!(caught instanceof RemoteSandboxGoneError)) await this.endSandbox(state.machine);
        throw new RemoteSandboxGoneError(ENDED_WITH_CHANGES);
      } finally {
        // When the service does not take this, the time in the tag ends the exception.
        await check(0).catch(() => undefined);
      }
      const others = [...(await state.machine.routes()).keys()].filter(
        (port) => port !== ACCEPTANCE_PORT,
      );
      // Not worth a person's running app when it fails: Stop takes every address away.
      await state.machine.setPorts(others).catch(() => undefined);
      await respectStop([]);
      await state.machine.remove(ACCEPTANCE_DATA);
    };
    state.ran = true;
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
    await this.end(state);
    await state.machine.remove(PREVIEW_DATA);
  }

  public async readDiagnostics(input: {
    readonly sandbox: SandboxHandle;
    readonly limit: number;
  }): Promise<SandboxDiagnostics> {
    const state = this.state(input.sandbox);
    if (state.preview !== null)
      state.diagnostics.push(sanitizeOutput(await state.preview.output()));
    const { running } = state;
    const code =
      running === undefined
        ? 3
        : await this.stateOf(state.machine, running, state.checkingUntil > Date.now());
    // Its record is taken away by whoever stops an app, so one that is left has crashed.
    const crashed =
      running !== undefined &&
      code === 3 &&
      recordFrom((await state.machine.tags())[APP_TAG])?.runId === running.runId;
    return {
      status: code === 3 ? 'idle' : 'running',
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
      checkingUntil: 0,
      ran: false,
      diagnostics: [],
    };
    this.byHandle.set(handle.id, state);
    const checks: SandboxTaskResult[] = [];
    let manifestSha256 = '';
    let destroyed = false;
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
    } finally {
      destroyed = await machine.stop().then(
        () => true,
        () => false,
      );
      this.byHandle.delete(handle.id);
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

  /** Every sandbox of the project, also those other server instances opened. */
  public async stopPrototypeSession(projectId: string): Promise<void> {
    const { machines } = await this.machinesOf(projectId);
    await this.each(machines, async (machine) => {
      const state = this.byHandle.get(machine.id);
      if (state === undefined) await machine.stop();
      else await this.destroy(state.handle);
    });
  }

  public async destroy(handle: SandboxHandle): Promise<void> {
    const state = this.byHandle.get(handle.id);
    if (state === undefined) return;
    state.start?.abort.abort();
    await state.machine.stop();
    this.forget(state);
  }

  private forget(state: RemoteState): void {
    this.byHandle.delete(state.handle.id);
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
