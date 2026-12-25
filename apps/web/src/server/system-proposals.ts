import {
  approvesStructure,
  canonicalProjectFingerprint,
  type CanonicalProjectRecord,
  type PendingArchitectureProposal,
  personWordsFrom,
} from '@vibeproductpal/application';
import { sha256CanonicalJson, type JsonValue } from '@vibeproductpal/domain';
import { canonicalProjectService, semanticApplicationService } from './services';

export const saveArchitectureProposal = (
  projectId: string,
  proposal: PendingArchitectureProposal,
) =>
  canonicalProjectService.updateArchitectureProposal(projectId, (current) => {
    if (canonicalProjectFingerprint(current) !== proposal.sourceFingerprint)
      throw new Error('The proposal source changed.');
    return proposal;
  });

export const clearArchitectureProposal = (projectId: string, id: string) =>
  canonicalProjectService.updateArchitectureProposal(projectId, (current) => {
    const proposal = current.pendingArchitectureProposal;
    if (proposal !== undefined && proposal.id !== id)
      throw new Error('A newer proposal is awaiting approval.');
    return undefined;
  });

export const applyArchitectureProposal = async (
  record: CanonicalProjectRecord,
  proposal: PendingArchitectureProposal,
  authority: { readonly classification: 'user-directed'; readonly sourceUserInstructionId: string },
) => {
  if (proposal.sourceFingerprint !== canonicalProjectFingerprint(record))
    return {
      success: false as const,
      error: {
        code: 'STALE_SYSTEM_PROPOSAL',
        message:
          'Structure changed after this proposal was prepared. Ask Product Pal for a new proposal.',
      },
    };
  return semanticApplicationService.composeSystemArchitecture({
    projectId: record.project.projectId,
    commandId: `system-apply-${proposal.id}`,
    idempotencyKey: `system-apply-${proposal.id}`,
    expectedWorkingRevision: record.project.arenas.System.workingRevision,
    workspaceFingerprint: proposal.sourceFingerprint,
    consumeArchitectureProposalId: proposal.id,
    authority,
    arena: 'System',
    mode: 'apply',
    draft: proposal.draft as never,
  });
};

/** The rules without the notes of where they come from, which a draft and a saved structure name differently. */
const rulesOnly = (value: JsonValue): JsonValue =>
  Array.isArray(value)
    ? value.map(rulesOnly)
    : typeof value === 'object' && value !== null
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([key]) => key !== 'traceIds' && key !== 'brainstormRefs')
            .map(([key, entry]) => [key, rulesOnly(entry as JsonValue)]),
        )
      : value;
const accessIn = (value: unknown): string => {
  const model = (value as { readonly dataModel?: { readonly access?: JsonValue } } | null)
    ?.dataModel;
  const hash = sha256CanonicalJson(rulesOnly(model?.access ?? null));
  return hash.ok ? hash.value : 'unreadable';
};

/**
 * Why Product Pal may not apply this proposal yet, or null. The person has to have seen it, so it
 * takes a later message. Who may read and delete data in the app is theirs to decide, so a proposal
 * that changes those rules also takes words that approve it.
 */
export const approvalMissing = (
  record: CanonicalProjectRecord,
  proposal: PendingArchitectureProposal,
  instructionId: string,
): string | null => {
  if (proposal.instructionId === instructionId)
    return 'The person has not seen this proposal yet. Show it, ask whether to apply it, and apply it after they answer. They can also press Apply.';
  const changesAccess =
    accessIn(proposal.draft) !== accessIn(record.project.arenas.System.workingState?.payload);
  if (changesAccess && !approvesStructure(personWordsFrom(record.productPal, instructionId)))
    return 'This proposal changes who may do what in the app. Say who may do what and ask exactly this, as your only question: Shall I apply this structure? Apply it when they answer with a plain yes. They can also press Apply.';
  return null;
};
