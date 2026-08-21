import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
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
  public stopped = false;
  public constructor(public readonly id: string) {}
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
  public async mkdir() {}
  public async run(input: {
    readonly cmd: string;
    readonly args: readonly string[];
    readonly cwd: string;
    readonly timeoutMs: number;
    readonly detached?: boolean;
  }) {
    const relativeFiles = [...this.stored.keys()]
      .filter(
        (path) => path.startsWith(`${input.cwd}/`) && !path.endsWith('.vpp-sandbox-binding.json'),
      )
      .map((path) => `./${path.slice(input.cwd.length + 1)}`)
      .sort();
    const output =
      input.cmd === 'find'
        ? relativeFiles.join('\n')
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
    return `sandbox.example.test:${port}`;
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
    const machine = new FakeMachine(`remote-${this.machines.length + 1}`);
    this.machines.push(machine);
    return machine;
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
    expect((await backend.readDiagnostics({ sandbox, limit: 20 })).status).toBe('running');
    expect(JSON.stringify(factory.inputs)).not.toContain('secret');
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
