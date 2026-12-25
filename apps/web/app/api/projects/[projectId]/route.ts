import { NextResponse, type NextRequest } from 'next/server';
import {
  badRequest,
  jsonBody,
  projectResponse,
  requireProjectId,
  serviceFailure,
} from '../../../../src/server/api-helpers';
import { isAuthorizedResponse, requireProjectAccess } from '../../../../src/server/auth';
import {
  projectDirectoryService,
  prototypeApplicationServiceForRequest,
} from '../../../../src/server/services';
import type { ProjectDirectoryResult, ProjectSummary } from '@vibeproductpal/application';

export const runtime = 'nodejs';

const directoryResponse = (result: ProjectDirectoryResult<ProjectSummary | true>) => {
  if (result.ok) return NextResponse.json({ success: true, project: result.value });
  const status =
    result.error.code === 'PROJECT_NOT_FOUND'
      ? 404
      : result.error.code === 'PROJECT_FORBIDDEN'
        ? 403
        : result.error.code === 'INVALID_NAME'
          ? 400
          : 503;
  return NextResponse.json({ success: false, error: result.error }, { status });
};

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await context.params;
  const invalid = requireProjectId(projectId);
  if (invalid !== null) return invalid;
  const access = await requireProjectAccess(request, projectId);
  if (isAuthorizedResponse(access)) return access;
  return projectResponse(projectId);
}

/**
 * Renames a project, or puts it away and brings it back.
 *
 * None of this is a product decision, so none of it advances an arena or a
 * canonical revision: it changes how the project appears in the person's own
 * list, and nothing the arenas depend on.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await context.params;
  const invalid = requireProjectId(projectId);
  if (invalid !== null) return invalid;
  const access = await requireProjectAccess(request, projectId);
  if (isAuthorizedResponse(access)) return access;
  const body = await jsonBody(request);
  if (body === null) return badRequest('A project change is required.');
  const principal = { subject: access.principal.subject };
  try {
    if (typeof body.name === 'string')
      return directoryResponse(
        await projectDirectoryService.rename(projectId, principal, body.name),
      );
    if (typeof body.archived === 'boolean')
      return directoryResponse(
        await projectDirectoryService.setArchived(projectId, principal, body.archived),
      );
    return badRequest('A project change names a new name or an archived state.');
  } catch (error) {
    return serviceFailure(
      error instanceof Error ? error.message : 'The project could not be changed.',
    );
  }
}

/** Ending sandboxes of a hosted project takes a request to each of them. */
export const maxDuration = 120;

/**
 * Deletes a project permanently. Only its owner can. Its app and sandboxes end first: once the
 * project is gone, nobody could find or stop them, so a failure keeps the project.
 */
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await context.params;
  const invalid = requireProjectId(projectId);
  if (invalid !== null) return invalid;
  const access = await requireProjectAccess(request, projectId);
  if (isAuthorizedResponse(access)) return access;
  const principal = { subject: access.principal.subject };
  try {
    const refused = await projectDirectoryService.mayDelete(projectId, principal);
    if (refused !== null) return directoryResponse(refused);
    const prototypes = prototypeApplicationServiceForRequest(
      request.headers.get('x-vercel-oidc-token') ?? undefined,
    );
    const ended = await prototypes.removeSandboxes(projectId);
    if (!ended.success)
      return serviceFailure(
        `The project was not deleted, because its app could not be stopped. ${ended.error.message}`,
        503,
      );
    const deleted = await projectDirectoryService.delete(projectId, principal);
    if (!deleted.ok) return directoryResponse(deleted);
    // A command that was already under way may have opened one in between. Nothing can start in
    // it any more, and it ends by itself, so a failure here does not undo the deletion.
    await prototypes.removeSandboxes(projectId).catch(() => undefined);
    return NextResponse.json({ success: true, projectId });
  } catch (error) {
    return serviceFailure(
      error instanceof Error ? error.message : 'The project could not be deleted.',
    );
  }
}
