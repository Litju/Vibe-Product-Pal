import { neonConfig, Pool } from '@neondatabase/serverless';
import { passkey } from '@better-auth/passkey';
import { APIError, betterAuth } from 'better-auth';
import WebSocket from 'ws';

/**
 * The only identity shape that crosses the auth boundary into VPP.
 * Better Auth types intentionally do not leave this package.
 */
export interface AuthenticatedPrincipal {
  readonly subject: string;
  readonly email?: string;
  readonly name?: string;
}

export interface BetterAuthSessionUserLike {
  readonly id?: unknown;
  readonly email?: unknown;
  readonly name?: unknown;
}

export interface BetterAuthSessionLike {
  readonly user?: BetterAuthSessionUserLike | null;
}

export interface ProductionAuthConfiguration {
  readonly configured: boolean;
  readonly missing: readonly string[];
}

// Implicit linking requires a verified email on both accounts.
export const socialAccountLinkingOptions = {
  enabled: true,
  requireLocalEmailVerified: true,
  allowDifferentEmails: false,
  disableImplicitLinking: false,
};

const requiredProductionEnvironment = [
  'DATABASE_URL',
  'BETTER_AUTH_SECRET',
  'BETTER_AUTH_URL',
] as const;

const nonEmptyEnvironmentValue = (name: string): string | null => {
  const value = process.env[name]?.trim();
  return value === undefined || value.length === 0 ? null : value;
};

const isProduction = (): boolean => process.env.NODE_ENV === 'production';

const normalizedEmail = (email: string): string => email.trim().toLowerCase();

const allowedEmails = (): readonly string[] =>
  (process.env.VPP_ALLOWED_EMAILS ?? '')
    .split(',')
    .map((value) => normalizedEmail(value))
    .filter((value) => value.length > 0);

export const isPublicRegistrationEnabled = (): boolean =>
  process.env.VPP_PUBLIC_REGISTRATION?.trim().toLowerCase() === 'true';

/** Admission is evaluated on the server for every authenticated request. */
export const isPrivateAlphaEmailAllowed = (email: string): boolean => {
  const candidate = normalizedEmail(email);
  if (candidate.length === 0) return false;
  if (isPublicRegistrationEnabled()) return true;
  const configured = allowedEmails();
  if (isProduction() && configured.length === 0) return false;
  if (configured.length === 0) return !isProduction();
  return configured.includes(candidate);
};

export const productionAuthConfiguration = (): ProductionAuthConfiguration => {
  const missing = requiredProductionEnvironment.filter(
    (name) => nonEmptyEnvironmentValue(name) === null,
  );
  return { configured: missing.length === 0, missing };
};

const authEnvironment = (): {
  readonly databaseUrl: string;
  readonly secret: string;
  readonly baseUrl: string;
  readonly origin: string;
  readonly rpID: string;
} => {
  const missing = productionAuthConfiguration().missing;
  if (missing.length > 0) throw new Error(`AUTH_NOT_CONFIGURED: missing ${missing.join(', ')}`);
  const baseUrl = nonEmptyEnvironmentValue('BETTER_AUTH_URL') as string;
  const origin = normalizedOrigin(baseUrl);
  if (origin === null) throw new Error('AUTH_NOT_CONFIGURED: BETTER_AUTH_URL must be a valid URL');
  return {
    databaseUrl: nonEmptyEnvironmentValue('DATABASE_URL') as string,
    secret: nonEmptyEnvironmentValue('BETTER_AUTH_SECRET') as string,
    baseUrl,
    origin,
    rpID: nonEmptyEnvironmentValue('BETTER_AUTH_RP_ID') ?? new URL(origin).hostname,
  };
};

export const authenticatedPrincipalFromSession = (
  session: BetterAuthSessionLike | null | undefined,
): AuthenticatedPrincipal | null => {
  const user = session?.user;
  if (user === null || user === undefined) return null;
  const subject = typeof user.id === 'string' ? user.id.trim() : '';
  const email = typeof user.email === 'string' ? user.email.trim() : '';
  const name = typeof user.name === 'string' ? user.name.trim() : '';
  if (subject.length === 0 || email.length === 0) return null;
  return {
    subject,
    email,
    ...(name.length > 0 ? { name } : {}),
  };
};

const rejectDisallowedEmail = (email: string): void => {
  if (!isPrivateAlphaEmailAllowed(email))
    throw new APIError('FORBIDDEN', {
      message: 'This account is not allowed in the private alpha.',
    });
};

let authInstance: ReturnType<typeof createBetterAuth> | undefined;
let databasePool: Pool | undefined;

const configureNeonWebSocket = (): void => {
  if (neonConfig.webSocketConstructor === undefined) neonConfig.webSocketConstructor = WebSocket;
};

const normalizedOrigin = (value: string | undefined): string | null => {
  if (value === undefined || value.trim().length === 0) return null;
  try {
    return new URL(value.includes('://') ? value : `https://${value}`).origin;
  } catch {
    return null;
  }
};

const vercelOrigin = (variable: string): string | null => {
  if (process.env.VERCEL !== '1') return null;
  const host = nonEmptyEnvironmentValue(variable);
  if (host === null || host.includes('/') || host.includes('@') || host.includes(':')) return null;
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.vercel\.app$/i.test(host)) return null;
  return `https://${host.toLowerCase()}`;
};

const exactVercelOrigin = (): string | null => vercelOrigin('VERCEL_URL');

const allowedAuthOrigins = (canonicalOrigin: string): readonly string[] => [
  ...new Set(
    [
      canonicalOrigin,
      exactVercelOrigin(),
      exactVercelOrigin() === null ? null : vercelOrigin('VPP_STAGED_AUTH_HOST'),
    ].filter((value): value is string => value !== null),
  ),
];

export const emailAndPasswordOptions = {
  enabled: true,
  disableSignUp: true,
  requireEmailVerification: true,
  minPasswordLength: 8,
  maxPasswordLength: 128,
} as const;

type SocialProvider = 'google' | 'github';

const socialProviderEnvironment = (provider: SocialProvider) => {
  const prefix = provider.toUpperCase();
  const clientId = nonEmptyEnvironmentValue(`${prefix}_CLIENT_ID`);
  const clientSecret = nonEmptyEnvironmentValue(`${prefix}_CLIENT_SECRET`);
  const redirectURI = nonEmptyEnvironmentValue(`${prefix}_REDIRECT_URI`);
  const configured = [clientId, clientSecret, redirectURI].filter(
    (value): value is string => value !== null,
  );
  if (configured.length === 0) return null;
  if (configured.length !== 3)
    throw new Error(`AUTH_NOT_CONFIGURED: incomplete ${provider} social provider environment`);
  try {
    const callbackURL = new URL(redirectURI as string);
    if (
      !['http:', 'https:'].includes(callbackURL.protocol) ||
      callbackURL.pathname !== `/api/auth/callback/${provider}`
    )
      throw new Error('invalid callback path');
  } catch {
    throw new Error(`AUTH_NOT_CONFIGURED: invalid ${provider} social provider callback URL`);
  }
  return {
    clientId: clientId as string,
    clientSecret: clientSecret as string,
    // Keep Google's callback on the allowlisted origin that initiated the exchange.
    ...(provider === 'google' && exactVercelOrigin() !== null
      ? {}
      : { redirectURI: redirectURI as string }),
  };
};

const configuredSocialProviders = () => {
  const google = socialProviderEnvironment('google');
  const github = socialProviderEnvironment('github');
  return {
    ...(google === null
      ? {}
      : {
          google: {
            ...google,
            scope: ['openid', 'profile', 'email'],
          },
        }),
    ...(github === null
      ? {}
      : {
          github: {
            ...github,
            scope: ['read:user', 'user:email'],
          },
        }),
  };
};

/** Creates the Better Auth instance without performing schema mutation. */
export const createBetterAuth = () => {
  const environment = authEnvironment();
  configureNeonWebSocket();
  databasePool = new Pool({ connectionString: environment.databaseUrl });
  const trustedOrigins = [
    ...allowedAuthOrigins(environment.origin),
    process.env.VERCEL_URL,
    process.env.VERCEL_BRANCH_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL,
  ]
    .map(normalizedOrigin)
    .filter((origin): origin is string => origin !== null);

  return betterAuth({
    database: databasePool,
    baseURL:
      exactVercelOrigin() === null
        ? environment.baseUrl
        : {
            allowedHosts: allowedAuthOrigins(environment.origin).map(
              (origin) => new URL(origin).host,
            ),
            fallback: environment.origin,
            protocol: 'https',
          },
    secret: environment.secret,
    trustedOrigins: [...new Set(trustedOrigins)],
    socialProviders: configuredSocialProviders(),
    account: {
      accountLinking: socialAccountLinkingOptions,
    },
    disabledPaths: [
      '/sign-up/email',
      '/request-password-reset',
      '/reset-password',
      '/send-verification-email',
      '/verify-email',
      '/change-email',
      '/set-password',
    ],
    emailAndPassword: emailAndPasswordOptions,
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            rejectDisallowedEmail(user.email);
            if (!user.emailVerified)
              throw new APIError('FORBIDDEN', {
                message: 'A verified provider email is required.',
              });
          },
        },
      },
    },
    advanced: {
      useSecureCookies: isProduction(),
    },
    plugins: [
      passkey({
        rpID: environment.rpID,
        rpName: 'VibeProductPal',
        origin: environment.origin,
        registration: {
          requireSession: true,
        },
      }),
    ],
  });
};

/** Lazily constructs the server-only auth authority on first use. */
export const getAuth = (): ReturnType<typeof createBetterAuth> => {
  authInstance ??= createBetterAuth();
  return authInstance;
};

/** Resolves one Better Auth session from the incoming request headers. */
export const getBetterAuthSession = async (
  headers: Headers,
): Promise<BetterAuthSessionLike | null> => {
  const session = await getAuth().api.getSession({
    headers,
    query: { disableCookieCache: true },
  });
  return (session ?? null) as BetterAuthSessionLike | null;
};

/** Resolves an opaque VPP principal and rechecks private-alpha admission. */
export const getAuthenticatedPrincipal = async (
  headers: Headers,
): Promise<AuthenticatedPrincipal | null> => {
  const principal = authenticatedPrincipalFromSession(await getBetterAuthSession(headers));
  return principal !== null && isPrivateAlphaEmailAllowed(principal.email ?? '') ? principal : null;
};

/** Test/process cleanup hook; it never logs or exposes the database URL. */
export const closeAuthDatabase = async (): Promise<void> => {
  if (databasePool !== undefined) await databasePool.end();
  databasePool = undefined;
  authInstance = undefined;
};
