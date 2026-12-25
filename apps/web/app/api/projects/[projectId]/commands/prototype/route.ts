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
  semanticApplicationService,
} from '../../../../../../src/server/services';
import {
  parseWorkspaceOperations,
  WORKSPACE_LIMITS,
  type WorkspaceError,
} from '@vibeproductpal/domain';

export const runtime = 'nodejs';
/** Installing, building or testing an app is one long request. */
export const maxDuration = 300;

/** A WorkspaceTree refusal, returned with its precise code, path and message. */
const workspaceRejection = (error: WorkspaceError) => ({
  success: false as const,
  error: {
    code: 'INVALID_OPERATION',
    message: error.path === '' ? error.message : `${error.path}: ${error.message}`,
    workspaceCode: error.code,
    path: error.path,
  },
});

const taskNames = new Set([
  'typecheck',
  'lint',
  'test',
  'build',
  'requirements',
  'lock_dependencies',
  'install_dependencies',
  'verify_checksums',
]);

const prototypeSessionId = (body: Readonly<Record<string, unknown>>): string =>
  requiredString(body, 'sessionId') ?? 'web-prototype-session';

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
    sessionId: prototypeSessionId(body),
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
    const prototypeApplicationService = prototypeApplicationServiceForRequest(
      request.headers.get('x-vercel-oidc-token') ?? undefined,
    );
    // Asking about or stopping a running app needs the project and a member who may change it,
    // nothing else: not the active step, and not the current revision.
    if (action === 'preview' && body.previewAction === 'stop')
      return mutationResponse(await prototypeApplicationService.stopRunningApps(projectId));
    if (action === 'preview' && body.previewAction === 'status')
      return mutationResponse(
        await prototypeApplicationService.runningApp(projectId, prototypeSessionId(body)),
      );
    // The picture that goes with a message about the running app. It takes no steps.
    if (action === 'observe')
      return mutationResponse(
        await prototypeApplicationService.observeRunningApp({
          projectId,
          sessionId: prototypeSessionId(body),
        }),
      );
    // Filling in the current revision here would let a page that is behind overwrite newer work.
    if (
      (action === 'save' || action === 'promote') &&
      requiredNumber(body, 'expectedWorkingRevision') === null
    )
      return badRequest('Saving requires the expectedWorkingRevision it was made from.');
    const record = await openWebProject(projectId);
    const currentRevision = record.project.arenas.Product.workingRevision;
    const expectedWorkingRevision =
      requiredNumber(body, 'expectedWorkingRevision') ?? currentRevision;
    const command = prototypeContextFor(body, projectId, expectedWorkingRevision);
    if (action === 'regenerate')
      return mutationResponse(
        await semanticApplicationService.regenerateProduct({ ...command, arena: 'Product' }),
      );
    if (action === 'prepare-computer') {
      const prepared = await prototypeApplicationService.prepareExecution();
      return Response.json(prepared, { status: prepared.success ? 200 : 422 });
    }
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
      if ((body.files === undefined) === (body.operations === undefined))
        return badRequest('Prototype edits take exactly one of files or operations.');
      if (body.operations !== undefined) {
        const parsed = parseWorkspaceOperations(body.operations);
        if (!parsed.ok) return mutationResponse(workspaceRejection(parsed.error));
        return mutationResponse(
          action === 'save'
            ? await prototypeApplicationService.savePrototypeSource({
                ...command,
                operations: parsed.value,
              })
            : await prototypeApplicationService.patchPrototypeWorkingTree({
                ...command,
                operations: parsed.value,
              }),
        );
      }
      if (
        !Array.isArray(body.files) ||
        body.files.length === 0 ||
        body.files.length > WORKSPACE_LIMITS.maxOperations
      )
        return badRequest(
          `Prototype patches must contain one to ${WORKSPACE_LIMITS.maxOperations} files.`,
        );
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
      if (previewAction !== 'start' && previewAction !== 'restart')
        return badRequest('Prototype preview requires start, restart, stop, or status.');
      return mutationResponse(
        await prototypeApplicationService.previewPrototype({ ...command, action: previewAction }),
      );
    }
    if (action === 'promote' && isRecord(body.promotion)) {
      if (body.operations !== undefined) {
        const parsed = parseWorkspaceOperations(body.operations);
        if (!parsed.ok) return mutationResponse(workspaceRejection(parsed.error));
        return mutationResponse(
          await prototypeApplicationService.approvePrototypeDiff({
            ...command,
            promotion: body.promotion as never,
            operations: parsed.value,
          }),
        );
      }
      return mutationResponse(
        await prototypeApplicationService.approvePrototypeDiff({
          ...command,
          promotion: body.promotion as never,
        }),
      );
    }
    return badRequest('The Prototype command action is not supported.');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Prototype command failed.';
    return serviceFailure(message, /REPOSITORY|STORAGE|DATABASE/iu.test(message) ? 503 : 500);
  }
}
