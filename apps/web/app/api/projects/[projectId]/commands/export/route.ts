import { type NextRequest } from 'next/server';
import {
  badRequest,
  commandContextFor,
  invalidExpectedWorkingRevision,
  jsonBody,
  mutationResponse,
  optionalString,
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
  if (body === null) return badRequest('A save command is required.');
  const invalidRevision = invalidExpectedWorkingRevision(body);
  if (invalidRevision !== null) return invalidRevision;
  const profile = requiredString(body, 'materializationProfile');
  if (profile !== 'complete-project' && profile !== 'clean-source')
    return badRequest('Choose what to save.');
  try {
    const action = optionalString(body, 'action') ?? 'configure';
    if (action !== 'prepare' && action !== 'configure')
      return badRequest('That save action is not available.');
    const record = await openWebProject(projectId);
    const result = await semanticApplicationService.configureExport({
      ...commandContextFor(record, 'Export', body, `web-export-${Date.now()}`),
      arena: 'Export',
      materializationProfile: profile,
    });
    return mutationResponse(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The files could not be prepared.';
    return serviceFailure(message, /REPOSITORY|STORAGE|DATABASE/iu.test(message) ? 503 : 500);
  }
}
