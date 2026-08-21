import {
  parseArtifactHistoryCommand,
  type ArtifactCheckpoint,
  type ArtifactCheckpointCreatedResult,
  type ArtifactCheckpointFoundResult,
  type ArtifactEnvelope,
  type ArtifactHistoryCommand,
  type ArtifactHistoryEntry,
  type ArtifactHistoryErrorCode,
  type ArtifactHistoryIdempotencyRecord,
  type ArtifactHistorySource,
  type ArtifactHistoryState,
  type ArtifactHistoryTarget,
  type ArtifactHistoryTransitionKind,
  type ArtifactHistoryTransitionResult,
  type ArtifactPatch,
  type ArtifactPatchOperation,
  type CreateArtifactCheckpointCommand,
  type RestoreArtifactCheckpointCommand,
  type UndoArtifactHistoryCommand,
  type RedoArtifactHistoryCommand,
} from '@vibeproductpal/contracts';
import {
  appendForwardHistoryTransition,
  appendRedoHistoryTransition,
  appendUndoHistoryTransition,
  cloneArtifactJsonValue,
  deepFreezeArtifactValue,
  invertJsonValueOperations,
  restoreOperationsBetween,
  sha256CanonicalJson,
  type HistoryLedger,
  type HistoryTransitionLike,
  type JsonValue,
} from '@vibeproductpal/domain';
import type { ArtifactPatchStateBoundary } from './artifact-patch-adapter';
import {
  type ArtifactPatchFailure,
  type ArtifactPatchResult,
  ArtifactPatchService,
} from './artifact-patch-service';
import type { ArtifactRepository, ArtifactRepositoryFailure } from './artifact-repository';
import type { Clock } from './ports';
import { parseAndFingerprintArtifactPatch } from './artifact-patch-validation';

export interface ArtifactHistoryStore {
  readonly get: (target: ArtifactHistoryTarget) => ArtifactHistoryState | undefined;
  readonly put: (target: ArtifactHistoryTarget, state: ArtifactHistoryState) => void;
  readonly capture: () => unknown;
  readonly restore: (snapshot: unknown) => void;
}

export interface ArtifactHistorySnapshotAuthority {
  readonly isRevisionAccepted: (target: ArtifactHistoryTarget, revision: number) => boolean;
}

export interface ArtifactHistoryPorts<TPayload extends JsonValue> {
  readonly activeProjectId: string;
  readonly schemaKey: import('@vibeproductpal/contracts').ArtifactSchemaKey<TPayload>;
  readonly repository: ArtifactRepository;
  readonly patchService: ArtifactPatchService<TPayload>;
  readonly clock: Clock;
  readonly history: ArtifactHistoryStore;
  readonly canonicalState: ArtifactPatchStateBoundary;
  readonly acceptedSnapshots: ArtifactHistorySnapshotAuthority;
}

export type ArtifactHistoryFailureCode = ArtifactHistoryErrorCode;

export interface ArtifactHistoryFailure {
  readonly code: ArtifactHistoryFailureCode;
  readonly message: string;
  readonly path?: string;
  readonly operationIndex?: number;
  readonly patchCode?: ArtifactPatchFailure['code'];
}

export type ArtifactHistoryResult<TPayload extends JsonValue = JsonValue> =
  | { readonly ok: true; readonly data: ArtifactHistoryTransitionResult<TPayload> }
  | { readonly ok: true; readonly data: ArtifactCheckpointCreatedResult }
  | { readonly ok: true; readonly data: ArtifactCheckpointFoundResult }
  | { readonly ok: false; readonly error: ArtifactHistoryFailure };

const emptyState = (): ArtifactHistoryState => ({
  entries: [],
  undoHistoryIds: [],
  redoHistoryIds: [],
  checkpoints: [],
  idempotencyRecords: [],
});

const cloneData = <T>(value: T): T =>
  deepFreezeArtifactValue(cloneArtifactJsonValue(value as unknown as JsonValue) as unknown as T);

const cloneState = (state: ArtifactHistoryState): ArtifactHistoryState => cloneData(state);

const scopeKey = (target: ArtifactHistoryTarget): string =>
  [
    target.projectId,
    target.arena,
    target.artifactId,
    target.artifactType,
    String(target.schemaVersion),
  ].join('|');

export class InMemoryArtifactHistoryStore implements ArtifactHistoryStore {
  private readonly values = new Map<string, ArtifactHistoryState>();

  public get = (target: ArtifactHistoryTarget): ArtifactHistoryState | undefined => {
    const state = this.values.get(scopeKey(target));
    return state === undefined ? undefined : cloneState(state);
  };

  public put = (target: ArtifactHistoryTarget, state: ArtifactHistoryState): void => {
    this.values.set(scopeKey(target), cloneState(state));
  };

  public capture = (): unknown => new Map(this.values);

  public restore = (snapshot: unknown): void => {
    if (!(snapshot instanceof Map)) throw new TypeError('History store snapshot is invalid.');
    this.values.clear();
    for (const [key, state] of snapshot as Map<string, ArtifactHistoryState>)
      this.values.set(key, cloneState(state));
  };
}

const failure = (
  code: ArtifactHistoryFailureCode,
  message: string,
  details: Omit<ArtifactHistoryFailure, 'code' | 'message'> = {},
): { readonly ok: false; readonly error: ArtifactHistoryFailure } => ({
  ok: false,
  error: { code, message, ...details },
});

const parseFailure = (
  error: Extract<ReturnType<typeof parseArtifactHistoryCommand>, { readonly ok: false }>['error'],
): { readonly ok: false; readonly error: ArtifactHistoryFailure } =>
  failure(error.code, error.message, error.path === undefined ? {} : { path: error.path });

const patchFailure = (
  error: ArtifactPatchFailure,
): { readonly ok: false; readonly error: ArtifactHistoryFailure } => {
  if (error.code === 'STALE_REVISION')
    return failure(
      'STALE_WORKING_REVISION',
      'The history command targets a stale working revision.',
      {
        patchCode: error.code,
        ...(error.path === undefined ? {} : { path: error.path }),
        ...(error.operationIndex === undefined ? {} : { operationIndex: error.operationIndex }),
      },
    );
  if (error.code === 'IDEMPOTENCY_CONFLICT')
    return failure('IDEMPOTENCY_CONFLICT', 'The history command idempotency key conflicts.', {
      patchCode: error.code,
    });
  return failure('PATCH_REJECTED', 'The canonical artifact patch was rejected.', {
    patchCode: error.code,
    ...(error.path === undefined ? {} : { path: error.path }),
    ...(error.operationIndex === undefined ? {} : { operationIndex: error.operationIndex }),
  });
};

const repositoryFailure = (
  error: ArtifactRepositoryFailure,
): { readonly ok: false; readonly error: ArtifactHistoryFailure } =>
  error.code === 'NOT_FOUND'
    ? failure('ARTIFACT_NOT_FOUND', 'The working artifact does not exist.')
    : error.code === 'STALE_REVISION'
      ? failure(
          'STALE_WORKING_REVISION',
          'The working artifact changed before the command applied.',
        )
      : failure('HISTORY_STORE_FAILURE', 'The artifact repository rejected the history command.');

const targetFromEnvelope = <TPayload extends JsonValue>(
  envelope: ArtifactEnvelope<TPayload>,
): ArtifactHistoryTarget => ({
  projectId: envelope.projectId,
  arena: envelope.arena,
  artifactId: envelope.artifactId,
  artifactType: envelope.artifactType,
  schemaVersion: envelope.schemaVersion,
});

const targetFromPatch = (patch: ArtifactPatch): ArtifactHistoryTarget => ({
  projectId: patch.projectId,
  arena: patch.arena,
  artifactId: patch.artifactId,
  artifactType: patch.artifactType,
  schemaVersion: patch.schemaVersion,
});

const sameTarget = (left: ArtifactHistoryTarget, right: ArtifactHistoryTarget): boolean =>
  left.projectId === right.projectId &&
  left.arena === right.arena &&
  left.artifactId === right.artifactId &&
  left.artifactType === right.artifactType &&
  left.schemaVersion === right.schemaVersion;

const storedResult = (
  result: ArtifactHistoryResult<JsonValue>,
): ArtifactHistoryTransitionResult | ArtifactCheckpointCreatedResult => {
  if (!result.ok) throw new TypeError('Only successful history results can be stored.');
  return cloneData(result.data) as
    | ArtifactHistoryTransitionResult
    | ArtifactCheckpointCreatedResult;
};

const replayedResult = <TPayload extends JsonValue>(
  result: ArtifactHistoryTransitionResult | ArtifactCheckpointCreatedResult,
): ArtifactHistoryResult<TPayload> => {
  if (result.kind === 'history-transition-applied')
    return {
      ok: true,
      data: {
        ...cloneData(result),
        replayed: true,
        value: cloneData(result.value) as ArtifactEnvelope<TPayload>,
      },
    };
  return { ok: true, data: { ...cloneData(result), replayed: true } };
};

const priorFor = (
  state: ArtifactHistoryState,
  idempotencyKey: string,
  fingerprint: string,
):
  | { readonly ok: true; readonly record?: ArtifactHistoryIdempotencyRecord }
  | { readonly ok: false; readonly error: ArtifactHistoryFailure } => {
  const record = state.idempotencyRecords.find((item) => item.idempotencyKey === idempotencyKey);
  if (record === undefined) return { ok: true };
  if (record.fingerprint !== fingerprint)
    return failure('IDEMPOTENCY_CONFLICT', 'The history idempotency key has conflicting input.');
  return { ok: true, record };
};

const withIdempotency = (
  state: ArtifactHistoryState,
  idempotencyKey: string,
  fingerprint: string,
  result: ArtifactHistoryResult<JsonValue>,
): ArtifactHistoryState => ({
  ...state,
  idempotencyRecords: [
    ...state.idempotencyRecords,
    { idempotencyKey, fingerprint, result: storedResult(result) },
  ],
});

const ledgerFor = (state: ArtifactHistoryState): HistoryLedger => ({
  entries: state.entries.map((entry) => ({
    historyId: entry.historyId,
    fromRevision: entry.fromRevision,
    toRevision: entry.toRevision,
    forwardOperations: entry.forwardOperations,
    inverseOperations: entry.inverseOperations,
  })),
  undoHistoryIds: state.undoHistoryIds,
  redoHistoryIds: state.redoHistoryIds,
});

const transitionFor = (
  state: ArtifactHistoryState,
  historyId: string,
): ArtifactHistoryEntry | undefined => state.entries.find((entry) => entry.historyId === historyId);

const toDomainTransition = (entry: ArtifactHistoryEntry): HistoryTransitionLike => ({
  historyId: entry.historyId,
  fromRevision: entry.fromRevision,
  toRevision: entry.toRevision,
  forwardOperations: entry.forwardOperations,
  inverseOperations: entry.inverseOperations,
});

const generatedPatchIdentity = (type: string, fingerprint: string) => ({
  patchId: `h-${type}-${fingerprint.slice(0, 32)}`,
  idempotencyKey: `hi-${type}-${fingerprint}`,
});

export class ArtifactHistoryService<TPayload extends JsonValue> {
  private readonly mutationTails = new Map<string, Promise<void>>();

  public constructor(private readonly ports: ArtifactHistoryPorts<TPayload>) {}

  public async applyPatch(input: unknown): Promise<ArtifactHistoryResult<TPayload>> {
    const parsed = parseAndFingerprintArtifactPatch(input);
    if (!parsed.ok) return patchFailure(parsed.error);
    const { patch, fingerprint } = parsed;
    if (patch.projectId !== this.ports.activeProjectId)
      return failure('PROJECT_MISMATCH', 'The patch targets another active project.');

    const target = targetFromPatch(patch);
    return this.withMutation(target, async () => {
      const stateResult = this.readState(target);
      if (!stateResult.ok) return stateResult;
      const prior = priorFor(stateResult.value, patch.idempotencyKey, fingerprint);
      if (!prior.ok) return prior;
      if (prior.record !== undefined) return replayedResult<TPayload>(prior.record.result);

      const currentResult = await this.ports.repository.getWorking(
        this.ports.schemaKey,
        patch.projectId,
      );
      if (!currentResult.ok) return repositoryFailure(currentResult.error);

      const snapshots = this.captureBoundaries();
      if (!snapshots.ok) return snapshots;
      try {
        const applied = await this.ports.patchService.execute(patch);
        if (!applied.ok) return patchFailure(applied.error);
        if (applied.data.replayed)
          return failure(
            'HISTORY_CORRUPT',
            'The canonical patch replay has no matching history idempotency record.',
          );
        const inverse = invertJsonValueOperations(
          currentResult.value.payload,
          patch.operations as unknown as readonly import('@vibeproductpal/domain').JsonValuePathOperation[],
        );
        if (!inverse.ok)
          return this.rollback(snapshots, 'HISTORY_CORRUPT', 'The patch inverse is invalid.');
        const entry = this.makeEntry(
          target,
          'patch',
          { kind: 'patch', patchId: patch.patchId },
          patch,
          fingerprint,
          currentResult.value,
          applied.data,
          inverse.value,
        );
        const nextLedger = appendForwardHistoryTransition(
          ledgerFor(stateResult.value),
          toDomainTransition(entry),
        );
        const result: ArtifactHistoryResult<JsonValue> = {
          ok: true,
          data: {
            kind: 'history-transition-applied',
            replayed: false,
            entry,
            value: applied.data.value as ArtifactEnvelope<JsonValue>,
          },
        };
        const nextState: ArtifactHistoryState = withIdempotency(
          {
            ...stateResult.value,
            entries: [...stateResult.value.entries, entry],
            undoHistoryIds: nextLedger.undoHistoryIds,
            redoHistoryIds: nextLedger.redoHistoryIds,
          },
          patch.idempotencyKey,
          fingerprint,
          result,
        );
        try {
          this.ports.history.put(target, nextState);
        } catch {
          return this.rollback(
            snapshots,
            'HISTORY_STORE_FAILURE',
            'The history state could not be committed.',
          );
        }
        return result as ArtifactHistoryResult<TPayload>;
      } catch {
        return this.rollback(
          snapshots,
          'ATOMICITY_FAILURE',
          'The history transition failed atomically.',
        );
      }
    });
  }

  public async execute(input: unknown): Promise<ArtifactHistoryResult<TPayload>> {
    const parsed = parseArtifactHistoryCommand(input);
    if (!parsed.ok) return parseFailure(parsed.error);
    const command = parsed.value;
    if (command.type === 'lookup-checkpoint') return this.lookupParsed(command);

    const fingerprint = sha256CanonicalJson(command);
    if (!fingerprint.ok)
      return failure('INVALID_VALUE', 'The history command fingerprint could not be computed.');
    return this.withMutation(command.target, async () => {
      const stateResult = this.readState(command.target);
      if (!stateResult.ok) return stateResult;
      const prior = priorFor(stateResult.value, command.idempotencyKey, fingerprint.value);
      if (!prior.ok) return prior;
      if (prior.record !== undefined) return replayedResult<TPayload>(prior.record.result);

      const currentResult = await this.readCurrent(command.target, command.expectedWorkingRevision);
      if (!currentResult.ok) return currentResult;
      if (
        (command.type === 'undo' ||
          command.type === 'redo' ||
          command.type === 'restore-checkpoint') &&
        this.ports.acceptedSnapshots.isRevisionAccepted(
          command.target,
          currentResult.value.workingRevision,
        )
      )
        return failure(
          'ACCEPTED_SNAPSHOT_PROTECTED',
          'History cannot undo, redo, or restore an accepted working revision.',
        );

      if (command.type === 'create-checkpoint')
        return this.createCheckpoint(
          command,
          fingerprint.value,
          stateResult.value,
          currentResult.value,
        );
      if (command.type === 'undo')
        return this.undo(command, fingerprint.value, stateResult.value, currentResult.value);
      if (command.type === 'redo')
        return this.redo(command, fingerprint.value, stateResult.value, currentResult.value);
      return this.restore(command, fingerprint.value, stateResult.value, currentResult.value);
    });
  }

  public async lookupCheckpoint(input: unknown): Promise<ArtifactHistoryResult<TPayload>> {
    const parsed = parseArtifactHistoryCommand(input);
    if (!parsed.ok) return parseFailure(parsed.error);
    return parsed.value.type === 'lookup-checkpoint'
      ? this.lookupParsed(parsed.value)
      : failure('UNSUPPORTED_COMMAND', 'Only lookup-checkpoint is supported by this method.');
  }

  private async withMutation<TResult>(
    target: ArtifactHistoryTarget,
    action: () => Promise<TResult>,
  ): Promise<TResult> {
    const key = scopeKey(target);
    const previous = this.mutationTails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.mutationTails.set(key, current);
    try {
      await previous;
      return await action();
    } finally {
      release();
      if (this.mutationTails.get(key) === current) this.mutationTails.delete(key);
    }
  }

  private readState(
    target: ArtifactHistoryTarget,
  ):
    | { readonly ok: true; readonly value: ArtifactHistoryState }
    | { readonly ok: false; readonly error: ArtifactHistoryFailure } {
    try {
      return { ok: true, value: this.ports.history.get(target) ?? emptyState() };
    } catch {
      return failure('HISTORY_STORE_FAILURE', 'The history state could not be read.');
    }
  }

  private async readCurrent(
    target: ArtifactHistoryTarget,
    expectedRevision: number,
  ): Promise<
    | { readonly ok: true; readonly value: ArtifactEnvelope<TPayload> }
    | { readonly ok: false; readonly error: ArtifactHistoryFailure }
  > {
    if (target.projectId !== this.ports.activeProjectId)
      return failure('PROJECT_MISMATCH', 'The history command targets another active project.');
    const result = await this.ports.repository.getWorking(this.ports.schemaKey, target.projectId);
    if (!result.ok) return repositoryFailure(result.error);
    const current = result.value;
    if (current.projectId !== target.projectId)
      return failure('PROJECT_MISMATCH', 'The working artifact belongs to another project.');
    if (current.arena !== target.arena)
      return failure('ARENA_MISMATCH', 'The history command arena does not match the artifact.');
    if (current.artifactId !== target.artifactId)
      return failure(
        'ARTIFACT_MISMATCH',
        'The history command artifact does not match the artifact.',
      );
    if (current.artifactType !== target.artifactType)
      return failure('ARTIFACT_TYPE_MISMATCH', 'The history command artifact type does not match.');
    if (current.schemaVersion !== target.schemaVersion)
      return failure('SCHEMA_VERSION_MISMATCH', 'The history command schema does not match.');
    if (current.workingRevision !== expectedRevision)
      return failure(
        'STALE_WORKING_REVISION',
        'The history command targets a stale working revision.',
      );
    return { ok: true, value: current };
  }

  private lookupParsed(
    command: Extract<ArtifactHistoryCommand, { readonly type: 'lookup-checkpoint' }>,
  ): ArtifactHistoryResult<TPayload> {
    if (command.target.projectId !== this.ports.activeProjectId)
      return failure('PROJECT_MISMATCH', 'The history command targets another active project.');
    const stateResult = this.readState(command.target);
    if (!stateResult.ok) return stateResult;
    const checkpoint = stateResult.value.checkpoints.find(
      (item) => item.checkpointId === command.checkpointId,
    );
    if (checkpoint === undefined || !sameTarget(checkpoint.target, command.target))
      return failure('CHECKPOINT_NOT_FOUND', 'The requested checkpoint does not exist.');
    return { ok: true, data: { kind: 'checkpoint-found', checkpoint: cloneData(checkpoint) } };
  }

  private async createCheckpoint(
    command: CreateArtifactCheckpointCommand,
    fingerprint: string,
    state: ArtifactHistoryState,
    current: ArtifactEnvelope<TPayload>,
  ): Promise<ArtifactHistoryResult<TPayload>> {
    const existing = state.checkpoints.find((item) => item.checkpointId === command.checkpointId);
    const sameLabel = existing?.label === command.label;
    if (existing !== undefined) {
      if (
        !sameTarget(existing.target, command.target) ||
        existing.revision !== current.workingRevision ||
        !sameLabel
      )
        return failure(
          'CHECKPOINT_CONFLICT',
          'The checkpoint ID is already bound to another request.',
        );
      const result: ArtifactHistoryResult<JsonValue> = {
        ok: true,
        data: { kind: 'checkpoint-created', replayed: true, checkpoint: existing },
      };
      return this.commitStateOnly(
        command.target,
        withIdempotency(state, command.idempotencyKey, fingerprint, result),
        result,
      );
    }

    const sourceMatches = state.entries.filter(
      (entry) => entry.toRevision === current.workingRevision,
    );
    if (current.workingRevision > 0 && sourceMatches.length !== 1)
      return failure(
        'CHECKPOINT_REVISION_UNAVAILABLE',
        'The current revision has no unique history entry for checkpointing.',
      );
    const checkpoint: ArtifactCheckpoint = {
      checkpointId: command.checkpointId,
      ...(command.label === undefined ? {} : { label: command.label }),
      target: command.target,
      revision: current.workingRevision,
      ...(sourceMatches.length === 1 ? { sourceHistoryId: sourceMatches[0]!.historyId } : {}),
      createdAt: this.ports.clock.now(),
    };
    const result: ArtifactHistoryResult<JsonValue> = {
      ok: true,
      data: { kind: 'checkpoint-created', replayed: false, checkpoint },
    };
    return this.commitStateOnly(
      command.target,
      withIdempotency(
        {
          ...state,
          checkpoints: [...state.checkpoints, checkpoint],
        },
        command.idempotencyKey,
        fingerprint,
        result,
      ),
      result,
    );
  }

  private async undo(
    command: UndoArtifactHistoryCommand,
    fingerprint: string,
    state: ArtifactHistoryState,
    current: ArtifactEnvelope<TPayload>,
  ): Promise<ArtifactHistoryResult<TPayload>> {
    const sourceHistoryId = state.undoHistoryIds[state.undoHistoryIds.length - 1];
    if (sourceHistoryId === undefined)
      return failure('NO_UNDO_AVAILABLE', 'No history transition can be undone.');
    const source = transitionFor(state, sourceHistoryId);
    if (source === undefined)
      return failure('HISTORY_CORRUPT', 'The undo stack references missing history.');
    return this.applyGeneratedTransition(
      command,
      fingerprint,
      state,
      current,
      'undo',
      source.inverseOperations,
      { kind: 'undo', sourceHistoryId },
      sourceHistoryId,
    );
  }

  private async redo(
    command: RedoArtifactHistoryCommand,
    fingerprint: string,
    state: ArtifactHistoryState,
    current: ArtifactEnvelope<TPayload>,
  ): Promise<ArtifactHistoryResult<TPayload>> {
    const sourceHistoryId = state.redoHistoryIds[state.redoHistoryIds.length - 1];
    if (sourceHistoryId === undefined)
      return failure('NO_REDO_AVAILABLE', 'No history transition can be redone.');
    const source = transitionFor(state, sourceHistoryId);
    if (source === undefined)
      return failure('HISTORY_CORRUPT', 'The redo stack references missing history.');
    return this.applyGeneratedTransition(
      command,
      fingerprint,
      state,
      current,
      'redo',
      source.forwardOperations,
      { kind: 'redo', sourceHistoryId },
      sourceHistoryId,
    );
  }

  private async restore(
    command: RestoreArtifactCheckpointCommand,
    fingerprint: string,
    state: ArtifactHistoryState,
    current: ArtifactEnvelope<TPayload>,
  ): Promise<ArtifactHistoryResult<TPayload>> {
    const checkpoint = state.checkpoints.find((item) => item.checkpointId === command.checkpointId);
    if (checkpoint === undefined || !sameTarget(checkpoint.target, command.target))
      return failure('CHECKPOINT_NOT_FOUND', 'The requested checkpoint does not exist.');
    const restoreOperations = restoreOperationsBetween(
      ledgerFor(state),
      current.workingRevision,
      checkpoint.revision,
    );
    if (!restoreOperations.ok)
      return restoreOperations.error.code === 'RESTORE_NOOP'
        ? failure('RESTORE_NOOP', restoreOperations.error.message)
        : failure('CHECKPOINT_REVISION_UNAVAILABLE', restoreOperations.error.message);
    if (restoreOperations.value.length === 0)
      return failure('HISTORY_CORRUPT', 'The checkpoint restore produced no operations.');
    return this.applyGeneratedTransition(
      command,
      fingerprint,
      state,
      current,
      'restore',
      restoreOperations.value,
      {
        kind: 'restore',
        checkpointId: checkpoint.checkpointId,
        sourceRevision: checkpoint.revision,
      },
    );
  }

  private async applyGeneratedTransition(
    command:
      | UndoArtifactHistoryCommand
      | RedoArtifactHistoryCommand
      | RestoreArtifactCheckpointCommand,
    fingerprint: string,
    state: ArtifactHistoryState,
    current: ArtifactEnvelope<TPayload>,
    transitionKind: Exclude<ArtifactHistoryTransitionKind, 'patch'>,
    operations: readonly import('@vibeproductpal/domain').JsonValuePathOperation[],
    source: ArtifactHistorySource,
    sourceHistoryId?: string,
  ): Promise<ArtifactHistoryResult<TPayload>> {
    if (transitionKind === 'redo') {
      if (
        sourceHistoryId === undefined ||
        state.redoHistoryIds[state.redoHistoryIds.length - 1] !== sourceHistoryId
      )
        return failure(
          'HISTORY_CORRUPT',
          'The redo stack is not ordered for the requested transition.',
        );
    }
    const identity = generatedPatchIdentity(command.type, fingerprint);
    const patch: ArtifactPatch = {
      patchId: identity.patchId,
      idempotencyKey: identity.idempotencyKey,
      projectId: command.target.projectId,
      arena: command.target.arena,
      artifactId: command.target.artifactId,
      artifactType: command.target.artifactType,
      schemaVersion: command.target.schemaVersion,
      expectedWorkingRevision: command.expectedWorkingRevision,
      target: {
        projectId: command.target.projectId,
        arena: command.target.arena,
        artifactId: command.target.artifactId,
      },
      references: [],
      origin: { kind: 'manual' },
      operations: operations as unknown as readonly ArtifactPatchOperation[],
    };
    const snapshots = this.captureBoundaries();
    if (!snapshots.ok) return snapshots;
    try {
      const applied = await this.ports.patchService.execute(patch);
      if (!applied.ok) return patchFailure(applied.error);
      if (applied.data.replayed)
        return this.rollback(
          snapshots,
          'HISTORY_CORRUPT',
          'The generated history patch unexpectedly replayed.',
        );
      const inverse = invertJsonValueOperations(current.payload, operations);
      if (!inverse.ok)
        return this.rollback(snapshots, 'HISTORY_CORRUPT', 'The generated inverse is invalid.');
      const entry = this.makeEntry(
        command.target,
        transitionKind,
        source,
        patch,
        applied.data.fingerprint,
        current,
        applied.data,
        inverse.value,
      );
      const ledger = ledgerFor(state);
      const nextLedger =
        transitionKind === 'undo'
          ? appendUndoHistoryTransition(ledger, toDomainTransition(entry), sourceHistoryId!)
          : transitionKind === 'redo'
            ? appendRedoHistoryTransition(ledger, toDomainTransition(entry))
            : appendForwardHistoryTransition(ledger, toDomainTransition(entry));
      const result: ArtifactHistoryResult<JsonValue> = {
        ok: true,
        data: {
          kind: 'history-transition-applied',
          replayed: false,
          entry,
          value: applied.data.value as ArtifactEnvelope<JsonValue>,
        },
      };
      const nextState = withIdempotency(
        {
          ...state,
          entries: [...state.entries, entry],
          undoHistoryIds: nextLedger.undoHistoryIds,
          redoHistoryIds: nextLedger.redoHistoryIds,
        },
        command.idempotencyKey,
        fingerprint,
        result,
      );
      try {
        this.ports.history.put(command.target, nextState);
      } catch {
        return this.rollback(
          snapshots,
          'HISTORY_STORE_FAILURE',
          'The history state could not be committed.',
        );
      }
      return result as ArtifactHistoryResult<TPayload>;
    } catch {
      return this.rollback(
        snapshots,
        'ATOMICITY_FAILURE',
        'The history transition failed atomically.',
      );
    }
  }

  private makeEntry(
    target: ArtifactHistoryTarget,
    transitionKind: ArtifactHistoryTransitionKind,
    source: ArtifactHistorySource,
    patch: ArtifactPatch,
    fingerprint: string,
    current: ArtifactEnvelope<TPayload>,
    applied: Extract<ArtifactPatchResult<TPayload>, { readonly ok: true }>['data'],
    inverse: readonly import('@vibeproductpal/domain').JsonValuePathOperation[],
  ): ArtifactHistoryEntry {
    if (
      applied.value.workingRevision !== current.workingRevision + 1 ||
      applied.lineage.changeId.length === 0
    )
      throw new TypeError('The canonical patch did not produce one next revision.');
    return {
      historyId: applied.lineage.changeId,
      target,
      transitionKind,
      fromRevision: current.workingRevision,
      toRevision: applied.value.workingRevision,
      patchId: patch.patchId,
      patchFingerprint: fingerprint,
      origin: cloneData(patch.origin),
      forwardOperations: cloneData(patch.operations),
      inverseOperations: cloneData(inverse) as unknown as readonly ArtifactPatchOperation[],
      source,
      at: applied.lineage.at,
    };
  }

  private captureBoundaries():
    | { readonly ok: true; readonly history: unknown; readonly canonical: unknown }
    | { readonly ok: false; readonly error: ArtifactHistoryFailure } {
    try {
      return {
        ok: true,
        history: this.ports.history.capture(),
        canonical: this.ports.canonicalState.capture(),
      };
    } catch {
      return failure(
        'ATOMICITY_FAILURE',
        'The history command could not capture its state boundary.',
      );
    }
  }

  private rollback<T extends ArtifactHistoryFailureCode>(
    snapshots: { readonly history: unknown; readonly canonical: unknown },
    code: T,
    message: string,
  ): { readonly ok: false; readonly error: ArtifactHistoryFailure } {
    try {
      this.ports.canonicalState.restore(snapshots.canonical);
      this.ports.history.restore(snapshots.history);
      return failure(code, message);
    } catch {
      return failure(
        'ATOMICITY_FAILURE',
        'The history command could not restore its state boundary.',
      );
    }
  }

  private async commitStateOnly(
    target: ArtifactHistoryTarget,
    nextState: ArtifactHistoryState,
    result: ArtifactHistoryResult<JsonValue>,
  ): Promise<ArtifactHistoryResult<TPayload>> {
    let snapshot: unknown;
    try {
      snapshot = this.ports.history.capture();
      this.ports.history.put(target, nextState);
      return result as ArtifactHistoryResult<TPayload>;
    } catch {
      try {
        this.ports.history.restore(snapshot!);
      } catch {
        return failure('ATOMICITY_FAILURE', 'The history state could not be restored.');
      }
      return failure('HISTORY_STORE_FAILURE', 'The history state could not be committed.');
    }
  }
}
