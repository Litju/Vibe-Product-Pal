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

const fields = new Set([
  'product-direction',
  'primary-user',
  'problem',
  'value-proposition',
  'core-use-cases',
  'constraints-and-boundaries',
  'success-signals',
  'open-decisions',
]);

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
  if (body === null) return badRequest('A JSON Brainstorm command is required.');
  const invalidRevision = invalidExpectedWorkingRevision(body);
  if (invalidRevision !== null) return invalidRevision;
  const field = requiredString(body, 'field');
  const value = typeof body.value === 'string' || Array.isArray(body.value) ? body.value : null;
  if (field === null || !fields.has(field) || value === null)
    return badRequest('Brainstorm commands require one bounded field and value.');
  if (Array.isArray(value) && !value.every((item) => typeof item === 'string'))
    return badRequest('Brainstorm values must be strings or string arrays.');
  try {
    const record = await openWebProject(projectId);
    const status =
      body.status === 'Confirmed' || body.status === 'Rejected' || body.status === 'Unresolved'
        ? body.status
        : undefined;
    const result = await semanticApplicationService.updateBrainstorm({
      ...commandContextFor(record, 'Brainstorm', body, `web-brainstorm-${Date.now()}`),
      arena: 'Brainstorm',
      field: field as never,
      value,
      ...(status === undefined ? {} : { status }),
    });
    return mutationResponse(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Brainstorm command failed.';
    return serviceFailure(message, /REPOSITORY|STORAGE|DATABASE/iu.test(message) ? 503 : 500);
  }
}
