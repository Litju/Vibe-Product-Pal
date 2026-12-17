import { randomUUID } from 'node:crypto';
import { type NextRequest } from 'next/server';
import {
  badRequest,
  invalidExpectedWorkingRevision,
  isRecord,
  jsonBody,
  mutationResponse,
  requireProjectId,
  requiredNumber,
  requiredString,
  serviceFailure,
} from '../../../../../../src/server/api-helpers';
import {
  isAuthorizedResponse,
  requireProjectMutationAccess,
} from '../../../../../../src/server/auth';
import {
  openWebProject,
  prototypeApplicationServiceForRequest,
} from '../../../../../../src/server/services';

export const runtime = 'nodejs';

const taskNames = new Set([
  'typecheck',
  'lint',
  'test',
  'build',
  'lock_dependencies',
  'install_dependencies',
  'verify_checksums',
]);

const prototypeContextFor = (
  body: Readonly<Record<string, unknown>>,
  projectId: string,
  expectedWorkingRevision: number,
) => {
  const commandId = requiredString(body, 'commandId') ?? `web-prototype-${randomUUID()}`;
  return {
    projectId,
    commandId,
    idempotencyKey: requiredString(body, 'idempotencyKey') ?? commandId,
    sessionId: requiredString(body, 'sessionId') ?? 'web-prototype-session',
    expectedWorkingRevision,
    authority: {
      classification: 'user-directed' as const,
      sourceUserInstructionId: requiredString(body, 'sourceUserInstructionId') ?? commandId,
    },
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
  if (body === null) return badRequest('A JSON Prototype command is required.');
  const invalidRevision = invalidExpectedWorkingRevision(body);
  if (invalidRevision !== null) return invalidRevision;
  const action = requiredString(body, 'action');
  if (action === null) return badRequest('Prototype commands require an action.');
  try {
    const record = await openWebProject(projectId);
    const prototypeApplicationService = prototypeApplicationServiceForRequest(
      request.headers.get('x-vercel-oidc-token') ?? undefined,
    );
    const currentRevision = record.project.arenas.Product.workingRevision;
    const expectedWorkingRevision =
      requiredNumber(body, 'expectedWorkingRevision') ?? currentRevision;
    const command = prototypeContextFor(body, projectId, expectedWorkingRevision);
    if (action === 'inspect') {
      const operation = requiredString(body, 'operation') ?? 'runtime';
      if (operation === 'runtime')
        return mutationResponse(await prototypeApplicationService.inspectPrototypeRuntime(command));
      if (operation === 'read' && typeof body.path === 'string')
        return mutationResponse(
          await prototypeApplicationService.inspectPrototype({
            ...command,
            request: { operation, path: body.path },
          }),
        );
      if (operation === 'glob' && typeof body.pattern === 'string')
        return mutationResponse(
          await prototypeApplicationService.inspectPrototype({
            ...command,
            request: { operation, pattern: body.pattern },
          }),
        );
      if (operation === 'grep' && typeof body.pattern === 'string')
        return mutationResponse(
          await prototypeApplicationService.inspectPrototype({
            ...command,
            request: {
              operation,
              pattern: body.pattern,
              ...(typeof body.path === 'string' ? { path: body.path } : {}),
            },
          }),
        );
      return badRequest('Prototype inspection requires a supported bounded request.');
    }
    if (action === 'patch' || action === 'save') {
      if (!Array.isArray(body.files) || body.files.length === 0 || body.files.length > 20)
        return badRequest('Prototype patches must contain one to twenty files.');
      const files = body.files.filter(
        (file): file is { path: string; patch: string } =>
          isRecord(file) && typeof file.path === 'string' && typeof file.patch === 'string',
      );
      if (files.length !== body.files.length)
        return badRequest('Prototype patch files are malformed.');
      return mutationResponse(
        action === 'save'
          ? await prototypeApplicationService.savePrototypeSource({ ...command, files })
          : await prototypeApplicationService.patchPrototypeWorkingTree({ ...command, files }),
      );
    }
    if (action === 'execute') {
      const taskName = requiredString(body, 'task');
      if (taskName === null) return badRequest('Prototype execution requires a bounded task.');
      const task = taskNames.has(taskName)
        ? { task: taskName as never }
        : taskName === 'package_script' && typeof body.name === 'string'
          ? { task: 'package_script' as const, name: body.name }
          : null;
      if (task === null) return badRequest('Prototype task is not supported.');
      const expectedSourceFingerprint = requiredString(body, 'expectedSourceFingerprint');
      if (body.requireCanonicalSource === true && expectedSourceFingerprint === null)
        return badRequest('App checks require a source fingerprint.');
      return mutationResponse(
        await prototypeApplicationService.executePrototype({
          ...command,
          task,
          ...(body.requireCanonicalSource === true && expectedSourceFingerprint !== null
            ? { expectedSourceFingerprint }
            : {}),
        }),
      );
    }
    if (action === 'preview') {
      const previewAction = requiredString(body, 'previewAction');
      if (previewAction !== 'start' && previewAction !== 'restart' && previewAction !== 'stop')
        return badRequest('Prototype preview requires start, restart, or stop.');
      return mutationResponse(
        await prototypeApplicationService.previewPrototype({ ...command, action: previewAction }),
      );
    }
    if (action === 'promote' && isRecord(body.promotion))
      return mutationResponse(
        await prototypeApplicationService.promotePrototypeDiff({
          ...command,
          promotion: body.promotion as never,
        }),
      );
    return badRequest('The Prototype command action is not supported.');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Prototype command failed.';
    return serviceFailure(message, /REPOSITORY|STORAGE|DATABASE/iu.test(message) ? 503 : 500);
  }
}
