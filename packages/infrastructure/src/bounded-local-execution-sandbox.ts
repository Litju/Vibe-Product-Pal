import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, type Dirent } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { createServer } from 'node:net';
import { WORKSPACE_LIMITS } from '@vibeproductpal/domain';
import {
  fullstackServeEnvironment,
  previewPlanFor,
  waitForHttpReady,
  type PreviewPlan,
} from './preview-profile';
import {
  sha256FileContent,
  type CanonicalSourceFile,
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
  normalizeSandboxPath,
  workspaceFingerprintFor,
} from '@vibeproductpal/application';

const MAX_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;
const INSTALL_TIMEOUT_MS = 300_000;

interface ProcessResult {
  readonly exitCode: number;
  readonly output: string;
  readonly timedOut: boolean;
}

interface LocalPreview {
  readonly child: ChildProcess;
  readonly port: number;
  readonly plan: PreviewPlan;
  logs: string;
  /** Null while the server runs; the exit code once it has stopped on its own. */
  exitCode: number | null;
  readonly runId: string;
  readonly startedAt: string;
  readonly sourceFingerprint: string;
}

/**
 * Kills a process and everything it started. On Windows `child.kill()` only ends
 * the direct child and leaves grandchildren (the dev server, pnpm's node) running,
 * so the exact pid is handed to taskkill /T. On POSIX the child was spawned as a
 * process-group leader and the whole group is signalled.
 */
export const killProcessTree = (child: ChildProcess): void => {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    const killer = spawn(taskkill, ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    killer.once('error', () => child.kill());
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
};

interface LocalState {
  readonly handle: SandboxHandle;
  readonly sessionRoot: string;
  readonly stagingRoot: string;
  readonly runtimeRoot: string;
  readonly base: Map<string, string>;
  readonly files: Map<string, string>;
  preview: LocalPreview | null;
  /** Raised by every stop, so a start that was asked for before one does not go on after it. */
  stops: number;
  /** What the start under way runs now. */
  step: ChildProcess | null;
}

const STOPPED = 'The app was stopped while it was starting.';

const redact = (value: string): string =>
  value
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}\b/gu, '[redacted]')
    .replace(/((?:api[_-]?key|token|secret|password|credential)\s*[:=]\s*)\S+/giu, '$1[redacted]')
    .slice(-MAX_OUTPUT_BYTES);

const packageScripts = (
  files: readonly CanonicalSourceFile[],
): Readonly<Record<string, string>> => {
  const source = files.find(({ path }) => path === 'package.json');
  if (source === undefined) throw new Error('Canonical Prototype source has no package.json.');
  const parsed = JSON.parse(source.content) as { readonly scripts?: unknown };
  if (
    parsed.scripts === null ||
    typeof parsed.scripts !== 'object' ||
    Array.isArray(parsed.scripts)
  )
    return {};
  return Object.fromEntries(
    Object.entries(parsed.scripts).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
};

/**
 * The only environment a sandboxed process is given.
 *
 * `installing` distinguishes the one kind of run that is allowed to reach the
 * registry -- and the one kind that must not be told the prototype is in
 * production. The checks this product offers on a prototype, typecheck and
 * test, are dev tooling, and pnpm skips devDependencies outright when NODE_ENV
 * says production: the install would succeed and leave the very binaries those
 * checks run out of the sandbox. Every other run sees the prototype as it
 * actually ships.
 */
export const sandboxEnvironment = (root: string, installing: boolean): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH ?? '',
  SystemRoot: process.env.SystemRoot ?? '',
  ComSpec: process.env.ComSpec ?? '',
  PATHEXT: process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD',
  WINDIR: process.env.WINDIR ?? process.env.SystemRoot ?? '',
  TEMP: root,
  TMP: root,
  TMPDIR: root,
  npm_config_store_dir: join(root, 'store'),
  HOME: root,
  USERPROFILE: root,
  CI: '1',
  NO_COLOR: '1',
  ELECTRON_RUN_AS_NODE: '1',
  npm_config_registry: installing ? 'https://registry.npmjs.org/' : '',
  npm_config_audit: 'false',
  npm_config_fund: 'false',
  NODE_ENV: installing ? 'development' : 'production',
});

const pnpmInvocation = (
  args: readonly string[],
): { readonly command: string; readonly args: readonly string[] } => {
  if (process.platform !== 'win32') return { command: 'pnpm', args };
  const appData = process.env.APPDATA;
  const cli =
    appData === undefined ? '' : join(appData, 'npm', 'node_modules', 'pnpm', 'bin', 'pnpm.cjs');
  if (!existsSync(cli)) throw new Error('The bounded local package manager is unavailable.');
  if (args.some((arg) => !/^[A-Za-z0-9@._:/=-]+$/u.test(arg)))
    throw new Error('The bounded package-manager argument is invalid.');
  return { command: process.execPath, args: [cli, ...args] };
};

const reservePort = (): Promise<number> =>
  new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        server.close();
        reject(new Error('Could not reserve a loopback preview port.'));
        return;
      }
      server.close((error) => (error === undefined ? resolvePort(address.port) : reject(error)));
    });
  });

const globRegExp = (pattern: string): RegExp => {
  const normalized = pattern.replace(/^\.\//u, '');
  const escaped = normalized.replace(/[.+^${}()|[\]\\]/gu, '\\$&').replaceAll('*', '.*');
  return new RegExp(`^${escaped}$`, 'u');
};

const safeInside = (root: string, path: string): string => {
  const normalized = normalizeSandboxPath(path);
  const candidate = resolve(root, ...normalized.split('/'));
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  if (!candidate.startsWith(prefix)) throw new Error('Sandbox path escaped its staging root.');
  return candidate;
};

const runProcess = (
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  started: (child: ChildProcess) => void = () => undefined,
): Promise<ProcessResult> =>
  new Promise((resolveProcess, reject) => {
    const child = spawn(command, [...args], {
      cwd,
      windowsHide: true,
      env,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    started(child);
    let output = '';
    let timedOut = false;
    const append = (chunk: Buffer): void => {
      output = (output + chunk.toString('utf8')).slice(-MAX_OUTPUT_BYTES * 2);
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.once('error', reject);
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, timeoutMs);
    child.once('close', (code) => {
      clearTimeout(timer);
      resolveProcess({ exitCode: code ?? 1, output: redact(output), timedOut });
    });
  });

const filesUnder = async (root: string, current = ''): Promise<readonly string[]> => {
  const entries: readonly Dirent[] = await readdir(current === '' ? root : join(root, current), {
    withFileTypes: true,
  });
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
    // The preview's DATA_DIR lives outside the tree; a top-level data/ is excluded by policy.
    if (current === '' && entry.name === 'data') continue;
    const relative = current === '' ? entry.name : `${current}/${entry.name}`;
    if (entry.isSymbolicLink())
      throw new Error('Sandbox working tree contains a symbolic link, which cannot be promoted.');
    if (entry.isDirectory()) files.push(...(await filesUnder(root, relative)));
    else if (entry.isFile() && entry.name !== '.vpp-sandbox-marker.json') files.push(relative);
  }
  return files;
};

export class BoundedLocalExecutionSandboxPort implements ExecutionSandboxPort {
  private readonly prototypes = new Map<string, LocalState>();
  private readonly byHandle = new Map<string, LocalState>();
  private readonly queues = new Map<string, Promise<void>>();

  public async probe(): Promise<{
    readonly ok: boolean;
    readonly backend: string;
    readonly detail: string;
  }> {
    const root = await mkdtemp(join(tmpdir(), 'vpp-local-probe-'));
    try {
      const result = await runProcess(
        'node',
        ['--version'],
        root,
        sandboxEnvironment(root, false),
        10_000,
      );
      return result.exitCode === 0
        ? { ok: true, backend: 'bounded-local-development', detail: 'not-production-isolation' }
        : { ok: false, backend: 'bounded-local-development', detail: 'node-runtime-unavailable' };
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  public async ensurePrototypeSession(input: PrototypeSandboxIdentity): Promise<SandboxHandle> {
    const existing = this.prototypes.get(input.projectId);
    if (existing !== undefined) {
      if (existing.handle.sessionId !== input.sessionId)
        throw new Error('Prototype sandbox session identity mismatch.');
      return existing.handle;
    }
    const state = await this.create(input, 'prototype');
    this.prototypes.set(input.projectId, state);
    return state.handle;
  }

  public async syncCanonicalWorkspace(input: {
    readonly sandbox: SandboxHandle;
    readonly projectId: string;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly files: readonly CanonicalSourceFile[];
  }): Promise<void> {
    await this.serialized(input.sandbox.id, async () => {
      const state = this.state(input.sandbox);
      if (state.handle.projectId !== input.projectId)
        throw new Error('Sandbox project identity mismatch.');
      const unique = new Map(
        input.files.map((file) => [normalizeSandboxPath(file.path), file.content]),
      );
      if (unique.size !== input.files.length)
        throw new Error('Sandbox source contains duplicate paths.');
      // An app whose folder is replaced under it would run on, from source nobody has any more.
      if (state.preview !== null) killProcessTree(state.preview.child);
      state.preview = null;
      await rm(state.sessionRoot, { recursive: true, force: true });
      await mkdir(state.runtimeRoot, { recursive: true });
      await mkdir(state.stagingRoot, { recursive: true });
      state.base.clear();
      state.files.clear();
      for (const [path, content] of unique) {
        const target = safeInside(state.stagingRoot, path);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, content, 'utf8');
        state.base.set(path, content);
        state.files.set(path, content);
      }
      await writeFile(
        join(state.stagingRoot, '.vpp-sandbox-marker.json'),
        JSON.stringify({
          projectId: input.projectId,
          canonicalRevision: input.canonicalRevision,
          workspaceFingerprint: input.workspaceFingerprint,
          backend: 'bounded-local-development',
        }),
        'utf8',
      );
      input.sandbox.canonicalRevision = input.canonicalRevision;
      input.sandbox.workspaceFingerprint = input.workspaceFingerprint;
    });
  }

  public async executeTask(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly task: SandboxTask;
  }): Promise<SandboxTaskResult> {
    return this.serialized(input.sandbox.id, async () => {
      const state = this.state(input.sandbox);
      this.assertSynchronized(input.sandbox, input.canonicalRevision, input.workspaceFingerprint);
      const scripts = packageScripts(this.currentFiles(state));
      const script =
        input.task.task === 'package_script'
          ? input.task.name
          : input.task.task === 'typecheck'
            ? scripts.typecheck === undefined
              ? null
              : 'typecheck'
            : input.task.task;
      if (input.task.task === 'package_script' && !/^[A-Za-z0-9:_-]{1,128}$/u.test(input.task.name))
        throw new Error('The canonical package script name is invalid.');
      const installing =
        input.task.task === 'install_dependencies' || input.task.task === 'lock_dependencies';
      if (!installing && (script === null || scripts[script] === undefined))
        return {
          ok: false,
          task: input.task.task,
          canonicalRevision: input.canonicalRevision,
          workspaceFingerprint: input.workspaceFingerprint,
          exitCode: 2,
          output: `Canonical package script '${script ?? 'typecheck'}' is unavailable.`,
          timedOut: false,
        };
      // Keep generated lockfiles with the session's other package-manager output.
      // A project-supplied lockfile still governs installs in its own workspace.
      const projectLockfile =
        state.files.has('pnpm-lock.yaml') || existsSync(join(state.stagingRoot, 'pnpm-lock.yaml'));
      const lockDirectory = relative(state.stagingRoot, state.runtimeRoot).split(sep).join('/');
      const invocation = pnpmInvocation(
        installing
          ? [
              'install',
              input.task.task === 'lock_dependencies' ? '--lockfile-only' : '--frozen-lockfile',
              '--ignore-scripts',
              '--ignore-pnpmfile',
              ...(projectLockfile ? [] : [`--lockfile-dir=${lockDirectory}`]),
            ]
          : ['run', script!],
      );
      const result = await runProcess(
        invocation.command,
        invocation.args,
        state.stagingRoot,
        sandboxEnvironment(state.runtimeRoot, installing),
        installing ? INSTALL_TIMEOUT_MS : DEFAULT_TIMEOUT_MS,
      );
      return {
        ok: result.exitCode === 0 && !result.timedOut,
        task: input.task.task,
        canonicalRevision: input.canonicalRevision,
        workspaceFingerprint: input.workspaceFingerprint,
        ...result,
      };
    });
  }

  public async preview(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly action: 'start' | 'restart' | 'stop';
  }): Promise<{ readonly status: string; readonly url?: string }> {
    const { stops } = this.state(input.sandbox);
    return this.serialized(input.sandbox.id, async () => {
      const state = this.state(input.sandbox);
      const stopped = () => state.stops !== stops;
      if (input.action !== 'stop' && stopped()) throw new Error(STOPPED);
      this.assertSynchronized(input.sandbox, input.canonicalRevision, input.workspaceFingerprint);
      if (state.preview !== null) {
        killProcessTree(state.preview.child);
        state.preview = null;
      }
      if (input.action === 'stop') return { status: 'stopped' };
      const plan = previewPlanFor(this.currentFiles(state));
      if (plan.buildScript !== null) {
        const built = await this.runPackageScript(state, plan.buildScript);
        if (stopped()) throw new Error(STOPPED);
        if (built.exitCode !== 0 || built.timedOut)
          throw new Error(`Preview build failed: ${built.output}`);
      }
      const port = await reservePort();
      const dataDirectory = join(state.sessionRoot, 'preview-data');
      await mkdir(dataDirectory, { recursive: true });
      const invocation =
        plan.kind === 'fullstack'
          ? { command: process.execPath, args: ['server/index.ts'] }
          : pnpmInvocation([
              'run',
              plan.script ?? 'dev',
              '--',
              '--host',
              '127.0.0.1',
              '--port',
              String(port),
            ]);
      const environment = {
        ...sandboxEnvironment(state.runtimeRoot, false),
        ...(plan.kind === 'fullstack'
          ? fullstackServeEnvironment({ port, host: '127.0.0.1', dataDirectory })
          : {}),
      };
      if (stopped()) throw new Error(STOPPED);
      const child = spawn(invocation.command, [...invocation.args], {
        cwd: state.stagingRoot,
        windowsHide: true,
        detached: process.platform !== 'win32',
        env: environment,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const preview: LocalPreview = {
        child,
        port,
        plan,
        logs: '',
        exitCode: null,
        runId: randomUUID(),
        startedAt: new Date().toISOString(),
        sourceFingerprint: workspaceFingerprintFor(this.currentFiles(state)),
      };
      const append = (chunk: Buffer): void => {
        preview.logs = redact((preview.logs + chunk.toString('utf8')).slice(-MAX_OUTPUT_BYTES));
      };
      child.stdout.on('data', append);
      child.stderr.on('data', append);
      child.once('exit', (code) => {
        // Keep the record so diagnostics can report the crash until stop or restart.
        preview.exitCode = code ?? 1;
      });
      state.preview = preview;
      const ready = await waitForHttpReady(`http://127.0.0.1:${port}${plan.healthPath}`, {
        requireStatus200: plan.requireStatus200,
        timeoutMs: 60_000,
        stillAlive: () => preview.exitCode === null && !stopped(),
      });
      if (!ready) {
        killProcessTree(child);
        if (state.preview === preview) state.preview = null;
        if (stopped()) throw new Error(STOPPED);
        throw new Error(`Preview did not answer ${plan.healthPath}. ${preview.logs}`);
      }
      return {
        status: 'running',
        url: `http://127.0.0.1:${port}`,
        profile: plan.profile,
        ready: true,
      };
    });
  }

  public async runningApps(projectId: string): Promise<readonly RunningApp[]> {
    return [...this.prototypes.values()].flatMap(({ handle, preview, files }) =>
      handle.projectId !== projectId || preview === null || preview.exitCode !== null
        ? []
        : [
            {
              runId: preview.runId,
              sandboxId: handle.id,
              sessionId: handle.sessionId,
              url: `http://127.0.0.1:${preview.port}`,
              // A development server shows the files as they are now.
              sourceFingerprint:
                preview.plan.kind === 'script'
                  ? workspaceFingerprintFor(
                      [...files].map(([path, content]) => ({ path, content })),
                    )
                  : preview.sourceFingerprint,
              startedAt: preview.startedAt,
            },
          ],
    );
  }

  public async appCrashed(projectId: string): Promise<boolean> {
    return [...this.prototypes.values()].some(
      ({ handle, preview }) =>
        handle.projectId === projectId && preview !== null && preview.exitCode !== null,
    );
  }

  /** Ends a start under way too. It does not wait for a check. */
  public async stopApps(projectId: string): Promise<number> {
    let stopped = 0;
    for (const state of this.prototypes.values()) {
      if (state.handle.projectId !== projectId) continue;
      state.stops += 1;
      if (state.step !== null) killProcessTree(state.step);
      if (state.preview === null) continue;
      if (state.preview.exitCode === null) stopped += 1;
      killProcessTree(state.preview.child);
      state.preview = null;
    }
    return stopped;
  }

  public async close(): Promise<void> {
    for (const { handle } of [...this.byHandle.values()]) await this.destroy(handle);
  }

  public async readDiagnostics(input: {
    readonly sandbox: SandboxHandle;
    readonly limit: number;
  }): Promise<SandboxDiagnostics> {
    const state = this.state(input.sandbox);
    const limit = Math.max(1, Math.min(200, Math.floor(input.limit)));
    const preview = state.preview;
    const crashed = preview !== null && preview.exitCode !== null;
    return {
      status: preview !== null && !crashed ? 'running' : 'idle',
      canonicalRevision: state.handle.canonicalRevision,
      workspaceFingerprint: state.handle.workspaceFingerprint,
      lines: (preview?.logs ?? '').split(/\r?\n/u).filter(Boolean).slice(-limit),
      ...(crashed ? { previewState: 'crashed' as const, exitCode: preview.exitCode ?? 1 } : {}),
    };
  }

  /** Explicit reset: stops the preview and empties its data directory. Source is untouched. */
  public async resetPreviewData(sandbox: SandboxHandle): Promise<void> {
    await this.serialized(sandbox.id, async () => {
      const state = this.state(sandbox);
      if (state.preview !== null) {
        killProcessTree(state.preview.child);
        state.preview = null;
      }
      await rm(join(state.sessionRoot, 'preview-data'), { recursive: true, force: true });
    });
  }

  private async runPackageScript(state: LocalState, script: string): Promise<ProcessResult> {
    const invocation = pnpmInvocation(['run', script]);
    return runProcess(
      invocation.command,
      invocation.args,
      state.stagingRoot,
      sandboxEnvironment(state.runtimeRoot, false),
      DEFAULT_TIMEOUT_MS,
      (child) => {
        state.step = child;
      },
    ).finally(() => {
      state.step = null;
    });
  }

  public async inspectWorkingTree(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly request: SandboxInspectionRequest;
  }): Promise<readonly SandboxInspectionResult[]> {
    const state = this.state(input.sandbox);
    this.assertSynchronized(input.sandbox, input.canonicalRevision, input.workspaceFingerprint);
    if (input.request.operation === 'read') {
      const path = normalizeSandboxPath(input.request.path);
      const content = await readFile(safeInside(state.stagingRoot, path), 'utf8').catch(() => null);
      if (content === null) throw new Error('Sandbox file does not exist.');
      return [{ path, content: content.slice(0, MAX_OUTPUT_BYTES) }];
    }
    if (input.request.operation === 'read_many') {
      const read = await Promise.all(
        input.request.paths.map(async (path) => ({
          path,
          content: await readFile(
            safeInside(state.stagingRoot, normalizeSandboxPath(path)),
            'utf8',
          ).catch(() => null),
        })),
      );
      return read.flatMap(({ path, content }) =>
        content === null ? [] : [{ path, content: content.slice(0, MAX_OUTPUT_BYTES) }],
      );
    }
    const paths = await filesUnder(state.stagingRoot);
    if (input.request.operation === 'glob') {
      const matcher = globRegExp(input.request.pattern);
      return paths
        .filter((path) => matcher.test(path))
        .slice(0, 200)
        .map((path) => ({ path }));
    }
    const matcher = (() => {
      try {
        return new RegExp(input.request.pattern, 'u');
      } catch {
        return null;
      }
    })();
    const scope = input.request.operation === 'grep' ? input.request.path : undefined;
    const scoped = scope === undefined ? paths : paths.filter((path) => path.startsWith(scope));
    const matches: SandboxInspectionResult[] = [];
    for (const path of scoped) {
      const content = await readFile(safeInside(state.stagingRoot, path), 'utf8').catch(() => null);
      if (content === null) continue;
      for (const [index, line] of content.split(/\r?\n/u).entries()) {
        if (
          (matcher === null ? line.includes(input.request.pattern) : matcher.test(line)) &&
          matches.length < 200
        )
          matches.push({ path, line: `${path}:${index + 1}:${line}` });
      }
      if (matches.length >= 200) break;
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
      const state = this.state(input.sandbox);
      this.assertSynchronized(input.sandbox, input.canonicalRevision, input.workspaceFingerprint);
      if (input.edits.length === 0 || input.edits.length > WORKSPACE_LIMITS.maxOperations * 2)
        throw new Error('Local edit set is not bounded.');
      for (const edit of input.edits) {
        const path = normalizeSandboxPath(edit.path);
        const target = safeInside(state.stagingRoot, path);
        const current = await readFile(target, 'utf8').catch(() => null);
        if ((current === null ? null : sha256FileContent(current)) !== edit.expectedSha256)
          throw new Error('Local edit base hash is stale.');
        if (edit.content === null) {
          await rm(target, { force: true });
          state.files.delete(path);
        } else {
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, edit.content, 'utf8');
          state.files.set(path, edit.content);
        }
      }
    });
  }

  public async extractWorkingTreeDiff(input: {
    readonly sandbox: SandboxHandle;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
  }): Promise<SandboxWorkingTreeDiff> {
    const state = this.state(input.sandbox);
    this.assertSynchronized(input.sandbox, input.canonicalRevision, input.workspaceFingerprint);
    const paths = new Set([...state.files.keys(), ...(await filesUnder(state.stagingRoot))]);
    if (paths.size > WORKSPACE_LIMITS.maxFiles)
      throw new Error('Local working tree exceeds the bounded source-file limit.');
    const files: SandboxWorkingTreeDiff['files'][number][] = [];
    for (const path of [...paths].sort()) {
      const base = state.base.get(path) ?? null;
      const current = await readFile(safeInside(state.stagingRoot, path), 'utf8').catch(() => null);
      if (base === current) continue;
      files.push({
        path,
        baseSha256: base === null ? null : sha256FileContent(base),
        currentSha256: current === null ? null : sha256FileContent(current),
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

  public async qualifyExport(input: {
    readonly projectId: string;
    readonly sessionId: string;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly files: readonly CanonicalSourceFile[];
  }): Promise<CleanroomQualificationResult> {
    const state = await this.create(
      { projectId: input.projectId, sessionId: input.sessionId },
      'export-cleanroom',
    );
    const checks: SandboxTaskResult[] = [];
    try {
      await this.syncCanonicalWorkspace({ sandbox: state.handle, ...input });
      checks.push(
        await this.executeTask({
          sandbox: state.handle,
          ...input,
          task: { task: 'install_dependencies' },
        }),
      );
      const scripts = packageScripts(input.files);
      for (const task of ['typecheck', 'lint', 'test', 'build'] as const) {
        if (task === 'typecheck' ? scripts.typecheck === undefined : scripts[task] === undefined)
          continue;
        checks.push(await this.executeTask({ sandbox: state.handle, ...input, task: { task } }));
      }
      const manifest = input.files
        .map(({ path, content }) => `${sha256FileContent(content)}  ${normalizeSandboxPath(path)}`)
        .sort()
        .join('\n');
      return {
        ok: checks.every(({ ok }) => ok),
        canonicalRevision: input.canonicalRevision,
        workspaceFingerprint: input.workspaceFingerprint,
        checks,
        manifestSha256: sha256FileContent(manifest),
        destroyed: true,
      };
    } finally {
      await this.destroy(state.handle);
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
    state.stops += 1;
    if (state.step !== null) killProcessTree(state.step);
    if (state.preview !== null) killProcessTree(state.preview.child);
    state.preview = null;
    this.byHandle.delete(handle.id);
    for (const [key, candidate] of this.prototypes)
      if (candidate === state) this.prototypes.delete(key);
    await rm(state.sessionRoot, { recursive: true, force: true });
  }

  private async create(
    identity: PrototypeSandboxIdentity,
    kind: SandboxHandle['kind'],
  ): Promise<LocalState> {
    const handle: SandboxHandle = {
      id: randomUUID(),
      projectId: identity.projectId,
      sessionId: identity.sessionId,
      kind,
      canonicalRevision: null,
      workspaceFingerprint: null,
    };
    const sessionRoot = await mkdtemp(join(tmpdir(), `vpp-${kind}-`));
    const runtimeRoot = join(sessionRoot, 'runtime');
    const state: LocalState = {
      handle,
      sessionRoot,
      runtimeRoot,
      stagingRoot: join(sessionRoot, 'workspace'),
      base: new Map(),
      files: new Map(),
      preview: null,
      stops: 0,
      step: null,
    };
    this.byHandle.set(handle.id, state);
    return state;
  }

  private state(handle: SandboxHandle): LocalState {
    const state = this.byHandle.get(handle.id);
    if (
      state === undefined ||
      state.handle.projectId !== handle.projectId ||
      state.handle.sessionId !== handle.sessionId
    )
      throw new Error('Local sandbox identity is invalid.');
    return state;
  }

  private currentFiles(state: LocalState): readonly CanonicalSourceFile[] {
    return [...state.files].map(([path, content]) => ({ path, content }));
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
