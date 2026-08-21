import { describe, expect, it } from 'vitest';
import {
  CanonicalProjectService,
  SemanticApplicationService,
  type CanonicalProjectRecord,
  type ProjectRepository,
  type ProjectRepositoryResult,
  type StartableArena,
} from '../src';
import { ProductPalMemoryServiceV1 } from '../src/product-pal-v1';
import {
  createDesignSceneArtifact,
  type AcceptedSnapshot,
  type Arena,
  type JsonValue,
} from '@vibeproductpal/domain';

const projectId = 'start-arena-project';
const timestamp = '2026-08-19T00:00:00.000Z';

class InMemoryProjectRepository implements ProjectRepository {
  public record: CanonicalProjectRecord | null = null;

  public async read(id: string): Promise<ProjectRepositoryResult<CanonicalProjectRecord | null>> {
    if (this.record !== null && this.record.project.projectId !== id)
      return { ok: false, error: { code: 'STORAGE_FAILURE', message: 'Wrong project.' } };
    return { ok: true, value: this.record };
  }

  public async persist(record: CanonicalProjectRecord): Promise<ProjectRepositoryResult<true>> {
    this.record = record;
    return { ok: true, value: true };
  }
}

const services = async () => {
  const repository = new InMemoryProjectRepository();
  const memory = new ProductPalMemoryServiceV1({ now: () => timestamp });
  const canonical = new CanonicalProjectService(repository, {
    now: () => timestamp,
    createProductPal: (id) => memory.create(id),
  });
  const opened = await canonical.open(projectId);
  if (!opened.ok) throw new Error('canonical fixture failed');
  const semantic = new SemanticApplicationService(canonical, { now: () => timestamp });
  return { repository, semantic, opened: opened.value };
};

const snapshot = (arena: Arena, id: string, payload: JsonValue): AcceptedSnapshot => ({
  id,
  projectId,
  arena,
  version: 1,
  sourceWorkingRevision: 1,
  acceptedAt: timestamp,
  origin: 'user-manual',
  dependencySnapshotIds: [],
  payload,
});

/** Puts a genuinely accepted snapshot on the predecessor and opens the arena. */
const withAccepted = (
  record: CanonicalProjectRecord,
  predecessor: Arena,
  accepted: AcceptedSnapshot | null,
  active: Arena,
): CanonicalProjectRecord => ({
  ...record,
  project: {
    ...record.project,
    activeArena: active,
    arenas: {
      ...record.project.arenas,
      ...(accepted === null
        ? {}
        : {
            [predecessor]: {
              ...record.project.arenas[predecessor],
              acceptedSnapshots: [accepted],
              currentAcceptedSnapshotId: accepted.id,
            },
          }),
    },
  },
});

const start = async (
  semantic: SemanticApplicationService,
  arena: StartableArena,
  commandId: string,
) =>
  semantic.startArena({
    projectId,
    commandId,
    idempotencyKey: commandId,
    expectedWorkingRevision: 0,
    arena,
    authority: {
      classification: 'user-directed',
      sourceUserInstructionId: `instruction-${commandId}`,
    },
  });

const brainstormAccepted = () =>
  snapshot('Brainstorm', 'B7', {
    decisions: [
      {
        id: 'product-direction',
        label: 'Product direction',
        value: 'Route operations for small climbing gyms',
        status: 'confirmed',
        lineage: [],
      },
    ],
    directions: [],
    unresolvedItems: [],
    contradictions: [],
  });

describe('starting a downstream arena', () => {
  it('refuses to start System until Brainstorm is genuinely accepted', async () => {
    const { repository, semantic, opened } = await services();
    repository.record = withAccepted(opened, 'Brainstorm', null, 'System');
    const result = await start(semantic, 'System', 'start-system-1');
    expect(result.success).toBe(false);
    expect(repository.record.project.arenas.System.workingState).toBeNull();
  });

  it('refuses to start Design until System is genuinely accepted', async () => {
    const { repository, semantic, opened } = await services();
    repository.record = withAccepted(opened, 'System', null, 'Design');
    const result = await start(semantic, 'Design', 'start-design-1');
    expect(result.success).toBe(false);
    expect(repository.record.project.arenas.Design.workingState).toBeNull();
  });

  it('refuses to build the Prototype until Design is genuinely accepted', async () => {
    const { repository, semantic, opened } = await services();
    repository.record = withAccepted(opened, 'Design', null, 'Product');
    const result = await start(semantic, 'Product', 'start-product-1');
    expect(result.success).toBe(false);
    expect(repository.record.project.arenas.Product.workingState).toBeNull();
  });

  it('derives System from the exact accepted Brainstorm snapshot', async () => {
    const { repository, semantic, opened } = await services();
    repository.record = withAccepted(opened, 'Brainstorm', brainstormAccepted(), 'System');
    const result = await start(semantic, 'System', 'start-system-2');
    expect(result.success).toBe(true);
    const payload = repository.record.project.arenas.System.workingState?.payload as {
      brainstormAuthority: { snapshotId: string };
    };
    expect(payload.brainstormAuthority.snapshotId).toBe('B7');
  });

  it('derives Design from the exact accepted System snapshot, not a seed', async () => {
    const { repository, semantic, opened } = await services();
    const accepted = snapshot('System', 'S17', {
      projectId,
      components: [],
    } as unknown as JsonValue);
    repository.record = withAccepted(opened, 'System', accepted, 'Design');
    const result = await start(semantic, 'Design', 'start-design-2');
    expect(result.success).toBe(true);
    const payload = repository.record.project.arenas.Design.workingState?.payload as {
      upstreamSystemSnapshotId: string;
    };
    expect(payload.upstreamSystemSnapshotId).toBe('S17');
    expect(payload.upstreamSystemSnapshotId).not.toBe('seed-system');
  });

  it('derives the Prototype from the exact accepted Design snapshot', async () => {
    const { repository, semantic, opened } = await services();
    const design = createDesignSceneArtifact(projectId, 'S17') as unknown as JsonValue;
    repository.record = withAccepted(
      opened,
      'Design',
      snapshot('Design', 'D22', design),
      'Product',
    );
    const result = await start(semantic, 'Product', 'start-product-2');
    expect(result.success).toBe(true);
    const payload = repository.record.project.arenas.Product.workingState?.payload as {
      upstreamDesignSnapshotId: string;
    };
    expect(payload.upstreamDesignSnapshotId).toBe('D22');
    expect(payload.upstreamDesignSnapshotId).not.toBe('seed-design');
  });

  it('starts working state without accepting it', async () => {
    const { repository, semantic, opened } = await services();
    repository.record = withAccepted(opened, 'Brainstorm', brainstormAccepted(), 'System');
    await start(semantic, 'System', 'start-system-3');
    const system = repository.record.project.arenas.System;
    expect(system.workingState).not.toBeNull();
    expect(system.acceptedSnapshots).toHaveLength(0);
    expect(system.currentAcceptedSnapshotId ?? null).toBeNull();
  });

  it('refuses to start an arena that already holds work', async () => {
    const { repository, semantic, opened } = await services();
    repository.record = withAccepted(opened, 'Brainstorm', brainstormAccepted(), 'System');
    expect((await start(semantic, 'System', 'start-system-4')).success).toBe(true);
    const after = await start(semantic, 'System', 'start-system-5');
    expect(after.success).toBe(false);
  });
});
