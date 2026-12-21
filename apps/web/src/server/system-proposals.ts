import {
  canonicalProjectFingerprint,
  type CanonicalProjectRecord,
  type PendingArchitectureProposal,
} from '@vibeproductpal/application';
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
