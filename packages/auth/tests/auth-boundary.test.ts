import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  authenticatedPrincipalFromSession,
  emailAndPasswordOptions,
  emailVerificationOptions,
  isPrivateAlphaEmailAllowed,
  productionAuthConfiguration,
  socialAccountLinkingOptions,
  type BetterAuthSessionLike,
} from '../src';

const originalEnvironment = { ...process.env };

afterEach(() => {
  process.env = { ...originalEnvironment };
  vi.unstubAllGlobals();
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
      trustedProviders: ['google', 'github'],
      requireLocalEmailVerified: false,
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

  it('EMAIL_VERIFICATION_REQUIRED prevents password sessions before confirmation', () => {
    expect(emailAndPasswordOptions).toMatchObject({
      enabled: true,
      autoSignIn: false,
      requireEmailVerification: true,
    });
    expect(emailVerificationOptions).toMatchObject({
      sendOnSignUp: true,
      autoSignInAfterVerification: false,
      expiresIn: 3600,
    });
    expect(emailVerificationOptions.sendVerificationEmail).toBeTypeOf('function');
  });

  it('PASSWORD_RESET_SENDS_WITH_RESEND_AND_REVOKES_SESSIONS', async () => {
    expect(emailAndPasswordOptions).toMatchObject({
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 3600,
    });
    process.env.NODE_ENV = 'production';
    process.env.BETTER_AUTH_URL = 'https://preview.example.com';
    process.env.RESEND_API_KEY = 'test-api-key';
    process.env.AUTH_EMAIL_FROM = 'VibeProductPal <accounts@example.com>';
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await emailAndPasswordOptions.sendResetPassword({
      user: { email: 'founder@example.com' },
      url: 'https://preview.example.com/api/auth/reset-password/opaque-token',
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    await expect(
      emailAndPasswordOptions.sendResetPassword({
        user: { email: 'founder@example.com' },
        url: 'https://attacker.example/api/auth/reset-password/opaque-token',
      }),
    ).rejects.toThrow('AUTH_EMAIL_INVALID_PASSWORD_RESET_URL');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('VERIFICATION_EMAIL_DELIVERY sends only same-origin HTTPS confirmation links', async () => {
    process.env.NODE_ENV = 'production';
    process.env.BETTER_AUTH_URL = 'https://preview.example.com';
    process.env.RESEND_API_KEY = 'test-api-key';
    process.env.AUTH_EMAIL_FROM = 'VibeProductPal <accounts@example.com>';
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);

    await emailVerificationOptions.sendVerificationEmail({
      user: { email: 'founder@example.com' },
      url: 'https://preview.example.com/api/auth/verify-email?token=opaque-token',
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.resend.com/emails');
    await expect(
      emailVerificationOptions.sendVerificationEmail({
        user: { email: 'founder@example.com' },
        url: 'https://attacker.example/api/auth/verify-email?token=opaque-token',
      }),
    ).rejects.toThrow('AUTH_EMAIL_INVALID_VERIFICATION_URL');
    expect(fetchMock).toHaveBeenCalledOnce();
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
