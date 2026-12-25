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
import { SYSTEM_COMPONENT_KINDS } from '@vibeproductpal/domain';

export const runtime = 'nodejs';

const textChangeKeys = ['name', 'responsibility', 'technology', 'description', 'notes'] as const;
const componentKinds = new Set<string>(SYSTEM_COMPONENT_KINDS);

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
  if (body === null) return badRequest('A JSON System command is required.');
  const invalidRevision = invalidExpectedWorkingRevision(body);
  if (invalidRevision !== null) return invalidRevision;
  const action = requiredString(body, 'action');
  if (action === null) return badRequest('System commands require an action.');
  try {
    const record = await openWebProject(projectId);
    const contextValue = commandContextFor(record, 'System', body, `web-system-${Date.now()}`);
    if (action === 'patch') {
      const targetId = requiredString(body, 'targetId');
      const changesRecord = isRecord(body.changes) ? body.changes : null;
      if (targetId === null || changesRecord === null)
        return badRequest('System patches require a target and changes.');
      const changes: Record<string, string | number> = Object.fromEntries(
        textChangeKeys.flatMap((key) =>
          typeof changesRecord[key] === 'string' ? [[key, changesRecord[key]]] : [],
        ),
      );
      if (typeof changesRecord.boundary === 'string' && changes.responsibility === undefined)
        changes.responsibility = changesRecord.boundary;
      if (typeof changesRecord.x === 'number' && Number.isFinite(changesRecord.x))
        changes.x = changesRecord.x;
      if (typeof changesRecord.y === 'number' && Number.isFinite(changesRecord.y))
        changes.y = changesRecord.y;
      if (Object.keys(changes).length === 0)
        return badRequest('System patches require a bounded change.');
      return mutationResponse(
        await semanticApplicationService.patchSystem({
          ...contextValue,
          arena: 'System',
          targetId,
          changes,
        }),
      );
    }
    if (action === 'create') {
      const element = isRecord(body.element) ? body.element : null;
      const id = element === null ? null : requiredString(element, 'id');
      const name = element === null ? null : requiredString(element, 'name');
      const boundary = element === null ? null : requiredString(element, 'boundary');
      const kind = element === null ? null : requiredString(element, 'kind');
      if (element === null || id === null || name === null || boundary === null)
        return badRequest('System creation requires a valid part.');
      if (kind !== null && !componentKinds.has(kind))
        return badRequest('System creation requires a supported part kind.');
      return mutationResponse(
        await semanticApplicationService.createSystemElement({
          ...contextValue,
          arena: 'System',
          element: {
            id,
            name,
            boundary,
            ...(kind === null ? {} : { kind: kind as never }),
            ...(typeof element.technology === 'string' ? { technology: element.technology } : {}),
            ...(typeof element.x === 'number' && Number.isFinite(element.x)
              ? { x: element.x }
              : {}),
            ...(typeof element.y === 'number' && Number.isFinite(element.y)
              ? { y: element.y }
              : {}),
          },
        }),
      );
    }
    if (action === 'compose') {
      // The client returns the proposed draft, never a payload. The server
      // recomposes from that draft so every identifier and reference is minted
      // here rather than accepted from the caller.
      const draft = isRecord(body.draft) ? body.draft : null;
      if (draft === null) return badRequest('Composing an architecture requires a draft.');
      const mode = body.mode === 'preview' ? 'preview' : 'apply';
      return mutationResponse(
        await semanticApplicationService.composeSystemArchitecture({
          ...contextValue,
          arena: 'System',
          mode,
          draft: draft as never,
        }),
      );
    }
    if (action === 'connect') {
      const sourceId = requiredString(body, 'sourceId');
      const targetId = requiredString(body, 'targetId');
      const relationship = requiredString(body, 'relationship');
      if (sourceId === null || targetId === null || relationship === null)
        return badRequest('System connections require source, target, and relationship.');
      return mutationResponse(
        await semanticApplicationService.connectSystemNodes({
          ...contextValue,
          arena: 'System',
          sourceId,
          targetId,
          relationship,
          ...(typeof body.label === 'string' ? { label: body.label } : {}),
        }),
      );
    }
    if (action === 'review') {
      const partIds = Array.isArray(body.partIds)
        ? body.partIds.filter((id): id is string => typeof id === 'string')
        : [];
      if (partIds.length === 0) return badRequest('Choose the parts you looked at.');
      return mutationResponse(
        await semanticApplicationService.acknowledgeSystemParts({
          ...contextValue,
          arena: 'System',
          partIds,
        }),
      );
    }
    if (action === 'remove') {
      const targetId = requiredString(body, 'targetId');
      if (targetId === null) return badRequest('System removal requires a target.');
      return mutationResponse(
        await semanticApplicationService.removeSystemElement({
          ...contextValue,
          arena: 'System',
          targetId,
        }),
      );
    }
    return badRequest('The System command action is not supported.');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'System command failed.';
    return serviceFailure(message, /REPOSITORY|STORAGE|DATABASE/iu.test(message) ? 503 : 500);
  }
}
