import { ARTIFACT_ARENAS, isArtifactArena, type ArenaId } from './artifacts';

export const PRODUCT_PAL_SCHEMA_VERSION = 1 as const;

export type ProductPalTurnActor = 'user' | 'product-pal';
export type ProductPalConversationTurnStatus = 'completed' | 'cancelled' | 'interrupted' | 'failed';
export type ProductPalTurnCompletionStatus =
  | 'completed'
  | 'cancelled'
  | 'timeout'
  | 'provider-failure';
export type ProductPalImpactStatus = 'review-required' | 'reviewed' | 'resolved';
export type ContextTier = 0 | 1 | 2 | 3 | 4;

export interface ProductPalIdentityV1 {
  readonly schemaVersion: 1;
  readonly identityId: string;
  readonly projectId: string;
  readonly displayName: 'Product Pal';
  readonly createdAt: string;
}

export interface ContextReferenceV1 {
  readonly kind:
    | 'decision'
    | 'artifact'
    | 'snapshot'
    | 'history'
    | 'turn'
    | 'selection'
    | 'runtime-event';
  readonly id: string;
  readonly arena?: ArenaId;
  readonly revision?: number;
}

export interface ProductPalConversationTurnV1 {
  readonly schemaVersion: 1;
  readonly turnId: string;
  readonly sequence: number;
  readonly projectId: string;
  readonly productPalIdentityId: string;
  readonly arena: ArenaId;
  readonly actor: ProductPalTurnActor;
  readonly content: string;
  readonly createdAt: string;
  readonly status: ProductPalConversationTurnStatus;
  readonly artifactRefs: readonly ContextReferenceV1[];
  readonly proposalIds: readonly string[];
  readonly replyToTurnId?: string;
}

export interface ProductPalRuntimeBindingV1 {
  readonly adapterId: string;
  readonly runtimeSessionId?: string;
  readonly lastSynchronizedTurnId?: string;
  readonly startedAt: string;
  readonly updatedAt: string;
}

export interface ProductPalTurnResultV1 {
  readonly schemaVersion: 1;
  readonly turnId: string;
  readonly text: string;
  readonly proposalIds: readonly string[];
  readonly contextRefs: readonly ContextReferenceV1[];
  readonly completionStatus: ProductPalTurnCompletionStatus;
  readonly runtimeMetadata?: Readonly<{
    readonly adapterId?: string;
    readonly model?: string;
    readonly inputTokens?: number;
    readonly outputTokens?: number;
    readonly totalTokens?: number;
  }>;
}

export interface CrossArenaImpactRecordV1 {
  readonly schemaVersion: 1;
  readonly impactId: string;
  readonly sourceArena: ArenaId;
  readonly sourceArtifactId: string;
  readonly sourceRevision: number;
  readonly affectedArenas: readonly ArenaId[];
  readonly affectedRefs: readonly ContextReferenceV1[];
  readonly summary: string;
  readonly status: ProductPalImpactStatus;
  readonly createdAt: string;
}

export interface ContextSectionV1 {
  readonly tier: ContextTier;
  readonly sectionId: string;
  readonly summary: string;
  readonly refs: readonly ContextReferenceV1[];
  readonly rankingReason: string;
}

export interface ContextPacketV1 {
  readonly schemaVersion: 1;
  readonly projectId: string;
  readonly productPalIdentityId: string;
  readonly activeArena: ArenaId;
  readonly userIntent: string;
  readonly projectCore: ContextSectionV1;
  readonly acceptedUpstream: readonly ContextSectionV1[];
  readonly currentArtifact: ContextSectionV1 | null;
  readonly currentSelection: ContextSectionV1 | null;
  readonly recentConversation: ContextSectionV1;
  readonly relevantDecisions: readonly ContextSectionV1[];
  readonly openProposals: readonly ContextSectionV1[];
  readonly impactRecords: readonly ContextSectionV1[];
  readonly contextRefs: readonly ContextReferenceV1[];
  readonly assembledAt: string;
}

export interface ProductPalPersistenceV1 {
  readonly identity: ProductPalIdentityV1;
  readonly conversation: readonly ProductPalConversationTurnV1[];
  readonly impactRecords: readonly CrossArenaImpactRecordV1[];
  readonly proposalCandidates?: readonly ProductPalProposalCandidateV1[];
  readonly runtimeBinding?: ProductPalRuntimeBindingV1;
}

export interface ProductPalProposalCandidateV1 {
  readonly proposalId: string;
  readonly sourceTurnId: string;
  readonly projectId: string;
  readonly arena: ArenaId;
  readonly sourceRevision: number;
  readonly summary: string;
  readonly targetRef: ContextReferenceV1;
  readonly patchId?: string;
  readonly sourceChange?: {
    readonly path: string;
    readonly replacement: string;
    readonly rationale: string;
    readonly expectedSourceRevision?: number;
    readonly expectedContentSha256?: string;
  };
  readonly previewStatus: 'not-requested' | 'ready' | 'stale' | 'invalid';
  readonly lifecycle: 'proposed' | 'previewed' | 'confirmed' | 'rejected' | 'dismissed';
}

export const PRODUCT_PAL_READ_TOOLS = Object.freeze([
  'read_project_context',
  'read_artifact',
  'read_accepted_snapshot',
  'read_selection',
  'read_history_slice',
  'read_conversation_slice',
  'read_runtime_state',
] as const);

export const PRODUCT_PAL_PROPOSAL_TOOLS = Object.freeze([
  'propose_brainstorm_change',
  'propose_system_change',
  'propose_design_change',
  'propose_product_change',
  'propose_export_metadata_change',
] as const);

export const PRODUCT_PAL_DIAGNOSTIC_TOOLS = Object.freeze([
  'analyze_cross_arena_impact',
  'explain_state_conflict',
  'request_context_expansion',
] as const);

export const PRODUCT_PAL_FORBIDDEN_TOOLS = Object.freeze([
  'apply_patch',
  'mutate_artifact',
  'unrestricted_write_file',
  'unrestricted_shell',
  'unrestricted_web',
  'delete_project',
  'direct_export_write',
  'credential_read',
  'arbitrary_code_execution',
] as const);

export const PRODUCT_PAL_TOOL_CATALOG = Object.freeze({
  readOnly: PRODUCT_PAL_READ_TOOLS,
  proposal: PRODUCT_PAL_PROPOSAL_TOOLS,
  diagnostic: PRODUCT_PAL_DIAGNOSTIC_TOOLS,
  forbidden: PRODUCT_PAL_FORBIDDEN_TOOLS,
});

export type ProductPalToolName =
  | (typeof PRODUCT_PAL_READ_TOOLS)[number]
  | (typeof PRODUCT_PAL_PROPOSAL_TOOLS)[number]
  | (typeof PRODUCT_PAL_DIAGNOSTIC_TOOLS)[number];

export type ProductPalParseError = {
  readonly code: 'MALFORMED' | 'UNKNOWN_FIELD' | 'INVALID_VALUE';
  readonly path: string;
  readonly message: string;
};

export type ProductPalParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ProductPalParseError };

type RecordValue = Record<string, unknown>;

const isRecord = (value: unknown): value is RecordValue =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const hasOnlyKeys = (value: RecordValue, allowed: readonly string[]): boolean =>
  Object.keys(value).every((key) => allowed.includes(key)) &&
  Object.getOwnPropertySymbols(value).length === 0;
const nonEmpty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;
const validId = (value: unknown): value is string =>
  nonEmpty(value) && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const validTimestamp = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const validRevision = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const invalid = (
  code: ProductPalParseError['code'],
  path: string,
  message: string,
): ProductPalParseResult<never> => ({ ok: false, error: { code, path, message } });
const parseJson = (value: unknown, path: string, seen = new WeakSet<object>()): boolean => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || seen.has(value)) return false;
  if (Object.getOwnPropertySymbols(value).length > 0) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    const valid = value.every((item, index) => parseJson(item, `${path}[${index}]`, seen));
    seen.delete(value);
    return valid;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) return false;
  const valid = Object.values(value).every((item) => parseJson(item, path, seen));
  seen.delete(value);
  return valid;
};

const parseReference = (
  value: unknown,
  path: string,
): ProductPalParseResult<ContextReferenceV1> => {
  if (!isRecord(value)) return invalid('MALFORMED', path, 'A context reference must be an object.');
  if (!hasOnlyKeys(value, ['kind', 'id', 'arena', 'revision']))
    return invalid('UNKNOWN_FIELD', path, 'A context reference contains an unknown field.');
  if (
    !['decision', 'artifact', 'snapshot', 'history', 'turn', 'selection', 'runtime-event'].includes(
      String(value.kind),
    )
  )
    return invalid('INVALID_VALUE', `${path}.kind`, 'The context reference kind is invalid.');
  if (!validId(value.id))
    return invalid('INVALID_VALUE', `${path}.id`, 'The reference ID is invalid.');
  if (value.arena !== undefined && !isArtifactArena(value.arena))
    return invalid('INVALID_VALUE', `${path}.arena`, 'The reference arena is invalid.');
  if (value.revision !== undefined && !validRevision(value.revision))
    return invalid('INVALID_VALUE', `${path}.revision`, 'The reference revision is invalid.');
  return { ok: true, value: value as unknown as ContextReferenceV1 };
};

export const parseContextReferenceV1 = (
  value: unknown,
): ProductPalParseResult<ContextReferenceV1> => parseReference(value, '$');

export const parseProductPalIdentityV1 = (
  value: unknown,
): ProductPalParseResult<ProductPalIdentityV1> => {
  if (!isRecord(value)) return invalid('MALFORMED', '$', 'Product Pal identity must be an object.');
  if (!hasOnlyKeys(value, ['schemaVersion', 'identityId', 'projectId', 'displayName', 'createdAt']))
    return invalid('UNKNOWN_FIELD', '$', 'Product Pal identity contains an unknown field.');
  if (value.schemaVersion !== 1 || !validId(value.identityId) || !validId(value.projectId))
    return invalid('INVALID_VALUE', '$', 'Product Pal identity has invalid version or IDs.');
  if (value.displayName !== 'Product Pal' || !validTimestamp(value.createdAt))
    return invalid('INVALID_VALUE', '$', 'Product Pal identity has invalid display name or time.');
  return { ok: true, value: value as unknown as ProductPalIdentityV1 };
};

export const parseProductPalConversationTurnV1 = (
  value: unknown,
): ProductPalParseResult<ProductPalConversationTurnV1> => {
  if (!isRecord(value)) return invalid('MALFORMED', '$', 'Conversation turn must be an object.');
  if (
    !hasOnlyKeys(value, [
      'schemaVersion',
      'turnId',
      'sequence',
      'projectId',
      'productPalIdentityId',
      'arena',
      'actor',
      'content',
      'createdAt',
      'status',
      'artifactRefs',
      'proposalIds',
      'replyToTurnId',
    ])
  )
    return invalid('UNKNOWN_FIELD', '$', 'Conversation turn contains an unknown field.');
  if (
    value.schemaVersion !== 1 ||
    !validId(value.turnId) ||
    !validRevision(value.sequence) ||
    !validId(value.projectId) ||
    !validId(value.productPalIdentityId) ||
    !isArtifactArena(value.arena)
  )
    return invalid('INVALID_VALUE', '$', 'Conversation turn identity is invalid.');
  if (value.actor !== 'user' && value.actor !== 'product-pal')
    return invalid('INVALID_VALUE', '$.actor', 'Conversation turn actor is invalid.');
  if (typeof value.content !== 'string' || value.content.length > 100_000)
    return invalid('INVALID_VALUE', '$.content', 'Conversation turn content is invalid.');
  if (
    !validTimestamp(value.createdAt) ||
    !['completed', 'cancelled', 'interrupted', 'failed'].includes(String(value.status))
  )
    return invalid('INVALID_VALUE', '$', 'Conversation turn status or timestamp is invalid.');
  if (
    !Array.isArray(value.artifactRefs) ||
    !value.artifactRefs.every((ref) => parseReference(ref, '$.artifactRefs').ok)
  )
    return invalid(
      'INVALID_VALUE',
      '$.artifactRefs',
      'Conversation artifact references are invalid.',
    );
  if (!Array.isArray(value.proposalIds) || !value.proposalIds.every(validId))
    return invalid('INVALID_VALUE', '$.proposalIds', 'Conversation proposal IDs are invalid.');
  if (value.replyToTurnId !== undefined && !validId(value.replyToTurnId))
    return invalid('INVALID_VALUE', '$.replyToTurnId', 'Reply turn ID is invalid.');
  return { ok: true, value: value as unknown as ProductPalConversationTurnV1 };
};

export const parseProductPalRuntimeBindingV1 = (
  value: unknown,
): ProductPalParseResult<ProductPalRuntimeBindingV1> => {
  if (!isRecord(value)) return invalid('MALFORMED', '$', 'Runtime binding must be an object.');
  if (
    !hasOnlyKeys(value, [
      'adapterId',
      'runtimeSessionId',
      'lastSynchronizedTurnId',
      'startedAt',
      'updatedAt',
    ])
  )
    return invalid('UNKNOWN_FIELD', '$', 'Runtime binding contains an unknown field.');
  if (
    !validId(value.adapterId) ||
    !validTimestamp(value.startedAt) ||
    !validTimestamp(value.updatedAt)
  )
    return invalid('INVALID_VALUE', '$', 'Runtime binding identity or timestamps are invalid.');
  if (value.runtimeSessionId !== undefined && !validId(value.runtimeSessionId))
    return invalid('INVALID_VALUE', '$.runtimeSessionId', 'Runtime session ID is invalid.');
  if (value.lastSynchronizedTurnId !== undefined && !validId(value.lastSynchronizedTurnId))
    return invalid('INVALID_VALUE', '$.lastSynchronizedTurnId', 'Synchronized turn ID is invalid.');
  return { ok: true, value: value as unknown as ProductPalRuntimeBindingV1 };
};

export const parseCrossArenaImpactRecordV1 = (
  value: unknown,
): ProductPalParseResult<CrossArenaImpactRecordV1> => {
  if (!isRecord(value)) return invalid('MALFORMED', '$', 'Impact record must be an object.');
  if (
    !hasOnlyKeys(value, [
      'schemaVersion',
      'impactId',
      'sourceArena',
      'sourceArtifactId',
      'sourceRevision',
      'affectedArenas',
      'affectedRefs',
      'summary',
      'status',
      'createdAt',
    ])
  )
    return invalid('UNKNOWN_FIELD', '$', 'Impact record contains an unknown field.');
  if (
    value.schemaVersion !== 1 ||
    !validId(value.impactId) ||
    !isArtifactArena(value.sourceArena) ||
    !validId(value.sourceArtifactId) ||
    !validRevision(value.sourceRevision) ||
    !validTimestamp(value.createdAt)
  )
    return invalid('INVALID_VALUE', '$', 'Impact record identity is invalid.');
  if (!Array.isArray(value.affectedArenas) || !value.affectedArenas.every(isArtifactArena))
    return invalid('INVALID_VALUE', '$.affectedArenas', 'Affected arenas are invalid.');
  if (
    !Array.isArray(value.affectedRefs) ||
    !value.affectedRefs.every((ref) => parseReference(ref, '$.affectedRefs').ok)
  )
    return invalid('INVALID_VALUE', '$.affectedRefs', 'Affected references are invalid.');
  if (
    !nonEmpty(value.summary) ||
    !['review-required', 'reviewed', 'resolved'].includes(String(value.status))
  )
    return invalid('INVALID_VALUE', '$', 'Impact summary or status is invalid.');
  return { ok: true, value: value as unknown as CrossArenaImpactRecordV1 };
};

export const parseProductPalProposalCandidateV1 = (
  value: unknown,
): ProductPalParseResult<ProductPalProposalCandidateV1> => {
  if (!isRecord(value)) return invalid('MALFORMED', '$', 'Proposal candidate must be an object.');
  if (
    !hasOnlyKeys(value, [
      'proposalId',
      'sourceTurnId',
      'projectId',
      'arena',
      'sourceRevision',
      'summary',
      'targetRef',
      'patchId',
      'sourceChange',
      'previewStatus',
      'lifecycle',
    ])
  )
    return invalid('UNKNOWN_FIELD', '$', 'Proposal candidate contains an unknown field.');
  if (
    !validId(value.proposalId) ||
    !validId(value.sourceTurnId) ||
    !validId(value.projectId) ||
    !isArtifactArena(value.arena) ||
    !validRevision(value.sourceRevision) ||
    !nonEmpty(value.summary)
  )
    return invalid('INVALID_VALUE', '$', 'Proposal candidate identity or summary is invalid.');
  const targetRef = parseReference(value.targetRef, '$.targetRef');
  if (!targetRef.ok) return targetRef;
  if (value.patchId !== undefined && !validId(value.patchId))
    return invalid('INVALID_VALUE', '$.patchId', 'Proposal patch ID is invalid.');
  if (
    value.sourceChange !== undefined &&
    (!isRecord(value.sourceChange) ||
      !hasOnlyKeys(value.sourceChange, [
        'path',
        'replacement',
        'rationale',
        'expectedSourceRevision',
        'expectedContentSha256',
      ]) ||
      !nonEmpty(value.sourceChange.path) ||
      String(value.sourceChange.path).startsWith('/') ||
      String(value.sourceChange.path).includes('..') ||
      String(value.sourceChange.path).includes('\\') ||
      typeof value.sourceChange.replacement !== 'string' ||
      value.sourceChange.replacement.length > 200_000 ||
      !nonEmpty(value.sourceChange.rationale) ||
      (value.sourceChange.expectedSourceRevision !== undefined &&
        (!Number.isSafeInteger(value.sourceChange.expectedSourceRevision) ||
          Number(value.sourceChange.expectedSourceRevision) < 0)) ||
      (value.sourceChange.expectedContentSha256 !== undefined &&
        !/^[a-f0-9]{64}$/u.test(String(value.sourceChange.expectedContentSha256))))
  )
    return invalid('INVALID_VALUE', '$.sourceChange', 'Source proposal payload is invalid.');
  if (!['not-requested', 'ready', 'stale', 'invalid'].includes(String(value.previewStatus)))
    return invalid('INVALID_VALUE', '$.previewStatus', 'Proposal preview status is invalid.');
  if (
    !['proposed', 'previewed', 'confirmed', 'rejected', 'dismissed'].includes(
      String(value.lifecycle),
    )
  )
    return invalid('INVALID_VALUE', '$.lifecycle', 'Proposal lifecycle is invalid.');
  return { ok: true, value: value as unknown as ProductPalProposalCandidateV1 };
};

export const parseProductPalTurnResultV1 = (
  value: unknown,
): ProductPalParseResult<ProductPalTurnResultV1> => {
  if (!isRecord(value)) return invalid('MALFORMED', '$', 'Turn result must be an object.');
  if (
    !hasOnlyKeys(value, [
      'schemaVersion',
      'turnId',
      'text',
      'proposalIds',
      'contextRefs',
      'completionStatus',
      'runtimeMetadata',
    ])
  )
    return invalid('UNKNOWN_FIELD', '$', 'Turn result contains an unknown field.');
  if (
    value.schemaVersion !== 1 ||
    !validId(value.turnId) ||
    typeof value.text !== 'string' ||
    !Array.isArray(value.proposalIds) ||
    !value.proposalIds.every(validId) ||
    !Array.isArray(value.contextRefs) ||
    !value.contextRefs.every((ref) => parseReference(ref, '$.contextRefs').ok)
  )
    return invalid('INVALID_VALUE', '$', 'Turn result identity or references are invalid.');
  if (
    !['completed', 'cancelled', 'timeout', 'provider-failure'].includes(
      String(value.completionStatus),
    )
  )
    return invalid('INVALID_VALUE', '$.completionStatus', 'Turn completion status is invalid.');
  if (
    value.runtimeMetadata !== undefined &&
    (!isRecord(value.runtimeMetadata) || !parseJson(value.runtimeMetadata, '$.runtimeMetadata'))
  )
    return invalid('INVALID_VALUE', '$.runtimeMetadata', 'Runtime metadata must be safe JSON.');
  return { ok: true, value: value as unknown as ProductPalTurnResultV1 };
};

export const parseProductPalPersistenceV1 = (
  value: unknown,
): ProductPalParseResult<ProductPalPersistenceV1> => {
  if (!isRecord(value))
    return invalid('MALFORMED', '$', 'Product Pal persistence must be an object.');
  if (
    !hasOnlyKeys(value, [
      'identity',
      'conversation',
      'impactRecords',
      'proposalCandidates',
      'runtimeBinding',
    ])
  )
    return invalid('UNKNOWN_FIELD', '$', 'Product Pal persistence contains an unknown field.');
  const identity = parseProductPalIdentityV1(value.identity);
  if (!identity.ok) return identity;
  if (!Array.isArray(value.conversation))
    return invalid('INVALID_VALUE', '$.conversation', 'Conversation must be an array.');
  const conversation: ProductPalConversationTurnV1[] = [];
  for (const item of value.conversation) {
    const parsed = parseProductPalConversationTurnV1(item);
    if (!parsed.ok) return parsed;
    if (
      parsed.value.projectId !== identity.value.projectId ||
      parsed.value.productPalIdentityId !== identity.value.identityId
    )
      return invalid(
        'INVALID_VALUE',
        '$.conversation',
        'Conversation turns must belong to the persisted Product Pal identity.',
      );
    conversation.push(parsed.value);
  }
  if (
    conversation.some(
      (turn, index) => index > 0 && turn.sequence <= conversation[index - 1]!.sequence,
    )
  )
    return invalid(
      'INVALID_VALUE',
      '$.conversation',
      'Conversation turns must be ordered by sequence.',
    );
  if (!Array.isArray(value.impactRecords))
    return invalid('INVALID_VALUE', '$.impactRecords', 'Impact records must be an array.');
  const impactRecords: CrossArenaImpactRecordV1[] = [];
  for (const item of value.impactRecords) {
    const parsed = parseCrossArenaImpactRecordV1(item);
    if (!parsed.ok) return parsed;
    impactRecords.push(parsed.value);
  }
  if (value.proposalCandidates !== undefined && !Array.isArray(value.proposalCandidates))
    return invalid(
      'INVALID_VALUE',
      '$.proposalCandidates',
      'Proposal candidates must be an array.',
    );
  const proposalCandidates: ProductPalProposalCandidateV1[] = [];
  const proposalIds = new Set<string>();
  for (const item of value.proposalCandidates ?? []) {
    const parsed = parseProductPalProposalCandidateV1(item);
    if (!parsed.ok) return parsed;
    if (parsed.value.projectId !== identity.value.projectId)
      return invalid(
        'INVALID_VALUE',
        '$.proposalCandidates',
        'Proposal candidates must belong to the persisted Product Pal identity.',
      );
    if (proposalIds.has(parsed.value.proposalId))
      return invalid('INVALID_VALUE', '$.proposalCandidates', 'Proposal IDs must be unique.');
    proposalIds.add(parsed.value.proposalId);
    proposalCandidates.push(parsed.value);
  }
  if (value.runtimeBinding !== undefined) {
    const binding = parseProductPalRuntimeBindingV1(value.runtimeBinding);
    if (!binding.ok) return binding;
  }
  return {
    ok: true,
    value: {
      ...(value as unknown as ProductPalPersistenceV1),
      ...(value.proposalCandidates === undefined ? {} : { proposalCandidates }),
    },
  };
};

export const isProductPalToolName = (value: unknown): value is ProductPalToolName =>
  typeof value === 'string' &&
  !PRODUCT_PAL_FORBIDDEN_TOOLS.includes(value as (typeof PRODUCT_PAL_FORBIDDEN_TOOLS)[number]) &&
  (
    [
      ...PRODUCT_PAL_READ_TOOLS,
      ...PRODUCT_PAL_PROPOSAL_TOOLS,
      ...PRODUCT_PAL_DIAGNOSTIC_TOOLS,
    ] as readonly string[]
  ).includes(value);

export { ARTIFACT_ARENAS };
