import { describe, expect, it } from 'vitest';
import {
  ArtifactHistoryService,
  ArtifactPatchService,
  InMemoryArtifactHistoryStore,
  repositoryFailure,
  repositoryOk,
  type ArtifactHistoryStore,
  type ArtifactPatchIdempotencyRecord,
  type ArtifactRepository,
  type ArtifactRepositoryResult,
  type IdGenerator,
} from '@vibeproductpal/application';
import {
  createArtifactSchemaKey,
  type AcceptedArenaSnapshot,
  type ArtifactCodec,
  type ArtifactEnvelope,
  type ArtifactHistoryTarget,
  type ArtifactSchemaKey,
  type JsonValue,
  type WorkingArtifactDraft,
} from '@vibeproductpal/contracts';
import { cloneArtifactJsonValue, deepFreezeArtifactValue } from '@vibeproductpal/domain';
import type { ArtifactPatchStateBoundary } from '../src/artifact-patch-adapter';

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

const target: ArtifactHistoryTarget = {
  projectId: 'project-1',
  arena: 'brainstorm',
  artifactId: 'artifact-1',
  artifactType: codec.artifactType,
  schemaVersion: codec.schemaVersion,
};

const initialEnvelope = (): ArtifactEnvelope<SyntheticPayload> => ({
  artifactId: target.artifactId,
  projectId: target.projectId,
  arena: target.arena,
  artifactType: target.artifactType,
  schemaVersion: target.schemaVersion,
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
  createdAt: '2026-08-08T00:00:00.000Z',
  updatedAt: '2026-08-08T00:00:00.000Z',
});

class Repository implements ArtifactRepository {
  public current: ArtifactEnvelope<SyntheticPayload> = initialEnvelope();
  public failSave = false;
  public saves = 0;

  public async getWorking<TPayload extends JsonValue>(
    _key: ArtifactSchemaKey<TPayload>,
    _projectId: string,
  ): Promise<ArtifactRepositoryResult<ArtifactEnvelope<TPayload>>> {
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
        message: 'Injected history test failure.',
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
    snapshotId: string,
  ): Promise<ArtifactRepositoryResult<AcceptedArenaSnapshot<TPayload>>> {
    return repositoryFailure({
      code: 'NOT_FOUND',
      entity: 'snapshot',
      id: snapshotId,
      message: 'Snapshot is outside this fixture.',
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
      message: 'Snapshot writes are outside this fixture.',
    });
  }
}

class TestHistoryStore implements ArtifactHistoryStore {
  private readonly inner = new InMemoryArtifactHistoryStore();
  public failPut = false;

  public get = (value: ArtifactHistoryTarget) => this.inner.get(value);

  public put = (
    value: ArtifactHistoryTarget,
    state: Parameters<ArtifactHistoryStore['put']>[1],
  ) => {
    if (this.failPut) throw new Error('Injected history store failure.');
    this.inner.put(value, state);
  };

  public capture = (): unknown => this.inner.capture();

  public restore = (snapshot: unknown): void => this.inner.restore(snapshot);
}

interface Context {
  readonly repository: Repository;
  readonly historyStore: TestHistoryStore;
  service: ArtifactHistoryService<SyntheticPayload>;
  readonly patchRecords: Map<string, ArtifactPatchIdempotencyRecord>;
  readonly acceptedRevisions: Set<number>;
  failPatchIdempotencyPut: boolean;
}

const patchInput = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  patchId: 'patch-1',
  idempotencyKey: 'patch-key-1',
  projectId: target.projectId,
  arena: target.arena,
  artifactId: target.artifactId,
  artifactType: target.artifactType,
  schemaVersion: target.schemaVersion,
  expectedWorkingRevision: 0,
  target: {
    projectId: target.projectId,
    arena: target.arena,
    artifactId: target.artifactId,
  },
  references: [],
  origin: { kind: 'manual' },
  operations: [{ type: 'set', path: [{ type: 'key', key: 'title' }], value: 'Updated' }],
  ...overrides,
});

const commandInput = (
  type: 'undo' | 'redo' | 'create-checkpoint' | 'lookup-checkpoint' | 'restore-checkpoint',
  context: Context,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  type,
  ...(type === 'lookup-checkpoint'
    ? {}
    : {
        commandId: `${type}-command-1`,
        idempotencyKey: `${type}-key-1`,
        expectedWorkingRevision: context.repository.current.workingRevision,
      }),
  target,
  ...(type === 'create-checkpoint' || type === 'lookup-checkpoint' || type === 'restore-checkpoint'
    ? { checkpointId: 'checkpoint-1' }
    : {}),
  ...overrides,
});

const historyState = (context: Context) =>
  context.historyStore.get(target) ?? {
    entries: [],
    undoHistoryIds: [],
    redoHistoryIds: [],
    checkpoints: [],
    idempotencyRecords: [],
  };

const setup = (): Context => {
  const repository = new Repository();
  const historyStore = new TestHistoryStore();
  const patchRecords = new Map<string, ArtifactPatchIdempotencyRecord>();
  const acceptedRevisions = new Set<number>();
  const context = {
    repository,
    historyStore,
    patchRecords,
    acceptedRevisions,
    failPatchIdempotencyPut: false,
  } as Context;
  let id = 0;
  const ids: IdGenerator = { next: (kind) => `${kind}-${++id}` };
  const canonicalState: ArtifactPatchStateBoundary = {
    capture: () => ({
      current: structuredClone(repository.current),
      patchRecords: structuredClone([...patchRecords.entries()]),
    }),
    restore: (snapshot: unknown) => {
      const value = snapshot as {
        readonly current: ArtifactEnvelope<SyntheticPayload>;
        readonly patchRecords: readonly [string, ArtifactPatchIdempotencyRecord][];
      };
      repository.current = structuredClone(value.current);
      patchRecords.clear();
      for (const [key, record] of value.patchRecords)
        patchRecords.set(key, structuredClone(record));
    },
  };
  const patchService = new ArtifactPatchService<SyntheticPayload>({
    activeProjectId: target.projectId,
    schemaKey,
    repository,
    clock: { now: () => '2026-08-08T00:01:00.000Z' },
    ids,
    idempotency: {
      get: (key) => patchRecords.get(key),
      put: (key, record) => {
        patchRecords.set(key, record);
        if (context.failPatchIdempotencyPut) throw new Error('Injected patch idempotency failure.');
      },
      delete: (key) => patchRecords.delete(key),
    },
    authority: {
      verifyUserDirected: () => ({ ok: true }),
      verifyApproved: () => ({ ok: true }),
    },
  });
  context.service = new ArtifactHistoryService({
    activeProjectId: target.projectId,
    schemaKey,
    repository,
    patchService,
    clock: { now: () => '2026-08-08T00:02:00.000Z' },
    history: historyStore,
    canonicalState,
    acceptedSnapshots: {
      isRevisionAccepted: (_target, revision) => acceptedRevisions.has(revision),
    },
  });
  return context;
};

const applyPatch = (context: Context, overrides: Record<string, unknown> = {}) =>
  context.service.applyPatch(patchInput(overrides));

describe('VPP-B10-04 history authority', () => {
  it('records one canonical patch with deterministic before/after lineage data', async () => {
    const first = setup();
    const second = setup();
    const firstResult = await applyPatch(first);
    const secondResult = await applyPatch(second);
    expect(firstResult).toMatchObject({
      ok: true,
      data: {
        kind: 'history-transition-applied',
        replayed: false,
        entry: { transitionKind: 'patch', fromRevision: 0, toRevision: 1, patchId: 'patch-1' },
        value: { workingRevision: 1, payload: { title: 'Updated' } },
      },
    });
    expect(historyState(first).entries).toHaveLength(1);
    expect(historyState(first).entries[0]!.inverseOperations).toEqual([
      { type: 'set', path: [{ type: 'key', key: 'title' }], value: 'Original' },
    ]);
    expect(historyState(first).entries[0]).toMatchObject({
      historyId: 'change-1',
      target,
      transitionKind: 'patch',
      fromRevision: 0,
      toRevision: 1,
      patchId: 'patch-1',
      origin: { kind: 'manual' },
      source: { kind: 'patch', patchId: 'patch-1' },
      at: '2026-08-08T00:01:00.000Z',
    });
    expect(historyState(first).entries[0]!.patchFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(historyState(first).entries[0]!.forwardOperations).toEqual([
      { type: 'set', path: [{ type: 'key', key: 'title' }], value: 'Updated' },
    ]);
    if (
      !firstResult.ok ||
      firstResult.data.kind !== 'history-transition-applied' ||
      !secondResult.ok ||
      secondResult.data.kind !== 'history-transition-applied'
    )
      throw new Error('Expected successful patches.');
    expect(firstResult.data.entry).toEqual(secondResult.data.entry);
  });

  it('undoes without rewriting the prior revision and records a new revision', async () => {
    const context = setup();
    const applied = await applyPatch(context);
    if (!applied.ok || applied.data.kind !== 'history-transition-applied')
      throw new Error('Expected a successful patch.');
    const originalEntry = structuredClone(applied.data.entry);
    const undone = await context.service.execute(commandInput('undo', context));
    expect(undone).toMatchObject({
      ok: true,
      data: {
        kind: 'history-transition-applied',
        replayed: false,
        entry: {
          transitionKind: 'undo',
          fromRevision: 1,
          toRevision: 2,
          source: { kind: 'undo', sourceHistoryId: originalEntry.historyId },
        },
        value: { workingRevision: 2, payload: { title: 'Original' } },
      },
    });
    expect(historyState(context).entries[0]).toEqual(originalEntry);
    expect(context.repository.current.workingRevision).toBe(2);
    expect(historyState(context).redoHistoryIds).toEqual([originalEntry.historyId]);
  });

  it('rejects undo with no history, stale state, or an accepted current revision', async () => {
    const empty = setup();
    expect(await empty.service.execute(commandInput('undo', empty))).toMatchObject({
      ok: false,
      error: { code: 'NO_UNDO_AVAILABLE' },
    });

    const stale = setup();
    await applyPatch(stale);
    expect(
      await stale.service.execute(commandInput('undo', stale, { expectedWorkingRevision: 0 })),
    ).toMatchObject({ ok: false, error: { code: 'STALE_WORKING_REVISION' } });

    const accepted = setup();
    await applyPatch(accepted);
    accepted.acceptedRevisions.add(1);
    const before = structuredClone(accepted.repository.current);
    expect(await accepted.service.execute(commandInput('undo', accepted))).toMatchObject({
      ok: false,
      error: { code: 'ACCEPTED_SNAPSHOT_PROTECTED' },
    });
    expect(accepted.repository.current).toEqual(before);
    expect(historyState(accepted).entries).toHaveLength(1);

    const acceptedRedo = setup();
    await applyPatch(acceptedRedo);
    await acceptedRedo.service.execute(commandInput('undo', acceptedRedo));
    acceptedRedo.acceptedRevisions.add(2);
    const beforeRedo = structuredClone(acceptedRedo.repository.current);
    expect(await acceptedRedo.service.execute(commandInput('redo', acceptedRedo))).toMatchObject({
      ok: false,
      error: { code: 'ACCEPTED_SNAPSHOT_PROTECTED' },
    });
    expect(acceptedRedo.repository.current).toEqual(beforeRedo);
  });

  it('redos after undo, preserves ordering, and rejects repeated redo', async () => {
    const context = setup();
    await applyPatch(context, {
      patchId: 'patch-a',
      idempotencyKey: 'patch-a-key',
      operations: [{ type: 'set', path: [{ type: 'key', key: 'title' }], value: 'A' }],
    });
    await applyPatch(context, {
      patchId: 'patch-b',
      idempotencyKey: 'patch-b-key',
      expectedWorkingRevision: 1,
      operations: [{ type: 'set', path: [{ type: 'key', key: 'title' }], value: 'B' }],
    });
    await context.service.execute(
      commandInput('undo', context, {
        commandId: 'undo-b',
        idempotencyKey: 'undo-b-key',
        expectedWorkingRevision: 2,
      }),
    );
    await context.service.execute(
      commandInput('undo', context, {
        commandId: 'undo-a',
        idempotencyKey: 'undo-a-key',
        expectedWorkingRevision: 3,
      }),
    );
    const redoA = await context.service.execute(
      commandInput('redo', context, {
        commandId: 'redo-a',
        idempotencyKey: 'redo-a-key',
        expectedWorkingRevision: 4,
      }),
    );
    expect(redoA).toMatchObject({ ok: true, data: { entry: { transitionKind: 'redo' } } });
    expect(context.repository.current).toMatchObject({
      workingRevision: 5,
      payload: { title: 'A' },
    });
    const redoB = await context.service.execute(
      commandInput('redo', context, {
        commandId: 'redo-b',
        idempotencyKey: 'redo-b-key',
        expectedWorkingRevision: 5,
      }),
    );
    expect(redoB).toMatchObject({ ok: true, data: { entry: { transitionKind: 'redo' } } });
    expect(context.repository.current).toMatchObject({
      workingRevision: 6,
      payload: { title: 'B' },
    });
    expect(
      await context.service.execute(
        commandInput('redo', context, {
          commandId: 'redo-c',
          idempotencyKey: 'redo-c-key',
          expectedWorkingRevision: 6,
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: 'NO_REDO_AVAILABLE' } });
  });

  it('invalidates obsolete redo after a divergent patch', async () => {
    const context = setup();
    await applyPatch(context);
    await context.service.execute(commandInput('undo', context));
    await applyPatch(context, {
      patchId: 'patch-divergent',
      idempotencyKey: 'patch-divergent-key',
      expectedWorkingRevision: 2,
      operations: [{ type: 'set', path: [{ type: 'key', key: 'title' }], value: 'Divergent' }],
    });
    expect(historyState(context).redoHistoryIds).toEqual([]);
    expect(
      await context.service.execute(
        commandInput('redo', context, {
          commandId: 'redo-after-divergence',
          idempotencyKey: 'redo-after-divergence-key',
          expectedWorkingRevision: 3,
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: 'NO_REDO_AVAILABLE' } });
  });

  it('creates immutable checkpoints with duplicate and lookup semantics', async () => {
    const context = setup();
    await applyPatch(context);
    const create = await context.service.execute(
      commandInput('create-checkpoint', context, {
        checkpointId: 'checkpoint-one',
        label: 'Before restore',
      }),
    );
    expect(create).toMatchObject({
      ok: true,
      data: { kind: 'checkpoint-created', replayed: false },
    });
    expect(context.repository.current.workingRevision).toBe(1);
    expect(historyState(context).entries).toHaveLength(1);
    expect(historyState(context).checkpoints).toHaveLength(1);

    const createReplay = await context.service.execute(
      commandInput('create-checkpoint', context, {
        checkpointId: 'checkpoint-one',
        label: 'Before restore',
      }),
    );
    expect(createReplay).toMatchObject({
      ok: true,
      data: { kind: 'checkpoint-created', replayed: true },
    });
    expect(historyState(context).checkpoints).toHaveLength(1);

    const duplicate = await context.service.execute(
      commandInput('create-checkpoint', context, {
        commandId: 'checkpoint-duplicate',
        idempotencyKey: 'checkpoint-duplicate-key',
        checkpointId: 'checkpoint-one',
        label: 'Before restore',
      }),
    );
    expect(duplicate).toMatchObject({
      ok: true,
      data: { kind: 'checkpoint-created', replayed: true },
    });
    expect(historyState(context).checkpoints).toHaveLength(1);
    const beforeLookup = structuredClone(historyState(context));
    const lookup = await context.service.lookupCheckpoint(
      commandInput('lookup-checkpoint', context, {
        checkpointId: 'checkpoint-one',
      }),
    );
    expect(lookup).toMatchObject({
      ok: true,
      data: { kind: 'checkpoint-found', checkpoint: { revision: 1 } },
    });
    if (!lookup.ok || lookup.data.kind !== 'checkpoint-found')
      throw new Error('Expected a checkpoint lookup result.');
    expect(Object.isFrozen(lookup.data.checkpoint)).toBe(true);
    const detachedCheckpoint = structuredClone(lookup.data.checkpoint) as unknown as {
      label?: string;
      target: { artifactId: string };
    };
    detachedCheckpoint.label = 'Mutated lookup';
    detachedCheckpoint.target.artifactId = 'mutated-artifact';
    expect(historyState(context)).toEqual(beforeLookup);
    expect(
      await context.service.lookupCheckpoint(
        commandInput('lookup-checkpoint', context, {
          checkpointId: 'checkpoint-one',
        }),
      ),
    ).toMatchObject({
      ok: true,
      data: { kind: 'checkpoint-found', checkpoint: { revision: 1, label: 'Before restore' } },
    });
    expect(
      await context.service.lookupCheckpoint(
        commandInput('lookup-checkpoint', context, {
          checkpointId: 'unknown-checkpoint',
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: 'CHECKPOINT_NOT_FOUND' } });
    expect(
      await context.service.lookupCheckpoint(
        commandInput('lookup-checkpoint', context, {
          target: { ...target, projectId: 'project-2' },
          checkpointId: 'checkpoint-one',
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: 'PROJECT_MISMATCH' } });
    expect(
      await context.service.execute(
        commandInput('create-checkpoint', context, {
          commandId: 'checkpoint-conflict',
          idempotencyKey: 'checkpoint-conflict-key',
          checkpointId: 'checkpoint-one',
          label: 'Different',
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: 'CHECKPOINT_CONFLICT' } });
  });

  it('restores a checkpoint through one canonical patch and leaves references immutable', async () => {
    const context = setup();
    const checkpointAtRoot = await context.service.execute(
      commandInput('create-checkpoint', context, {
        checkpointId: 'root-checkpoint',
      }),
    );
    expect(checkpointAtRoot).toMatchObject({ ok: true });
    await applyPatch(context);
    await applyPatch(context, {
      patchId: 'patch-2',
      idempotencyKey: 'patch-key-2',
      expectedWorkingRevision: 1,
      operations: [
        { type: 'set', path: [{ type: 'key', key: 'title' }], value: 'Second' },
        { type: 'insert', path: [{ type: 'key', key: 'items' }], index: 1, value: 'two' },
      ],
    });
    const beforeEntries = structuredClone(historyState(context).entries);
    const restoreCommand = commandInput('restore-checkpoint', context, {
      checkpointId: 'root-checkpoint',
      expectedWorkingRevision: 2,
    });
    const restored = await context.service.execute(restoreCommand);
    expect(restored).toMatchObject({
      ok: true,
      data: {
        kind: 'history-transition-applied',
        entry: { transitionKind: 'restore', toRevision: 3 },
      },
    });
    expect(context.repository.current).toMatchObject({
      workingRevision: 3,
      payload: { title: 'Original', items: ['one', 'three'] },
    });
    expect(historyState(context).entries.slice(0, 2)).toEqual(beforeEntries);
    expect(historyState(context).checkpoints[0]).toMatchObject({
      checkpointId: 'root-checkpoint',
      revision: 0,
    });
    expect(historyState(context).redoHistoryIds).toEqual([]);
    const afterRestore = {
      current: structuredClone(context.repository.current),
      history: structuredClone(historyState(context)),
    };
    const restoreReplay = await context.service.execute(restoreCommand);
    expect(restoreReplay).toMatchObject({ ok: true, data: { replayed: true } });
    expect(context.repository.current).toEqual(afterRestore.current);
    expect(historyState(context)).toEqual(afterRestore.history);
    expect(
      await context.service.execute({
        ...restoreCommand,
        commandId: 'restore-conflict',
        expectedWorkingRevision: 3,
      }),
    ).toMatchObject({ ok: false, error: { code: 'IDEMPOTENCY_CONFLICT' } });
  });

  it('clears an obsolete redo branch when restore creates a new revision', async () => {
    const context = setup();
    await context.service.execute(
      commandInput('create-checkpoint', context, { checkpointId: 'root-checkpoint' }),
    );
    await applyPatch(context);
    await context.service.execute(commandInput('undo', context));
    expect(historyState(context).redoHistoryIds).toHaveLength(1);
    const restored = await context.service.execute(
      commandInput('restore-checkpoint', context, {
        checkpointId: 'root-checkpoint',
        expectedWorkingRevision: 2,
        commandId: 'restore-after-undo',
        idempotencyKey: 'restore-after-undo-key',
      }),
    );
    expect(restored).toMatchObject({
      ok: true,
      data: { entry: { transitionKind: 'restore', toRevision: 3 } },
    });
    expect(context.repository.current).toMatchObject({
      workingRevision: 3,
      payload: { title: 'Original' },
    });
    expect(historyState(context).redoHistoryIds).toEqual([]);
    expect(
      await context.service.execute(
        commandInput('redo', context, {
          commandId: 'redo-after-restore',
          idempotencyKey: 'redo-after-restore-key',
          expectedWorkingRevision: 3,
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: 'NO_REDO_AVAILABLE' } });
  });

  it('treats restoring the current checkpoint as a typed no-op and protects accepted snapshots', async () => {
    const context = setup();
    await applyPatch(context);
    await context.service.execute(commandInput('create-checkpoint', context));
    expect(
      await context.service.execute(
        commandInput('restore-checkpoint', context, {
          commandId: 'restore-unknown',
          idempotencyKey: 'restore-unknown-key',
          checkpointId: 'unknown-checkpoint',
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: 'CHECKPOINT_NOT_FOUND' } });
    const before = structuredClone(context.repository.current);
    expect(
      await context.service.execute(commandInput('restore-checkpoint', context)),
    ).toMatchObject({
      ok: false,
      error: { code: 'RESTORE_NOOP' },
    });
    expect(context.repository.current).toEqual(before);

    context.acceptedRevisions.add(1);
    expect(
      await context.service.execute(
        commandInput('restore-checkpoint', context, {
          commandId: 'restore-accepted',
          idempotencyKey: 'restore-accepted-key',
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: 'ACCEPTED_SNAPSHOT_PROTECTED' } });
    expect(context.repository.current).toEqual(before);
  });

  it('cannot overwrite an accepted current revision but can restore toward an accepted ancestor', async () => {
    const protectedContext = setup();
    await protectedContext.service.execute(
      commandInput('create-checkpoint', protectedContext, { checkpointId: 'root-checkpoint' }),
    );
    await applyPatch(protectedContext);
    protectedContext.acceptedRevisions.add(1);
    const beforeCurrent = structuredClone(protectedContext.repository.current);
    const beforeHistory = structuredClone(historyState(protectedContext));
    expect(
      await protectedContext.service.execute(
        commandInput('restore-checkpoint', protectedContext, {
          checkpointId: 'root-checkpoint',
          commandId: 'restore-protected-current',
          idempotencyKey: 'restore-protected-current-key',
          expectedWorkingRevision: 1,
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: 'ACCEPTED_SNAPSHOT_PROTECTED' } });
    expect(protectedContext.repository.current).toEqual(beforeCurrent);
    expect(historyState(protectedContext)).toEqual(beforeHistory);

    const ancestorContext = setup();
    await ancestorContext.service.execute(
      commandInput('create-checkpoint', ancestorContext, { checkpointId: 'root-checkpoint' }),
    );
    await applyPatch(ancestorContext);
    ancestorContext.acceptedRevisions.add(0);
    const acceptedRevisionSet = [...ancestorContext.acceptedRevisions];
    const restored = await ancestorContext.service.execute(
      commandInput('restore-checkpoint', ancestorContext, {
        checkpointId: 'root-checkpoint',
        commandId: 'restore-accepted-ancestor',
        idempotencyKey: 'restore-accepted-ancestor-key',
        expectedWorkingRevision: 1,
      }),
    );
    expect(restored).toMatchObject({
      ok: true,
      data: { entry: { transitionKind: 'restore', toRevision: 2 } },
    });
    expect(ancestorContext.repository.current).toMatchObject({
      workingRevision: 2,
      payload: { title: 'Original' },
    });
    expect([...ancestorContext.acceptedRevisions]).toEqual(acceptedRevisionSet);
    expect(historyState(ancestorContext).checkpoints[0]).toMatchObject({
      checkpointId: 'root-checkpoint',
      revision: 0,
    });
  });

  it('replays the same command, conflicts on semantic reuse, and leaves no failed reservations', async () => {
    const context = setup();
    const first = await applyPatch(context);
    const revisionAfterFirst = context.repository.current.workingRevision;
    const replay = await applyPatch(context);
    expect(replay).toMatchObject({ ok: true, data: { replayed: true } });
    expect(context.repository.current.workingRevision).toBe(revisionAfterFirst);
    expect(historyState(context).entries).toHaveLength(1);
    expect(
      await applyPatch(context, {
        operations: [{ type: 'set', path: [{ type: 'key', key: 'title' }], value: 'Different' }],
      }),
    ).toMatchObject({ ok: false, error: { code: 'IDEMPOTENCY_CONFLICT' } });
    expect(first).toMatchObject({ ok: true });

    const failed = setup();
    failed.repository.failSave = true;
    expect(await applyPatch(failed)).toMatchObject({
      ok: false,
      error: { code: 'PATCH_REJECTED' },
    });
    expect(failed.repository.current.workingRevision).toBe(0);
    expect(failed.patchRecords.size).toBe(0);
    expect(historyState(failed).entries).toHaveLength(0);
    expect(historyState(failed).idempotencyRecords).toHaveLength(0);

    const historyCommand = commandInput('undo', context, {
      commandId: 'undo-idempotent',
      idempotencyKey: 'undo-idempotent-key',
      expectedWorkingRevision: 1,
    });
    const firstUndo = await context.service.execute(historyCommand);
    const beforeUndoReplay = {
      current: structuredClone(context.repository.current),
      history: structuredClone(historyState(context)),
    };
    const undoReplay = await context.service.execute(historyCommand);
    expect(firstUndo).toMatchObject({ ok: true, data: { replayed: false } });
    expect(undoReplay).toMatchObject({ ok: true, data: { replayed: true } });
    expect(context.repository.current).toEqual(beforeUndoReplay.current);
    expect(historyState(context)).toEqual(beforeUndoReplay.history);
    if (
      !firstUndo.ok ||
      firstUndo.data.kind !== 'history-transition-applied' ||
      !undoReplay.ok ||
      undoReplay.data.kind !== 'history-transition-applied'
    )
      throw new Error('Expected history command transition results.');
    expect(undoReplay.data.entry).toEqual(firstUndo.data.entry);
    expect(undoReplay.data.value).toEqual(firstUndo.data.value);
    expect(
      await context.service.execute({
        ...historyCommand,
        commandId: 'undo-idempotent-conflict',
        expectedWorkingRevision: 2,
      }),
    ).toMatchObject({ ok: false, error: { code: 'IDEMPOTENCY_CONFLICT' } });
  });

  it('rolls back canonical state when history commit or patch idempotency fails', async () => {
    const historyFailure = setup();
    historyFailure.historyStore.failPut = true;
    expect(await applyPatch(historyFailure)).toMatchObject({
      ok: false,
      error: { code: 'HISTORY_STORE_FAILURE' },
    });
    expect(historyFailure.repository.current.workingRevision).toBe(0);
    expect(historyFailure.patchRecords.size).toBe(0);
    expect(historyState(historyFailure).entries).toHaveLength(0);

    const patchFailureContext = setup();
    patchFailureContext.failPatchIdempotencyPut = true;
    expect(await applyPatch(patchFailureContext)).toMatchObject({
      ok: false,
      error: { code: 'PATCH_REJECTED', patchCode: 'IDEMPOTENCY_FAILURE' },
    });
    expect(patchFailureContext.repository.current.workingRevision).toBe(0);
    expect(patchFailureContext.patchRecords.size).toBe(0);
    expect(historyState(patchFailureContext).idempotencyRecords).toHaveLength(0);
  });

  it('rolls back generated undo, redo, and restore transitions and releases reservations', async () => {
    const undoContext = setup();
    await applyPatch(undoContext);
    const undoCommand = commandInput('undo', undoContext);
    const undoBefore = {
      current: structuredClone(undoContext.repository.current),
      history: structuredClone(historyState(undoContext)),
      patchRecords: structuredClone([...undoContext.patchRecords.entries()]),
    };
    undoContext.historyStore.failPut = true;
    expect(await undoContext.service.execute(undoCommand)).toMatchObject({
      ok: false,
      error: { code: 'HISTORY_STORE_FAILURE' },
    });
    expect(undoContext.repository.current).toEqual(undoBefore.current);
    expect(historyState(undoContext)).toEqual(undoBefore.history);
    expect([...undoContext.patchRecords.entries()]).toEqual(undoBefore.patchRecords);
    undoContext.historyStore.failPut = false;
    expect(await undoContext.service.execute(undoCommand)).toMatchObject({
      ok: true,
      data: { replayed: false, entry: { transitionKind: 'undo', toRevision: 2 } },
    });

    const repositoryFailureContext = setup();
    await applyPatch(repositoryFailureContext);
    const repositoryFailureBefore = {
      current: structuredClone(repositoryFailureContext.repository.current),
      history: structuredClone(historyState(repositoryFailureContext)),
      patchRecords: structuredClone([...repositoryFailureContext.patchRecords.entries()]),
    };
    const repositoryFailureCommand = commandInput('undo', repositoryFailureContext);
    repositoryFailureContext.repository.failSave = true;
    expect(await repositoryFailureContext.service.execute(repositoryFailureCommand)).toMatchObject({
      ok: false,
      error: { code: 'PATCH_REJECTED', patchCode: 'REPOSITORY_FAILURE' },
    });
    expect(repositoryFailureContext.repository.current).toEqual(repositoryFailureBefore.current);
    expect(historyState(repositoryFailureContext)).toEqual(repositoryFailureBefore.history);
    expect([...repositoryFailureContext.patchRecords.entries()]).toEqual(
      repositoryFailureBefore.patchRecords,
    );
    repositoryFailureContext.repository.failSave = false;
    expect(await repositoryFailureContext.service.execute(repositoryFailureCommand)).toMatchObject({
      ok: true,
      data: { replayed: false, entry: { transitionKind: 'undo', toRevision: 2 } },
    });

    const redoContext = setup();
    await applyPatch(redoContext);
    await redoContext.service.execute(commandInput('undo', redoContext));
    const redoCommand = commandInput('redo', redoContext);
    const redoBefore = {
      current: structuredClone(redoContext.repository.current),
      history: structuredClone(historyState(redoContext)),
      patchRecords: structuredClone([...redoContext.patchRecords.entries()]),
    };
    redoContext.historyStore.failPut = true;
    expect(await redoContext.service.execute(redoCommand)).toMatchObject({
      ok: false,
      error: { code: 'HISTORY_STORE_FAILURE' },
    });
    expect(redoContext.repository.current).toEqual(redoBefore.current);
    expect(historyState(redoContext)).toEqual(redoBefore.history);
    expect([...redoContext.patchRecords.entries()]).toEqual(redoBefore.patchRecords);
    redoContext.historyStore.failPut = false;
    expect(await redoContext.service.execute(redoCommand)).toMatchObject({
      ok: true,
      data: { replayed: false, entry: { transitionKind: 'redo', toRevision: 3 } },
    });

    const restoreContext = setup();
    await restoreContext.service.execute(
      commandInput('create-checkpoint', restoreContext, { checkpointId: 'root-checkpoint' }),
    );
    await applyPatch(restoreContext);
    const restoreCommand = commandInput('restore-checkpoint', restoreContext, {
      checkpointId: 'root-checkpoint',
    });
    const restoreBefore = {
      current: structuredClone(restoreContext.repository.current),
      history: structuredClone(historyState(restoreContext)),
      patchRecords: structuredClone([...restoreContext.patchRecords.entries()]),
    };
    restoreContext.historyStore.failPut = true;
    expect(await restoreContext.service.execute(restoreCommand)).toMatchObject({
      ok: false,
      error: { code: 'HISTORY_STORE_FAILURE' },
    });
    expect(restoreContext.repository.current).toEqual(restoreBefore.current);
    expect(historyState(restoreContext)).toEqual(restoreBefore.history);
    expect([...restoreContext.patchRecords.entries()]).toEqual(restoreBefore.patchRecords);
    restoreContext.historyStore.failPut = false;
    expect(await restoreContext.service.execute(restoreCommand)).toMatchObject({
      ok: true,
      data: { replayed: false, entry: { transitionKind: 'restore', toRevision: 2 } },
    });

    const patchIdempotencyContext = setup();
    await applyPatch(patchIdempotencyContext);
    const patchIdempotencyBefore = {
      current: structuredClone(patchIdempotencyContext.repository.current),
      history: structuredClone(historyState(patchIdempotencyContext)),
      patchRecords: structuredClone([...patchIdempotencyContext.patchRecords.entries()]),
    };
    const patchIdempotencyCommand = commandInput('undo', patchIdempotencyContext);
    patchIdempotencyContext.failPatchIdempotencyPut = true;
    expect(await patchIdempotencyContext.service.execute(patchIdempotencyCommand)).toMatchObject({
      ok: false,
      error: { code: 'PATCH_REJECTED', patchCode: 'IDEMPOTENCY_FAILURE' },
    });
    expect(patchIdempotencyContext.repository.current).toEqual(patchIdempotencyBefore.current);
    expect(historyState(patchIdempotencyContext)).toEqual(patchIdempotencyBefore.history);
    expect([...patchIdempotencyContext.patchRecords.entries()]).toEqual(
      patchIdempotencyBefore.patchRecords,
    );
    patchIdempotencyContext.failPatchIdempotencyPut = false;
    expect(await patchIdempotencyContext.service.execute(patchIdempotencyCommand)).toMatchObject({
      ok: true,
      data: { replayed: false, entry: { transitionKind: 'undo', toRevision: 2 } },
    });
  });

  it('serializes concurrent identical history commands into one transition and one replay', async () => {
    const context = setup();
    await applyPatch(context);
    const command = commandInput('undo', context, {
      commandId: 'concurrent-undo',
      idempotencyKey: 'concurrent-undo-key',
    });
    const [first, second] = await Promise.all([
      context.service.execute(command),
      context.service.execute(command),
    ]);
    expect(
      [first, second].filter(
        (result) =>
          result.ok && result.data.kind === 'history-transition-applied' && !result.data.replayed,
      ),
    ).toHaveLength(1);
    expect(
      [first, second].filter(
        (result) =>
          result.ok && result.data.kind === 'history-transition-applied' && result.data.replayed,
      ),
    ).toHaveLength(1);
    expect(context.repository.current.workingRevision).toBe(2);
    expect(historyState(context).entries).toHaveLength(2);
    expect(historyState(context).idempotencyRecords).toHaveLength(2);
  });

  it('keeps checkpoint state and redo state unchanged when checkpoint commit fails', async () => {
    const context = setup();
    await applyPatch(context);
    const before = structuredClone(historyState(context));
    context.historyStore.failPut = true;
    expect(await context.service.execute(commandInput('create-checkpoint', context))).toMatchObject(
      {
        ok: false,
        error: { code: 'HISTORY_STORE_FAILURE' },
      },
    );
    expect(context.repository.current.workingRevision).toBe(1);
    expect(historyState(context)).toEqual(before);
  });
});
