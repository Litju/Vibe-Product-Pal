import { describe, expect, it } from 'vitest';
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
} from '@vibeproductpal/domain';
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
  overrides: Partial<Parameters<PrototypeApplicationService['executePrototype']>[0]> = {},
) => ({
  projectId,
  commandId: 'prototype-command-1',
  idempotencyKey: 'prototype-command-1',
  sessionId: 'session-1',
  expectedWorkingRevision: 1,
  authority: { classification: 'user-directed' as const, sourceUserInstructionId: 'instruction-1' },
  ...overrides,
});

describe('PrototypeApplicationService', () => {
  it('saves without touching a sandbox, keeps saved state after a failure, then retries', async () => {
    const { repository, service, execution } = await createFixture();
    const before = repository.record;
    repository.failWrites = true;
    const input = {
      ...context(),
      files: [{ path: 'src/App.tsx', patch: 'export default function App() { return null; }' }],
    };
    expect(await service.savePrototypeSource(input)).toMatchObject({
      success: false,
      error: { code: 'PERSISTENCE_FAILED' },
    });
    expect(repository.record).toBe(before);
    expect(execution.files.get('src/App.tsx')).not.toBe(input.files[0]?.patch);
    repository.failWrites = false;
    expect(await service.savePrototypeSource(input)).toMatchObject({
      success: true,
      workingRevision: 2,
    });
    // The next command that needs the sandbox brings it up to the saved source first.
    expect(execution.files.get('src/App.tsx')).toBeUndefined();
    await service.inspectPrototypeRuntime({ ...context(), expectedWorkingRevision: 2 });
    expect(execution.files.get('src/App.tsx')).toBe(input.files[0]?.patch);
    const product = repository.record?.project.arenas.Product;
    expect(product?.currentAcceptedSnapshotId).toBeUndefined();
  });

  it('does not run canonical verification on a prepared and unapproved sandbox patch', async () => {
    const { service } = await createFixture();
    const patched = await service.patchPrototypeWorkingTree({
      ...context(),
      authority: { classification: 'agent-initiated' },
      files: [{ path: 'src/App.tsx', patch: 'export default function App() { return null; }' }],
    });
    if (!patched.success) throw new Error(patched.error.message);
    expect(
      await service.executePrototype({
        ...context(),
        task: { task: 'typecheck' },
        expectedSourceFingerprint: patched.workspaceFingerprint,
      }),
    ).toMatchObject({
      success: false,
      error: { code: 'CONFLICT' },
    });
  });

  it('keeps working-tree edits separate from canonical state until explicit promotion', async () => {
    const { repository, service, execution } = await createFixture();
    const before = repository.record!;
    const source = before.project.arenas.Product.workingState!.payload as unknown as {
      source: { files: readonly { path: string; content: string }[] };
    };
    const target = source.source.files.find(({ path }) => path === 'src/App.tsx')!;
    const patched = await service.patchPrototypeWorkingTree({
      ...context(),
      authority: { classification: 'agent-initiated' },
      files: [{ path: target.path, patch: `${target.content}\n// working-only\n` }],
    });

    expect(patched.success).toBe(true);
    expect(repository.record).toBe(before);
    expect(execution.files.get(target.path)).toContain('working-only');
    expect(repository.persistCount).toBe(1);
    if (!patched.success) return;
    const rejectedPromotion = await service.promotePrototypeDiff({
      ...context({
        authority: { classification: 'agent-initiated' },
        commandId: 'agent-promotion-attempt',
        idempotencyKey: 'agent-promotion-attempt',
      }),
      promotion: patched.data.promotion,
    });
    expect(rejectedPromotion).toMatchObject({
      success: false,
      error: { code: 'AUTHORITY_REJECTED' },
    });
    expect(repository.persistCount).toBe(1);
  });

  it('restores bytes left out of a promotion, and refuses a hash it did not prepare', async () => {
    const { repository, service } = await createFixture();
    const content = 'export default function App() { return null; }';
    const patched = await service.patchPrototypeWorkingTree({
      ...context(),
      files: [{ path: 'src/App.tsx', patch: content }],
    });
    if (!patched.success) throw new Error(patched.error.message);
    const { promotion } = patched.data;
    const named = (currentSha256: string | null) =>
      ({
        ...promotion,
        diff: {
          ...promotion.diff,
          files: promotion.diff.files.map(({ path, baseSha256 }) => ({
            path,
            baseSha256,
            currentSha256,
          })),
        },
      }) as unknown as typeof promotion;
    const promote = (id: string, value: typeof promotion) =>
      service.promotePrototypeDiff({
        ...context({ commandId: id, idempotencyKey: id }),
        promotion: value,
      });
    const before = repository.record;
    expect(await promote('forged', named('0'.repeat(64)))).toMatchObject({
      success: false,
      error: { code: 'CONFLICT' },
    });
    expect(repository.record).toBe(before);
    expect(await promote('named', named(promotion.diff.files[0]!.currentSha256))).toMatchObject({
      success: true,
      workingRevision: 2,
    });
    expect(JSON.stringify(repository.record)).toContain(content);
  });

  it('promotes through CanonicalProjectService exactly once and rejects stale bases', async () => {
    const { repository, service } = await createFixture();
    const source = repository.record!.project.arenas.Product.workingState!.payload as unknown as {
      source: { files: readonly { path: string; content: string }[] };
    };
    const target = source.source.files.find(({ path }) => path === 'src/App.tsx')!;
    const patched = await service.patchPrototypeWorkingTree({
      ...context(),
      files: [{ path: target.path, patch: `${target.content}\n// canonical\n` }],
    });
    if (!patched.success) throw new Error(patched.error.message);
    const promoted = await service.promotePrototypeDiff({
      ...context(),
      promotion: patched.data.promotion,
    });
    expect(promoted).toMatchObject({ success: true, canonicalRevision: 2, workingRevision: 2 });
    expect(repository.record?.project.revision).toBe(2);
    expect(repository.record?.history).toHaveLength(1);
    const writesAfterPromotion = repository.persistCount;
    const idempotent = await service.promotePrototypeDiff({
      ...context(),
      promotion: patched.data.promotion,
    });
    expect(idempotent).toEqual(promoted);
    expect(repository.persistCount).toBe(writesAfterPromotion);

    const stale = await service.promotePrototypeDiff({
      ...context({
        expectedWorkingRevision: 1,
        commandId: 'stale-command',
        idempotencyKey: 'stale-command',
      }),
      promotion: patched.data.promotion,
    });
    expect(stale).toMatchObject({ success: false, error: { code: 'STALE_REVISION' } });
    expect(repository.persistCount).toBe(writesAfterPromotion);
  });

  it('accepts explicit browser approval of the exact prepared diff without recreating its sandbox session', async () => {
    const { repository, service, execution } = await createFixture();
    const source = repository.record!.project.arenas.Product.workingState!.payload as unknown as {
      source: { files: readonly { path: string; content: string }[] };
    };
    const target = source.source.files.find(({ path }) => path === 'src/App.tsx')!;
    const patched = await service.patchPrototypeWorkingTree({
      ...context({ authority: { classification: 'agent-initiated' } }),
      files: [{ path: target.path, patch: `${target.content}\n// approved\n` }],
    });
    if (!patched.success) throw new Error(patched.error.message);

    const approved = await service.approvePrototypeDiff({
      ...context({ sessionId: 'web-prototype-session', commandId: 'browser-approval' }),
      promotion: patched.data.promotion,
    });
    expect(approved).toMatchObject({ success: true, canonicalRevision: 2, workingRevision: 2 });
    const committedSource = repository.record?.project.arenas.Product.workingState?.payload as {
      source: { files: readonly { path: string; content: string }[] };
    };
    expect(committedSource.source.files.find(({ path }) => path === target.path)?.content).toBe(
      `${target.content}\n// approved\n`,
    );
    expect(execution.sandbox.sessionId).toBe('session-1');

    const anotherProject = 'another-prototype-project';
    const otherApproval = await service.approvePrototypeDiff({
      ...context({ projectId: anotherProject, sessionId: 'web-prototype-session' }),
      promotion: {
        ...patched.data.promotion,
        projectId: anotherProject,
        diff: { ...patched.data.promotion.diff, projectId: anotherProject },
      },
    });
    expect(otherApproval).toMatchObject({ success: false, error: { code: 'PERSISTENCE_FAILED' } });
  });

  it('rejects browser approval when the prepared proposal content hash was changed', async () => {
    const { repository, service } = await createFixture();
    const source = repository.record!.project.arenas.Product.workingState!.payload as unknown as {
      source: { files: readonly { path: string; content: string }[] };
    };
    const target = source.source.files.find(({ path }) => path === 'src/App.tsx')!;
    const patched = await service.patchPrototypeWorkingTree({
      ...context({ authority: { classification: 'agent-initiated' } }),
      files: [{ path: target.path, patch: `${target.content}\n// approved\n` }],
    });
    if (!patched.success) throw new Error(patched.error.message);
    const tampered = {
      ...patched.data.promotion,
      diff: {
        ...patched.data.promotion.diff,
        files: patched.data.promotion.diff.files.map((file) => ({
          ...file,
          currentSha256: 'sha256:tampered',
        })),
      },
    };

    expect(await service.approvePrototypeDiff({ ...context(), promotion: tampered })).toMatchObject(
      { success: false, error: { code: 'INVALID_OPERATION' } },
    );
    expect(repository.persistCount).toBe(1);
  });

  it('does not report canonical success when repository persistence fails', async () => {
    const { repository, service } = await createFixture();
    const source = repository.record!.project.arenas.Product.workingState!.payload as unknown as {
      source: { files: readonly { path: string; content: string }[] };
    };
    const target = source.source.files.find(({ path }) => path === 'src/App.tsx')!;
    const patched = await service.patchPrototypeWorkingTree({
      ...context({ commandId: 'persistence-command', idempotencyKey: 'persistence-command' }),
      files: [{ path: target.path, patch: `${target.content}\n// not persisted\n` }],
    });
    if (!patched.success) throw new Error(patched.error.message);
    const before = repository.record;
    repository.failWrites = true;
    const promoted = await service.promotePrototypeDiff({
      ...context({ commandId: 'persistence-command', idempotencyKey: 'persistence-command' }),
      promotion: patched.data.promotion,
    });
    expect(promoted).toMatchObject({ success: false, error: { code: 'PERSISTENCE_FAILED' } });
    expect(repository.record).toBe(before);
  });
});
