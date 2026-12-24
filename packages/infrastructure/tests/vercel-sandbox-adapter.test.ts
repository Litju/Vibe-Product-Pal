import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { workspaceFingerprintFor, type CanonicalSourceFile } from '@vibeproductpal/application';
import {
  RemoteProductionSandboxBackend,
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
  public constructor(
    public readonly id: string,
    private readonly ports: readonly number[] = [],
  ) {}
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
  }) {
    this.commands.push(input);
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
  public domain(port: number) {
    // The real service has a route only for a port that was declared at creation.
    if (!this.ports.includes(port)) throw new Error(`No route for port ${port}`);
    return `https://sandbox.example.test:${port}`;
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
    this.machines.push(machine);
    return machine;
  }
  /** Sandboxes other server instances opened, by name. */
  public readonly elsewhere = new Map<string, { readonly exitCode: number; runs: number }>();
  public readonly prefixes: string[] = [];
  public async running(namePrefix: string) {
    this.prefixes.push(namePrefix);
    return [...this.elsewhere].map(([id, sandbox]) => ({
      id,
      run: async () => {
        sandbox.runs += 1;
        return sandbox.exitCode;
      },
    }));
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

  it('stops the app here and in sandboxes other server instances opened, creating none', async () => {
    const factory = new FakeFactory();
    const backend = new RemoteProductionSandboxBackend(factory);
    const source = files();
    const revision = {
      canonicalRevision: 1,
      workspaceFingerprint: workspaceFingerprintFor(source),
    };
    const identity = { projectId: 'project-stop', sessionId: 'session-1' };
    const sandbox = await backend.ensurePrototypeSession(identity);
    await backend.syncCanonicalWorkspace({ sandbox, ...identity, ...revision, files: source });
    await backend.preview({ sandbox, ...revision, action: 'start' });
    expect(await backend.runningApps('project-stop')).toMatchObject([
      { sandboxId: sandbox.id, sourceFingerprint: revision.workspaceFingerprint },
    ]);
    expect(await backend.runningApps('another')).toEqual([]);

    factory.elsewhere.set('remote-1', { exitCode: 0, runs: 0 });
    factory.elsewhere.set('serving', { exitCode: 0, runs: 0 });
    factory.elsewhere.set('idle', { exitCode: 3, runs: 0 });
    expect(await backend.stopApps('project-stop')).toBe(2);
    expect(factory.elsewhere.get('remote-1')!.runs).toBe(0);
    expect(await backend.runningApps('project-stop')).toEqual([]);
    expect(factory.machines).toHaveLength(1);
    expect(factory.machines[0]!.stopped).toBe(false);
    // The prefix finds this project's sandboxes and nobody else's.
    const name = (factory.inputs[0] as { readonly name: string }).name;
    expect(name.startsWith(factory.prefixes[0]!)).toBe(true);

    factory.elsewhere.set('broken', { exitCode: 1, runs: 0 });
    await expect(backend.stopApps('project-stop')).rejects.toThrow(/did not stop/u);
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
          tags: { owner: 'vpp', purpose: 'prototype' },
        }),
        expect.objectContaining({
          networkPolicy: 'deny-all',
          tags: { owner: 'vpp', purpose: 'export-cleanroom' },
        }),
      ]),
    );
  });
});
