import { NextResponse, type NextRequest } from 'next/server';
import { productPalArenaFor, type Arena } from '@vibeproductpal/domain';
import {
  badRequest,
  isArena,
  jsonBody,
  requireProjectId,
  requiredString,
} from '../../../../../../src/server/api-helpers';
import {
  isAuthorizedResponse,
  requireProjectAccess,
  requireProjectMutationAccess,
} from '../../../../../../src/server/auth';
import {
  canonicalProjectService,
  activeProductPalTurnForProject,
  finishProductPalTurn,
  openWebProject,
  productPalMemory,
} from '../../../../../../src/server/services';

export const runtime = 'nodejs';

const MAX_PRODUCT_PAL_MESSAGE_LENGTH = 32_000;

const statusForPersistenceCode = (code: string): number =>
  code === 'REPOSITORY_FAILURE' ? 503 : code.includes('STALE') ? 409 : 422;

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await context.params;
  const invalid = requireProjectId(projectId);
  if (invalid !== null) return invalid;
  const access = await requireProjectMutationAccess(request, projectId);
  if (isAuthorizedResponse(access)) return access;
  const body = await jsonBody(request);
  if (body === null) return badRequest('A Product Pal turn is required.');
  const turnId = requiredString(body, 'turnId');
  const arena = requiredString(body, 'arena');
  const actor = requiredString(body, 'actor');
  const content = typeof body.content === 'string' ? body.content : null;
  const status = requiredString(body, 'status');
  if (actor === 'user' && content !== null && content.length > MAX_PRODUCT_PAL_MESSAGE_LENGTH)
    return NextResponse.json(
      {
        success: false,
        error: {
          code: 'MESSAGE_TOO_LARGE',
          message: 'Messages must be 32,000 characters or fewer.',
        },
      },
      { status: 413 },
    );
  const memoryArena = arena !== null && isArena(arena) ? productPalArenaFor(arena as Arena) : null;
  if (
    turnId === null ||
    arena === null ||
    actor === null ||
    content === null ||
    status === null ||
    memoryArena === null ||
    (actor !== 'user' && actor !== 'product-pal') ||
    (status !== 'completed' &&
      status !== 'failed' &&
      status !== 'cancelled' &&
      status !== 'interrupted')
  )
    return badRequest('The Product Pal turn is malformed.');
  try {
    let replayed = false;
    const persisted = await canonicalProjectService.updateProductPal(projectId, (current) => {
      const appended = productPalMemory.appendTurn(current, {
        turnId,
        projectId,
        arena: memoryArena,
        actor,
        content,
        status,
        ...(typeof body.replyToTurnId === 'string' ? { replyToTurnId: body.replyToTurnId } : {}),
      });
      replayed ||= appended.replayed;
      return appended.persistence;
    });
    if (!persisted.ok)
      return NextResponse.json(
        { success: false, error: { code: persisted.error.code, message: persisted.error.message } },
        { status: statusForPersistenceCode(persisted.error.code) },
      );
    if (actor === 'product-pal' && typeof body.replyToTurnId === 'string') {
      const finished = await finishProductPalTurn(
        projectId,
        body.replyToTurnId,
        status === 'interrupted' ? 'failed' : status,
      );
      if (finished === undefined) {
        // No lease matched this turn id. If some other turn is still active the
        // conversation is about to deadlock, so finish it rather than reporting
        // success and leaving the project unable to take another turn.
        const active = await activeProductPalTurnForProject(projectId);
        if (active !== undefined && active.turnId !== body.replyToTurnId)
          await finishProductPalTurn(
            projectId,
            active.turnId,
            status === 'interrupted' ? 'failed' : status,
          ).catch(() => undefined);
        if (active?.turnId === body.replyToTurnId)
          return NextResponse.json(
            {
              success: false,
              error: {
                code: 'PRODUCT_PAL_TURN_FINISH_FAILED',
                message: 'The Product Pal turn was recorded but could not be finalized safely.',
              },
            },
            { status: 503 },
          );
      }
    }
    return NextResponse.json({ success: true, recorded: true, replayed });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'The Product Pal turn could not be persisted.';
    return NextResponse.json(
      {
        success: false,
        error: {
          code: 'PRODUCT_PAL_PERSISTENCE_FAILED',
          message,
        },
      },
      {
        status: /PRODUCT_PAL_TURN_CONFLICT/iu.test(message)
          ? 409
          : /REPOSITORY|STORAGE|FINISH_FAILED/iu.test(message)
            ? 503
            : 400,
      },
    );
  }
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await context.params;
  const invalid = requireProjectId(projectId);
  if (invalid !== null) return invalid;
  const access = await requireProjectAccess(request, projectId);
  if (isAuthorizedResponse(access)) return access;
  try {
    const record = await openWebProject(projectId);
    return NextResponse.json({
      success: true,
      project: record.project,
      canonicalRevision: record.project.revision,
      conversation: record.productPal?.conversation ?? [],
      activeTurn: (await activeProductPalTurnForProject(projectId)) ?? null,
    });
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: 'PRODUCT_PAL_READ_FAILED',
          message: error instanceof Error ? error.message : 'Product Pal memory could not be read.',
        },
      },
      { status: 503 },
    );
  }
}
