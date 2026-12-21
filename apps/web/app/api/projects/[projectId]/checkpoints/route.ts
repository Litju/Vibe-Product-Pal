import { type NextRequest, NextResponse } from 'next/server';
import { reopenArena, successorArena } from '@vibeproductpal/domain';
import {
  badRequest,
  invalidExpectedWorkingRevision,
  isArena,
  jsonBody,
  requireProjectId,
  requiredNumber,
  requiredString,
  serviceFailure,
} from '../../../../../src/server/api-helpers';
import { isAuthorizedResponse, requireProjectMutationAccess } from '../../../../../src/server/auth';
import { openWebProject, projectFingerprintFor } from '../../../../../src/server/services';
import { checkpointArena, commitArenaProject } from '../../../../../src/server/arena-transitions';

export const runtime = 'nodejs';

const canonicalFailureStatus = (code: string): number =>
  code === 'REPOSITORY_FAILURE' ? 503 : 409;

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
  if (body === null) return badRequest('A save request is required.');
  const invalidRevision = invalidExpectedWorkingRevision(body);
  if (invalidRevision !== null) return invalidRevision;
  const arena = requiredString(body, 'arena');
  if (arena === null || !isArena(arena)) return badRequest('Choose a valid step.');
  const action = requiredString(body, 'action') ?? 'accept';
  const advance = body.advance === true;
  try {
    const record = await openWebProject(projectId);
    const expected =
      requiredNumber(body, 'expectedWorkingRevision') ??
      record.project.arenas[arena].workingRevision;
    if (record.project.arenas[arena].workingRevision !== expected)
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'STALE_WORKING_REVISION',
            message: 'This step changed. Reload it and try again.',
          },
        },
        { status: 409 },
      );
    if (action === 'reopen') {
      const target = requiredString(body, 'targetArena');
      if (target === null || !isArena(target)) return badRequest('Choose a valid step to reopen.');
      const reopened = reopenArena(
        record.project,
        projectId,
        arena,
        target,
        new Date().toISOString(),
      );
      if (!reopened.ok)
        return NextResponse.json({ success: false, error: reopened.error }, { status: 409 });
      const committed = await commitArenaProject(record, reopened.value.project, [
        ...record.history,
        { type: 'arena-reopened', from: arena, to: target, at: new Date().toISOString() },
      ]);
      if (!committed.ok)
        return NextResponse.json(
          { success: false, error: committed.error },
          { status: canonicalFailureStatus(committed.error.code) },
        );
      return NextResponse.json({
        success: true,
        project: committed.value.record.project,
        canonicalRevision: committed.value.canonicalRevision,
      });
    }
    if (action !== 'accept') return badRequest('That save action is not available.');
    const saved = await checkpointArena(
      record,
      arena,
      expected,
      advance ? successorArena(arena) : null,
    );
    if (!saved.ok)
      return NextResponse.json(
        { success: false, error: saved.error },
        { status: canonicalFailureStatus(saved.error.code) },
      );
    const final = saved.value.record;
    return NextResponse.json({
      success: true,
      project: final.project,
      canonicalRevision: saved.value.canonicalRevision,
      workspaceFingerprint: projectFingerprintFor(final),
      activeArena: final.project.activeArena,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The save could not be completed.';
    return serviceFailure(message, /REPOSITORY|STORAGE|DATABASE/iu.test(message) ? 503 : 500);
  }
}
