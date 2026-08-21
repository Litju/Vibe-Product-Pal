import { describe, expect, it } from 'vitest';
import {
  CanonicalProjectService,
  SemanticApplicationService,
  canonicalProjectFingerprint,
  canonicalProjectRecordFingerprint,
  ProductPalMemoryServiceV1,
  type CanonicalProjectRecord,
  type ProjectRepository,
  type ProjectRepositoryResult,
} from '../src';
import { createDesignSceneArtifact, createProject, type JsonValue } from '@vibeproductpal/domain';

const projectId = 'live-reliability-application-project';
const timestamp = '2026-08-14T00:00:00.000Z';

const repositoryFailure = <T>(code: 'CONFLICT' | 'STORAGE_FAILURE', message: string) =>
  ({
    ok: false as const,
    error: { code, message },
  }) satisfies ProjectRepositoryResult<T>;

class CasRepository implements ProjectRepository {
  public record: CanonicalProjectRecord | null = null;

  public async read(id: string): Promise<ProjectRepositoryResult<CanonicalProjectRecord | null>> {
    if (this.record !== null && this.record.project.projectId !== id)
      return repositoryFailure('STORAGE_FAILURE', 'The project does not exist.');
    return { ok: true, value: this.record };
  }

  public async persist(
    record: CanonicalProjectRecord,
    options?: {
      readonly expectedRevision: number;
      readonly expectedFingerprint: string;
      readonly expectedCanonicalRecord?: CanonicalProjectRecord;
    },
  ): Promise<ProjectRepositoryResult<true>> {
    if (options !== undefined) {
      if (
        this.record === null ||
        options.expectedRevision !== this.record.project.revision ||
        options.expectedFingerprint !== canonicalProjectFingerprint(this.record) ||
        (options.expectedCanonicalRecord !== undefined &&
          canonicalProjectRecordFingerprint(options.expectedCanonicalRecord) !==
            canonicalProjectRecordFingerprint(this.record))
      )
        return repositoryFailure('CONFLICT', 'The canonical project changed concurrently.');
    }
    this.record = structuredClone(record);
    return { ok: true, value: true };
  }
}

class ProductPalRaceRepository extends CasRepository {
  private resolveFirstUpdate!: () => void;
  private resolveSecondUpdate!: () => void;
  public readonly firstUpdateReached = new Promise<void>((resolve) => {
    this.resolveFirstUpdate = resolve;
  });
  public readonly secondUpdateReached = new Promise<void>((resolve) => {
    this.resolveSecondUpdate = resolve;
  });
  private updateWrites = 0;
  private releaseFirstUpdate!: () => void;
  private readonly firstUpdateRelease = new Promise<void>((resolve) => {
    this.releaseFirstUpdate = resolve;
  });

  public releaseFirst = (): void => this.releaseFirstUpdate();

  public override async persist(
    record: CanonicalProjectRecord,
    options?: {
      readonly expectedRevision: number;
      readonly expectedFingerprint: string;
      readonly expectedCanonicalRecord?: CanonicalProjectRecord;
    },
  ): Promise<ProjectRepositoryResult<true>> {
    if (options === undefined) return super.persist(record, options);
    this.updateWrites += 1;
    if (this.updateWrites === 1) {
      this.resolveFirstUpdate();
      await this.firstUpdateRelease;
    } else if (this.updateWrites === 2) {
      this.resolveSecondUpdate();
    }
    return super.persist(record, options);
  }
}

const designRecord = (memory: ProductPalMemoryServiceV1): CanonicalProjectRecord => {
  const project = createProject(projectId, timestamp);
  const payload = createDesignSceneArtifact(projectId, 'snapshot-system') as unknown as JsonValue;
  return {
    project: {
      ...project,
      activeArena: 'Design',
      arenas: {
        ...project.arenas,
        Design: {
          ...project.arenas.Design,
          workingRevision: 1,
          workingState: { revision: 1, updatedAt: timestamp, payload, origin: 'user-manual' },
        },
      },
    },
    artifacts: { brainstorm: null, system: null, design: payload, product: null },
    history: [],
    productPal: memory.create(projectId, timestamp),
  };
};

describe('live reliability protocol reproducers', () => {
  it('replays a committed semantic command from a durable authority, not a process-local cache', async () => {
    const repository = new CasRepository();
    const memory = new ProductPalMemoryServiceV1({ now: () => timestamp });
    const canonical = new CanonicalProjectService(repository, {
      now: () => timestamp,
      createProductPal: (id) => memory.create(id, timestamp),
    });
    repository.record = designRecord(memory);
    const initial = repository.record;
    const firstService = new SemanticApplicationService(canonical, { now: () => timestamp });
    const secondService = new SemanticApplicationService(canonical, { now: () => timestamp });
    const command = {
      projectId,
      commandId: 'stable-call-command',
      idempotencyKey: 'stable-call-id',
      expectedWorkingRevision: 1,
      workspaceFingerprint: canonicalProjectFingerprint(initial),
      authority: {
        classification: 'user-directed' as const,
        sourceUserInstructionId: 'user-turn-1',
      },
      arena: 'Design' as const,
      kind: 'text' as const,
      name: 'Durable idempotent node',
      text: 'Exactly once',
    };

    const initialNodes = (
      initial.project.arenas.Design.workingState?.payload as { readonly nodes: readonly unknown[] }
    ).nodes.length;
    const first = await firstService.createDesignElement(command);
    const retry = await secondService.createDesignElement(command);

    expect(first).toMatchObject({ success: true, canonicalRevision: 1 });
    expect(retry).toEqual(first);
    const nodes = (
      repository.record?.project.arenas.Design.workingState?.payload as {
        readonly nodes: readonly unknown[];
      }
    ).nodes;
    expect(nodes).toHaveLength(initialNodes + 1);
  });

  it('does not lose either Product Pal message when two CAS writers race', async () => {
    const repository = new ProductPalRaceRepository();
    const memory = new ProductPalMemoryServiceV1({ now: () => timestamp });
    const canonical = new CanonicalProjectService(repository, {
      now: () => timestamp,
      createProductPal: (id) => memory.create(id, timestamp),
    });
    repository.record = designRecord(memory);
    const append = (turnId: string, content: string) =>
      canonical.updateProductPal(
        projectId,
        (current) =>
          memory.appendTurn(current, {
            turnId,
            projectId,
            arena: 'design',
            actor: 'user',
            content,
            status: 'completed',
          }).persistence,
      );

    const first = append('turn-1', 'First durable message');
    await repository.firstUpdateReached;
    const second = append('turn-2', 'Second durable message');
    await repository.secondUpdateReached;
    repository.releaseFirst();

    const results = await Promise.all([first, second]);
    expect(results.every((result) => result.ok)).toBe(true);
    expect(repository.record?.productPal?.conversation.map((turn) => turn.turnId).sort()).toEqual([
      'turn-1',
      'turn-2',
    ]);
  });
});
