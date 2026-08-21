import { type NextRequest } from 'next/server';
import {
  badRequest,
  commandContextFor,
  invalidExpectedWorkingRevision,
  isRecord,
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

const kinds = new Set([
  'frame',
  'component',
  'text',
  'shape',
  'image-placeholder',
  'button',
  'input',
  'card',
  'navigation',
]);
const styleKeys = [
  'color',
  'backgroundColor',
  'fontSize',
  'fontWeight',
  'textAlign',
  'opacity',
  'borderRadius',
  'layout',
  'gap',
  'padding',
  'componentKey',
  'locked',
  'visible',
] as const;

const normalizedChanges = (
  value: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> => {
  const style: Record<string, unknown> = {};
  for (const key of styleKeys) if (key in value) style[key] = value[key];
  const scalar: Record<string, unknown> = {};
  for (const key of ['x', 'y', 'width', 'height', 'opacity', 'visible'])
    if (key in value) scalar[key] = value[key];
  return {
    ...(typeof value.name === 'string'
      ? { name: value.name }
      : typeof value.label === 'string'
        ? { name: value.label }
        : {}),
    ...(typeof value.text === 'string' ? { text: value.text } : {}),
    ...scalar,
    ...(Object.keys(style).length === 0 ? {} : { style }),
    ...(isRecord(value.action) ? { action: value.action } : {}),
  };
};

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
  if (body === null) return badRequest('A JSON Design command is required.');
  const invalidRevision = invalidExpectedWorkingRevision(body);
  if (invalidRevision !== null) return invalidRevision;
  const action = requiredString(body, 'action');
  if (action === null) return badRequest('Design commands require an action.');
  try {
    const record = await openWebProject(projectId);
    const contextValue = commandContextFor(record, 'Design', body, `web-design-${Date.now()}`);
    if (action === 'create-screen') {
      const name = requiredString(body, 'name');
      const route = requiredString(body, 'route');
      if (name === null || route === null)
        return badRequest('Design screens require a name and a route.');
      return mutationResponse(
        await semanticApplicationService.createDesignScreen({
          ...contextValue,
          arena: 'Design',
          name,
          route,
        }),
      );
    }
    if (action === 'create') {
      const kind = requiredString(body, 'kind');
      if (kind === null || !kinds.has(kind))
        return badRequest('Design creation requires a supported kind.');
      return mutationResponse(
        await semanticApplicationService.createDesignElement({
          ...contextValue,
          arena: 'Design',
          kind: kind as never,
          ...(typeof body.parentId === 'string' ? { parentId: body.parentId } : {}),
          ...(typeof body.name === 'string' ? { name: body.name } : {}),
          ...(typeof body.text === 'string' ? { text: body.text } : {}),
          ...(isRecord(body.frame) ? { frame: body.frame as never } : {}),
          ...(isRecord(body.style) ? { style: body.style as never } : {}),
        }),
      );
    }
    const targetId = requiredString(body, 'targetId');
    if (targetId === null) return badRequest('Design patches and removals require a target.');
    if (action === 'remove')
      return mutationResponse(
        await semanticApplicationService.removeDesignElement({
          ...contextValue,
          arena: 'Design',
          targetId,
        }),
      );
    if (action === 'patch' && isRecord(body.changes))
      return mutationResponse(
        await semanticApplicationService.patchDesignElement({
          ...contextValue,
          arena: 'Design',
          targetId,
          changes: normalizedChanges(body.changes) as never,
        }),
      );
    return badRequest('Design patches require a bounded changes object.');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Design command failed.';
    return serviceFailure(message, /REPOSITORY|STORAGE|DATABASE/iu.test(message) ? 503 : 500);
  }
}
