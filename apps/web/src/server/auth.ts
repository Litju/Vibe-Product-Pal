import { NextResponse, type NextRequest } from 'next/server';
import type { AuthenticatedPrincipal } from '@vibeproductpal/auth';
import { DEVELOPMENT_IDENTITY_HEADER, DEVELOPMENT_IDENTITY_VALUE } from './development-repository';
import { serverPlatform } from './platform';
import { openWebProject, projectAuthorityService } from './services';

export interface AuthorizedWebRequest {
  readonly principal: AuthenticatedPrincipal;
  readonly role: 'owner' | 'editor' | 'viewer';
}

export type RequiredProjectRole = 'viewer' | 'editor' | 'owner';

const projectRoleRank: Record<RequiredProjectRole, number> = {
  viewer: 1,
  editor: 2,
  owner: 3,
};

export const hasRequiredProjectRole = (
  actual: AuthorizedWebRequest['role'],
  required: RequiredProjectRole,
): boolean => projectRoleRank[actual] >= projectRoleRank[required];

const developmentMode = (): boolean =>
  process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';

const authResponse = (code: string, message: string, status: number): NextResponse =>
  NextResponse.json({ success: false, error: { code, message } }, { status });

const developmentPrincipal: AuthenticatedPrincipal = {
  subject: DEVELOPMENT_IDENTITY_VALUE,
  email: 'gate3-local@example.invalid',
  name: 'Gate 3 local identity',
};

/**
 * One server-side authentication seam for every protected web operation.
 * The development identity is retained only for the existing deterministic
 * local/test harness and is unreachable when NODE_ENV is production.
 */
export const requireAuthenticatedUser = async (
  request: NextRequest,
): Promise<AuthorizedWebRequest | NextResponse> => {
  const platform = serverPlatform();
  if (platform.id === 'web' && developmentMode()) {
    return request.headers.get(DEVELOPMENT_IDENTITY_HEADER) === DEVELOPMENT_IDENTITY_VALUE
      ? { principal: developmentPrincipal, role: 'owner' }
      : authResponse(
          'UNAUTHENTICATED',
          'A Better Auth session or trusted development identity is required.',
          401,
        );
  }

  try {
    // Each host proves identity its own way -- Better Auth in the browser, the
    // Electron launch token on the desktop -- behind one contract.
    const principal = await platform.authenticate(request.headers);
    return principal === null
      ? authResponse('UNAUTHENTICATED', 'A valid authenticated session is required.', 401)
      : { principal, role: platform.id === 'desktop' ? 'owner' : 'viewer' };
  } catch {
    return authResponse(
      'AUTHORITY_UNAVAILABLE',
      'The authentication authority is not available.',
      503,
    );
  }
};

/**
 * Authenticates first, then checks the durable project membership authority.
 * A session without membership receives 403; production never falls back to
 * the local project map.
 */
export const requireProjectAccess = async (
  request: NextRequest,
  projectId: string,
  requiredRole: RequiredProjectRole = 'viewer',
): Promise<AuthorizedWebRequest | NextResponse> => {
  const authenticated = await requireAuthenticatedUser(request);
  if (authenticated instanceof NextResponse) return authenticated;
  // A host that owns its own storage opens the project rather than consulting a
  // hosted membership authority; the authenticated principal is already its owner.
  if (serverPlatform().opensProjectsOnDemand) {
    try {
      await openWebProject(projectId);
      return authenticated;
    } catch {
      return authResponse('AUTHORITY_UNAVAILABLE', 'Your workspace is unavailable.', 503);
    }
  }

  try {
    const role = await projectAuthorityService.roleFor(projectId, authenticated.principal);
    return role === null
      ? authResponse('PROJECT_FORBIDDEN', 'You do not have access to this project.', 403)
      : !hasRequiredProjectRole(role, requiredRole)
        ? authResponse(
            'PROJECT_WRITE_FORBIDDEN',
            'An editor or owner role is required for this mutation.',
            403,
          )
        : { ...authenticated, role };
  } catch {
    return authResponse('AUTHORITY_UNAVAILABLE', 'Your workspace is unavailable.', 503);
  }
};

export const requireProjectMutationAccess = async (
  request: NextRequest,
  projectId: string,
): Promise<AuthorizedWebRequest | NextResponse> =>
  requireProjectAccess(request, projectId, 'editor');

export const isAuthorizedResponse = (
  value: AuthorizedWebRequest | NextResponse,
): value is NextResponse => value instanceof NextResponse;
