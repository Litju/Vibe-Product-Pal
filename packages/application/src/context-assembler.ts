import {
  type ContextPacketV1,
  type ContextReferenceV1,
  type ContextSectionV1,
  type CrossArenaImpactRecordV1,
  type ProductPalConversationTurnV1,
  type ProductPalIdentityV1,
  type ProductPalProposalCandidateV1,
} from '@vibeproductpal/contracts';
import type { ArenaId } from '@vibeproductpal/contracts';
import { canonicalProductPalFingerprint, productPalArenaRank } from '@vibeproductpal/domain';

export interface ContextSourceV1 {
  readonly id: string;
  readonly summary: string;
  readonly refs?: readonly ContextReferenceV1[];
  readonly arena?: ContextReferenceV1['arena'];
  readonly accepted?: boolean;
  readonly revision?: number;
}

export interface ContextAssemblerInputV1 {
  readonly projectId: string;
  readonly identity: ProductPalIdentityV1;
  readonly activeArena: ArenaId;
  readonly userIntent: string;
  readonly coreConstraints?: readonly string[];
  readonly currentArtifact?: ContextSourceV1;
  readonly currentSelection?: ContextSourceV1;
  readonly acceptedUpstream?: readonly ContextSourceV1[];
  readonly recentConversation?: readonly ProductPalConversationTurnV1[];
  readonly relevantDecisions?: readonly ContextSourceV1[];
  readonly openProposals?: readonly (ContextSourceV1 | ProductPalProposalCandidateV1)[];
  readonly impactRecords?: readonly (ContextSourceV1 | CrossArenaImpactRecordV1)[];
}

const redact = (value: string): string =>
  value
    .replace(/(bearer\s+|api[_-]?key\s*[=:]\s*|token\s*[=:]\s*)[^\s,;]+/giu, '$1[REDACTED]')
    .replace(/\b(?:sk|pk)_[A-Za-z0-9_-]{12,}\b/gu, '[REDACTED]');

const sourceRefs = (source: ContextSourceV1): readonly ContextReferenceV1[] => {
  if (source.refs !== undefined && source.refs.length > 0) return source.refs;
  return [
    {
      kind: 'artifact',
      id: source.id,
      ...(source.arena === undefined ? {} : { arena: source.arena }),
    },
  ];
};

const section = (
  tier: ContextSectionV1['tier'],
  source: ContextSourceV1,
  rankingReason: string,
): ContextSectionV1 => ({
  tier,
  sectionId: source.id,
  summary: redact(source.summary),
  refs: sourceRefs(source),
  rankingReason,
});

const sourceForProposal = (
  source: ContextSourceV1 | ProductPalProposalCandidateV1,
): ContextSourceV1 =>
  'proposalId' in source
    ? {
        id: source.proposalId,
        summary: source.summary,
        arena: source.arena,
        revision: source.sourceRevision,
        refs: [source.targetRef],
      }
    : source;

const sourceForImpact = (source: ContextSourceV1 | CrossArenaImpactRecordV1): ContextSourceV1 =>
  'impactId' in source
    ? {
        id: source.impactId,
        summary: `${source.summary} (${source.status})`,
        arena: source.sourceArena,
        revision: source.sourceRevision,
        refs: source.affectedRefs,
      }
    : source;

const uniqueRefs = (
  sections: readonly (ContextSectionV1 | null)[],
): readonly ContextReferenceV1[] => {
  const seen = new Set<string>();
  const refs: ContextReferenceV1[] = [];
  for (const current of sections) {
    if (current === null) continue;
    for (const ref of current.refs) {
      const key = `${ref.kind}:${ref.id}:${ref.arena ?? ''}:${ref.revision ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push(ref);
    }
  }
  return refs;
};

const conversationSource = (
  activeArena: ArenaId,
  turns: readonly ProductPalConversationTurnV1[],
): ContextSourceV1 => {
  const selected = [...turns]
    .sort((left, right) => right.sequence - left.sequence)
    .slice(0, 8)
    .sort((left, right) => left.sequence - right.sequence);
  return {
    id: `conversation-${activeArena}`,
    summary:
      selected.length === 0
        ? 'No prior Product Pal conversation turns are available.'
        : selected.map((turn) => `${turn.actor}: ${redact(turn.content)}`).join(' | '),
    refs: selected.map((turn) => ({ kind: 'turn', id: turn.turnId, arena: turn.arena })),
    arena: activeArena,
  };
};

export class ProductPalContextAssemblerV1 {
  public assemble(input: ContextAssemblerInputV1, assembledAt: string): ContextPacketV1 {
    const core = section(
      0,
      {
        id: `project-${input.projectId}`,
        summary: [
          `Project ${input.projectId}. Product Pal identity ${input.identity.identityId}.`,
          `Active arena ${input.activeArena}.`,
          'Product Pal is project-scoped and may propose but never directly apply canonical changes.',
          ...(input.coreConstraints ?? []),
        ].join(' '),
        refs: [{ kind: 'artifact', id: input.projectId }],
      },
      'tier-0 governance and project identity',
    );
    const currentArtifact =
      input.currentArtifact === undefined
        ? null
        : section(1, input.currentArtifact, 'exact current arena work');
    const currentSelection =
      input.currentSelection === undefined
        ? null
        : section(1, input.currentSelection, 'explicit current selection');
    const acceptedUpstream = [...(input.acceptedUpstream ?? [])]
      .sort((left, right) => {
        const rankLeft = productPalArenaRank(input.activeArena!, left.arena);
        const rankRight = productPalArenaRank(input.activeArena!, right.arena);
        return rankLeft - rankRight || left.id.localeCompare(right.id);
      })
      .map((source) => section(2, source, 'accepted upstream dependency'));
    const recentConversation = section(
      3,
      conversationSource(input.activeArena, input.recentConversation ?? []),
      'bounded recent conversation continuity',
    );
    const relevantDecisions = [...(input.relevantDecisions ?? [])]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((source) => section(2, source, 'relevant canonical decision'));
    const openProposals = [...(input.openProposals ?? [])]
      .map(sourceForProposal)
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((source) => section(1, source, 'open proposal for current work'));
    const impactRecords = [...(input.impactRecords ?? [])]
      .map(sourceForImpact)
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((source) => section(1, source, 'cross-arena impact requiring governed review'));
    const allSections = [
      core,
      ...acceptedUpstream,
      currentArtifact,
      currentSelection,
      recentConversation,
      ...relevantDecisions,
      ...openProposals,
      ...impactRecords,
    ];
    return {
      schemaVersion: 1,
      projectId: input.projectId,
      productPalIdentityId: input.identity.identityId,
      activeArena: input.activeArena,
      userIntent: redact(input.userIntent),
      projectCore: core,
      acceptedUpstream,
      currentArtifact,
      currentSelection,
      recentConversation,
      relevantDecisions,
      openProposals,
      impactRecords,
      contextRefs: uniqueRefs(allSections),
      assembledAt,
    };
  }

  public fingerprint(packet: ContextPacketV1): string {
    return canonicalProductPalFingerprint(packet);
  }
}

export const ContextAssembler = ProductPalContextAssemblerV1;
