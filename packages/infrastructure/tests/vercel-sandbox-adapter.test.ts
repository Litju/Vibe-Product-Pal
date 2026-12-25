import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { workspaceFingerprintFor, type CanonicalSourceFile } from '@vibeproductpal/application';
import {
  RemoteProductionSandboxBackend,
  RemoteSandboxGoneError,
  validateRemoteDiffPromotion,
  type RemoteSandboxFactory,
  type RemoteSandboxMachine,
} from '@vibeproductpal/infrastructure';

const sha = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const files = (): readonly CanonicalSourceFile[] => [
  {
    path: 'package.json',
    content: JSON.stringify({
      scripts: {
        typecheck: 'node -e "process.exit(0)"',
        lint: 'node -e "process.exit(0)"',
        test: 'node -e "process.exit(0)"',
        build: 'node -e "process.exit(0)"',
        dev: 'node -e "setInterval(()=>{},1000)"',
      },
    }),
  },
  { path: 'pnpm-lock.yaml', content: 'lockfileVersion: "9.0"\n' },
  { path: 'src/App.tsx', content: 'export default function App(){return <main>base</main>}\n' },
];

class FakeMachine implements RemoteSandboxMachine {
  public readonly cwd = '/vercel/sandbox';
  public readonly stored = new Map<string, string>();
  public readonly policies: unknown[] = ['deny-all'];
  public readonly commands: Parameters<RemoteSandboxMachine['run']>[0][] = [];
  public readonly directories: string[] = [];
  public stopped = false;
  public labels: Readonly<Record<string, string>> = {};
  public pending = false;
  public expiresAt = Date.now() + 45 * 60_000;
  /** The process that serves an app, as `/proc` would show it. */
  public process: { readonly run: string | undefined; answers: boolean } | null = null;
  /** A process that hides, and serves on the port as soon as the app is gone. */
  public squatter = false;
  /** What somebody on the internet gets from a port. */
  public served(port: number) {
    return this.open.includes(port) && (this.process !== null || this.squatter);
  }
  /** A process that no signal ends. */
  public stuck = false;
  /** Nothing answers on the evaluator's port any more. */
  public closed = false;
  /** Called with each command before it runs, so a test can act in the middle of a start. */
  public onRun: (command: Parameters<RemoteSandboxMachine['run']>[0]) => Promise<void> | void =
    () => undefined;
  public constructor(
    public readonly id: string,
    ports: readonly number[] = [],
  ) {
    this.open = ports;
  }
  public async alive() {
    return !this.stopped;
  }
  public async tags() {
    this.assertRunning();
    return this.labels;
  }
  public async setTags(tags: Readonly<Record<string, string>>) {
    this.assertRunning();
    expect(Object.keys(tags).length).toBeLessThanOrEqual(5);
    for (const value of Object.values(tags)) expect(value.length).toBeLessThanOrEqual(256);
    this.labels = tags;
  }
  private assertRunning() {
    if (this.stopped) throw new RemoteSandboxGoneError();
  }
  private script(source: string): number {
    if (source.startsWith('const pageIsServed')) return this.closed ? 1 : 0;
    if (source.includes('SIGTERM')) {
      if (this.process === null) return 3;
      if (this.stuck) return 1;
      this.process = null;
      return 0;
    }
    if (this.process === null) return this.squatter ? 4 : 3;
    return this.process.answers && source.includes(`VPP_APP_RUN=${this.process.run}`) ? 0 : 4;
  }
  public async writeFiles(entries: readonly { readonly path: string; readonly content: string }[]) {
    for (const entry of entries) this.stored.set(entry.path, entry.content);
  }
  public async readFile(path: string) {
    return this.stored.get(path) ?? null;
  }
  public async remove(path: string) {
    for (const key of [...this.stored.keys()])
      if (key === path || key.startsWith(`${path}/`)) this.stored.delete(key);
  }
  public async mkdir(path: string) {
    this.directories.push(path);
  }
  public async run(input: {
    readonly cmd: string;
    readonly args: readonly string[];
    readonly cwd: string;
    readonly timeoutMs: number;
    readonly detached?: boolean;
    readonly env?: Readonly<Record<string, string>>;
    readonly signal?: AbortSignal;
  }) {
    this.assertRunning();
    this.commands.push(input);
    await this.onRun(input);
    if (input.signal?.aborted === true) throw new Error('aborted');
    if (input.detached === true) this.process = { run: input.env?.VPP_APP_RUN, answers: true };
    if (input.cmd === 'node' && input.args[0] === '-e')
      return { exitCode: this.script(input.args[1] ?? ''), output: async () => '' };
    const lockDir = input.args.find((argument) => argument.startsWith('--lockfile-dir='));
    if (input.cmd === 'pnpm' && input.args[0] === 'install' && lockDir !== undefined) {
      const directory = posix.resolve(input.cwd, lockDir.slice('--lockfile-dir='.length));
      this.stored.set(posix.join(directory, 'pnpm-lock.yaml'), 'lockfileVersion: "9.0"\n');
    }
    const relativeFiles = [...this.stored.keys()]
      .filter(
        (path) => path.startsWith(`${input.cwd}/`) && !path.endsWith('.vpp-sandbox-binding.json'),
      )
      .map((path) => `./${path.slice(input.cwd.length + 1)}`)
      .sort();
    const output =
      input.cmd === 'find'
        ? relativeFiles
            .map((path) =>
              input.args.includes('sha256sum')
                ? `${sha(this.stored.get(`${input.cwd}/${path.slice(2)}`) ?? '')}  ${path}`
                : path,
            )
            .join('\n')
        : input.cmd === 'grep'
          ? relativeFiles
              .filter((path) =>
                (this.stored.get(`${input.cwd}/${path.slice(2)}`) ?? '').includes(
                  input.args.at(-2) ?? '',
                ),
              )
              .map((path) => `${path}:1:match`)
              .join('\n')
          : input.detached
            ? 'dev server ready'
            : `ok ${input.args.join(' ')}`;
    return { exitCode: 0, output: async () => output, kill: async () => undefined };
  }
  public async updateNetworkPolicy(policy: unknown) {
    this.policies.push(policy);
  }
  /** The service has a route for what is declared, and for nothing else. */
  public open: readonly number[] = [];
  /** The service takes no new list of ports. */
  public portsFixed = false;
  public async routes() {
    this.assertRunning();
    return new Map(this.open.map((port) => [port, `https://sandbox.example.test:${port}`]));
  }
  public async setPorts(ports: readonly number[]) {
    this.assertRunning();
    if (this.portsFixed) throw new Error('not changed');
    this.open = ports;
  }
  public async stop() {
    this.stopped = true;
  }
}

class FakeFactory implements RemoteSandboxFactory {
  public readonly machines: FakeMachine[] = [];
  public readonly inputs: unknown[] = [];
  public async create(input: Parameters<RemoteSandboxFactory['create']>[0]) {
    this.inputs.push(input);
    const machine = new FakeMachine(`remote-${this.machines.length + 1}`, input.ports);
    machine.labels = input.tags;
    this.machines.push(machine);
    return machine;
  }
  public readonly prefixes: string[] = [];
  /** Every server instance sees the sandboxes of all of them. */
  public async running(namePrefix: string) {
    this.prefixes.push(namePrefix);
    return this.machines.filter(({ stopped }) => !stopped);
  }
}

describe('RemoteProductionSandboxBackend', () => {
  it('binds, inspects, edits, executes, previews, extracts, and validates promotion without automatic writeback', async () => {
    const factory = new FakeFactory();
    const backend = new RemoteProductionSandboxBackend(factory);
    const canonical = files();
    const fingerprint = workspaceFingerprintFor(canonical);
    const sandbox = await backend.ensurePrototypeSession({
      projectId: 'project-remote',
      sessionId: 'pal-session',
    });
    expect(
      await backend.ensurePrototypeSession({
        projectId: 'project-remote',
        sessionId: 'pal-session',
      }),
    ).toBe(sandbox);
    await backend.syncCanonicalWorkspace({
      sandbox,
      projectId: 'project-remote',
      canonicalRevision: 12,
      workspaceFingerprint: fingerprint,
      files: canonical,
    });

    expect(
      await backend.inspectWorkingTree({
        sandbox,
        canonicalRevision: 12,
        workspaceFingerprint: fingerprint,
        request: { operation: 'read', path: 'src/App.tsx' },
      }),
    ).toEqual([{ path: 'src/App.tsx', content: canonical[2]!.content }]);
    expect(
      await backend.inspectWorkingTree({
        sandbox,
        canonicalRevision: 12,
        workspaceFingerprint: fingerprint,
        request: { operation: 'glob', pattern: './src/*' },
      }),
    ).not.toHaveLength(0);

    const replacement = 'export default function App(){return <main>remote</main>}\n';
    await backend.editWorkingTree({
      sandbox,
      canonicalRevision: 12,
      workspaceFingerprint: fingerprint,
      edits: [
        { path: 'src/App.tsx', expectedSha256: sha(canonical[2]!.content), content: replacement },
      ],
    });
    expect(canonical[2]!.content).toContain('base');
    const diff = await backend.extractWorkingTreeDiff({
      sandbox,
      canonicalRevision: 12,
      workspaceFingerprint: fingerprint,
    });
    expect(diff.files).toEqual([
      {
        path: 'src/App.tsx',
        baseSha256: sha(canonical[2]!.content),
        currentSha256: sha(replacement),
        content: replacement,
      },
    ]);
    const promoted = validateRemoteDiffPromotion({
      projectId: 'project-remote',
      canonicalRevision: 12,
      workspaceFingerprint: fingerprint,
      canonicalFiles: canonical,
      diff,
    });
    expect(promoted.find(({ path }) => path === 'src/App.tsx')?.content).toBe(replacement);
    expect(() =>
      validateRemoteDiffPromotion({
        projectId: 'project-remote',
        canonicalRevision: 13,
        workspaceFingerprint: fingerprint,
        canonicalFiles: canonical,
        diff,
      }),
    ).toThrow('stale');
    await expect(
      backend.executeTask({
        sandbox,
        canonicalRevision: 13,
        workspaceFingerprint: fingerprint,
        task: { task: 'test' },
      }),
    ).rejects.toThrow('stale');
    expect(
      (
        await backend.executeTask({
          sandbox,
          canonicalRevision: 12,
          workspaceFingerprint: fingerprint,
          task: { task: 'install_dependencies' },
        })
      ).ok,
    ).toBe(true);
    const canonicalInstall = factory.machines[0]!.commands.find(
      ({ cmd, args }) => cmd === 'pnpm' && args[0] === 'install',
    );
    expect(canonicalInstall?.args).not.toContain('--lockfile-dir=../workspace-pnpm-output');
    expect(factory.machines[0]!.policies.at(-1)).toBe('deny-all');
    for (const task of ['typecheck', 'test', 'build'] as const)
      expect(
        (
          await backend.executeTask({
            sandbox,
            canonicalRevision: 12,
            workspaceFingerprint: fingerprint,
            task: { task },
          })
        ).ok,
      ).toBe(true);
    expect(
      await backend.preview({
        sandbox,
        canonicalRevision: 12,
        workspaceFingerprint: fingerprint,
        action: 'start',
      }),
    ).toEqual({ status: 'running', url: 'https://sandbox.example.test:4173' });
    // Readiness is now a non-detached probe that runs after the dev server starts, so
    // the dev server is the last *detached* command rather than the last command.
    expect(
      factory.machines[0]!.commands.filter((command) => command.detached).at(-1),
    ).toMatchObject({
      env: { __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: 'sandbox.example.test' },
    });
    expect((await backend.readDiagnostics({ sandbox, limit: 20 })).status).toBe('running');
    expect(JSON.stringify(factory.inputs)).not.toContain('secret');
  });

  it('serves a full-stack app on a declared port, installing packages it does not have yet', async () => {
    const factory = new FakeFactory();
    const backend = new RemoteProductionSandboxBackend(factory);
    const canonical = [
      {
        path: 'package.json',
        content: JSON.stringify({
          vpp: { profile: 'fullstack-hono-pglite.v1' },
          scripts: {
            build: 'vite build',
            start: 'node server/index.ts',
            test: 'node tests/run.ts',
          },
        }),
      },
      { path: 'pnpm-lock.yaml', content: 'lockfileVersion: "9.0"' },
      { path: 'server/index.ts', content: 'export {};' },
    ];
    const fingerprint = workspaceFingerprintFor(canonical);
    const sandbox = await backend.ensurePrototypeSession({ projectId: 'p-full', sessionId: 's' });
    const revision = { sandbox, canonicalRevision: 1, workspaceFingerprint: fingerprint };
    await backend.syncCanonicalWorkspace({ ...revision, projectId: 'p-full', files: canonical });
    expect((await backend.executeTask({ ...revision, task: { task: 'test' } })).ok).toBe(true);
    const names = () =>
      factory.machines[0]!.commands.filter(({ cmd }) => cmd === 'pnpm').map(({ args }) => args[0]);
    expect(names()).toEqual(['install', 'run']);
    // Changing what is installed must not let the next check pass on the old packages.
    await backend.editWorkingTree({
      ...revision,
      edits: [
        {
          path: 'pnpm-lock.yaml',
          expectedSha256: sha(canonical[1]!.content),
          content: 'lockfileVersion: "9.1"',
        },
      ],
    });
    await backend.executeTask({ ...revision, task: { task: 'test' } });
    expect(names()).toEqual(['install', 'run', 'install', 'run']);
    expect(await backend.preview({ ...revision, action: 'start' })).toEqual({
      status: 'running',
      url: 'https://sandbox.example.test:3000',
    });
    const app = factory.machines[0]!.commands.find(({ detached }) => detached === true);
    expect(app).toMatchObject({ cmd: 'node', args: ['server/index.ts'] });
    expect(app!.timeoutMs).toBeGreaterThan(10 * 60_000);
    // Sign-in works inside the frame, and only the preview's own page may send changes.
    expect(app!.env).toMatchObject({
      APP_ORIGIN: 'https://sandbox.example.test:3000',
      SESSION_COOKIE: 'embedded',
    });
  });

  it('keeps generated pnpm locks outside the source diff and clears them on canonical sync', async () => {
    const factory = new FakeFactory();
    const backend = new RemoteProductionSandboxBackend(factory);
    const canonical = files().filter(({ path }) => path !== 'pnpm-lock.yaml');
    const fingerprint = workspaceFingerprintFor(canonical);
    const sandbox = await backend.ensurePrototypeSession({
      projectId: 'project-generated-lock',
      sessionId: 'generated-lock',
    });
    const revision = { sandbox, canonicalRevision: 1, workspaceFingerprint: fingerprint };
    await backend.syncCanonicalWorkspace({
      ...revision,
      projectId: sandbox.projectId,
      files: canonical,
    });

    for (const task of ['lock_dependencies', 'install_dependencies'] as const)
      expect((await backend.executeTask({ ...revision, task: { task } })).ok).toBe(true);

    const machine = factory.machines[0]!;
    const packageInstalls = machine.commands.filter(
      ({ cmd, args }) => cmd === 'pnpm' && args[0] === 'install',
    );
    expect(packageInstalls).toHaveLength(2);
    for (const command of packageInstalls)
      expect(command.args).toContain('--lockfile-dir=../workspace-pnpm-output');
    expect(machine.directories).toContain('/vercel/sandbox/workspace-pnpm-output');
    expect(machine.stored.get('/vercel/sandbox/workspace-pnpm-output/pnpm-lock.yaml')).toBe(
      'lockfileVersion: "9.0"\n',
    );

    const source = canonical.find(({ path }) => path === 'src/App.tsx')!;
    const replacement = source.content.replace('base', 'updated');
    await backend.editWorkingTree({
      ...revision,
      edits: [{ path: source.path, expectedSha256: sha(source.content), content: replacement }],
    });
    const diff = await backend.extractWorkingTreeDiff(revision);
    expect(diff.files.map(({ path, content }) => ({ path, content }))).toEqual([
      { path: source.path, content: replacement },
    ]);

    await backend.syncCanonicalWorkspace({
      ...revision,
      projectId: sandbox.projectId,
      files: canonical,
    });
    expect(machine.stored.has('/vercel/sandbox/workspace-pnpm-output/pnpm-lock.yaml')).toBe(false);
  });

  it('preserves a lockfile generated inside the working tree and lets pnpm use it', async () => {
    const factory = new FakeFactory();
    const backend = new RemoteProductionSandboxBackend(factory);
    const canonical = files().filter(({ path }) => path !== 'pnpm-lock.yaml');
    const fingerprint = workspaceFingerprintFor(canonical);
    const sandbox = await backend.ensurePrototypeSession({
      projectId: 'project-user-lock',
      sessionId: 'user-lock',
    });
    const revision = { sandbox, canonicalRevision: 2, workspaceFingerprint: fingerprint };
    await backend.syncCanonicalWorkspace({
      ...revision,
      projectId: sandbox.projectId,
      files: canonical,
    });
    await backend.editWorkingTree({
      ...revision,
      edits: [{ path: 'pnpm-lock.yaml', expectedSha256: null, content: 'user lock\n' }],
    });

    expect(
      (
        await backend.executeTask({
          ...revision,
          task: { task: 'install_dependencies' },
        })
      ).ok,
    ).toBe(true);
    const machine = factory.machines[0]!;
    const install = machine.commands.find(
      ({ cmd, args }) => cmd === 'pnpm' && args[0] === 'install',
    );
    expect(install?.args).not.toContain('--lockfile-dir=../workspace-pnpm-output');
    expect(machine.directories).not.toContain('/vercel/sandbox/workspace-pnpm-output');
    expect(machine.stored.get('/vercel/sandbox/workspace/pnpm-lock.yaml')).toBe('user lock\n');
  });

  it('uses a distinct fresh deny-by-default Export clean-room and destroys it after reproducible checks', async () => {
    const factory = new FakeFactory();
    const backend = new RemoteProductionSandboxBackend(factory);
    const canonical = files();
    const fingerprint = workspaceFingerprintFor(canonical);
    const warm = await backend.ensurePrototypeSession({
      projectId: 'project-remote',
      sessionId: 'pal-session',
    });
    await backend.syncCanonicalWorkspace({
      sandbox: warm,
      projectId: 'project-remote',
      canonicalRevision: 4,
      workspaceFingerprint: fingerprint,
      files: canonical,
    });
    const result = await backend.qualifyExport({
      projectId: 'project-remote',
      sessionId: 'pal-session',
      canonicalRevision: 4,
      workspaceFingerprint: fingerprint,
      files: canonical,
    });
    expect(factory.machines).toHaveLength(2);
    expect(factory.machines[0]!.stopped).toBe(false);
    expect(factory.machines[1]!.stopped).toBe(true);
    expect(result.destroyed).toBe(true);
    expect(result.ok).toBe(true);
    expect(result.checks.map(({ task }) => task)).toEqual([
      'install_dependencies',
      'typecheck',
      'lint',
      'test',
      'build',
      'verify_checksums',
    ]);
    expect(result.manifestSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(factory.inputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          networkPolicy: 'deny-all',
          tags: { owner: 'vpp', purpose: 'prototype', session: 'pal-session' },
        }),
        expect.objectContaining({
          networkPolicy: 'deny-all',
          tags: { owner: 'vpp', purpose: 'export-cleanroom' },
        }),
      ]),
    );
  });
});

describe('the app of a project on several server instances', () => {
  const source = files();
  const revision = { canonicalRevision: 1, workspaceFingerprint: workspaceFingerprintFor(source) };
  const identity = { projectId: 'project-stop', sessionId: 'session-1' };
  const setup = async () => {
    const factory = new FakeFactory();
    const here = new RemoteProductionSandboxBackend(factory);
    const there = new RemoteProductionSandboxBackend(factory);
    const sandbox = await here.ensurePrototypeSession(identity);
    await here.syncCanonicalWorkspace({ sandbox, ...identity, ...revision, files: source });
    const start = (more: { readonly askedAt?: number } = {}) =>
      here.preview({ sandbox, ...revision, action: 'start', ...more });
    return { factory, here, there, sandbox, start, machine: factory.machines[0]! };
  };

  it('is seen and stopped from another instance, which opens no sandbox', async () => {
    const { factory, here, there, sandbox, start, machine } = await setup();
    await start();
    const app = {
      sandboxId: sandbox.id,
      sessionId: 'session-1',
      url: 'https://sandbox.example.test:4173',
      sourceFingerprint: revision.workspaceFingerprint,
    };
    const [seen] = await there.runningApps('project-stop');
    expect(seen).toMatchObject(app);
    expect(await here.runningApps('project-stop')).toEqual([seen]);

    expect(await there.stopApps('project-stop')).toBe(1);
    expect(machine.process).toBeNull();
    expect(await here.runningApps('project-stop')).toEqual([]);
    expect(await here.appCrashed('project-stop')).toBe(false);
    expect(await here.stopApps('project-stop')).toBe(0);
    expect(factory.machines).toHaveLength(1);
    expect(machine.stopped).toBe(false);
    const { name } = factory.inputs[0] as { readonly name: string };
    expect(name.startsWith(factory.prefixes[0]!)).toBe(true);
  });

  it('ends the whole sandbox when its app cannot be ended, and says so when even that fails', async () => {
    const { here, there, sandbox, start, machine } = await setup();
    await start();
    machine.stuck = true;
    machine.stop = async () => undefined;
    await expect(there.stopApps('project-stop')).rejects.toThrow(/did not stop/u);
    delete (machine as { stop?: unknown }).stop;
    expect(await there.stopApps('project-stop')).toBe(1);
    expect(machine.stopped).toBe(true);
    expect(await here.runningApps('project-stop')).toEqual([]);
    expect((await here.ensurePrototypeSession(identity)).id).not.toBe(sandbox.id);
  });

  it('serves nobody after a stop, though a hidden process takes the port over', async () => {
    const { here, there, start, machine } = await setup();
    await start();
    machine.squatter = true;
    expect(machine.served(4173)).toBe(true);
    expect(await there.stopApps('project-stop')).toBe(1);
    expect([3000, 3001, 4173].filter((port) => machine.served(port))).toEqual([]);
    expect(machine.stopped).toBe(false);
    expect(await there.discardedChanges('project-stop')).toBe(false);
    expect(await here.runningApps('project-stop')).toEqual([]);
    // The next start asks the service, because another instance took the address away.
    machine.squatter = false;
    await start({ askedAt: Date.now() + 1_000 });
    expect(machine.open).toEqual([4173]);
    expect(await there.runningApps('project-stop')).toHaveLength(1);
  });

  it('ends the sandbox when its addresses cannot be taken away, and says what went with it', async () => {
    const { factory, here, there, sandbox, start, machine } = await setup();
    await start();
    machine.portsFixed = true;
    expect(await here.stopApps('project-stop')).toBe(1);
    expect(machine.stopped).toBe(true);
    // Nothing had been prepared in it.
    expect(await here.discardedChanges('project-stop')).toBe(false);

    const next = await here.ensurePrototypeSession(identity);
    const second = factory.machines[1]!;
    await here.syncCanonicalWorkspace({ sandbox: next, ...identity, ...revision, files: source });
    await here.preview({ sandbox: next, ...revision, action: 'start' });
    await here.editWorkingTree({
      sandbox: next,
      ...revision,
      edits: [{ path: 'src/New.tsx', expectedSha256: null, content: 'export {};' }],
    });
    second.portsFixed = true;
    await here.stopApps('project-stop');
    expect(await here.discardedChanges('project-stop')).toBe(true);
    expect(await here.discardedChanges('project-stop')).toBe(false);
    expect(await there.discardedChanges('project-stop')).toBe(false);
    expect(sandbox.id).not.toBe(next.id);
  });

  it('opens a sandbox with new addresses when an old one gets none back', async () => {
    const { here, there, start, machine } = await setup();
    await start();
    await there.stopApps('project-stop');
    machine.portsFixed = true;
    await expect(start({ askedAt: Date.now() + 1_000 })).rejects.toThrow(
      /whole sandbox was ended/u,
    );
    expect(machine.stopped).toBe(true);
    expect((await here.ensurePrototypeSession(identity)).id).not.toBe(machine.id);
  });

  it('does not spare the evaluator’s port for ever when a check never finishes', async () => {
    const { here, there, sandbox, start, machine } = await setup();
    await start();
    await here.openAcceptance({ sandbox, ...revision });
    const [name, until] = machine.labels.purpose!.split('.');
    expect(name).toBe('prototype-checking');
    expect(Number(until) - Date.now()).toBeGreaterThan(300_000);
    expect(Number(until) - Date.now()).toBeLessThan(360_000);
    await there.stopApps('project-stop');
    expect(machine.open).toEqual([3001]);
    // Its server died, and the time passed.
    machine.labels = { ...machine.labels, purpose: `prototype-checking.${Date.now() - 1}` };
    machine.squatter = true;
    await there.stopApps('project-stop');
    expect(machine.open).toEqual([]);
  });

  it('ends the sandbox when the evaluator’s copy does not stop, and never keeps its mark', async () => {
    vi.useFakeTimers();
    try {
      const { here, sandbox, machine } = await setup();
      const target = await here.openAcceptance({ sandbox, ...revision });
      // Something answers on its port whatever is done.
      machine.closed = false;
      const closing = expect(target.close()).rejects.toThrow(/whole sandbox was ended/u);
      await vi.advanceTimersByTimeAsync(20_000);
      await closing;
      expect(machine.stopped).toBe(true);
      await expect(target.restart()).rejects.toThrow();
      await expect(target.close()).resolves.toBeUndefined();

      const fine = await setup();
      const other = await fine.here.openAcceptance({ sandbox: fine.sandbox, ...revision });
      fine.machine.closed = true;
      await other.close();
      expect(fine.machine.labels.purpose).toBe('prototype');
      expect(fine.machine.open).not.toContain(3001);
    } finally {
      vi.useRealTimers();
    }
  });

  const prepare = async () => {
    const all = await setup();
    await all.here.editWorkingTree({
      sandbox: all.sandbox,
      ...revision,
      edits: [{ path: 'src/New.tsx', expectedSha256: null, content: 'export {};' }],
    });
    return all;
  };

  it('says what was lost when a start is stopped and its cleanup ends the sandbox', async () => {
    const { here, start, machine } = await prepare();
    let installing!: () => void;
    const reached = new Promise<void>((resolve) => (installing = resolve));
    machine.onRun = ({ args, signal }) => {
      if (args[0] !== 'install') return;
      installing();
      machine.portsFixed = true;
      return new Promise((_resolve, reject) =>
        signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    };
    const starting = expect(start()).rejects.toThrow(
      /stopped while it was starting.*whole sandbox was ended, with any prepared change/u,
    );
    await reached;
    await here.stopApps('project-stop');
    await starting;
    expect(machine.stopped).toBe(true);
    expect(await here.discardedChanges('project-stop')).toBe(true);
  });

  it('says what was lost when a start fails and its cleanup ends the sandbox', async () => {
    const { here, start, machine } = await prepare();
    machine.onRun = ({ args }) => {
      if (args[0] !== 'install') return;
      machine.portsFixed = true;
      throw new Error('The registry did not answer.');
    };
    await expect(start()).rejects.toThrow(
      /registry did not answer.*whole sandbox was ended, with any prepared change/u,
    );
    expect(await here.discardedChanges('project-stop')).toBe(true);
    // A cleanup that costs nothing says nothing.
    const fine = await prepare();
    fine.machine.onRun = ({ args }) => {
      if (args[0] === 'install') throw new Error('The registry did not answer.');
    };
    await expect(fine.start()).rejects.toThrow(/did not answer\.$/u);
    expect(await fine.here.discardedChanges('project-stop')).toBe(false);
  });

  it.each(['opens', 'closes'])(
    'does not bring addresses back that a stop took away while a check %s its own',
    async (moment) => {
      const { here, there, sandbox, start, machine } = await setup();
      await start();
      if (moment === 'opens') machine.open = [3000, 4173];
      const setPorts = machine.setPorts.bind(machine);
      let interfere = moment === 'opens';
      machine.setPorts = async (ports) => {
        if (interfere) {
          interfere = false;
          await there.stopApps('project-stop');
        }
        await setPorts(ports);
      };
      const target = await here.openAcceptance({ sandbox, ...revision });
      if (moment === 'opens') expect(machine.open).toEqual([3001]);
      interfere = moment === 'closes';
      machine.closed = true;
      await target.close();
      expect(machine.open).toEqual([]);
    },
  );

  it('leaves the app a person has open its address after a check', async () => {
    const { here, there, sandbox, start, machine } = await setup();
    await there.stopApps('project-stop');
    await start({ askedAt: Date.now() + 1_000 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const target = await here.openAcceptance({ sandbox, ...revision });
    machine.closed = true;
    await target.close();
    expect(machine.open).toEqual([4173]);
  });

  it('spares the evaluator’s port only while a check uses it', async () => {
    const { here, there, sandbox, start, machine } = await setup();
    const spared = () => {
      const stops = machine.commands.filter(({ args }) => args[1]?.includes('SIGTERM') === true);
      return stops.at(-1)!.args[1]!.includes("'PORT=3001'");
    };
    await start();
    await there.stopApps('project-stop');
    expect(spared()).toBe(false);
    // No app has to run for this: only what is asked of the sandbox matters.
    machine.onRun = ({ args, detached }) => {
      if (detached === true) return;
      if (args[1]?.includes('127.0.0.1:3001') === true) machine.process = null;
    };
    const target = await here.openAcceptance({ sandbox, ...revision });
    await there.stopApps('project-stop');
    expect(spared()).toBe(true);
    machine.closed = true;
    await target.close();
    await there.stopApps('project-stop');
    expect(spared()).toBe(false);
  });

  it('gives up a start when a stop is kept outside, from before the sandbox existed', async () => {
    const { here, sandbox, machine } = await setup();
    let wanted = true;
    machine.onRun = ({ detached }) => {
      if (detached === true) wanted = false;
    };
    await expect(
      here.preview({ sandbox, ...revision, action: 'start', stillWanted: async () => wanted }),
    ).rejects.toThrow(/stopped while it was starting/u);
    expect(machine.process).toBeNull();
  });

  it('can still be looked at after an edit that was refused or failed', async () => {
    const { here, sandbox, start, machine } = await setup();
    await start();
    const shown = async () => (await here.runningApps('project-stop'))[0]!.sourceFingerprint;
    const app = source.find(({ path }) => path === 'src/App.tsx')!;
    const edit = (more: object) =>
      here.editWorkingTree({
        sandbox,
        ...revision,
        edits: [{ path: app.path, expectedSha256: sha(app.content), content: 'x', ...more }],
      });
    await expect(edit({ expectedSha256: sha('older') })).rejects.toThrow(/stale/u);
    expect(await shown()).toBe(revision.workspaceFingerprint);
    const writeFiles = machine.writeFiles.bind(machine);
    machine.writeFiles = async () => {
      throw new Error('the service did not answer');
    };
    await expect(edit({})).rejects.toThrow(/did not answer/u);
    expect(await shown()).toBe(revision.workspaceFingerprint);
    // Stopped elsewhere while it is written: the record must not come back.
    machine.writeFiles = async (entries) => {
      machine.process = null;
      await writeFiles(entries);
    };
    await edit({});
    expect(await here.runningApps('project-stop')).toEqual([]);
    expect(await here.appCrashed('project-stop')).toBe(false);
  });

  it('says so when it cannot be known what runs', async () => {
    const { there, start, machine } = await setup();
    await start();
    machine.process!.answers = false;
    await expect(there.runningApps('project-stop')).rejects.toThrow(/does not answer/u);
    machine.process = null;
    expect(await there.runningApps('project-stop')).toEqual([]);
    expect(await there.appCrashed('project-stop')).toBe(true);
  });

  it.each([
    ['while it installs', (cmd: string, args: readonly string[]) => args[0] === 'install'],
    ['just before the launch', (cmd: string) => cmd === 'launch'],
  ])('gives a start up when another instance is told to stop %s', async (_name, at) => {
    const { there, start, machine } = await setup();
    let stopped: number | null = null;
    machine.onRun = async ({ cmd, args, detached }) => {
      if (stopped !== null || !at(detached === true ? 'launch' : cmd, args)) return;
      stopped = -1;
      stopped = await there.stopApps('project-stop');
    };
    await expect(start()).rejects.toThrow(/stopped while it was starting/u);
    expect(stopped).toBe(0);
    expect(machine.process).toBeNull();
    machine.onRun = () => undefined;
    await expect(start({ askedAt: Date.now() + 1 })).resolves.toMatchObject({ status: 'running' });
  });

  it('is not fooled when writing its record covers the mark of a stop', async () => {
    const { there, start, machine } = await setup();
    const setTags = machine.setTags.bind(machine);
    let once = true;
    machine.setTags = async (tags) => {
      if (once && tags.app !== undefined) {
        once = false;
        await there.stopApps('project-stop');
      }
      await setTags(tags);
    };
    await expect(start()).rejects.toThrow(/stopped while it was starting/u);
    expect(await there.runningApps('project-stop')).toEqual([]);
  });

  it('gives a start up that was asked for before the stop and only reaches the sandbox after', async () => {
    const { there, start } = await setup();
    const askedAt = Date.now() - 5;
    await there.stopApps('project-stop');
    await expect(start({ askedAt })).rejects.toThrow(/stopped while it was starting/u);
  });

  it('marks a sandbox that is still being created', async () => {
    const { there, start, machine } = await setup();
    const askedAt = Date.now() - 5;
    machine.pending = true;
    const before = machine.commands.length;
    expect(await there.stopApps('project-stop')).toBe(0);
    expect(machine.commands).toHaveLength(before);
    machine.pending = false;
    await expect(start({ askedAt })).rejects.toThrow(/stopped while it was starting/u);
  });

  it('does not wait for an install when it is stopped on the same instance', async () => {
    const { here, start, machine } = await setup();
    let installing!: () => void;
    const reached = new Promise<void>((resolve) => (installing = resolve));
    machine.onRun = ({ args, signal }) => {
      if (args[0] !== 'install') return;
      installing();
      // Runs for as long as nobody gives it up.
      return new Promise((_resolve, reject) =>
        signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    };
    const starting = start();
    starting.catch(() => undefined);
    await reached;
    await here.stopApps('project-stop');
    await expect(starting).rejects.toThrow(/stopped while it was starting/u);
  });

  it('ends the app before its folder is replaced', async () => {
    const { here, sandbox, start, machine } = await setup();
    await start();
    const removedWhileRunning: string[] = [];
    const remove = machine.remove.bind(machine);
    machine.remove = async (path) => {
      if (machine.process !== null) removedWhileRunning.push(path);
      await remove(path);
    };
    await here.syncCanonicalWorkspace({ sandbox, ...identity, ...revision, files: source });
    expect(removedWhileRunning).toEqual([]);
    expect(machine.process).toBeNull();
  });

  it('forgets a sandbox that has ended, and never runs anything in it', async () => {
    const { factory, here, sandbox, start, machine } = await setup();
    await start();
    machine.stopped = true;
    expect(await here.runningApps('project-stop')).toEqual([]);
    expect(await here.stopApps('project-stop')).toBe(0);
    await expect(here.destroy(sandbox)).resolves.toBeUndefined();
    const next = await here.ensurePrototypeSession(identity);
    expect(next.id).not.toBe(sandbox.id);
    // Its time is known from the start, so nobody has to ask.
    factory.machines[1]!.expiresAt = Date.now() - 1;
    expect((await here.ensurePrototypeSession(identity)).id).not.toBe(next.id);
  });

  it('ends every sandbox of a project, and says when one is left', async () => {
    const { factory, there, machine } = await setup();
    await there.ensurePrototypeSession({ ...identity, sessionId: 'agent' });
    machine.stop = async () => {
      throw new Error('the service did not answer');
    };
    await expect(there.stopPrototypeSession('project-stop')).rejects.toThrow(/did not answer/u);
    expect(factory.machines[1]!.stopped).toBe(true);
    delete (machine as { stop?: unknown }).stop;
    await there.stopPrototypeSession('project-stop');
    expect(factory.machines.every(({ stopped }) => stopped)).toBe(true);
  });

  it('says what a development server shows now, and builds its plan from the prepared source', async () => {
    const { here, there, sandbox, start } = await setup();
    await start();
    const edit = (path: string, content: string) => ({
      path,
      expectedSha256: sha(source.find((file) => file.path === path)!.content),
      content,
    });
    const shown = 'export default function App(){return <main>edited</main>}\n';
    await here.editWorkingTree({ sandbox, ...revision, edits: [edit('src/App.tsx', shown)] });
    const draft = source.map((file) =>
      file.path === 'src/App.tsx' ? { ...file, content: shown } : file,
    );
    for (const instance of [here, there])
      expect((await instance.runningApps('project-stop'))[0]!.sourceFingerprint).toBe(
        workspaceFingerprintFor(draft),
      );
    await here.editWorkingTree({
      sandbox,
      ...revision,
      edits: [edit('package.json', JSON.stringify({ scripts: { preview: 'vite preview' } }))],
    });
    await start();
    const launched = (await here.runningApps('project-stop')).length;
    expect(launched).toBe(1);
  });
});
