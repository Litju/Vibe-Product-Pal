import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  authenticatedPrincipalFromSession,
  emailAndPasswordOptions,
  createBetterAuth,
  closeAuthDatabase,
  isPrivateAlphaEmailAllowed,
  productionAuthConfiguration,
  socialAccountLinkingOptions,
  type BetterAuthSessionLike,
} from '../src';

const originalEnvironment = { ...process.env };

afterEach(() => {
  process.env = { ...originalEnvironment };
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('private-alpha admission', () => {
  it('PRIVATE_ALPHA_POLICY_REGRESSION fails closed in production when no allowlist is configured', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.VPP_ALLOWED_EMAILS;

    expect(isPrivateAlphaEmailAllowed('founder@example.com')).toBe(false);
  });

  it('matches configured email addresses case-insensitively and trims entries', () => {
    process.env.NODE_ENV = 'production';
    process.env.VPP_ALLOWED_EMAILS = ' Founder@Example.com, second@example.com ';

    expect(isPrivateAlphaEmailAllowed('founder@example.com')).toBe(true);
    expect(isPrivateAlphaEmailAllowed('SECOND@EXAMPLE.COM')).toBe(true);
    expect(isPrivateAlphaEmailAllowed('other@example.com')).toBe(false);
  });

  it('public registration requires an explicit true opt-in', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.VPP_ALLOWED_EMAILS;
    process.env.VPP_PUBLIC_REGISTRATION = 'false';
    expect(isPrivateAlphaEmailAllowed('new@example.com')).toBe(false);
    process.env.VPP_PUBLIC_REGISTRATION = 'true';
    expect(isPrivateAlphaEmailAllowed('new@example.com')).toBe(true);
  });
});

describe('social account boundary', () => {
  it('ACCOUNT_LINKING_BOUNDARY trusts only configured providers and keeps email matching mandatory', () => {
    expect(socialAccountLinkingOptions).toMatchObject({
      enabled: true,
      requireLocalEmailVerified: true,
      allowDifferentEmails: false,
      disableImplicitLinking: false,
    });
  });
});

describe('auth configuration', () => {
  it('reports missing production authority without exposing values', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.DATABASE_URL;
    delete process.env.BETTER_AUTH_SECRET;
    delete process.env.BETTER_AUTH_URL;

    expect(productionAuthConfiguration()).toEqual({
      configured: false,
      missing: ['DATABASE_URL', 'BETTER_AUTH_SECRET', 'BETTER_AUTH_URL'],
    });
  });

  it('allows only verified legacy password sign-in and disables signup and recovery routes', async () => {
    expect(emailAndPasswordOptions).toMatchObject({
      enabled: true,
      disableSignUp: true,
      requireEmailVerification: true,
    });
    const origin = 'https://example.test';
    vi.stubEnv('DATABASE_URL', 'postgresql://test:test@localhost/test');
    vi.stubEnv('BETTER_AUTH_URL', origin);
    vi.stubEnv('BETTER_AUTH_SECRET', 'fake-secret-for-testing-only-with-sufficient-length');
    const auth = createBetterAuth();
    try {
      for (const [method, path] of [
        ['POST', '/sign-up/email'],
        ['POST', '/request-password-reset'],
        ['POST', '/reset-password'],
        ['POST', '/send-verification-email'],
        ['POST', '/change-email'],
        ['GET', '/verify-email'],
      ]) {
        const response = await auth.handler(
          new Request(origin + '/api/auth' + path, { method, headers: { origin } }),
        );
        expect(response.status, path).toBe(404);
      }
    } finally {
      await closeAuthDatabase();
    }
  });
});

describe('opaque authenticated principal', () => {
  it('maps only stable Better Auth user identity into the VPP subject', () => {
    const session: BetterAuthSessionLike = {
      user: {
        id: 'ba-user-123',
        email: 'founder@example.com',
        name: 'Founder',
      },
    };

    expect(authenticatedPrincipalFromSession(session)).toEqual({
      subject: 'ba-user-123',
      email: 'founder@example.com',
      name: 'Founder',
    });
  });

  it('rejects malformed or empty Better Auth identities', () => {
    expect(authenticatedPrincipalFromSession({ user: { id: '', email: 'a@b.test' } })).toBeNull();
    expect(authenticatedPrincipalFromSession({ user: { id: 'x', email: '' } })).toBeNull();
    expect(authenticatedPrincipalFromSession(null)).toBeNull();
  });
});
