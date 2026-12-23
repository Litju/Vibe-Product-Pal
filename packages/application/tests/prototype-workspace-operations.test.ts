import { describe, expect, it, vi } from 'vitest';
import {
  CanonicalProjectService,
  PrototypeApplicationService,
  sha256FileContent,
  type CanonicalProjectRecord,
  type CanonicalSourceFile,
  type ExecutionSandboxPort,
  type ProjectRepository,
  type ProjectRepositoryResult,
  type SandboxHandle,
  type SandboxWorkingTreeDiff,
} from '../src';
import {
  createProductPrototypeArtifact,
  editArenaWorking,
  productPrototypeArtifactAsJson,
  sha256Text,
} from '@vibeproductpal/domain';
import { workspaceFingerprintFor } from '../src/execution-sandbox-port';
import { ProductPalMemoryServiceV1 } from '../src/product-pal-v1';

const projectId = 'prototype-application-project';
const timestamp = '2026-08-12T00:00:00.000Z';

const repositoryFailure = <T>(message: string): ProjectRepositoryResult<T> => ({
  ok: false,
  error: { code: 'STORAGE_FAILURE', message },
});

class InMemoryProjectRepository implements ProjectRepository {
  public record: CanonicalProjectRecord | null = null;
  public persistCount = 0;
  public failWrites = false;

  public async read(id: string): Promise<ProjectRepositoryResult<CanonicalProjectRecord | null>> {
    if (this.record !== null && this.record.project.projectId !== id)
      return repositoryFailure('The project does not exist.');
    return { ok: true, value: this.record };
  }

  public async persist(record: CanonicalProjectRecord): Promise<ProjectRepositoryResult<true>> {
    this.persistCount += 1;
    if (this.failWrites) return repositoryFailure('The repository write failed.');
    this.record = record;
    return { ok: true, value: true };
  }
}

class FakeExecutionSandbox implements ExecutionSandboxPort {
  public readonly sandbox: SandboxHandle = {
    id: 'sandbox-prototype-1',
    projectId,
    sessionId: 'session-1',
    kind: 'prototype',
    canonicalRevision: null,
    workspaceFingerprint: null,
  };
  public readonly files = new Map<string, string>();
  private readonly base = new Map<string, string>();

  public async probe() {
    return { ok: true, backend: 'fake', detail: 'test' } as const;
  }

  public async ensurePrototypeSession(input: {
    readonly projectId: string;
    readonly sessionId: string;
  }) {
    if (input.projectId !== projectId || input.sessionId !== this.sandbox.sessionId)
      throw new Error('sandbox identity mismatch');
    return this.sandbox;
  }

  public async syncCanonicalWorkspace(input: {
    readonly sandbox: SandboxHandle;
    readonly projectId: string;
    readonly canonicalRevision: number;
    readonly workspaceFingerprint: string;
    readonly files: readonly CanonicalSourceFile[];
  }): Promise<void> {
    this.files.clear();
    this.base.clear();
    for (const file of input.files) {
      this.files.set(file.path, file.content);
      this.base.set(file.path, file.content);
    }
    this.sandbox.canonicalRevision = input.canonicalRevision;
    this.sandbox.workspaceFingerprint = input.workspaceFingerprint;
  }

  public async executeTask(input: Parameters<ExecutionSandboxPort['executeTask']>[0]) {
    return {
      ok: true,
      task: input.task.task,
      canonicalRevision: input.canonicalRevision,
      workspaceFingerprint: input.workspaceFingerprint,
      exitCode: 0,
      output: 'ok',
      timedOut: false,
    } as const;
  }

  public async preview() {
    return { status: 'running', url: 'http://127.0.0.1:4173' } as const;
  }

  public async runningApps() {
    return [];
  }

  public async stopApps() {
    return 0;
  }

  public async readDiagnostics() {
    return {
      status: 'idle' as const,
      canonicalRevision: this.sandbox.canonicalRevision,
      workspaceFingerprint: this.sandbox.workspaceFingerprint,
      lines: [],
    };
  }

  public async inspectWorkingTree(
    input: Parameters<ExecutionSandboxPort['inspectWorkingTree']>[0],
  ) {
    if (input.request.operation === 'read_many')
      return input.request.paths.flatMap((path) => {
        const content = this.files.get(path);
        return content === undefined ? [] : [{ path, content }];
      });
    if (input.request.operation !== 'read') return [];
    const content = this.files.get(input.request.path);
    return content === undefined ? [] : [{ path: input.request.path, content }];
  }

  public async editWorkingTree(
    input: Parameters<ExecutionSandboxPort['editWorkingTree']>[0],
  ): Promise<void> {
    for (const edit of input.edits) {
      const current = this.files.get(edit.path);
      const hash = current === undefined ? null : sha256FileContent(current);
      if (hash !== edit.expectedSha256) throw new Error('sandbox edit base hash is stale');
      if (edit.content === null) this.files.delete(edit.path);
      else this.files.set(edit.path, edit.content);
    }
  }

  public async extractWorkingTreeDiff(
    input: Parameters<ExecutionSandboxPort['extractWorkingTreeDiff']>[0],
  ): Promise<SandboxWorkingTreeDiff> {
    const paths = [...new Set([...this.base.keys(), ...this.files.keys()])].sort();
    return {
      projectId,
      sandboxSessionId: this.sandbox.id,
      baseCanonicalRevision: input.canonicalRevision,
      baseWorkspaceFingerprint: input.workspaceFingerprint,
      files: paths.flatMap((path) => {
        const base = this.base.get(path) ?? null;
        const content = this.files.get(path) ?? null;
        if (base === content) return [];
        return [
          {
            path,
            baseSha256: base === null ? null : sha256FileContent(base),
            currentSha256: content === null ? null : sha256FileContent(content),
            content,
          },
        ];
      }),
    };
  }

  public async qualifyExport() {
    return {
      ok: true,
      canonicalRevision: 0,
      workspaceFingerprint: '',
      checks: [],
      manifestSha256: 'test',
      destroyed: true,
    } as const;
  }

  public async stopPrototypeSession(): Promise<void> {}
  public async destroy(): Promise<void> {}
}

const createFixture = async () => {
  const repository = new InMemoryProjectRepository();
  const memory = new ProductPalMemoryServiceV1({ now: () => timestamp });
  const canonical = new CanonicalProjectService(repository, {
    now: () => timestamp,
    createProductPal: (id) => memory.create(id),
  });
  const opened = await canonical.open(projectId);
  if (!opened.ok) throw new Error('fixture open failed');
  const artifact = createProductPrototypeArtifact(projectId, 'design-1');
  const product = editArenaWorking(
    { ...opened.value.project, activeArena: 'Product' },
    projectId,
    'Product',
    productPrototypeArtifactAsJson(artifact),
    0,
    'user-manual',
    timestamp,
  );
  if (!product.ok) throw new Error('fixture product failed');
  repository.record = { ...opened.value, project: product.value.project };
  const execution = new FakeExecutionSandbox();
  const service = new PrototypeApplicationService(canonical, execution, { now: () => timestamp });
  return { repository, service, execution };
};

const context = (
  overrides: Partial<Parameters<PrototypeApplicationService['savePrototypeSource']>[0]> = {},
) => ({
  projectId,
  commandId: 'prototype-command-1',
  idempotencyKey: 'prototype-command-1',
  sessionId: 'session-1',
  expectedWorkingRevision: 1,
  authority: { classification: 'user-directed' as const, sourceUserInstructionId: 'instruction-1' },
  ...overrides,
});

type SourceFile = { readonly path: string; readonly content: string; readonly language: string };
const productSource = (repository: InMemoryProjectRepository) => {
  const payload = repository.record!.project.arenas.Product.workingState!.payload as unknown as {
    source: {
      files: SourceFile[];
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
    };
  };
  return payload.source;
};
const contentOf = (repository: InMemoryProjectRepository, path: string) =>
  productSource(repository).files.find((file) => file.path === path)?.content;

describe('PrototypeApplicationService WorkspaceTree operations', () => {
  it('regression: a new file created through a patch is accepted, not rejected', async () => {
    const { repository, service, execution } = await createFixture();
    const patched = await service.patchPrototypeWorkingTree({
      ...context({ authority: { classification: 'agent-initiated' } }),
      operations: [
        {
          type: 'create',
          path: 'src/features/cart/Cart.tsx',
          content: 'export const Cart = () => null;\n',
        },
      ],
    });
    expect(patched).toMatchObject({ success: true });
    if (!patched.success) return;
    expect(patched.data.promotion.diff.files).toEqual([
      expect.objectContaining({
        path: 'src/features/cart/Cart.tsx',
        baseSha256: null,
        content: 'export const Cart = () => null;\n',
      }),
    ]);
    expect(execution.files.get('src/features/cart/Cart.tsx')).toContain('Cart');
    expect(repository.persistCount).toBe(1);
  });

  it('creates, edits, renames across directories and deletes through one save, then reads back', async () => {
    const { repository, service } = await createFixture();
    const utilHash = sha256Text(contentOf(repository, 'src/product.ts')!);
    const appHash = sha256Text(contentOf(repository, 'src/App.tsx')!);
    const saved = await service.savePrototypeSource({
      ...context(),
      operations: [
        { type: 'create', path: 'src/features/cart/Cart.tsx', content: 'export const Cart = 1;\n' },
        {
          type: 'modify',
          path: 'src/App.tsx',
          baseSha256: appHash,
          content: 'export default 2;\n',
        },
        {
          type: 'rename',
          path: 'src/product.ts',
          to: 'src/model/product.ts',
          baseSha256: utilHash,
        },
        {
          type: 'delete',
          path: 'tests/product.test.ts',
          baseSha256: sha256Text(contentOf(repository, 'tests/product.test.ts')!),
        },
      ],
    });
    expect(saved).toMatchObject({ success: true, workingRevision: 2 });
    const paths = productSource(repository).files.map((file) => file.path);
    expect(paths).toContain('src/features/cart/Cart.tsx');
    expect(paths).toContain('src/model/product.ts');
    expect(paths).not.toContain('src/product.ts');
    expect(paths).not.toContain('tests/product.test.ts');
    expect(contentOf(repository, 'src/App.tsx')).toBe('export default 2;\n');
    expect(
      productSource(repository).files.find((file) => file.path === 'src/features/cart/Cart.tsx')
        ?.language,
    ).toBe('tsx');

    // Reload readback: a fresh canonical read sees the same tree and fingerprint.
    const reloaded = await service.inspectPrototypeRuntime({
      ...context({ expectedWorkingRevision: 2, commandId: 'reload', idempotencyKey: 'reload' }),
    });
    expect(reloaded).toMatchObject({ success: true, canonicalRevision: 2, workingRevision: 2 });
    expect(repository.record?.project.revision).toBe(2);
  });

  it('a save that changes package.json resynchronizes scripts and dependencies', async () => {
    const { repository, service } = await createFixture();
    const manifest = contentOf(repository, 'package.json')!;
    const parsed = JSON.parse(manifest) as Record<string, unknown>;
    const next = JSON.stringify(
      {
        ...parsed,
        scripts: { ...(parsed.scripts as object), lint: 'echo lint' },
        dependencies: { react: '19.2.0', zod: '4.4.3' },
      },
      null,
      2,
    );
    const saved = await service.savePrototypeSource({
      ...context(),
      operations: [
        { type: 'modify', path: 'package.json', baseSha256: sha256Text(manifest), content: next },
      ],
    });
    expect(saved).toMatchObject({ success: true });
    expect(productSource(repository).scripts.lint).toBe('echo lint');
    expect(productSource(repository).dependencies.zod).toBe('4.4.3');
  });

  it('rejects invalid package.json JSON as INVALID_OPERATION and changes nothing', async () => {
    const { repository, service } = await createFixture();
    const before = repository.record;
    const manifest = contentOf(repository, 'package.json')!;
    const saved = await service.savePrototypeSource({
      ...context(),
      operations: [
        {
          type: 'modify',
          path: 'package.json',
          baseSha256: sha256Text(manifest),
          content: '{ not json',
        },
      ],
    });
    expect(saved).toMatchObject({ success: false, error: { code: 'INVALID_OPERATION' } });
    expect(repository.record).toBe(before);
  });

  it('rejects deleting the entrypoint', async () => {
    const { repository, service } = await createFixture();
    const main = contentOf(repository, 'src/main.tsx')!;
    const saved = await service.savePrototypeSource({
      ...context(),
      operations: [{ type: 'delete', path: 'src/main.tsx', baseSha256: sha256Text(main) }],
    });
    expect(saved).toMatchObject({ success: false, error: { code: 'INVALID_OPERATION' } });
    expect(productSource(repository).files.map((file) => file.path)).toContain('src/main.tsx');
  });

  it('rejects each protocol violation with its typed WorkspaceError code and changes nothing', async () => {
    const { repository, service } = await createFixture();
    const before = repository.record;
    const app = contentOf(repository, 'src/App.tsx')!;
    const cases: Array<{ operations: never; code: string }> = [
      {
        operations: [{ type: 'create', path: '../escape.ts', content: '' }] as never,
        code: 'INVALID_PATH',
      },
      {
        operations: [{ type: 'create', path: '.env', content: 'X=1' }] as never,
        code: 'RESERVED_PATH',
      },
      {
        operations: [{ type: 'create', path: 'src/a.png', content: '' }] as never,
        code: 'UNSUPPORTED_FILE_TYPE',
      },
      {
        operations: [
          { type: 'create', path: 'src/k.ts', content: '-----BEGIN PRIVATE KEY-----\nx' },
        ] as never,
        code: 'SECRET_CONTENT',
      },
      {
        operations: [{ type: 'create', path: 'src/app.tsx', content: '' }] as never,
        code: 'PATH_COLLISION',
      },
      {
        operations: [
          { type: 'modify', path: 'src/App.tsx', baseSha256: 'a'.repeat(64), content: 'x' },
        ] as never,
        code: 'STALE_BASE',
      },
      {
        operations: [{ type: 'delete', path: 'src/none.ts', baseSha256: 'a'.repeat(64) }] as never,
        code: 'TARGET_NOT_FOUND',
      },
      {
        operations: [
          { type: 'modify', path: 'src/App.tsx', baseSha256: sha256Text(app), content: 'x' },
          { type: 'delete', path: 'src/App.tsx', baseSha256: sha256Text(app) },
        ] as never,
        code: 'CONFLICTING_OPERATIONS',
      },
      { operations: [{ type: 'move', path: 'src/App.tsx' }] as never, code: 'MALFORMED_OPERATION' },
    ];
    for (const [index, item] of cases.entries()) {
      const saved = await service.savePrototypeSource({
        ...context({ commandId: `reject-${index}`, idempotencyKey: `reject-${index}` }),
        operations: item.operations,
      });
      expect(saved, item.code).toMatchObject({
        success: false,
        error: { workspaceCode: item.code },
      });
    }
    expect(repository.record).toBe(before);
  });

  it('is atomic: one bad operation in a batch leaves the canonical record untouched', async () => {
    const { repository, service } = await createFixture();
    const before = repository.record;
    const persisted = repository.persistCount;
    const saved = await service.savePrototypeSource({
      ...context(),
      operations: [
        { type: 'create', path: 'src/good.ts', content: 'export {};\n' },
        { type: 'create', path: 'src/bad.png', content: 'x' },
      ] as never,
    });
    expect(saved).toMatchObject({
      success: false,
      error: { workspaceCode: 'UNSUPPORTED_FILE_TYPE' },
    });
    expect(repository.record).toBe(before);
    expect(repository.persistCount).toBe(persisted);
  });

  it('enforces the operation budget at the service boundary', async () => {
    const { service } = await createFixture();
    const operations = Array.from({ length: 61 }, (_, index) => ({
      type: 'create' as const,
      path: `src/gen${index}.ts`,
      content: '',
    }));
    expect(await service.savePrototypeSource({ ...context(), operations })).toMatchObject({
      success: false,
      error: { code: 'INVALID_OPERATION' },
    });
  });

  it('refuses the legacy files form and the operations form together', async () => {
    const { service } = await createFixture();
    expect(
      await service.patchPrototypeWorkingTree({
        ...context(),
        files: [{ path: 'src/App.tsx', patch: 'x' }],
        operations: [{ type: 'create', path: 'src/b.ts', content: '' }],
      }),
    ).toMatchObject({ success: false, error: { code: 'INVALID_OPERATION' } });
  });

  it('replays an identical save idempotently without a second write', async () => {
    const { repository, service } = await createFixture();
    const input = {
      ...context({ commandId: 'replay', idempotencyKey: 'replay' }),
      operations: [{ type: 'create' as const, path: 'src/replay.ts', content: 'export {};\n' }],
    };
    const first = await service.savePrototypeSource(input);
    const writes = repository.persistCount;
    const second = await service.savePrototypeSource(input);
    expect(second).toEqual(first);
    expect(repository.persistCount).toBe(writes);
  });

  it('lets a prepared change be corrected before it is approved, then promotes all of it', async () => {
    const { repository, service } = await createFixture();
    const patch = (id: string, operations: readonly unknown[]) =>
      service.patchPrototypeWorkingTree({
        ...context({ commandId: id, idempotencyKey: id }),
        operations: operations as never,
      });
    const first = await patch('draft-1', [
      { type: 'create', path: 'src/panel.ts', content: 'export const a = 1;\n' },
    ]);
    expect(first.success).toBe(true);

    // The hash a reader is given for the draft is the one the next edit must name.
    const read = await service.inspectPrototype({
      ...context({ commandId: 'draft-read', idempotencyKey: 'draft-read' }),
      request: { operation: 'read', path: 'src/panel.ts' },
    });
    expect(JSON.stringify(read)).toContain('export const a = 1;');
    const second = await patch('draft-2', [
      {
        type: 'modify',
        path: 'src/panel.ts',
        baseSha256: sha256Text('export const a = 1;\n'),
        content: 'export const a = 2;\n',
      },
    ]);
    expect(second.success).toBe(true);

    const stale = await patch('draft-stale', [
      {
        type: 'modify',
        path: 'src/panel.ts',
        baseSha256: sha256Text('export const a = 1;\n'),
        content: 'export const a = 3;\n',
      },
    ]);
    expect(stale.success).toBe(false);

    const third = await patch('draft-3', [
      { type: 'create', path: 'src/other.ts', content: 'export {};\n' },
    ]);
    if (!third.success) throw new Error(third.error.message);
    expect(third.data.promotion.diff.files.map((file) => file.path).sort()).toEqual([
      'src/other.ts',
      'src/panel.ts',
    ]);
    // Nothing is saved until the whole draft is approved.
    expect(contentOf(repository, 'src/panel.ts')).toBeUndefined();
    const promoted = await service.promotePrototypeDiff({
      ...context({ commandId: 'draft-promote', idempotencyKey: 'draft-promote' }),
      promotion: third.data.promotion,
    });
    expect(promoted.success).toBe(true);
    expect(contentOf(repository, 'src/panel.ts')).toBe('export const a = 2;\n');
    expect(contentOf(repository, 'src/other.ts')).toBe('export {};\n');
  });

  it('reads several files at once and answers for each one, missing or not', async () => {
    const { service } = await createFixture();
    const read = await service.inspectPrototype({
      ...context({ commandId: 'many', idempotencyKey: 'many' }),
      request: { operation: 'read_many', paths: ['package.json', 'src/none.ts', 'src/App.tsx'] },
    });
    if (!read.success) throw new Error(read.error.message);
    expect(read.data).toMatchObject([
      { path: 'package.json', content: expect.stringContaining('scripts') },
      { path: 'src/none.ts', error: expect.any(String) },
      { path: 'src/App.tsx', content: expect.any(String) },
    ]);
    const tooMany = await service.inspectPrototype({
      ...context({ commandId: 'too-many', idempotencyKey: 'too-many' }),
      request: {
        operation: 'read_many',
        paths: Array.from({ length: 21 }, (_, index) => `f${index}`),
      },
    });
    expect(tooMany.success).toBe(false);
  });

  it('holds every way of saving to the same path, secret and size rules', async () => {
    const { repository, service } = await createFixture();
    const before = repository.record;
    const files = productSource(repository).files.map(({ path, content }) => ({ path, content }));
    const fingerprint = workspaceFingerprintFor(files);
    const promotion = (path: string, content: string) => ({
      projectId,
      sandboxSessionId: 'sandbox-prototype-1',
      baseCanonicalRevision: before!.project.revision,
      baseWorkingRevision: 1,
      baseWorkspaceFingerprint: fingerprint,
      diff: {
        projectId,
        sandboxSessionId: 'sandbox-prototype-1',
        baseCanonicalRevision: before!.project.revision,
        baseWorkspaceFingerprint: fingerprint,
        files: [{ path, baseSha256: null, currentSha256: sha256Text(content), content }],
      },
    });
    const bad: [string, string][] = [
      ['.env', 'A=1'],
      ['node_modules/evil/index.js', 'x'],
      ['.git/config', 'x'],
      ['payload.exe', 'x'],
      ['src/key.ts', `const k = 'sk-${'a'.repeat(30)}';`],
      ['src/big.ts', 'x'.repeat(600_000)],
    ];
    for (const [index, [path, content]] of bad.entries())
      for (const save of ['promotePrototypeDiff', 'approvePrototypeDiff'] as const) {
        const id = `bad-${save}-${index}`;
        const result = await service[save]({
          ...context({ commandId: id, idempotencyKey: id }),
          promotion: promotion(path, content),
        });
        expect(result.success, `${save} ${path}`).toBe(false);
      }
    expect(repository.record).toBe(before);
    const good = await service.approvePrototypeDiff({
      ...context({ commandId: 'good', idempotencyKey: 'good' }),
      promotion: promotion('src/fine.ts', 'export {};'),
    });
    expect(good.success).toBe(true);
  });

  it('saves a file when this computer cannot run a sandbox at all', async () => {
    const { repository, service, execution } = await createFixture();
    vi.spyOn(execution, 'ensurePrototypeSession').mockRejectedValue(new Error('no sandbox here'));
    const saved = await service.savePrototypeSource({
      ...context(),
      operations: [{ type: 'create', path: 'src/kept.ts', content: 'export {};' }],
    });
    expect(saved.success).toBe(true);
    expect(contentOf(repository, 'src/kept.ts')).toBe('export {};');
  });

  describe('checks', () => {
    const run = (service: PrototypeApplicationService, id: string) =>
      service.checkPrototype(context({ commandId: id, idempotencyKey: id }));
    const tasksOf = (spy: { mock: { calls: { task: { task: string } }[][] } }) =>
      spy.mock.calls.map(([input]) => input!.task.task);

    it('runs every defined check, then reuses the passes only for the very same source', async () => {
      const { service, execution } = await createFixture();
      const executed = vi.spyOn(execution, 'executeTask');
      const first = await run(service, 'checks-1');
      expect(first).toMatchObject({ success: true, data: { ok: true, notRun: [] } });
      expect(tasksOf(executed as never)).toEqual([
        'lock_dependencies',
        'install_dependencies',
        'typecheck',
        'test',
        'build',
      ]);

      executed.mockClear();
      const again = await run(service, 'checks-2');
      expect(executed).not.toHaveBeenCalled();
      if (!again.success) throw new Error(again.error.message);
      expect(again.data.checks.every(({ reused }) => reused === true)).toBe(true);
      expect(again.data.checks[0]!.output).toContain('not run again');

      const patched = await service.patchPrototypeWorkingTree({
        ...context({ commandId: 'checks-patch', idempotencyKey: 'checks-patch' }),
        operations: [{ type: 'create', path: 'src/new.ts', content: 'export {};\n' }],
      });
      if (!patched.success) throw new Error(patched.error.message);
      await run(service, 'checks-3');
      expect(tasksOf(executed as never)).toContain('test');

      // Saving the checked draft changes no byte of it, so its passes still count.
      const promoted = await service.promotePrototypeDiff({
        ...context({ commandId: 'checks-promote', idempotencyKey: 'checks-promote' }),
        promotion: patched.data.promotion,
      });
      expect(promoted.success).toBe(true);
      executed.mockClear();
      const saved = await service.checkPrototype(
        context({
          commandId: 'checks-4',
          idempotencyKey: 'checks-4',
          expectedWorkingRevision: 2,
        }),
      );
      expect(saved).toMatchObject({ success: true, data: { ok: true, notRun: [] } });
      expect(executed).not.toHaveBeenCalled();
    });

    it('stops at a failure, names what did not run and never remembers the failure as a pass', async () => {
      const { service, execution } = await createFixture();
      const real = execution.executeTask.bind(execution);
      const executed = vi
        .spyOn(execution, 'executeTask')
        .mockImplementation(async (input) =>
          input.task.task === 'test'
            ? ({ ...(await real(input)), ok: false, exitCode: 1 } as never)
            : real(input),
        );
      const first = await run(service, 'fail-1');
      expect(first).toMatchObject({ success: true, data: { ok: false, notRun: ['build'] } });
      executed.mockClear();
      await run(service, 'fail-2');
      expect(tasksOf(executed as never)).toEqual([
        'lock_dependencies',
        'install_dependencies',
        'test',
      ]);
    });

    it('does not count a check that rewrote the source it was checking', async () => {
      const { service, execution } = await createFixture();
      const real = execution.executeTask.bind(execution);
      let turn = 0;
      const executed = vi.spyOn(execution, 'executeTask').mockImplementation(async (input) => {
        if (input.task.task === 'typecheck')
          await execution.editWorkingTree({
            ...input,
            edits: [{ path: `src/made-${(turn += 1)}.ts`, expectedSha256: null, content: 'x' }],
          });
        return real(input);
      });
      const task = (id: string) =>
        service.executePrototype({
          ...context({ commandId: id, idempotencyKey: id }),
          task: { task: 'typecheck' },
        });
      await task('rewrite-1');
      await task('rewrite-2');
      expect(executed).toHaveBeenCalledTimes(2);
    });

    it('stores what each check found with the project, bound to its source', async () => {
      const { service, repository } = await createFixture();
      await run(service, 'stored-1');
      const source = productSource(repository).files.map(({ path, content }) => ({
        path,
        content,
      }));
      expect(repository.record?.checkReceipts?.map(({ task, ok }) => [task, ok])).toEqual([
        ['typecheck', true],
        ['test', true],
        ['build', true],
      ]);
      for (const receipt of repository.record?.checkReceipts ?? [])
        expect(receipt).toMatchObject({
          exitCode: 0,
          durationMs: expect.any(Number),
          sourceFingerprint: workspaceFingerprintFor(source),
        });
      // A later save keeps them; they stay readable but no longer describe the new source.
      const revision = repository.record!.project.revision;
      const saved = await service.savePrototypeSource({
        ...context({ commandId: 'stored-2', idempotencyKey: 'stored-2' }),
        operations: [{ type: 'create', path: 'src/later.ts', content: 'export {};' }],
      });
      expect(saved.success).toBe(true);
      expect(repository.record!.project.revision).toBe(revision + 1);
      expect(repository.record?.checkReceipts).toHaveLength(3);
    });

    it('really runs a check a person asked for, even when it passed before', async () => {
      const { service, execution, repository } = await createFixture();
      await run(service, 'person-1');
      const executed = vi.spyOn(execution, 'executeTask');
      const source = productSource(repository).files.map(({ path, content }) => ({
        path,
        content,
      }));
      const result = await service.executePrototype({
        ...context({ commandId: 'person-2', idempotencyKey: 'person-2' }),
        task: { task: 'test' },
        expectedSourceFingerprint: workspaceFingerprintFor(source),
      });
      expect(result.success).toBe(true);
      expect(executed).toHaveBeenCalledTimes(1);
    });
  });

  it('approves a prepared operations batch against the canonical base it names', async () => {
    const { repository, service } = await createFixture();
    const current = repository.record!.project.arenas.Product.workingState!.payload as unknown as {
      source: { files: readonly { path: string; content: string }[] };
    };
    const fingerprint = workspaceFingerprintFor(current.source.files);
    const approved = await service.approvePrototypeDiff({
      ...context({
        commandId: 'approve-ops',
        idempotencyKey: 'approve-ops',
        sessionId: 'web-prototype-session',
      }),
      promotion: {
        projectId,
        sandboxSessionId: 'sandbox-prototype-1',
        baseCanonicalRevision: 1,
        baseWorkingRevision: 1,
        baseWorkspaceFingerprint: fingerprint,
      },
      operations: [{ type: 'create', path: 'src/approved.ts', content: 'export {};\n' }],
    });
    expect(approved).toMatchObject({ success: true, canonicalRevision: 2, workingRevision: 2 });
    expect(contentOf(repository, 'src/approved.ts')).toBe('export {};\n');

    const stale = await service.approvePrototypeDiff({
      ...context({
        commandId: 'approve-stale',
        idempotencyKey: 'approve-stale',
        expectedWorkingRevision: 2,
        sessionId: 'web-prototype-session',
      }),
      promotion: {
        projectId,
        sandboxSessionId: 'sandbox-prototype-1',
        baseCanonicalRevision: 1,
        baseWorkingRevision: 1,
        baseWorkspaceFingerprint: fingerprint,
      },
      operations: [{ type: 'create', path: 'src/late.ts', content: '' }],
    });
    expect(stale).toMatchObject({ success: false, error: { code: 'STALE_REVISION' } });
  });

  it('denies cross-project use of a prepared batch', async () => {
    const { service } = await createFixture();
    const denied = await service.approvePrototypeDiff({
      ...context({ commandId: 'cross', idempotencyKey: 'cross' }),
      promotion: {
        projectId: 'another-prototype-project',
        sandboxSessionId: 'sandbox-prototype-1',
        baseCanonicalRevision: 1,
        baseWorkingRevision: 1,
        baseWorkspaceFingerprint: 'sha256:none',
      },
      operations: [{ type: 'create', path: 'src/x.ts', content: '' }],
    });
    expect(denied).toMatchObject({ success: false, error: { code: 'INVALID_OPERATION' } });
  });
});

describe('PrototypeApplicationService reload readback', () => {
  it('a fresh service over the persisted repository reads back the saved tree', async () => {
    const { repository, service } = await createFixture();
    const cartSource = 'export const Cart = () => null;\n';
    const saved = await service.savePrototypeSource({
      ...context(),
      operations: [
        { type: 'create', path: 'src/features/cart/Cart.tsx', content: cartSource },
        {
          type: 'rename',
          path: 'src/styles.css',
          to: 'src/theme/site.css',
          baseSha256: sha256Text(contentOf(repository, 'src/styles.css')!),
        },
      ],
    });
    expect(saved).toMatchObject({ success: true, canonicalRevision: 2 });

    const memory = new ProductPalMemoryServiceV1({ now: () => timestamp });
    const canonical = new CanonicalProjectService(repository, {
      now: () => timestamp,
      createProductPal: (id) => memory.create(id),
    });
    const freshSandbox = new FakeExecutionSandbox();
    const reloaded = new PrototypeApplicationService(canonical, freshSandbox, {
      now: () => timestamp,
    });
    const read = await reloaded.inspectPrototype({
      ...context({
        expectedWorkingRevision: 2,
        commandId: 'reload-read',
        idempotencyKey: 'reload-read',
      }),
      request: { operation: 'read', path: 'src/features/cart/Cart.tsx' },
    });
    expect(read).toMatchObject({
      success: true,
      canonicalRevision: 2,
      data: [{ path: 'src/features/cart/Cart.tsx', content: cartSource }],
    });
    const moved = await reloaded.inspectPrototype({
      ...context({
        expectedWorkingRevision: 2,
        commandId: 'reload-moved',
        idempotencyKey: 'reload-moved',
      }),
      request: { operation: 'read', path: 'src/theme/site.css' },
    });
    expect(moved).toMatchObject({ success: true, data: [{ path: 'src/theme/site.css' }] });
    const gone = await reloaded.inspectPrototype({
      ...context({
        expectedWorkingRevision: 2,
        commandId: 'reload-gone',
        idempotencyKey: 'reload-gone',
      }),
      request: { operation: 'read', path: 'src/styles.css' },
    });
    expect(gone).toMatchObject({ success: true, data: [] });
  });
});
