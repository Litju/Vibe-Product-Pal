import { NextResponse, type NextRequest } from 'next/server';
import { requireProjectId, serviceFailure } from '../../../../../src/server/api-helpers';
import {
  isAuthorizedResponse,
  requireProjectAccess,
  requireProjectMutationAccess,
} from '../../../../../src/server/auth';
import {
  clearPendingArchitectureProposal,
  pendingArchitectureProposalFor,
} from '../../../../../src/server/services';

export const runtime = 'nodejs';

/** Reads the architecture Product Pal proposed but has not applied. */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await context.params;
  const invalid = requireProjectId(projectId);
  if (invalid !== null) return invalid;
  const access = await requireProjectAccess(request, projectId);
  if (isAuthorizedResponse(access)) return access;
  try {
    const proposal = pendingArchitectureProposalFor(projectId);
    return NextResponse.json({ success: true, proposal: proposal ?? null });
  } catch (error) {
    return serviceFailure(
      error instanceof Error ? error.message : 'The proposal could not be read.',
    );
  }
}

/** Rejects the pending proposal. Canonical System is never touched here. */
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await context.params;
  const invalid = requireProjectId(projectId);
  if (invalid !== null) return invalid;
  const access = await requireProjectMutationAccess(request, projectId);
  if (isAuthorizedResponse(access)) return access;
  try {
    clearPendingArchitectureProposal(projectId);
    return NextResponse.json({ success: true, proposal: null });
  } catch (error) {
    return serviceFailure(
      error instanceof Error ? error.message : 'The proposal could not be cleared.',
    );
  }
}
