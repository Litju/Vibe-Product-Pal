import { NextResponse, type NextRequest } from 'next/server';
import {
  badRequest,
  jsonBody,
  mutationResponse,
  requireProjectId,
  requiredString,
  serviceFailure,
} from '../../../../../src/server/api-helpers';
import {
  isAuthorizedResponse,
  requireProjectAccess,
  requireProjectMutationAccess,
} from '../../../../../src/server/auth';
import { openWebProject } from '../../../../../src/server/services';
import {
  applyArchitectureProposal,
  clearArchitectureProposal,
} from '../../../../../src/server/system-proposals';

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
    const proposal = (await openWebProject(projectId)).pendingArchitectureProposal;
    return NextResponse.json({
      success: true,
      proposal:
        proposal === undefined
          ? null
          : {
              id: proposal.id,
              draft: proposal.draft,
              prospective: proposal.prospective,
            },
    });
  } catch (error) {
    return serviceFailure(
      error instanceof Error ? error.message : 'The proposal could not be read.',
    );
  }
}

const proposalConflict = () =>
  NextResponse.json(
    {
      success: false,
      error: {
        code: 'STALE_SYSTEM_PROPOSAL',
        message: 'The pending proposal changed. Review it again.',
      },
    },
    { status: 409 },
  );

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await context.params;
  const invalid = requireProjectId(projectId);
  if (invalid !== null) return invalid;
  const access = await requireProjectMutationAccess(request, projectId);
  if (isAuthorizedResponse(access)) return access;
  const body = await jsonBody(request);
  const proposalId = body === null ? null : requiredString(body, 'proposalId');
  if (proposalId === null) return badRequest('Choose a proposal to apply.');
  try {
    const record = await openWebProject(projectId);
    const proposal = record.pendingArchitectureProposal;
    if (proposal === undefined || proposal.id !== proposalId) return proposalConflict();
    const result = await applyArchitectureProposal(record, proposal, {
      classification: 'user-directed',
      sourceUserInstructionId: `approve-${proposal.id}`,
    });
    if (!result.success && result.error.code === 'STALE_SYSTEM_PROPOSAL')
      return NextResponse.json(result, { status: 409 });
    return mutationResponse(result);
  } catch {
    return serviceFailure('The proposal could not be applied.');
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await context.params;
  const invalid = requireProjectId(projectId);
  if (invalid !== null) return invalid;
  const access = await requireProjectMutationAccess(request, projectId);
  if (isAuthorizedResponse(access)) return access;
  const proposalId = request.nextUrl.searchParams.get('proposalId');
  if (!proposalId) return badRequest('Choose a proposal to dismiss.');
  const cleared = await clearArchitectureProposal(projectId, proposalId);
  if (!cleared.ok)
    return cleared.error.code === 'REPOSITORY_FAILURE'
      ? serviceFailure('The proposal could not be cleared.')
      : proposalConflict();
  return NextResponse.json({ success: true, proposal: null });
}
