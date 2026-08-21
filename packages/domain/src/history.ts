import { cloneArtifactJsonValue } from './artifacts';
import {
  applyJsonValueOperation,
  type JsonValuePath,
  type JsonValuePathOperation,
} from './artifact-patches';
import type { JsonValue } from './model';

export interface HistoryTransitionLike {
  readonly historyId: string;
  readonly fromRevision: number;
  readonly toRevision: number;
  readonly forwardOperations: readonly JsonValuePathOperation[];
  readonly inverseOperations: readonly JsonValuePathOperation[];
}

export interface HistoryLedger {
  readonly entries: readonly HistoryTransitionLike[];
  readonly undoHistoryIds: readonly string[];
  readonly redoHistoryIds: readonly string[];
}

export interface HistoryInverseFailure {
  readonly code: 'PATH_CONFLICT';
  readonly path: JsonValuePath;
  readonly operationIndex: number;
  readonly message: string;
}

export type HistoryInverseResult =
  | { readonly ok: true; readonly value: readonly JsonValuePathOperation[] }
  | { readonly ok: false; readonly error: HistoryInverseFailure };

export type HistoryRestoreFailureCode = 'HISTORY_GAP' | 'RESTORE_NOOP';

export interface HistoryRestoreFailure {
  readonly code: HistoryRestoreFailureCode;
  readonly revision: number;
  readonly message: string;
}

export type HistoryRestoreResult =
  | { readonly ok: true; readonly value: readonly JsonValuePathOperation[] }
  | { readonly ok: false; readonly error: HistoryRestoreFailure };

const inverseFailure = (
  path: JsonValuePath,
  operationIndex: number,
  message: string,
): { readonly ok: false; readonly error: HistoryInverseFailure } => ({
  ok: false,
  error: { code: 'PATH_CONFLICT', path, operationIndex, message },
});

type PathReadResult =
  | { readonly exists: true; readonly value: JsonValue }
  | { readonly exists: false };

const readPath = (input: JsonValue, path: JsonValuePath): PathReadResult => {
  let current: JsonValue = input;
  for (const token of path) {
    if (token.type === 'index') {
      if (!Array.isArray(current) || token.index >= current.length) return { exists: false };
      current = current[token.index]!;
      continue;
    }
    if (
      current === null ||
      typeof current !== 'object' ||
      Array.isArray(current) ||
      !Object.prototype.hasOwnProperty.call(current, token.key)
    )
      return { exists: false };
    current = (current as { readonly [key: string]: JsonValue })[token.key]!;
  }
  return { exists: true, value: current };
};

const cloneOperation = (operation: JsonValuePathOperation): JsonValuePathOperation => {
  if (operation.type === 'set')
    return {
      type: 'set',
      path: operation.path.map((token) => ({ ...token })),
      value: cloneArtifactJsonValue(operation.value),
    };
  if (operation.type === 'remove')
    return { type: 'remove', path: operation.path.map((token) => ({ ...token })) };
  return {
    type: 'insert',
    path: operation.path.map((token) => ({ ...token })),
    index: operation.index,
    value: cloneArtifactJsonValue(operation.value),
  };
};

const inverseForSet = (
  operation: Extract<JsonValuePathOperation, { readonly type: 'set' }>,
  prior: PathReadResult,
): JsonValuePathOperation | undefined => {
  if (prior.exists)
    return { type: 'set', path: operation.path.map((token) => ({ ...token })), value: prior.value };
  const last = operation.path[operation.path.length - 1];
  if (last?.type !== 'key') return undefined;
  return { type: 'remove', path: operation.path.map((token) => ({ ...token })) };
};

export const invertJsonValueOperations = (
  input: JsonValue,
  operations: readonly JsonValuePathOperation[],
): HistoryInverseResult => {
  let current = cloneArtifactJsonValue(input);
  const inverse: JsonValuePathOperation[] = [];

  for (const [operationIndex, operation] of operations.entries()) {
    const prior = readPath(current, operation.path);
    const applied = applyJsonValueOperation(current, operation);
    if (!applied.ok)
      return inverseFailure(applied.error.path, operationIndex, applied.error.message);

    let inverseOperation: JsonValuePathOperation | undefined;
    if (operation.type === 'set') {
      inverseOperation = inverseForSet(operation, prior);
    } else if (operation.type === 'remove') {
      if (!prior.exists)
        return inverseFailure(
          operation.path,
          operationIndex,
          'The removed path has no prior value.',
        );
      const last = operation.path[operation.path.length - 1];
      if (last?.type === 'index') {
        inverseOperation = {
          type: 'insert',
          path: operation.path.slice(0, -1).map((token) => ({ ...token })),
          index: last.index,
          value: cloneArtifactJsonValue(prior.value),
        };
      } else {
        inverseOperation = {
          type: 'set',
          path: operation.path.map((token) => ({ ...token })),
          value: cloneArtifactJsonValue(prior.value),
        };
      }
    } else {
      inverseOperation = {
        type: 'remove',
        path: [
          ...operation.path.map((token) => ({ ...token })),
          { type: 'index', index: operation.index },
        ],
      };
    }
    if (inverseOperation === undefined)
      return inverseFailure(
        operation.path,
        operationIndex,
        'The operation has no deterministic inverse.',
      );
    inverse.unshift(cloneOperation(inverseOperation));
    current = applied.value;
  }

  return { ok: true, value: inverse };
};

const transitionForToRevision = (
  ledger: HistoryLedger,
  revision: number,
): HistoryTransitionLike | undefined => {
  const matches = ledger.entries.filter((entry) => entry.toRevision === revision);
  return matches.length === 1 ? matches[0] : undefined;
};

const transitionForFromRevision = (
  ledger: HistoryLedger,
  revision: number,
): HistoryTransitionLike | undefined => {
  const matches = ledger.entries.filter((entry) => entry.fromRevision === revision);
  return matches.length === 1 ? matches[0] : undefined;
};

export const historyTransition = (
  ledger: HistoryLedger,
  historyId: string,
): HistoryTransitionLike | undefined =>
  ledger.entries.find((entry) => entry.historyId === historyId);

export const appendForwardHistoryTransition = (
  ledger: HistoryLedger,
  transition: HistoryTransitionLike,
): HistoryLedger => ({
  entries: [...ledger.entries, transition],
  undoHistoryIds: [...ledger.undoHistoryIds, transition.historyId],
  redoHistoryIds: [],
});

export const appendUndoHistoryTransition = (
  ledger: HistoryLedger,
  transition: HistoryTransitionLike,
  sourceHistoryId: string,
): HistoryLedger => ({
  entries: [...ledger.entries, transition],
  undoHistoryIds: ledger.undoHistoryIds.slice(0, -1),
  redoHistoryIds: [...ledger.redoHistoryIds, sourceHistoryId],
});

export const appendRedoHistoryTransition = (
  ledger: HistoryLedger,
  transition: HistoryTransitionLike,
): HistoryLedger => ({
  entries: [...ledger.entries, transition],
  undoHistoryIds: [...ledger.undoHistoryIds, transition.historyId],
  redoHistoryIds: ledger.redoHistoryIds.slice(0, -1),
});

export const restoreOperationsBetween = (
  ledger: HistoryLedger,
  currentRevision: number,
  targetRevision: number,
): HistoryRestoreResult => {
  if (currentRevision === targetRevision)
    return {
      ok: false,
      error: {
        code: 'RESTORE_NOOP',
        revision: targetRevision,
        message: 'The checkpoint is current.',
      },
    };

  const operations: JsonValuePathOperation[] = [];
  if (targetRevision < currentRevision) {
    for (let revision = currentRevision; revision > targetRevision; revision -= 1) {
      const transition = transitionForToRevision(ledger, revision);
      if (transition === undefined)
        return {
          ok: false,
          error: {
            code: 'HISTORY_GAP',
            revision,
            message: 'The revision chain has no unique transition for the requested restore.',
          },
        };
      operations.push(...transition.inverseOperations.map(cloneOperation));
    }
  } else {
    for (let revision = currentRevision; revision < targetRevision; revision += 1) {
      const transition = transitionForFromRevision(ledger, revision);
      if (transition === undefined)
        return {
          ok: false,
          error: {
            code: 'HISTORY_GAP',
            revision,
            message: 'The revision chain has no unique transition for the requested restore.',
          },
        };
      operations.push(...transition.forwardOperations.map(cloneOperation));
    }
  }
  return { ok: true, value: operations };
};
