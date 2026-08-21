import {
  canonicalize,
  successorArena,
  type Arena,
  type JsonValue,
  type ProductProject,
  type WorkingOperation,
} from './model';
import { isSystemCollection, type SystemCollection, type SystemPayloadV1 } from './system';

export const SUGGESTION_KINDS = [
  'decision',
  'alternative',
  'artifact-change',
  'contradiction',
  'missing-information',
  'risk',
  'next-action',
  'snapshot-readiness',
  'arena-transition',
] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];

export const SUGGESTION_STATES = [
  'detected',
  'proposed',
  'previewed',
  'edited',
  'confirmed',
  'applied',
  'rejected',
  'dismissed',
  'superseded',
  'expired',
  'conflicted',
  'canceled',
] as const;
export type SuggestionState = (typeof SUGGESTION_STATES)[number];

export const TERMINAL_SUGGESTION_STATES = [
  'applied',
  'rejected',
  'dismissed',
  'superseded',
  'expired',
  'conflicted',
  'canceled',
] as const;
export type TerminalSuggestionState = (typeof TERMINAL_SUGGESTION_STATES)[number];

export type SuggestionTarget =
  | { readonly type: 'arena' }
  | { readonly type: 'decision'; readonly decisionId: string }
  | { readonly type: 'artifact'; readonly artifactId: string }
  | {
      readonly type: 'element';
      readonly artifactId: string;
      readonly elementId: string;
    }
  | {
      readonly type: 'system-element';
      readonly collection: SystemCollection;
      readonly elementId: string;
    }
  | { readonly type: 'transition'; readonly from: Arena; readonly to: Arena };

export type SuggestionAction = 'preview' | 'edit' | 'confirm' | 'reject' | 'dismiss' | 'cancel';

export interface EvidenceReference {
  readonly type: 'user-message' | 'working-state' | 'accepted-snapshot' | 'external-reference';
  readonly referenceId: string;
  readonly summary: string;
}

export interface SuggestionValueState {
  readonly exists: boolean;
  readonly value?: JsonValue;
}

export interface SuggestionPreview {
  readonly target: SuggestionTarget;
  readonly fromRevision: number;
  readonly toRevision: number;
  readonly before?: SuggestionValueState;
  readonly after?: SuggestionValueState;
  readonly consequenceSummary: string;
  readonly generatedAt: string;
}

export interface SuggestionStateTransition {
  readonly state: SuggestionState;
  readonly at: string;
  readonly reason?: string;
}

export interface SuggestionTimestamps {
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly previewedAt?: string;
  readonly editedAt?: string;
  readonly confirmedAt?: string;
  readonly appliedAt?: string;
  readonly terminalAt?: string;
}

export interface ProductPalSuggestion {
  readonly id: string;
  readonly sourceAgentProposalId?: string;
  readonly projectId: string;
  readonly arena: Arena;
  readonly expectedWorkingRevision: number;
  readonly kind: SuggestionKind;
  readonly target: SuggestionTarget;
  readonly title: string;
  readonly summary: string;
  readonly rationale: string;
  readonly evidence: readonly EvidenceReference[];
  readonly proposedOperations: readonly WorkingOperation[];
  readonly availableActions: readonly SuggestionAction[];
  readonly state: SuggestionState;
  readonly stateHistory: readonly SuggestionStateTransition[];
  readonly expiresOnRevisionChange: boolean;
  readonly timestamps: SuggestionTimestamps;
  readonly preview?: SuggestionPreview;
  readonly supersededBySuggestionId?: string;
}

export type SuggestionDomainErrorCode = 'INVALID_SUGGESTION_TRANSITION' | 'UNKNOWN_TARGET';

export type SuggestionDomainResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly error: { readonly code: SuggestionDomainErrorCode; readonly message: string };
    };

const freeze = <T>(value: T): T => {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value as Record<string, unknown>)) freeze(nested);
  }
  return value;
};

const cloneJson = (value: JsonValue): JsonValue => {
  if (Array.isArray(value)) return value.map(cloneJson);
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, cloneJson(nested)]),
    );
  return value;
};

const cloneOperation = (operation: WorkingOperation): WorkingOperation => ({
  type: operation.type,
  target: { ...operation.target },
  value: cloneJson(operation.value),
});

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const itemWithId = (value: unknown, id: string): Readonly<Record<string, unknown>> | undefined =>
  Array.isArray(value)
    ? value.find(
        (item): item is Readonly<Record<string, unknown>> => isRecord(item) && item.id === id,
      )
    : undefined;

export const suggestionTargetExists = (
  project: ProductProject,
  arena: Arena,
  target: SuggestionTarget,
): boolean => {
  if (arena !== project.activeArena) return false;
  if (target.type === 'arena') return true;
  if (target.type === 'transition')
    return target.from === arena && target.to === successorArena(arena);
  const payload = project.arenas[arena].workingState?.payload;
  if (!isRecord(payload)) return false;
  if (target.type === 'decision')
    return itemWithId(payload.decisions, target.decisionId) !== undefined;
  if (target.type === 'system-element') {
    if (!isSystemCollection(target.collection)) return false;
    const system = payload as unknown as SystemPayloadV1;
    return (
      system !== undefined &&
      Array.isArray(system[target.collection]) &&
      system[target.collection].some((element) => element.id === target.elementId)
    );
  }
  const artifact = itemWithId(payload.artifacts, target.artifactId);
  if (target.type === 'artifact') return artifact !== undefined;
  return artifact !== undefined && itemWithId(artifact.elements, target.elementId) !== undefined;
};

export const isTerminalSuggestionState = (
  state: SuggestionState,
): state is TerminalSuggestionState =>
  (TERMINAL_SUGGESTION_STATES as readonly SuggestionState[]).includes(state);

export const availableSuggestionActions = (
  state: SuggestionState,
  kind: SuggestionKind,
): readonly SuggestionAction[] => {
  if (!['proposed', 'previewed', 'edited'].includes(state)) return [];
  const recommendation = kind === 'snapshot-readiness' || kind === 'arena-transition';
  if (recommendation) return ['preview', 'reject', 'dismiss', 'cancel'];
  return state === 'previewed'
    ? ['preview', 'edit', 'confirm', 'reject', 'dismiss', 'cancel']
    : ['preview', 'edit', 'reject', 'dismiss', 'cancel'];
};

export type NewSuggestion = Omit<
  ProductPalSuggestion,
  'availableActions' | 'state' | 'stateHistory' | 'timestamps' | 'preview'
>;

export const createProductPalSuggestion = (
  input: NewSuggestion,
  now: string,
): ProductPalSuggestion =>
  freeze({
    ...input,
    evidence: input.evidence.map((entry) => ({ ...entry })),
    proposedOperations: input.proposedOperations.map(cloneOperation),
    availableActions: availableSuggestionActions('proposed', input.kind),
    state: 'proposed' as const,
    stateHistory: [
      { state: 'detected' as const, at: now },
      { state: 'proposed' as const, at: now },
    ],
    timestamps: { createdAt: now, updatedAt: now },
  });

const ALLOWED_TRANSITIONS: Readonly<Record<SuggestionState, readonly SuggestionState[]>> = {
  detected: ['proposed', 'canceled'],
  proposed: [
    'previewed',
    'edited',
    'rejected',
    'dismissed',
    'superseded',
    'expired',
    'conflicted',
    'canceled',
  ],
  previewed: [
    'previewed',
    'edited',
    'confirmed',
    'rejected',
    'dismissed',
    'superseded',
    'expired',
    'conflicted',
    'canceled',
  ],
  edited: [
    'previewed',
    'edited',
    'rejected',
    'dismissed',
    'superseded',
    'expired',
    'conflicted',
    'canceled',
  ],
  confirmed: ['applied', 'conflicted', 'expired'],
  applied: [],
  rejected: [],
  dismissed: [],
  superseded: [],
  expired: [],
  conflicted: [],
  canceled: [],
};

export interface SuggestionTransitionChange {
  readonly preview?: SuggestionPreview;
  readonly proposedOperations?: readonly WorkingOperation[];
  readonly reason?: string;
  readonly supersededBySuggestionId?: string;
}

export const transitionProductPalSuggestion = (
  suggestion: ProductPalSuggestion,
  next: SuggestionState,
  now: string,
  change: SuggestionTransitionChange = {},
): SuggestionDomainResult<ProductPalSuggestion> => {
  if (!ALLOWED_TRANSITIONS[suggestion.state].includes(next))
    return {
      ok: false,
      error: {
        code: 'INVALID_SUGGESTION_TRANSITION',
        message: `Suggestion cannot transition from ${suggestion.state} to ${next}.`,
      },
    };
  const timestamps: SuggestionTimestamps = {
    ...suggestion.timestamps,
    updatedAt: now,
    ...(next === 'previewed' ? { previewedAt: now } : {}),
    ...(next === 'edited' ? { editedAt: now } : {}),
    ...(next === 'confirmed' ? { confirmedAt: now } : {}),
    ...(next === 'applied' ? { appliedAt: now } : {}),
    ...(isTerminalSuggestionState(next) ? { terminalAt: now } : {}),
  };
  const { preview: _discardedPreview, ...suggestionWithoutPreview } = suggestion;
  const baseSuggestion = next === 'edited' ? suggestionWithoutPreview : suggestion;
  return {
    ok: true,
    value: freeze({
      ...baseSuggestion,
      state: next,
      availableActions: availableSuggestionActions(next, suggestion.kind),
      stateHistory: [
        ...suggestion.stateHistory,
        { state: next, at: now, ...(change.reason === undefined ? {} : { reason: change.reason }) },
      ],
      timestamps,
      ...(change.preview === undefined ? {} : { preview: change.preview }),
      ...(change.proposedOperations === undefined
        ? {}
        : { proposedOperations: change.proposedOperations.map(cloneOperation) }),
      ...(change.supersededBySuggestionId === undefined
        ? {}
        : { supersededBySuggestionId: change.supersededBySuggestionId }),
    }),
  };
};

export const sameSuggestionTarget = (left: SuggestionTarget, right: SuggestionTarget): boolean =>
  canonicalize(left) === canonicalize(right);
