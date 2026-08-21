import {
  SUGGESTION_KINDS,
  isArena,
  isJsonValue,
  isWorkingOperation,
  type Arena,
  type EvidenceReference,
  type ProductPalSuggestion,
  type SuggestionKind,
  type SuggestionTarget,
  type WorkingOperation,
} from '@vibeproductpal/domain';
import type { OperationResult } from './operations';

export interface CompletedSuggestionCandidate {
  readonly projectId: string;
  readonly arena: Arena;
  readonly expectedWorkingRevision: number;
  readonly sourceAgentProposalId?: string;
  readonly kind: SuggestionKind;
  readonly target: SuggestionTarget;
  readonly title: string;
  readonly summary: string;
  readonly rationale: string;
  readonly evidence: readonly EvidenceReference[];
  readonly proposedOperations: readonly WorkingOperation[];
  readonly expiresOnRevisionChange: boolean;
}

interface SuggestionCommandBase {
  readonly commandId: string;
  readonly idempotencyKey: string;
}

export interface StageAgentSuggestionCommand extends SuggestionCommandBase {
  readonly type: 'stage-agent-suggestion';
  readonly completion: 'partial' | 'complete';
  readonly candidate: unknown;
}

interface ExistingSuggestionCommandBase extends SuggestionCommandBase {
  readonly projectId: string;
  readonly arena: Arena;
  readonly suggestionId: string;
  readonly expectedWorkingRevision: number;
}

export interface PreviewSuggestionCommand extends ExistingSuggestionCommandBase {
  readonly type: 'preview-suggestion';
}

export interface EditSuggestionCommand extends ExistingSuggestionCommandBase {
  readonly type: 'edit-suggestion';
  readonly proposedOperations: readonly WorkingOperation[];
}

export interface ConfirmSuggestionCommand extends ExistingSuggestionCommandBase {
  readonly type: 'confirm-suggestion';
}

export interface RejectSuggestionCommand extends ExistingSuggestionCommandBase {
  readonly type: 'reject-suggestion';
  readonly reason?: string;
}

export interface DismissSuggestionCommand extends ExistingSuggestionCommandBase {
  readonly type: 'dismiss-suggestion';
}

export interface CancelSuggestionCommand extends ExistingSuggestionCommandBase {
  readonly type: 'cancel-suggestion';
}

export interface ReconcileSuggestionCommand extends ExistingSuggestionCommandBase {
  readonly type: 'reconcile-suggestion';
}

export interface SupersedeSuggestionCommand extends ExistingSuggestionCommandBase {
  readonly type: 'supersede-suggestion';
  readonly replacementSuggestionId: string;
}

export type SuggestionCommand =
  | StageAgentSuggestionCommand
  | PreviewSuggestionCommand
  | EditSuggestionCommand
  | ConfirmSuggestionCommand
  | RejectSuggestionCommand
  | DismissSuggestionCommand
  | CancelSuggestionCommand
  | ReconcileSuggestionCommand
  | SupersedeSuggestionCommand;

export type SuggestionErrorCode =
  | 'MALFORMED_SUGGESTION'
  | 'PARTIAL_SUGGESTION_SUPPRESSED'
  | 'UNKNOWN_PROJECT'
  | 'PROJECT_MISMATCH'
  | 'ARENA_MISMATCH'
  | 'UNKNOWN_SUGGESTION'
  | 'UNKNOWN_TARGET'
  | 'TARGET_REMOVED'
  | 'STALE_WORKING_REVISION'
  | 'INVALID_SUGGESTION_TRANSITION'
  | 'INVALID_SUGGESTION_OPERATION'
  | 'SUGGESTION_NOT_STALE'
  | 'SUGGESTION_CONFLICT'
  | 'LATE_CONFIRMATION'
  | 'OPERATION_NOT_AUTHORIZED'
  | 'IDEMPOTENCY_CONFLICT';

export type SuggestionResult =
  | {
      readonly ok: true;
      readonly data: {
        readonly kind:
          | 'suggestion-suppressed'
          | 'suggestion-staged'
          | 'suggestion-updated'
          | 'suggestion-applied';
        readonly replayed: boolean;
        readonly suggestion?: ProductPalSuggestion;
        readonly operationResult?: OperationResult;
      };
    }
  | {
      readonly ok: false;
      readonly error: { readonly code: SuggestionErrorCode; readonly message: string };
    };

export type SuggestionParseResult =
  | { readonly ok: true; readonly command: SuggestionCommand }
  | {
      readonly ok: false;
      readonly error: { readonly code: 'MALFORMED_SUGGESTION'; readonly message: string };
    };

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const nonEmpty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;
const revision = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const exact = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).every((key) => keys.includes(key));

export const isSuggestionTarget = (value: unknown): value is SuggestionTarget => {
  if (!record(value) || !nonEmpty(value.type)) return false;
  if (value.type === 'arena') return exact(value, ['type']);
  if (value.type === 'decision')
    return exact(value, ['type', 'decisionId']) && nonEmpty(value.decisionId);
  if (value.type === 'artifact')
    return exact(value, ['type', 'artifactId']) && nonEmpty(value.artifactId);
  if (value.type === 'element')
    return (
      exact(value, ['type', 'artifactId', 'elementId']) &&
      nonEmpty(value.artifactId) &&
      nonEmpty(value.elementId)
    );
  if (value.type === 'system-element')
    return (
      exact(value, ['type', 'collection', 'elementId']) &&
      [
        'actors',
        'responsibilities',
        'capabilities',
        'components',
        'relationships',
        'flows',
        'rules',
        'stateModels',
        'constraints',
        'failureModes',
      ].includes(String(value.collection)) &&
      nonEmpty(value.elementId)
    );
  if (value.type === 'transition')
    return exact(value, ['type', 'from', 'to']) && isArena(value.from) && isArena(value.to);
  return false;
};

const isEvidenceReference = (value: unknown): value is EvidenceReference =>
  record(value) &&
  exact(value, ['type', 'referenceId', 'summary']) &&
  ['user-message', 'working-state', 'accepted-snapshot', 'external-reference'].includes(
    value.type as string,
  ) &&
  nonEmpty(value.referenceId) &&
  nonEmpty(value.summary);

export const isCompletedSuggestionCandidate = (
  value: unknown,
): value is CompletedSuggestionCandidate =>
  record(value) &&
  exact(value, [
    'projectId',
    'arena',
    'expectedWorkingRevision',
    'sourceAgentProposalId',
    'kind',
    'target',
    'title',
    'summary',
    'rationale',
    'evidence',
    'proposedOperations',
    'expiresOnRevisionChange',
  ]) &&
  nonEmpty(value.projectId) &&
  isArena(value.arena) &&
  revision(value.expectedWorkingRevision) &&
  (value.sourceAgentProposalId === undefined || nonEmpty(value.sourceAgentProposalId)) &&
  SUGGESTION_KINDS.includes(value.kind as SuggestionKind) &&
  isSuggestionTarget(value.target) &&
  nonEmpty(value.title) &&
  nonEmpty(value.summary) &&
  nonEmpty(value.rationale) &&
  Array.isArray(value.evidence) &&
  value.evidence.every(isEvidenceReference) &&
  Array.isArray(value.proposedOperations) &&
  value.proposedOperations.every(isWorkingOperation) &&
  typeof value.expiresOnRevisionChange === 'boolean' &&
  isJsonValue(value);

const existingBase = (value: Record<string, unknown>, extra: readonly string[] = []): boolean =>
  exact(value, [
    'type',
    'commandId',
    'idempotencyKey',
    'projectId',
    'arena',
    'suggestionId',
    'expectedWorkingRevision',
    ...extra,
  ]) &&
  nonEmpty(value.commandId) &&
  nonEmpty(value.idempotencyKey) &&
  nonEmpty(value.projectId) &&
  isArena(value.arena) &&
  nonEmpty(value.suggestionId) &&
  revision(value.expectedWorkingRevision);

const malformed = (message: string): SuggestionParseResult => ({
  ok: false,
  error: { code: 'MALFORMED_SUGGESTION', message },
});

export const parseSuggestionCommand = (input: unknown): SuggestionParseResult => {
  if (!record(input) || !nonEmpty(input.type)) return malformed('Suggestion command is malformed.');
  if (input.type === 'stage-agent-suggestion') {
    if (
      !exact(input, ['type', 'commandId', 'idempotencyKey', 'completion', 'candidate']) ||
      !nonEmpty(input.commandId) ||
      !nonEmpty(input.idempotencyKey) ||
      (input.completion !== 'partial' && input.completion !== 'complete') ||
      (input.completion === 'complete' && !isCompletedSuggestionCandidate(input.candidate))
    )
      return malformed('Agent suggestion staging input is malformed.');
    return { ok: true, command: input as unknown as StageAgentSuggestionCommand };
  }
  if (input.type === 'edit-suggestion') {
    if (
      !existingBase(input, ['proposedOperations']) ||
      !Array.isArray(input.proposedOperations) ||
      !input.proposedOperations.every(isWorkingOperation)
    )
      return malformed('Suggestion edit command is malformed.');
    return { ok: true, command: input as unknown as EditSuggestionCommand };
  }
  if (input.type === 'reject-suggestion') {
    if (!existingBase(input, ['reason']) || (input.reason !== undefined && !nonEmpty(input.reason)))
      return malformed('Suggestion rejection command is malformed.');
    return { ok: true, command: input as unknown as RejectSuggestionCommand };
  }
  if (input.type === 'supersede-suggestion') {
    if (
      !existingBase(input, ['replacementSuggestionId']) ||
      !nonEmpty(input.replacementSuggestionId)
    )
      return malformed('Suggestion supersession command is malformed.');
    return { ok: true, command: input as unknown as SupersedeSuggestionCommand };
  }
  if (
    ![
      'preview-suggestion',
      'confirm-suggestion',
      'dismiss-suggestion',
      'reconcile-suggestion',
      'cancel-suggestion',
    ].includes(input.type) ||
    !existingBase(input)
  )
    return malformed('Suggestion command variant is unknown or malformed.');
  return { ok: true, command: input as unknown as SuggestionCommand };
};
