import { timingSafeEqual } from 'node:crypto';
import { eveChannel } from 'eve/channels/eve';
import { extractBearerToken, localDev, withAuthChallenges, type AuthFn } from 'eve/channels/auth';
import { getAuthenticatedPrincipal } from '@vibeproductpal/auth';
import {
  eveSessionIdFromRequest,
  hasDurableSessionBindingAuthority,
  isEveSessionOwnedBy,
} from '../lib/eve-session-authority.js';

export const betterAuthSession: AuthFn<Request> = async (request) => {
  try {
    const principal = await getAuthenticatedPrincipal(request.headers);
    if (principal === null) return null;
    const sessionId = eveSessionIdFromRequest(request);
    if (sessionId !== null && !(await isEveSessionOwnedBy(sessionId, principal.subject)))
      return null;
    return {
      attributes: {},
      authenticator: 'better-auth',
      principalId: principal.subject,
      principalType: 'user',
      subject: principal.subject,
    };
  } catch {
    return null;
  }
};

/**
 * The desktop host's local owner.
 *
 * A desktop window proves itself to its own application server with the launch
 * token Electron minted for that run, and that server proxies Product Pal's
 * runtime connection through unchanged. Accepting the same token here is what
 * makes the desktop runtime answer to the one canonical desktop principal
 * instead of a second identity of its own.
 */
export const desktopHostToken: AuthFn<Request> = async (request) => {
  const expected = process.env.VPP_DESKTOP_HOST_TOKEN;
  const presented = request.headers.get('x-vpp-desktop-host-token');
  if (expected === undefined || expected.trim() === '' || presented === null) return null;
  const expectedBytes = Buffer.from(expected.trim());
  const presentedBytes = Buffer.from(presented.trim());
  if (
    expectedBytes.length !== presentedBytes.length ||
    !timingSafeEqual(expectedBytes, presentedBytes)
  )
    return null;
  const subject = 'vpp-desktop-local-owner';
  const sessionId = eveSessionIdFromRequest(request);
  // Where a binding table exists, it decides. Where none does -- the packaged
  // desktop host, which has exactly one owner and no account database -- the
  // launch token is the proof, because it is minted per run by the process
  // that owns the window. Asking a table that cannot exist would refuse every
  // session-scoped request, which is what it used to do.
  if (
    sessionId !== null &&
    hasDurableSessionBindingAuthority() &&
    !(await isEveSessionOwnedBy(sessionId, subject))
  )
    return null;
  return {
    attributes: {},
    authenticator: 'vpp-desktop-host-token',
    principalId: subject,
    principalType: 'user',
    subject,
  };
};

const desktopBearer: AuthFn<Request> = async (request) => {
  const expected = process.env.VPP_EVE_API_KEY;
  const actual = extractBearerToken(request.headers.get('authorization'));
  if (expected === undefined || expected === '' || actual === null) return null;
  const expectedBytes = Buffer.from(expected);
  const actualBytes = Buffer.from(actual);
  if (expectedBytes.length !== actualBytes.length || !timingSafeEqual(expectedBytes, actualBytes))
    return null;
  return {
    attributes: {},
    authenticator: 'vpp-desktop-bearer',
    principalId: 'vibeproductpal-desktop',
    principalType: 'runtime',
  };
};

export default eveChannel({
  auth: [
    betterAuthSession,
    desktopHostToken,
    withAuthChallenges(desktopBearer, [{ scheme: 'Bearer' }]),
    localDev(),
  ],
});
