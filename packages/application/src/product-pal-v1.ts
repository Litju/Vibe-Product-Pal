import {
  ARTIFACT_ARENAS,
  isArtifactArena,
  parseContextReferenceV1,
  parseCrossArenaImpactRecordV1,
  parseProductPalConversationTurnV1,
  parseProductPalProposalCandidateV1,
  parseProductPalPersistenceV1,
  type ArenaId,
  type ContextPacketV1,
  type ContextReferenceV1,
  type CrossArenaImpactRecordV1,
  type ProductPalConversationTurnV1,
  type ProductPalIdentityV1,
  type ProductPalImpactStatus,
  type ProductPalPersistenceV1,
  type ProductPalProposalCandidateV1,
  type ProductPalToolName,
} from '@vibeproductpal/contracts';
import {
  canonicalJsonStringify,
  nextProductPalSequence,
  productPalIdentityIdFor,
} from '@vibeproductpal/domain';
import { ProductPalContextAssemblerV1, type ContextAssemblerInputV1 } from './context-assembler';

export interface ProductPalClock {
  readonly now: () => string;
}

export interface ProductPalTurnInputV1 {
  readonly turnId: string;
  readonly projectId: string;
  readonly arena: ArenaId;
  readonly actor: ProductPalConversationTurnV1['actor'];
  readonly content: string;
  readonly status: ProductPalConversationTurnV1['status'];
  readonly artifactRefs?: readonly ContextReferenceV1[];
  readonly proposalIds?: readonly string[];
  readonly replyToTurnId?: string;
}

export interface ProductPalImpactInputV1 {
  readonly impactId: string;
  readonly sourceArena: ArenaId;
  readonly sourceArtifactId: string;
  readonly sourceRevision: number;
  readonly affectedArenas: readonly ArenaId[];
  readonly affectedRefs: readonly ContextReferenceV1[];
  readonly summary: string;
  readonly status?: ProductPalImpactStatus;
}

export class ProductPalMemoryError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'ProductPalMemoryError';
  }
}

const secretValue =
  /(?:bearer|basic)\s+\S+|(?:password|secret|credential|authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|token)\s*[=:]\s*\S+/giu;
const redact = (value: string): string => value.replace(secretValue, '[REDACTED]');
const clone = <T>(value: T): T => structuredClone(value);
const unique = (values: readonly string[]): readonly string[] => [...new Set(values)];
const uniqueReferences = (values: readonly ContextReferenceV1[]): readonly ContextReferenceV1[] => {
  const seen = new Set<string>();
  return values.filter((reference) => {
    const key = `${reference.kind}:${reference.id}:${reference.arena ?? ''}:${reference.revision ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};
const canonical = (value: unknown): string => {
  const result = canonicalJsonStringify(value);
  if (!result.ok) throw new ProductPalMemoryError('Product Pal data is not canonical JSON.');
  return result.value;
};

const assertProject = (projectId: string, expected: string): void => {
  if (projectId !== expected)
    throw new ProductPalMemoryError('Product Pal memory belongs to another project.');
};

export class ProductPalMemoryServiceV1 {
  public constructor(
    private readonly clock: ProductPalClock = { now: () => new Date().toISOString() },
  ) {}

  public create(projectId: string, createdAt = this.clock.now()): ProductPalPersistenceV1 {
    const identity: ProductPalIdentityV1 = {
      schemaVersion: 1,
      identityId: productPalIdentityIdFor(projectId),
      projectId,
      displayName: 'Product Pal',
      createdAt,
    };
    return { identity, conversation: [], impactRecords: [] };
  }

  public ensure(value: unknown, projectId: string): ProductPalPersistenceV1 {
    const parsed = parseProductPalPersistenceV1(value);
    if (!parsed.ok) return this.create(projectId);
    assertProject(parsed.value.identity.projectId, projectId);
    if (parsed.value.identity.identityId !== productPalIdentityIdFor(projectId))
      throw new ProductPalMemoryError('Product Pal identity is not stable for this project.');
    return clone(parsed.value);
  }

  public appendTurn(
    persistence: ProductPalPersistenceV1,
    input: ProductPalTurnInputV1,
  ): {
    readonly persistence: ProductPalPersistenceV1;
    readonly turn: ProductPalConversationTurnV1;
    readonly replayed: boolean;
  } {
    assertProject(input.projectId, persistence.identity.projectId);
    const existing = persistence.conversation.find((turn) => turn.turnId === input.turnId);
    const content = redact(input.content);
    if (existing !== undefined) {
      if (
        existing.content !== content ||
        existing.actor !== input.actor ||
        existing.status !== input.status ||
        (existing.replyToTurnId !== undefined &&
          input.replyToTurnId !== undefined &&
          existing.replyToTurnId !== input.replyToTurnId)
      )
        throw new ProductPalMemoryError('Conversation turn ID was reused with different content.');
      const turn: ProductPalConversationTurnV1 = {
        ...existing,
        artifactRefs: uniqueReferences([...existing.artifactRefs, ...(input.artifactRefs ?? [])]),
        proposalIds: unique([...existing.proposalIds, ...(input.proposalIds ?? [])]),
        ...(existing.replyToTurnId === undefined && input.replyToTurnId !== undefined
          ? { replyToTurnId: input.replyToTurnId }
          : {}),
      };
      const parsed = parseProductPalConversationTurnV1(turn);
      if (!parsed.ok) throw new ProductPalMemoryError(parsed.error.message);
      const changed =
        turn.artifactRefs.length !== existing.artifactRefs.length ||
        turn.proposalIds.length !== existing.proposalIds.length ||
        turn.replyToTurnId !== existing.replyToTurnId;
      return {
        persistence: changed
          ? {
              ...persistence,
              conversation: persistence.conversation.map((candidate) =>
                candidate.turnId === turn.turnId ? turn : candidate,
              ),
            }
          : persistence,
        turn,
        replayed: true,
      };
    }
    const turn: ProductPalConversationTurnV1 = {
      schemaVersion: 1,
      turnId: input.turnId,
      sequence: nextProductPalSequence(persistence.conversation.map((item) => item.sequence)),
      projectId: input.projectId,
      productPalIdentityId: persistence.identity.identityId,
      arena: input.arena,
      actor: input.actor,
      content,
      createdAt: this.clock.now(),
      status: input.status,
      artifactRefs: [...(input.artifactRefs ?? [])],
      proposalIds: [...(input.proposalIds ?? [])],
      ...(input.replyToTurnId === undefined ? {} : { replyToTurnId: input.replyToTurnId }),
    };
    const parsed = parseProductPalConversationTurnV1(turn);
    if (!parsed.ok) throw new ProductPalMemoryError(parsed.error.message);
    return {
      persistence: { ...persistence, conversation: [...persistence.conversation, turn] },
      turn,
      replayed: false,
    };
  }

  public appendImpact(
    persistence: ProductPalPersistenceV1,
    input: ProductPalImpactInputV1,
  ): ProductPalPersistenceV1 {
    const existing = persistence.impactRecords.find((record) => record.impactId === input.impactId);
    const record: CrossArenaImpactRecordV1 = {
      schemaVersion: 1,
      impactId: input.impactId,
      sourceArena: input.sourceArena,
      sourceArtifactId: input.sourceArtifactId,
      sourceRevision: input.sourceRevision,
      affectedArenas: [...input.affectedArenas],
      affectedRefs: [...input.affectedRefs],
      summary: redact(input.summary),
      status: input.status ?? 'review-required',
      createdAt: existing?.createdAt ?? this.clock.now(),
    };
    const parsed = parseCrossArenaImpactRecordV1(record);
    if (!parsed.ok) throw new ProductPalMemoryError(parsed.error.message);
    if (existing !== undefined) {
      if (canonical(existing) !== canonical(record))
        throw new ProductPalMemoryError('Impact ID was reused with different content.');
      return persistence;
    }
    return { ...persistence, impactRecords: [...persistence.impactRecords, record] };
  }

  public appendProposal(
    persistence: ProductPalPersistenceV1,
    proposal: ProductPalProposalCandidateV1,
  ): ProductPalPersistenceV1 {
    assertProject(proposal.projectId, persistence.identity.projectId);
    const parsed = parseProductPalProposalCandidateV1(proposal);
    if (!parsed.ok) throw new ProductPalMemoryError(parsed.error.message);
    const existing = persistence.proposalCandidates?.find(
      (candidate) => candidate.proposalId === proposal.proposalId,
    );
    if (existing !== undefined) {
      if (canonical(existing) !== canonical(proposal))
        throw new ProductPalMemoryError('Proposal ID was reused with different content.');
      return persistence;
    }
    return {
      ...persistence,
      proposalCandidates: [...(persistence.proposalCandidates ?? []), proposal],
    };
  }

  public updateProposalLifecycle(
    persistence: ProductPalPersistenceV1,
    proposalId: string,
    lifecycle: ProductPalProposalCandidateV1['lifecycle'],
  ): ProductPalPersistenceV1 {
    if (
      !(persistence.proposalCandidates ?? []).some((proposal) => proposal.proposalId === proposalId)
    )
      throw new ProductPalMemoryError('The proposal candidate does not exist.');
    return {
      ...persistence,
      proposalCandidates: (persistence.proposalCandidates ?? []).map((proposal) =>
        proposal.proposalId === proposalId
          ? {
              ...proposal,
              lifecycle,
              previewStatus:
                lifecycle === 'confirmed' || lifecycle === 'rejected' || lifecycle === 'dismissed'
                  ? proposal.previewStatus
                  : 'ready',
            }
          : proposal,
      ),
    };
  }

  public updateImpactStatus(
    persistence: ProductPalPersistenceV1,
    impactId: string,
    status: ProductPalImpactStatus,
  ): ProductPalPersistenceV1 {
    if (!persistence.impactRecords.some((record) => record.impactId === impactId))
      throw new ProductPalMemoryError('The impact record does not exist.');
    return {
      ...persistence,
      impactRecords: persistence.impactRecords.map((record) =>
        record.impactId === impactId ? { ...record, status } : record,
      ),
    };
  }

  public assembleContext(
    input: ContextAssemblerInputV1,
    assembledAt = this.clock.now(),
  ): ContextPacketV1 {
    return new ProductPalContextAssemblerV1().assemble(input, assembledAt);
  }
}

export interface ProductPalToolContextInputV1 {
  readonly toolName: ProductPalToolName | string;
  readonly projectId: string;
  readonly arena: ArenaId;
  readonly expectedWorkingRevision: number;
  readonly sourceTurnId: string;
  readonly proposalKey?: string;
  readonly summary: string;
  readonly targetRef: ContextReferenceV1;
  readonly sourceChange?: ProductPalProposalCandidateV1['sourceChange'];
}

export type ProductPalToolResultV1 =
  | {
      readonly ok: true;
      readonly kind: 'proposal-created';
      readonly proposal: ProductPalProposalCandidateV1;
    }
  | {
      readonly ok: true;
      readonly kind: 'impact-analysis';
      readonly impacts: readonly CrossArenaImpactRecordV1[];
    }
  | {
      readonly ok: false;
      readonly code: 'FORBIDDEN_TOOL' | 'MALFORMED_TOOL' | 'UNSUPPORTED_TOOL';
      readonly message: string;
    };

const proposalArenaForTool = (toolName: string): ArenaId | null => {
  if (toolName === 'propose_brainstorm_change') return 'brainstorm';
  if (toolName === 'propose_system_change') return 'system';
  if (toolName === 'propose_design_change') return 'design';
  if (toolName === 'propose_product_change') return 'product';
  if (toolName === 'propose_export_metadata_change') return 'export';
  return null;
};

export class ProductPalGovernedToolServiceV1 {
  public constructor(
    private readonly clock: ProductPalClock = { now: () => new Date().toISOString() },
  ) {}

  public execute(input: ProductPalToolContextInputV1): ProductPalToolResultV1 {
    if (
      !input ||
      typeof input !== 'object' ||
      !isArtifactArena(input.arena) ||
      input.projectId.length === 0 ||
      input.sourceTurnId.length === 0 ||
      !Number.isSafeInteger(input.expectedWorkingRevision) ||
      input.expectedWorkingRevision < 0
    )
      return {
        ok: false,
        code: 'MALFORMED_TOOL',
        message: 'The Product Pal tool input is malformed.',
      };
    if (
      [
        'apply_patch',
        'mutate_artifact',
        'unrestricted_write_file',
        'unrestricted_shell',
        'unrestricted_web',
        'delete_project',
        'direct_export_write',
        'credential_read',
        'arbitrary_code_execution',
      ].includes(input.toolName)
    )
      return {
        ok: false,
        code: 'FORBIDDEN_TOOL',
        message: 'The Product Pal tool is not available in V1.',
      };
    const reference = parseContextReferenceV1(input.targetRef);
    if (!reference.ok)
      return { ok: false, code: 'MALFORMED_TOOL', message: reference.error.message };
    if (input.toolName === 'analyze_cross_arena_impact') {
      const sourceIndex = ARTIFACT_ARENAS.indexOf(input.arena);
      const affectedArenas = ARTIFACT_ARENAS.slice(sourceIndex + 1);
      return {
        ok: true,
        kind: 'impact-analysis',
        impacts: affectedArenas.map((arena) => ({
          schemaVersion: 1,
          impactId: `impact-${input.projectId}-${input.arena}-${input.expectedWorkingRevision}-${arena}`,
          sourceArena: input.arena,
          sourceArtifactId: input.targetRef.id,
          sourceRevision: input.expectedWorkingRevision,
          affectedArenas: [arena],
          affectedRefs: [{ kind: 'artifact', id: `${arena}-${input.projectId}`, arena }],
          summary: `The accepted ${input.arena} change may affect ${arena} and requires review.`,
          status: 'review-required',
          createdAt: this.clock.now(),
        })),
      };
    }
    const proposalArena = proposalArenaForTool(input.toolName);
    if (proposalArena === null)
      return {
        ok: false,
        code: 'UNSUPPORTED_TOOL',
        message: 'The Product Pal proposal tool is not supported.',
      };
    if (proposalArena !== input.arena)
      return {
        ok: false,
        code: 'MALFORMED_TOOL',
        message: 'The proposal tool target arena does not match the turn arena.',
      };
    const proposalKey = input.proposalKey?.replace(/[^A-Za-z0-9._:-]/gu, '-').slice(-24);
    const proposal: ProductPalProposalCandidateV1 = {
      proposalId: `proposal-${input.sourceTurnId}-${input.expectedWorkingRevision}${
        proposalKey === undefined || proposalKey.length === 0 ? '' : `-${proposalKey}`
      }`,
      sourceTurnId: input.sourceTurnId,
      projectId: input.projectId,
      arena: input.arena,
      sourceRevision: input.expectedWorkingRevision,
      summary: redact(input.summary),
      targetRef: input.targetRef,
      ...(input.sourceChange === undefined ? {} : { sourceChange: input.sourceChange }),
      previewStatus: 'not-requested',
      lifecycle: 'proposed',
    };
    return { ok: true, kind: 'proposal-created', proposal };
  }
}

export const productPalMemoryPaths = Object.freeze({
  identity: 'productpal/identity.json',
  conversation: 'productpal/conversation.json',
  impactRecords: 'productpal/impact-records.json',
  proposalCandidates: 'productpal/proposal-candidates.json',
});
