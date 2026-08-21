import { type NextRequest } from 'next/server';
import {
  isArena,
  requireProjectId,
  serviceFailure,
  workspaceResponse,
} from '../../../../../../src/server/api-helpers';
import { isAuthorizedResponse, requireProjectAccess } from '../../../../../../src/server/auth';

export const runtime = 'nodejs';

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ projectId: string; arena: string }> },
) {
  const { projectId, arena: rawArena } = await context.params;
  const invalidProject = requireProjectId(projectId);
  if (invalidProject !== null) return invalidProject;
  if (!isArena(rawArena)) return serviceFailure('The requested arena is invalid.', 400);
  const access = await requireProjectAccess(request, projectId);
  if (isAuthorizedResponse(access)) return access;
  return workspaceResponse(projectId, rawArena);
}
