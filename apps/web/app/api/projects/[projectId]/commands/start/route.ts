import { type NextRequest } from 'next/server';
import {
  badRequest,
  commandContextFor,
  invalidExpectedWorkingRevision,
  jsonBody,
  mutationResponse,
  requireProjectId,
  requiredString,
  serviceFailure,
} from '../../../../../../src/server/api-helpers';
import {
  isAuthorizedResponse,
  requireProjectMutationAccess,
} from '../../../../../../src/server/auth';
import { openWebProject, semanticApplicationService } from '../../../../../../src/server/services';

export const runtime = 'nodejs';

const startable = new Set(['System', 'Design', 'Product']);

/**
 * Starts a downstream arena from the snapshot the person accepted.
 *
 * The browser sends only which arena to start: the payload is derived on the
 * server from canonical accepted state, so a client can never hand us a
 * downstream artifact and have it trusted.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await context.params;
  const invalidProject = requireProjectId(projectId);
  if (invalidProject !== null) return invalidProject;
  const access = await requireProjectMutationAccess(request, projectId);
  if (isAuthorizedResponse(access)) return access;
  const body = await jsonBody(request);
  if (body === null) return badRequest('A JSON start command is required.');
  const invalidRevision = invalidExpectedWorkingRevision(body);
  if (invalidRevision !== null) return invalidRevision;
  const arena = requiredString(body, 'arena');
  if (arena === null || !startable.has(arena))
    return badRequest('Starting requires a downstream arena.');
  try {
    const record = await openWebProject(projectId);
    const contextValue = commandContextFor(record, arena as never, body, `web-start-${Date.now()}`);
    return mutationResponse(
      await semanticApplicationService.startArena({
        ...contextValue,
        arena: arena as 'System' | 'Design' | 'Product',
      }),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The start command failed.';
    return serviceFailure(message, /REPOSITORY|STORAGE|DATABASE/iu.test(message) ? 503 : 500);
  }
}
