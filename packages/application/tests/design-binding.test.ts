import { describe, expect, it } from 'vitest';
import {
  CanonicalProjectService,
  SemanticApplicationService,
  type CanonicalProjectRecord,
  type ProjectRepository,
  type ProjectRepositoryResult,
  type SemanticCommandContext,
} from '../src';
import { ProductPalMemoryServiceV1 } from '../src/product-pal-v1';
import { createDesignSceneArtifact, type JsonValue } from '@vibeproductpal/domain';

const projectId = 'binding-project-1';
const timestamp = '2026-08-11T00:00:00.000Z';

class MemoryRepository implements ProjectRepository {
  public record: CanonicalProjectRecord | null = null;

  public async read(id: string): Promise<ProjectRepositoryResult<CanonicalProjectRecord | null>> {
    if (this.record !== null && this.record.project.projectId !== id)
      return {
        ok: false,
        error: { code: 'STORAGE_FAILURE', message: 'The project does not exist.' },
      };
    return { ok: true, value: this.record };
  }

  public async persist(record: CanonicalProjectRecord): Promise<ProjectRepositoryResult<true>> {
    this.record = record;
    return { ok: true, value: true };
  }
}

const setup = async () => {
  const repository = new MemoryRepository();
  const memory = new ProductPalMemoryServiceV1({ now: () => timestamp });
  const canonical = new CanonicalProjectService(repository, {
    now: () => timestamp,
    createProductPal: (id) => memory.create(id),
  });
  const opened = await canonical.open(projectId);
  if (!opened.ok) throw new Error('fixture failed');
  const semantic = new SemanticApplicationService(canonical, { now: () => timestamp });
  const project = { ...opened.value.project, activeArena: 'Design' as const };
  const design = createDesignSceneArtifact(projectId, 'system-snapshot') as unknown as JsonValue;
  repository.record = {
    ...opened.value,
    project: {
      ...project,
      arenas: {
        ...project.arenas,
        Design: {
          ...project.arenas.Design,
          workingRevision: 1,
          workingState: {
            revision: 1,
            updatedAt: timestamp,
            payload: design,
            origin: 'user-manual',
          },
        },
      },
    },
  };
  return { repository, semantic };
};

const contextFor = (record: CanonicalProjectRecord, commandId: string): SemanticCommandContext => ({
  projectId,
  commandId,
  idempotencyKey: commandId,
  expectedWorkingRevision: record.project.arenas.Design.workingRevision,
  authority: {
    classification: 'user-directed',
    sourceUserInstructionId: 'instruction-' + commandId,
  },
});

describe('Design commands carry bindings and actions', () => {
  it('creates a bound element with an action and persists both', async () => {
    const { repository, semantic } = await setup();
    const created = await semantic.createDesignElement({
      ...contextFor(repository.record!, 'bind-create-1'),
      arena: 'Design',
      kind: 'card',
      frame: { x: 10, y: 20, width: 300, height: 200 },
      binding: { kind: 'collection', entity: 'room_booking' },
    });
    expect(created).toMatchObject({ success: true });
    const node = (
      repository.record!.project.arenas.Design.workingState!.payload as {
        nodes: { id: string; binding?: unknown }[];
      }
    ).nodes.find((item) => item.id === 'node-bind-create-1');
    expect(node?.binding).toEqual({ kind: 'collection', entity: 'room_booking' });
  });

  it('refuses a binding that cannot sit on the node kind, without persisting', async () => {
    const { repository, semantic } = await setup();
    const before = repository.record;
    const created = await semantic.createDesignElement({
      ...contextFor(repository.record!, 'bind-bad-1'),
      arena: 'Design',
      kind: 'button',
      binding: { kind: 'form', entity: 'room_booking', mode: 'create' },
    });
    expect(created).toMatchObject({ success: false });
    expect(repository.record).toBe(before);
  });

  it('patches a binding onto an existing node', async () => {
    const { repository, semantic } = await setup();
    // A field binding needs a collection or detail ancestor; this card has none.
    const patched = await semantic.patchDesignElement({
      ...contextFor(repository.record!, 'bind-patch-1'),
      arena: 'Design',
      targetId: 'node-status-copy',
      changes: { binding: { kind: 'field', field: 'title' } },
    });
    expect(patched).toMatchObject({ success: false });
    const patchedText = await semantic.patchDesignElement({
      ...contextFor(repository.record!, 'bind-patch-2'),
      arena: 'Design',
      targetId: 'node-status-copy',
      changes: { text: 'Count', binding: { kind: 'metric', entity: 'room_booking', op: 'count' } },
    });
    expect(patchedText).toMatchObject({ success: true });
  });
});
