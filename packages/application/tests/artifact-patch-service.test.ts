import { describe, expect, it } from 'vitest';
import {
  ArtifactPatchService,
  repositoryFailure,
  repositoryOk,
  type ArtifactPatchFailure,
  type ArtifactPatchPorts,
  type ArtifactRepository,
  type ArtifactRepositoryResult,
} from '@vibeproductpal/application';
import {
  createArtifactSchemaKey,
  type AcceptedArenaSnapshot,
  type ArtifactCodec,
  type ArtifactEnvelope,
  type ArtifactSchemaKey,
  type JsonValue,
  type WorkingArtifactDraft,
} from '@vibeproductpal/contracts';
import { cloneArtifactJsonValue, deepFreezeArtifactValue } from '@vibeproductpal/domain';

interface SyntheticPayload {
  readonly [key: string]: JsonValue;
  readonly title: string;
  readonly items: readonly string[];
}

const codec: ArtifactCodec<SyntheticPayload> = {
  artifactType: 'test.artifact',
  arena: 'brainstorm',
  schemaVersion: 1,
  decode: (value: unknown) => {
    if (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      typeof (value as { readonly title?: unknown }).title === 'string' &&
      Array.isArray((value as { readonly items?: unknown }).items) &&
      (value as { readonly items: unknown[] }).items.every((item) => typeof item === 'string')
    ) {
      return {
        ok: true,
        value: {
          title: (value as { readonly title: string }).title,
          items: [...(value as { readonly items: readonly string[] }).items],
        },
      };
    }
    return {
      ok: false,
      error: { code: 'INVALID_VALUE' as const, path: '$', message: 'Synthetic payload rejected.' },
    };
  },
  encode: (value) => value,
};

const schemaKey = createArtifactSchemaKey<SyntheticPayload>(codec);

const envelope = (): ArtifactEnvelope<SyntheticPayload> => ({
  artifactId: 'artifact-1',
  projectId: 'project-1',
  arena: 'brainstorm',
  artifactType: codec.artifactType,
  schemaVersion: codec.schemaVersion,
  workingRevision: 0,
  payload: { title: 'Original', items: ['one', 'three'] },
  upstreamSnapshotIds: [],
  lineage: [],
  unresolvedItems: [],
  validation: {
    status: 'valid',
    blockingIssueIds: [],
    warningIssueIds: [],
    policyVersion: 'test-policy-1',
  },
  createdAt: '2026-08-04T00:00:00.000Z',
  updatedAt: '2026-08-04T00:00:00.000Z',
});

class InMemoryArtifactRepository implements ArtifactRepository {
  public current: ArtifactEnvelope<SyntheticPayload>;
  public reads = 0;
  public saves = 0;
  public failSave = false;

  public constructor() {
    this.current = envelope();
  }

  public async getWorking<TPayload extends JsonValue>(
    _key: ArtifactSchemaKey<TPayload>,
    _projectId: string,
  ): Promise<ArtifactRepositoryResult<ArtifactEnvelope<TPayload>>> {
    this.reads += 1;
    return repositoryOk(this.current as unknown as ArtifactEnvelope<TPayload>);
  }

  public async saveWorking<TPayload extends JsonValue>(
    _key: ArtifactSchemaKey<TPayload>,
    draft: WorkingArtifactDraft<TPayload>,
    expectedRevision: number,
  ): Promise<ArtifactRepositoryResult<ArtifactEnvelope<TPayload>>> {
    if (this.failSave)
      return repositoryFailure({
        code: 'STORAGE_FAILURE',
        operation: 'saveWorking',
        retryable: false,
        message: 'Deterministic injected failure.',
      });
    if (expectedRevision !== this.current.workingRevision)
      return repositoryFailure({
        code: 'STALE_REVISION',
        artifactId: this.current.artifactId,
        expectedRevision,
        currentRevision: this.current.workingRevision,
        message: 'Working revision is stale.',
      });
    const next = deepFreezeArtifactValue({
      ...draft,
      workingRevision: expectedRevision + 1,
      payload: cloneArtifactJsonValue(draft.payload),
    }) as unknown as ArtifactEnvelope<TPayload>;
    this.current = next as unknown as ArtifactEnvelope<SyntheticPayload>;
    this.saves += 1;
    return repositoryOk(next);
  }

  public async getSnapshot<TPayload extends JsonValue>(
    _key: ArtifactSchemaKey<TPayload>,
    _projectId: string,
    _snapshotId: string,
  ): Promise<ArtifactRepositoryResult<AcceptedArenaSnapshot<TPayload>>> {
    return repositoryFailure({
      code: 'NOT_FOUND',
      entity: 'snapshot',
      id: 'missing',
      message: 'Snapshot was not found.',
    });
  }

  public async saveSnapshot<TPayload extends JsonValue>(
    _key: ArtifactSchemaKey<TPayload>,
    _snapshot: AcceptedArenaSnapshot<TPayload>,
  ): Promise<ArtifactRepositoryResult<AcceptedArenaSnapshot<TPayload>>> {
    return repositoryFailure({
      code: 'STORAGE_FAILURE',
      operation: 'saveSnapshot',
      retryable: false,
      message: 'Snapshots are outside this fixture.',
    });
  }
}

interface Context {
  readonly repository: InMemoryArtifactRepository;
  readonly service: ArtifactPatchService<SyntheticPayload>;
  readonly idempotency: Map<string, { fingerprint: string; result: { ok: true; data: never } }>;
  readonly state: {
    userDirectedCalls: number;
    approvedCalls: number;
    idempotencyWrites: number;
    idempotencyDeletes: number;
    failIdempotencyPut: boolean;
  };
}

const patch = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  patchId: 'patch-1',
  idempotencyKey: 'idem-1',
  projectId: 'project-1',
  arena: 'brainstorm',
  artifactId: 'artifact-1',
  artifactType: codec.artifactType,
  schemaVersion: 1,
  expectedWorkingRevision: 0,
  target: { projectId: 'project-1', arena: 'brainstorm', artifactId: 'artifact-1' },
  references: [],
  origin: { kind: 'manual' },
  operations: [{ type: 'set', path: [{ type: 'key', key: 'title' }], value: 'Updated' }],
  ...overrides,
});

const denied = (message: string): { ok: false; error: ArtifactPatchFailure } => ({
  ok: false,
  error: { code: 'ORIGIN_NOT_AUTHORIZED', message },
});

const setup = (): Context => {
  const repository = new InMemoryArtifactRepository();
  const idempotency = new Map<string, { fingerprint: string; result: { ok: true; data: never } }>();
  const state = {
    userDirectedCalls: 0,
    approvedCalls: 0,
    idempotencyWrites: 0,
    idempotencyDeletes: 0,
    failIdempotencyPut: false,
  };
  const ports: ArtifactPatchPorts<SyntheticPayload> = {
    activeProjectId: 'project-1',
    schemaKey,
    repository,
    clock: { now: () => '2026-08-04T00:01:00.000Z' },
    ids: {
      next: (kind) => `${kind}-1`,
    },
    idempotency: {
      get: (key) => idempotency.get(key) as never,
      put: (key, record) => {
        if (state.failIdempotencyPut) {
          idempotency.set(key, record as never);
          throw new Error('Deterministic injected failure.');
        }
        idempotency.set(key, record as never);
        state.idempotencyWrites += 1;
      },
      delete: (key) => {
        idempotency.delete(key);
        state.idempotencyDeletes += 1;
      },
    },
    authority: {
      verifyUserDirected: ({ patch: input, current }) => {
        state.userDirectedCalls += 1;
        return input.origin.kind === 'user-directed-agent' &&
          input.origin.sourceUserInstructionId === 'instruction-1' &&
          current.workingRevision === input.expectedWorkingRevision
          ? { ok: true }
          : denied('S04 user-directed authority was not verified.');
      },
      verifyApproved: ({ patch: input, current }) => {
        state.approvedCalls += 1;
        return input.origin.kind === 'approved-agent' &&
          input.origin.suggestionId === 'suggestion-1' &&
          current.payload.title === 'Original'
          ? { ok: true }
          : denied('S05 confirmation authority was not verified against current state.');
      },
    },
  };
  return { repository, service: new ArtifactPatchService(ports), idempotency, state };
};

describe('VPP-B10-02 shared artifact patch authority', () => {
  it('applies ordered manual operations with one next revision and one lineage entry', async () => {
    const context = setup();
    const result = await context.service.execute(
      patch({
        operations: [
          { type: 'set', path: [{ type: 'key', key: 'title' }], value: 'Updated' },
          { type: 'insert', path: [{ type: 'key', key: 'items' }], index: 1, value: 'two' },
        ],
      }),
    );
    expect(result).toMatchObject({
      ok: true,
      data: {
        kind: 'artifact-patch-applied',
        replayed: false,
        value: {
          workingRevision: 1,
          payload: { title: 'Updated', items: ['one', 'two', 'three'] },
        },
        lineage: { origin: 'user-manual', patchId: 'patch-1' },
      },
    });
    expect(context.repository.saves).toBe(1);
    expect(context.repository.current.lineage).toHaveLength(1);
  });

  it('preserves S04 user-directed and S05 approved-agent authority semantics', async () => {
    const userDirected = setup();
    const userResult = await userDirected.service.execute(
      patch({ origin: { kind: 'user-directed-agent', sourceUserInstructionId: 'instruction-1' } }),
    );
    expect(userResult).toMatchObject({
      ok: true,
      data: { lineage: { origin: 'user-directed-agent' } },
    });
    expect(userDirected.state.userDirectedCalls).toBe(1);

    const approved = setup();
    const approvedResult = await approved.service.execute(
      patch({ origin: { kind: 'approved-agent', suggestionId: 'suggestion-1' } }),
    );
    expect(approvedResult).toMatchObject({
      ok: true,
      data: { lineage: { origin: 'agent-initiated-approved', suggestionRef: 'suggestion-1' } },
    });
    expect(approved.state.approvedCalls).toBe(1);
  });

  it('enforces validation precedence before path simulation', async () => {
    const cases: readonly [string, Record<string, unknown>, string][] = [
      [
        'project',
        {
          projectId: 'project-2',
          target: { projectId: 'project-2', arena: 'brainstorm', artifactId: 'artifact-1' },
        },
        'PROJECT_MISMATCH',
      ],
      [
        'arena',
        {
          arena: 'system',
          target: { projectId: 'project-1', arena: 'system', artifactId: 'artifact-1' },
        },
        'ARENA_MISMATCH',
      ],
      ['artifact', { artifactId: 'artifact-2' }, 'ARTIFACT_MISMATCH'],
      ['type', { artifactType: 'other.artifact' }, 'ARTIFACT_TYPE_MISMATCH'],
      ['schema', { schemaVersion: 2 }, 'SCHEMA_VERSION_MISMATCH'],
      ['revision', { expectedWorkingRevision: 2 }, 'STALE_REVISION'],
      [
        'target',
        { target: { projectId: 'project-1', arena: 'brainstorm', artifactId: 'other-1' } },
        'TARGET_MISMATCH',
      ],
      [
        'reference',
        {
          references: [
            { projectId: 'project-1', arena: 'system', artifactId: 'ref-1' },
            { projectId: 'project-1', arena: 'system', artifactId: 'ref-1' },
          ],
        },
        'REFERENCE_INVALID',
      ],
    ];
    for (const [_name, overrides, code] of cases) {
      const result = await setup().service.execute(patch(overrides));
      expect(result).toMatchObject({ ok: false, error: { code } });
    }
  });

  it('revalidates approved confirmation against current state and validates the final codec payload', async () => {
    const revalidation = setup();
    revalidation.repository.current = {
      ...revalidation.repository.current,
      workingRevision: 1,
      payload: { title: 'Changed', items: ['one', 'three'] },
    };
    const rejected = await revalidation.service.execute(
      patch({
        expectedWorkingRevision: 1,
        origin: { kind: 'approved-agent', suggestionId: 'suggestion-1' },
      }),
    );
    expect(rejected).toMatchObject({ ok: false, error: { code: 'ORIGIN_NOT_AUTHORIZED' } });
    expect(revalidation.repository.saves).toBe(0);

    const invalidPayload = setup();
    const before = invalidPayload.repository.current;
    const invalid = await invalidPayload.service.execute(
      patch({ operations: [{ type: 'set', path: [{ type: 'key', key: 'title' }], value: 42 }] }),
    );
    expect(invalid).toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } });
    expect(invalidPayload.repository.current).toEqual(before);
    expect(invalidPayload.repository.saves).toBe(0);
  });

  it('replays identical input without mutation and rejects conflicting key reuse', async () => {
    const context = setup();
    const first = await context.service.execute(patch());
    const replay = await context.service.execute(patch());
    const conflict = await context.service.execute(
      patch({
        operations: [{ type: 'set', path: [{ type: 'key', key: 'title' }], value: 'Different' }],
      }),
    );
    expect(first).toMatchObject({ ok: true, data: { replayed: false } });
    expect(replay).toMatchObject({ ok: true, data: { replayed: true } });
    expect(conflict).toMatchObject({ ok: false, error: { code: 'IDEMPOTENCY_CONFLICT' } });
    if (!first.ok || !replay.ok)
      throw new Error('Idempotency test did not produce successful results.');
    expect(replay.data.value).toEqual(first.data.value);
    expect(replay.data.lineage).toEqual(first.data.lineage);
    expect(context.repository.saves).toBe(1);
    expect(context.repository.current.lineage).toHaveLength(1);
    expect(context.state.idempotencyWrites).toBe(1);
  });

  it('returns typed idempotency failure without saving or mutating state', async () => {
    const context = setup();
    context.state.failIdempotencyPut = true;
    const before = structuredClone(context.repository.current);

    const result = await context.service.execute(patch());

    expect(result).toMatchObject({ ok: false, error: { code: 'IDEMPOTENCY_FAILURE' } });
    expect(context.repository.current).toEqual(before);
    expect(context.repository.current.payload).toEqual(before.payload);
    expect(context.repository.current.workingRevision).toBe(before.workingRevision);
    expect(context.repository.current.lineage).toEqual(before.lineage);
    expect(context.repository.saves).toBe(0);
    expect(context.idempotency.size).toBe(0);
    expect(context.state.idempotencyWrites).toBe(0);
  });

  it('keeps all state unchanged after deterministic repository failure', async () => {
    const context = setup();
    context.repository.failSave = true;
    const before = structuredClone(context.repository.current);
    const result = await context.service.execute(patch());
    expect(result).toMatchObject({ ok: false, error: { code: 'REPOSITORY_FAILURE' } });
    expect(context.repository.current).toEqual(before);
    expect(context.repository.saves).toBe(0);
    expect(context.idempotency.size).toBe(0);
    expect(context.state.idempotencyWrites).toBe(1);
    expect(context.state.idempotencyDeletes).toBe(1);
  });
});
