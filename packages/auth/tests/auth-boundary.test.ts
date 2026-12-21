import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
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

it('keeps the existing identity when verified Google emails match and isolates other sessions', async () => {
  const origin = 'https://example.test';
  const date = new Date();
  const user = [
    { id: 'legacy-id', email: 'owner@example.test', emailVerified: true },
    { id: 'unverified-id', email: 'pending@example.test', emailVerified: false },
    { id: 'other-legacy-id', email: 'verified@example.test', emailVerified: true },
  ].map((entry) => ({ ...entry, name: 'Legacy account', createdAt: date, updatedAt: date }));
  const profiles = new Map([
    ['matches', { email: 'owner@example.test', emailVerified: true }],
    ['unverified-local', { email: 'pending@example.test', emailVerified: true }],
    ['unverified-provider', { email: 'verified@example.test', emailVerified: false }],
    ['different', { email: 'different@example.test', emailVerified: true }],
  ]);
  const auth = betterAuth({
    baseURL: origin,
    secret: 'fake-secret-for-testing-only-with-sufficient-length',
    database: memoryAdapter({ user, account: [], session: [], verification: [] }),
    account: { accountLinking: socialAccountLinkingOptions },
    socialProviders: {
      google: {
        clientId: 'fixture-google-app',
        clientSecret: 'fixture-secret',
        verifyIdToken: async (token) => profiles.has(token),
        getUserInfo: async ({ idToken }) => {
          const profile = profiles.get(idToken ?? '');
          return profile
            ? { user: { ...profile, id: idToken ?? '', name: 'Google fixture' }, data: {} }
            : null;
        },
      },
    },
    logger: { disabled: true },
  });
  const signIn = (token: string) =>
    auth.handler(
      new Request(origin + '/api/auth/sign-in/social', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'google', idToken: { token } }),
      }),
    );
  const session = async (cookie: string) => {
    const response = await auth.handler(
      new Request(origin + '/api/auth/get-session', { headers: { cookie } }),
    );
    return response.json();
  };

  const owner = await signIn('matches');
  expect(owner.status).toBe(200);
  expect((await owner.json()).user.id).toBe('legacy-id');
  const ownerCookie = owner.headers.getSetCookie()[0]?.split(';')[0] ?? '';
  expect((await session(ownerCookie)).user.id).toBe('legacy-id');
  expect((await signIn('unverified-local')).status).toBe(401);
  expect((await signIn('unverified-provider')).status).toBe(401);

  const other = await signIn('different');
  expect(other.status).toBe(200);
  const otherId = (await other.json()).user.id;
  expect(otherId).not.toBe('legacy-id');
  const otherCookie = other.headers.getSetCookie()[0]?.split(';')[0] ?? '';

  const logout = await auth.handler(
    new Request(origin + '/api/auth/sign-out', {
      method: 'POST',
      headers: { origin, cookie: ownerCookie },
    }),
  );
  expect(logout.status).toBe(200);
  expect(await session(ownerCookie)).toBeNull();
  expect((await session(otherCookie)).user.id).toBe(otherId);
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

  it('uses the allowlisted request origin for Google OAuth on Vercel', async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://test:test@localhost/test');
    vi.stubEnv('BETTER_AUTH_URL', 'https://product.vercel.app');
    vi.stubEnv('BETTER_AUTH_SECRET', 'fake-secret-for-testing-only-with-sufficient-length');
    vi.stubEnv('GOOGLE_CLIENT_ID', 'google-test-client');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', 'google-test-secret');
    vi.stubEnv('GOOGLE_REDIRECT_URI', 'https://product.vercel.app/api/auth/callback/google');
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('VERCEL_URL', 'product-candidate.vercel.app');
    vi.stubEnv('VPP_STAGED_AUTH_HOST', 'product-preview.vercel.app');
    const auth = createBetterAuth();
    try {
      expect(auth.options.baseURL).toMatchObject({
        allowedHosts: [
          'product.vercel.app',
          'product-candidate.vercel.app',
          'product-preview.vercel.app',
        ],
      });
      expect(auth.options.trustedOrigins).toContain('https://product-preview.vercel.app');
      expect(auth.options.socialProviders.google).not.toHaveProperty('redirectURI');
    } finally {
      await closeAuthDatabase();
    }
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
      ] as const) {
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
