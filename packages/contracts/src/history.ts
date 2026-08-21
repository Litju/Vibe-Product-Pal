import type { JsonValue } from '@vibeproductpal/domain';
import type { ArenaId, ArtifactEnvelope } from './artifacts';
import type { ArtifactPatchOperation, ArtifactPatchOrigin } from './artifact-patches';

export interface ArtifactHistoryTarget {
  readonly projectId: string;
  readonly arena: ArenaId;
  readonly artifactId: string;
  readonly artifactType: string;
  readonly schemaVersion: number;
}

export type ArtifactHistoryTransitionKind = 'patch' | 'undo' | 'redo' | 'restore';

export type ArtifactHistorySource =
  | { readonly kind: 'patch'; readonly patchId: string }
  | { readonly kind: 'undo'; readonly sourceHistoryId: string }
  | { readonly kind: 'redo'; readonly sourceHistoryId: string }
  | {
      readonly kind: 'restore';
      readonly checkpointId: string;
      readonly sourceRevision: number;
    };

export interface ArtifactHistoryEntry {
  readonly historyId: string;
  readonly target: ArtifactHistoryTarget;
  readonly transitionKind: ArtifactHistoryTransitionKind;
  readonly fromRevision: number;
  readonly toRevision: number;
  readonly patchId: string;
  readonly patchFingerprint: string;
  readonly origin: ArtifactPatchOrigin;
  readonly forwardOperations: readonly ArtifactPatchOperation[];
  readonly inverseOperations: readonly ArtifactPatchOperation[];
  readonly source: ArtifactHistorySource;
  readonly at: string;
}

export interface ArtifactCheckpoint {
  readonly checkpointId: string;
  readonly label?: string;
  readonly target: ArtifactHistoryTarget;
  readonly revision: number;
  readonly sourceHistoryId?: string;
  readonly createdAt: string;
}

export interface ArtifactHistoryTransitionResult<TPayload extends JsonValue = JsonValue> {
  readonly kind: 'history-transition-applied';
  readonly replayed: boolean;
  readonly entry: ArtifactHistoryEntry;
  readonly value: ArtifactEnvelope<TPayload>;
}

export interface ArtifactCheckpointCreatedResult {
  readonly kind: 'checkpoint-created';
  readonly replayed: boolean;
  readonly checkpoint: ArtifactCheckpoint;
}

export interface ArtifactCheckpointFoundResult {
  readonly kind: 'checkpoint-found';
  readonly checkpoint: ArtifactCheckpoint;
}

export type ArtifactHistoryStoredSuccess =
  | ArtifactHistoryTransitionResult
  | ArtifactCheckpointCreatedResult;

export interface ArtifactHistoryIdempotencyRecord {
  readonly idempotencyKey: string;
  readonly fingerprint: string;
  readonly result: ArtifactHistoryStoredSuccess;
}

export interface ArtifactHistoryState {
  readonly entries: readonly ArtifactHistoryEntry[];
  readonly undoHistoryIds: readonly string[];
  readonly redoHistoryIds: readonly string[];
  readonly checkpoints: readonly ArtifactCheckpoint[];
  readonly idempotencyRecords: readonly ArtifactHistoryIdempotencyRecord[];
}

export interface ArtifactHistoryCommandBase {
  readonly commandId: string;
  readonly idempotencyKey: string;
  readonly target: ArtifactHistoryTarget;
  readonly expectedWorkingRevision: number;
}

export interface UndoArtifactHistoryCommand extends ArtifactHistoryCommandBase {
  readonly type: 'undo';
}

export interface RedoArtifactHistoryCommand extends ArtifactHistoryCommandBase {
  readonly type: 'redo';
}

export interface CreateArtifactCheckpointCommand extends ArtifactHistoryCommandBase {
  readonly type: 'create-checkpoint';
  readonly checkpointId: string;
  readonly label?: string;
}

export interface LookupArtifactCheckpointCommand {
  readonly type: 'lookup-checkpoint';
  readonly target: ArtifactHistoryTarget;
  readonly checkpointId: string;
}

export interface RestoreArtifactCheckpointCommand extends ArtifactHistoryCommandBase {
  readonly type: 'restore-checkpoint';
  readonly checkpointId: string;
}

export type ArtifactHistoryCommand =
  | UndoArtifactHistoryCommand
  | RedoArtifactHistoryCommand
  | CreateArtifactCheckpointCommand
  | LookupArtifactCheckpointCommand
  | RestoreArtifactCheckpointCommand;

export type ArtifactHistoryParseErrorCode =
  | 'MALFORMED_HISTORY_COMMAND'
  | 'UNKNOWN_FIELD'
  | 'INVALID_VALUE'
  | 'UNSUPPORTED_COMMAND';

export interface ArtifactHistoryParseError {
  readonly code: ArtifactHistoryParseErrorCode;
  readonly path: string;
  readonly message: string;
}

export type ArtifactHistoryParseResult =
  | { readonly ok: true; readonly value: ArtifactHistoryCommand }
  | { readonly ok: false; readonly error: ArtifactHistoryParseError };

export type ArtifactHistoryErrorCode =
  | ArtifactHistoryParseErrorCode
  | 'PROJECT_MISMATCH'
  | 'ARENA_MISMATCH'
  | 'ARTIFACT_MISMATCH'
  | 'ARTIFACT_TYPE_MISMATCH'
  | 'SCHEMA_VERSION_MISMATCH'
  | 'STALE_WORKING_REVISION'
  | 'ARTIFACT_NOT_FOUND'
  | 'NO_UNDO_AVAILABLE'
  | 'NO_REDO_AVAILABLE'
  | 'ACCEPTED_SNAPSHOT_PROTECTED'
  | 'CHECKPOINT_NOT_FOUND'
  | 'CHECKPOINT_CONFLICT'
  | 'CHECKPOINT_REVISION_UNAVAILABLE'
  | 'RESTORE_NOOP'
  | 'HISTORY_CORRUPT'
  | 'IDEMPOTENCY_CONFLICT'
  | 'IDEMPOTENCY_FAILURE'
  | 'HISTORY_STORE_FAILURE'
  | 'PATCH_REJECTED'
  | 'ATOMICITY_FAILURE';

export interface ArtifactHistoryError {
  readonly code: ArtifactHistoryErrorCode;
  readonly message: string;
  readonly path?: string;
  readonly operationIndex?: number;
  readonly patchCode?: string;
}

export type ArtifactHistoryCommandResult<TPayload extends JsonValue = JsonValue> =
  | {
      readonly ok: true;
      readonly data: ArtifactHistoryTransitionResult<TPayload>;
    }
  | { readonly ok: true; readonly data: ArtifactCheckpointCreatedResult }
  | { readonly ok: true; readonly data: ArtifactCheckpointFoundResult }
  | { readonly ok: false; readonly error: ArtifactHistoryError };

type UnknownRecord = Record<string, unknown>;

const parseError = (
  code: ArtifactHistoryParseErrorCode,
  path: string,
  message: string,
): { readonly ok: false; readonly error: ArtifactHistoryParseError } => ({
  ok: false,
  error: { code, path, message },
});

const isRecord = (value: unknown): value is UnknownRecord => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const hasDataProperties = (value: UnknownRecord): boolean =>
  Object.values(Object.getOwnPropertyDescriptors(value)).every(
    (descriptor) => 'value' in descriptor && !descriptor.get && !descriptor.set,
  ) && Object.getOwnPropertySymbols(value).length === 0;

const hasOnlyKeys = (value: UnknownRecord, allowed: readonly string[]): boolean =>
  Object.getOwnPropertyNames(value).every((key) => allowed.includes(key)) &&
  Object.getOwnPropertySymbols(value).length === 0;

const nonEmpty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const stableId = (value: unknown): value is string =>
  nonEmpty(value) && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);

const validRevision = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

const validSchemaVersion = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1;

const validLabel = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 128 && value.trim() === value;

const fieldPath = (base: string, field: string): string =>
  base === '' || base === '$' ? field : `${base}.${field}`;

const parseTarget = (
  input: unknown,
  path: string,
):
  | { readonly ok: true; readonly value: ArtifactHistoryTarget }
  | { readonly ok: false; readonly error: ArtifactHistoryParseError } => {
  if (!isRecord(input) || !hasDataProperties(input))
    return parseError(
      'MALFORMED_HISTORY_COMMAND',
      path,
      'History targets must be plain data objects.',
    );
  const allowed = ['projectId', 'arena', 'artifactId', 'artifactType', 'schemaVersion'] as const;
  if (!hasOnlyKeys(input, allowed))
    return parseError('UNKNOWN_FIELD', path, 'History targets reject unknown fields.');
  if (
    !stableId(input.projectId) ||
    typeof input.arena !== 'string' ||
    !stableId(input.artifactId) ||
    !stableId(input.artifactType) ||
    !validSchemaVersion(input.schemaVersion)
  )
    return parseError('INVALID_VALUE', path, 'History target identity or schema is invalid.');
  if (!['brainstorm', 'system', 'design', 'product', 'export'].includes(input.arena))
    return parseError('INVALID_VALUE', `${path}.arena`, 'History target arena is unsupported.');
  return {
    ok: true,
    value: {
      projectId: input.projectId,
      arena: input.arena as ArtifactHistoryTarget['arena'],
      artifactId: input.artifactId,
      artifactType: input.artifactType,
      schemaVersion: input.schemaVersion,
    },
  };
};

const parseCommandBase = (
  input: UnknownRecord,
  path: string,
):
  | { readonly ok: true; readonly value: ArtifactHistoryCommandBase }
  | { readonly ok: false; readonly error: ArtifactHistoryParseError } => {
  if (!stableId(input.commandId) || !stableId(input.idempotencyKey))
    return parseError('INVALID_VALUE', path, 'History command IDs must be stable.');
  const target = parseTarget(input.target, fieldPath(path, 'target'));
  if (!target.ok) return target;
  if (!validRevision(input.expectedWorkingRevision))
    return parseError(
      'INVALID_VALUE',
      fieldPath(path, 'expectedWorkingRevision'),
      'Expected working revision must be a non-negative safe integer.',
    );
  return {
    ok: true,
    value: {
      commandId: input.commandId,
      idempotencyKey: input.idempotencyKey,
      target: target.value,
      expectedWorkingRevision: input.expectedWorkingRevision,
    },
  };
};

export const parseArtifactHistoryCommand = (input: unknown): ArtifactHistoryParseResult => {
  if (!isRecord(input) || !hasDataProperties(input))
    return parseError(
      'MALFORMED_HISTORY_COMMAND',
      '$',
      'History commands must be plain data objects.',
    );
  if (typeof input.type !== 'string')
    return parseError('INVALID_VALUE', 'type', 'History command type is required.');

  if (input.type === 'lookup-checkpoint') {
    if (!hasOnlyKeys(input, ['type', 'target', 'checkpointId']))
      return parseError('UNKNOWN_FIELD', '$', 'Lookup commands reject unknown fields.');
    const target = parseTarget(input.target, 'target');
    if (!target.ok) return target;
    if (!stableId(input.checkpointId))
      return parseError('INVALID_VALUE', 'checkpointId', 'Checkpoint ID must be stable.');
    return {
      ok: true,
      value: { type: input.type, target: target.value, checkpointId: input.checkpointId },
    };
  }

  const baseKeys = ['type', 'commandId', 'idempotencyKey', 'target', 'expectedWorkingRevision'];
  if (input.type === 'undo' || input.type === 'redo') {
    if (!hasOnlyKeys(input, baseKeys))
      return parseError('UNKNOWN_FIELD', '$', 'Undo and redo commands reject unknown fields.');
    const base = parseCommandBase(input, '$');
    if (!base.ok) return base;
    return { ok: true, value: { ...base.value, type: input.type } };
  }

  if (input.type === 'create-checkpoint') {
    if (!hasOnlyKeys(input, [...baseKeys, 'checkpointId', 'label']))
      return parseError('UNKNOWN_FIELD', '$', 'Checkpoint commands reject unknown fields.');
    const base = parseCommandBase(input, '$');
    if (!base.ok) return base;
    if (!stableId(input.checkpointId))
      return parseError('INVALID_VALUE', 'checkpointId', 'Checkpoint ID must be stable.');
    if (input.label !== undefined && !validLabel(input.label))
      return parseError('INVALID_VALUE', 'label', 'Checkpoint labels must be trimmed and bounded.');
    return {
      ok: true,
      value: {
        ...base.value,
        type: input.type,
        checkpointId: input.checkpointId,
        ...(input.label === undefined ? {} : { label: input.label }),
      },
    };
  }

  if (input.type === 'restore-checkpoint') {
    if (!hasOnlyKeys(input, [...baseKeys, 'checkpointId']))
      return parseError('UNKNOWN_FIELD', '$', 'Restore commands reject unknown fields.');
    const base = parseCommandBase(input, '$');
    if (!base.ok) return base;
    if (!stableId(input.checkpointId))
      return parseError('INVALID_VALUE', 'checkpointId', 'Checkpoint ID must be stable.');
    return {
      ok: true,
      value: { ...base.value, type: input.type, checkpointId: input.checkpointId },
    };
  }

  return parseError('UNSUPPORTED_COMMAND', 'type', 'History command type is unsupported.');
};

export const isArtifactHistoryCommand = (input: unknown): input is ArtifactHistoryCommand =>
  parseArtifactHistoryCommand(input).ok;
