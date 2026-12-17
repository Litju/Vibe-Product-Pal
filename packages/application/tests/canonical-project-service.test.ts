import { describe, expect, it } from 'vitest';
import {
  CanonicalProjectService,
  canonicalProjectFingerprint,
  type CanonicalProjectRecord,
  type ProjectRepository,
  type ProjectRepositoryResult,
} from '../src';
import { ProductPalMemoryServiceV1 } from '../src/product-pal-v1';
import {
  acceptArenaSnapshot,
  createProject,
  editArenaWorking,
  reopenArena,
  type JsonValue,
} from '@vibeproductpal/domain';

const projectId = 'project-1';
const initialTime = '2026-08-11T00:00:00.000Z';

const repositoryFailure = <T>(message: string): ProjectRepositoryResult<T> => ({
  ok: false,
  error: { code: 'STORAGE_FAILURE', message },
});

class InMemoryProjectRepository implements ProjectRepository {
  public record: CanonicalProjectRecord | null = null;
  public failWrites = false;
  public persistCount = 0;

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

const createService = (repository: InMemoryProjectRepository) => {
  const memory = new ProductPalMemoryServiceV1({ now: () => initialTime });
  return new CanonicalProjectService(repository, {
    now: () => initialTime,
    createProductPal: (id) => memory.create(id),
  });
};

const commitInput = (
  record: CanonicalProjectRecord,
  project: CanonicalProjectRecord['project'],
  history: readonly JsonValue[],
) => ({
  projectId,
  project,
  artifacts: record.artifacts,
  history,
  baseRevision: record.project.revision,
  baseFingerprint: canonicalProjectFingerprint(record),
  expectedRevision: project.revision,
});

describe('CanonicalProjectService', () => {
  it('opens a new project and returns the same canonical state on read', async () => {
    const repository = new InMemoryProjectRepository();
    const service = createService(repository);

    const opened = await service.open(projectId);
    expect(opened).toMatchObject({
      ok: true,
      value: {
        project: { projectId, revision: 0 },
        history: [],
        productPal: { identity: { projectId } },
      },
    });
    if (!opened.ok) return;

    expect(await service.read(projectId)).toEqual({ ok: true, value: opened.value });
  });

  it('accepts one canonical revision, preserves history and accepted snapshots, and rejects stale bases', async () => {
    const repository = new InMemoryProjectRepository();
    const service = createService(repository);
    const opened = await service.open(projectId);
    if (!opened.ok) throw new Error('fixture failed');

    const working = editArenaWorking(
      opened.value.project,
      projectId,
      'Brainstorm',
      { projectId, idea: 'A canonical idea' },
      0,
      'user-manual',
      '2026-08-11T00:01:00.000Z',
    );
    if (!working.ok) throw new Error('working fixture failed');
    const firstHistory = [{ historyId: 'history-1', toRevision: 1 }];
    const first = await service.commit(
      commitInput(opened.value, working.value.project, firstHistory as readonly JsonValue[]),
    );
    expect(first).toMatchObject({ ok: true, value: { canonicalRevision: 1, changed: true } });
    if (repository.record === null) throw new Error('canonical record missing');
    repository.record = { ...repository.record, library: { name: 'Route journal' } };

    const snapshot = acceptArenaSnapshot(
      working.value.project,
      projectId,
      'Brainstorm',
      1,
      'snapshot-1',
      '2026-08-11T00:02:00.000Z',
    );
    if (!snapshot.ok) throw new Error('snapshot fixture failed');
    const secondHistory = [...firstHistory, { historyId: 'history-2', toRevision: 2 }];
    const second = await service.commit(
      commitInput(
        { ...opened.value, project: working.value.project, history: firstHistory },
        snapshot.value.project,
        secondHistory as readonly JsonValue[],
      ),
    );
    expect(second).toMatchObject({ ok: true, value: { canonicalRevision: 2, changed: true } });

    const current = await service.read(projectId);
    expect(current).toMatchObject({
      ok: true,
      value: {
        project: {
          revision: 2,
          arenas: {
            Brainstorm: { currentAcceptedSnapshotId: 'snapshot-1' },
          },
        },
        history: secondHistory,
        library: { name: 'Route journal' },
      },
    });

    const stale = await service.commit(
      commitInput(opened.value, snapshot.value.project, secondHistory as readonly JsonValue[]),
    );
    expect(stale).toMatchObject({
      ok: false,
      error: { code: 'STALE_BASE_REVISION' },
    });
    expect(repository.record?.project.revision).toBe(2);
  });

  it('treats an identical same-revision commit as idempotent without another write', async () => {
    const repository = new InMemoryProjectRepository();
    const service = createService(repository);
    const opened = await service.open(projectId);
    if (!opened.ok) throw new Error('fixture failed');
    const writesBefore = repository.persistCount;

    const result = await service.commit(
      commitInput(opened.value, opened.value.project, opened.value.history),
    );

    expect(result).toMatchObject({ ok: true, value: { canonicalRevision: 0, changed: false } });
    expect(repository.persistCount).toBe(writesBefore);
  });

  it('rejects mismatched expected revisions and skipped canonical revisions', async () => {
    const repository = new InMemoryProjectRepository();
    const service = createService(repository);
    const opened = await service.open(projectId);
    if (!opened.ok) throw new Error('fixture failed');
    const candidate = { ...opened.value.project, revision: 2 };
    const writesBefore = repository.persistCount;

    const mismatchedExpectedRevision = await service.commit({
      ...commitInput(opened.value, candidate, []),
      expectedRevision: 1,
    });
    expect(mismatchedExpectedRevision).toMatchObject({
      ok: false,
      error: { code: 'EXPECTED_REVISION_MISMATCH' },
    });

    const skippedRevision = await service.commit(commitInput(opened.value, candidate, []));
    expect(skippedRevision).toMatchObject({
      ok: false,
      error: { code: 'REVISION_ADVANCE_INVALID' },
    });
    expect(repository.persistCount).toBe(writesBefore);
    expect(repository.record?.project.revision).toBe(0);
  });

  it('preserves downstream invalidation produced by a canonical domain transition', async () => {
    const repository = new InMemoryProjectRepository();
    const service = createService(repository);
    const opened = await service.open(projectId);
    if (!opened.ok) throw new Error('fixture failed');

    const systemProject = {
      ...opened.value.project,
      activeArena: 'System' as const,
    };
    const working = editArenaWorking(
      systemProject,
      projectId,
      'System',
      { projectId, system: 'A governed system' },
      0,
      'user-manual',
      '2026-08-11T00:05:00.000Z',
    );
    if (!working.ok) throw new Error('working fixture failed');
    const firstHistory = [{ historyId: 'history-system', toRevision: 1 }];
    const first = await service.commit(
      commitInput(opened.value, working.value.project, firstHistory as readonly JsonValue[]),
    );
    expect(first).toMatchObject({ ok: true, value: { canonicalRevision: 1 } });

    const reopened = reopenArena(
      working.value.project,
      projectId,
      'System',
      'Brainstorm',
      '2026-08-11T00:06:00.000Z',
    );
    if (!reopened.ok) throw new Error('reopen fixture failed');
    const secondHistory = [...firstHistory, { historyId: 'history-reopen', toRevision: 2 }];
    const second = await service.commit(
      commitInput(
        { ...opened.value, project: working.value.project, history: firstHistory },
        reopened.value.project,
        secondHistory as readonly JsonValue[],
      ),
    );

    expect(second).toMatchObject({ ok: true, value: { canonicalRevision: 2 } });
    expect(await service.read(projectId)).toMatchObject({
      ok: true,
      value: { project: { arenas: { System: { downstreamStatus: 'requires-review' } } } },
    });
  });

  it('does not report success or advance revision when persistence fails', async () => {
    const repository = new InMemoryProjectRepository();
    const service = createService(repository);
    const opened = await service.open(projectId);
    if (!opened.ok) throw new Error('fixture failed');
    repository.failWrites = true;

    const candidate = {
      ...opened.value.project,
      revision: 1,
      updatedAt: '2026-08-11T00:03:00.000Z',
    };
    const result = await service.commit(
      commitInput(opened.value, candidate, [{ historyId: 'failed-write' }]),
    );

    expect(result).toMatchObject({ ok: false, error: { code: 'REPOSITORY_FAILURE' } });
    expect(repository.record?.project.revision).toBe(0);
  });

  it('preserves canonical Product Pal memory across project commits and updates it through the service', async () => {
    const repository = new InMemoryProjectRepository();
    const service = createService(repository);
    const opened = await service.open(projectId);
    if (!opened.ok) throw new Error('fixture failed');
    const memory = new ProductPalMemoryServiceV1({ now: () => initialTime });

    const updatedMemory = await service.updateProductPal(
      projectId,
      (value) =>
        memory.appendTurn(value, {
          turnId: 'turn-1',
          projectId,
          arena: 'brainstorm',
          actor: 'user',
          content: 'Keep this memory.',
          status: 'completed',
        }).persistence,
    );
    expect(updatedMemory).toMatchObject({
      ok: true,
      value: { productPal: { conversation: [{ turnId: 'turn-1' }] } },
    });

    const candidate = {
      ...opened.value.project,
      revision: 1,
      updatedAt: '2026-08-11T00:04:00.000Z',
    };
    const committed = await service.commit(commitInput(opened.value, candidate, []));
    expect(committed).toMatchObject({
      ok: true,
      value: { record: { productPal: { conversation: [{ turnId: 'turn-1' }] } } },
    });
  });
});
