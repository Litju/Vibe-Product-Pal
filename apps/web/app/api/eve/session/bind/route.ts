import { NextResponse, type NextRequest } from 'next/server';
import {
  badRequest,
  invalidExpectedWorkingRevision,
  isArena,
  jsonBody,
  requireProjectId,
  requiredNumber,
  requiredString,
} from '../../../../../src/server/api-helpers';
import { isAuthorizedResponse, requireProjectAccess } from '../../../../../src/server/auth';
import { bindEveSession, openWebProject } from '../../../../../src/server/services';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  const body = await jsonBody(request);
  if (body === null) return badRequest('A connection request is required.');
  const invalidRevision = invalidExpectedWorkingRevision(body);
  if (invalidRevision !== null) return invalidRevision;
  const sessionId = requiredString(body, 'eveSessionId');
  const projectId = requiredString(body, 'projectId');
  const arena = requiredString(body, 'arena');
  const messageId = requiredString(body, 'messageId');
  const expectedWorkingRevision = requiredNumber(body, 'expectedWorkingRevision');
  if (
    sessionId === null ||
    projectId === null ||
    arena === null ||
    messageId === null ||
    expectedWorkingRevision === null ||
    !isArena(arena)
  )
    return badRequest('The connection request is incomplete.');
  const invalid = requireProjectId(projectId);
  if (invalid !== null) return invalid;
  const access = await requireProjectAccess(request, projectId);
  if (isAuthorizedResponse(access)) return access;
  try {
    const record = await openWebProject(projectId);
    if (record.project.arenas[arena].workingRevision !== expectedWorkingRevision)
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
    await bindEveSession(sessionId, {
      projectId,
      principalSubject: access.principal.subject,
      arena,
      expectedWorkingRevision,
      messageId,
      boundAt: new Date().toISOString(),
    });
    return NextResponse.json({ success: true, sessionId, projectId, arena });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The assistant could not connect.';
    const status = /STORAGE|REPOSITORY/iu.test(message) ? 503 : 409;
    return NextResponse.json(
      {
        success: false,
        error: {
          code: 'SESSION_BIND_FAILED',
          message,
        },
      },
      { status },
    );
  }
}
