import { NextResponse, type NextRequest } from 'next/server';
import { serviceFailure } from '../../../../src/server/api-helpers';
import { isAuthorizedResponse, requireAuthenticatedUser } from '../../../../src/server/auth';
import { serverPlatform } from '../../../../src/server/platform';

export const runtime = 'nodejs';

/**
 * Asked by the desktop program just before it ends: stops every app and sandbox this server
 * started on the computer. On any other host there is no such program, and no such route.
 */
export async function POST(request: NextRequest) {
  const platform = serverPlatform();
  if (platform.id !== 'desktop') return new NextResponse(null, { status: 404 });
  const access = await requireAuthenticatedUser(request);
  if (isAuthorizedResponse(access)) return access;
  try {
    await platform.executionSandbox?.().close?.();
    return NextResponse.json({ success: true });
  } catch (error) {
    return serviceFailure(error instanceof Error ? error.message : 'An app did not stop.', 503);
  }
}
