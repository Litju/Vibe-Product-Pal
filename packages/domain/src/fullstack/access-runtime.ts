/**
 * Accounts, sessions and the guard of an app whose data model has an access contract. These
 * files do not depend on the model, so they are written here as they are generated, byte for
 * byte. The model-shaped parts are in access-server.ts and the routes in access-routes.ts.
 */

export const AUTH_CONFIG_TS = String.raw`/** Settings for accounts, read once when the app starts. A wrong value stops the start. */
export interface AuthConfig {
  /** The one origin people open, for example https://app.example.com. Null when it is not configured. */
  readonly origin: string | null;
  /** The session cookie may be used inside a frame of another site. */
  readonly embedded: boolean;
  /** How many proxies in front of the app may be believed about the client address and host. */
  readonly trustedProxies: number;
  readonly idleSeconds: number;
  readonly maxSeconds: number;
  readonly invitationSeconds: number;
}

type Env = Readonly<Record<string, string | undefined>>;

const wholeNumber = (env: Env, name: string, fallback: number, min: number, max: number): number => {
  const raw = env[name]?.trim() ?? '';
  if (raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max)
    throw new Error(name + ' must be a whole number from ' + String(min) + ' to ' + String(max) + '.');
  return value;
};

const readOrigin = (raw: string): string | null => {
  if (raw === '') return null;
  const url = URL.canParse(raw) ? new URL(raw) : null;
  if (url === null || !['http:', 'https:'].includes(url.protocol) || (raw !== url.origin && raw !== url.origin + '/'))
    throw new Error('APP_ORIGIN must be an origin such as https://app.example.com, without a path.');
  return url.origin;
};

const DAY = 86400;

export const readAuthConfig = (env: Env = process.env): AuthConfig => {
  const cookie = env.SESSION_COOKIE?.trim() ?? '';
  if (cookie !== '' && cookie !== 'embedded') throw new Error('SESSION_COOKIE must be empty or "embedded".');
  return {
    origin: readOrigin(env.APP_ORIGIN?.trim() ?? ''),
    embedded: cookie === 'embedded',
    trustedProxies: wholeNumber(env, 'TRUSTED_PROXIES', 0, 0, 10),
    idleSeconds: wholeNumber(env, 'SESSION_IDLE_SECONDS', DAY / 3, 1, 30 * DAY),
    maxSeconds: wholeNumber(env, 'SESSION_MAX_SECONDS', 7 * DAY, 1, 90 * DAY),
    invitationSeconds: wholeNumber(env, 'INVITATION_SECONDS', 3 * DAY, 1, 30 * DAY),
  };
};
`;

export const PASSWORDS_TS = String.raw`import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { ApiError } from '../errors.ts';

/**
 * scrypt from Node itself, with one of the parameter sets OWASP recommends (N=2^15, r=8, p=3,
 * 32 MiB for each hash). The parameters are stored with the hash, so they can be raised later.
 */
const COST = { N: 32768, r: 8, p: 3 } as const;
const KEY_LENGTH = 32;
const MAX_MEMORY = 128 * 1024 * 1024;

// Hashing is slow on purpose. This keeps a burst of sign-ins from using all memory and CPU.
const MAX_RUNNING = 2;
const MAX_WAITING = 64;
let running = 0;
const waiting: (() => void)[] = [];

const inTurn = async <T>(work: () => Promise<T>): Promise<T> => {
  if (running >= MAX_RUNNING) {
    if (waiting.length >= MAX_WAITING) throw new ApiError(503, 'BUSY', 'Too many people are signing in. Try again in a moment.');
    // The one that finishes hands its place over, so the count stays the same.
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else running += 1;
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next === undefined) running -= 1;
    else next();
  }
};

const derive = (password: string, salt: Buffer, cost: { N: number; r: number; p: number }): Promise<Buffer> =>
  inTurn(
    () =>
      new Promise((resolve, reject) => {
        scrypt(password.normalize('NFKC'), salt, KEY_LENGTH, { ...cost, maxmem: MAX_MEMORY }, (error, key) => {
          if (error === null) resolve(key);
          else reject(error);
        });
      }),
  );

export const hashPassword = async (password: string): Promise<string> => {
  const salt = randomBytes(16);
  const key = await derive(password, salt, COST);
  return ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64url'), key.toString('base64url')].join('$');
};

const read = (stored: string | null) => {
  const [kind, N, r, p, salt, key] = (stored ?? '').split('$');
  if (kind !== 'scrypt' || salt === undefined || key === undefined) return null;
  const expected = Buffer.from(key, 'base64url');
  if (expected.length !== KEY_LENGTH) return null;
  return { cost: { N: Number(N), r: Number(r), p: Number(p) }, salt: Buffer.from(salt, 'base64url'), expected };
};

/** Does the same work when there is no such account, so the time it takes tells nothing. */
export const passwordMatches = async (password: string, stored: string | null): Promise<boolean> => {
  const known = read(stored);
  const key = await derive(password, known?.salt ?? randomBytes(16), known?.cost ?? COST);
  return timingSafeEqual(key, known?.expected ?? randomBytes(KEY_LENGTH)) && known !== null;
};
`;

export const LIMITS_TS = String.raw`import { createHash } from 'node:crypto';
import { eq, lt, sql } from 'drizzle-orm';
import type { Database } from '../db.ts';
import { ApiError } from '../errors.ts';
import { attemptsTable } from './tables.ts';

/** At most this many counted attempts in one window. Kept in the database, so a restart forgets nothing. */
export interface Limit {
  readonly name: string;
  readonly value: string;
  readonly limit: number;
  readonly minutes: number;
}

const bucketOf = (limit: Limit): string =>
  createHash('sha256').update(limit.name + '\n' + limit.value).digest('hex');

/**
 * Wrong passwords are counted for the address, for the account from this address, and for the
 * account from anywhere, in this order. A refused attempt is not counted any further: an address
 * that is refused writes no more rows, and one address alone cannot use up an account's limit.
 */
export const signInLimits = (email: string, address: string): readonly Limit[] => [
  { name: 'sign-in-address', value: address, limit: 100, minutes: 15 },
  { name: 'sign-in-pair', value: email + '\n' + address, limit: 10, minutes: 15 },
  { name: 'sign-in-account', value: email, limit: 50, minutes: 15 },
];
export const registerLimits = (address: string): readonly Limit[] => [
  { name: 'register-address', value: address, limit: 30, minutes: 60 },
];
export const invitationLimits = (address: string): readonly Limit[] => [
  { name: 'invitation-address', value: address, limit: 60, minutes: 15 },
];
export const passwordLimits = (userId: number): readonly Limit[] => [
  { name: 'password-user', value: String(userId), limit: 10, minutes: 15 },
];

/**
 * Counts an attempt before it is made, in one statement, so attempts sent at once cannot slip
 * past the limit. Returns a function that takes the attempt back when it turns out to be good.
 */
export const countAttempt = async (db: Database, limits: readonly Limit[]): Promise<() => Promise<void>> => {
  await db.delete(attemptsTable).where(lt(attemptsTable.window_ends_at, new Date()));
  for (const limit of limits) {
    const [row] = await db
      .insert(attemptsTable)
      .values({ bucket: bucketOf(limit), count: 1, window_ends_at: new Date(Date.now() + limit.minutes * 60000) })
      .onConflictDoUpdate({
        target: attemptsTable.bucket,
        set: { count: sql.raw('LEAST("auth_attempts"."count" + 1, 1000000)') },
      })
      .returning();
    if (row === undefined || row.count > limit.limit) {
      const wait = Math.max(1, Math.ceil(((row?.window_ends_at.getTime() ?? 0) - Date.now()) / 1000));
      throw new ApiError(429, 'RATE_LIMITED', 'Too many attempts. Wait a while, then try again.', undefined, {
        'retry-after': String(wait),
      });
    }
  }
  return async () => {
    for (const limit of limits)
      await db
        .update(attemptsTable)
        .set({ count: sql.raw('GREATEST("auth_attempts"."count" - 1, 0)') })
        .where(eq(attemptsTable.bucket, bucketOf(limit)));
  };
};
`;

/** `__COOKIE__` is replaced: cookies ignore the port, so two apps on one computer need two names. */
export const SESSIONS_TS = String.raw`import { createHash, randomBytes } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import type { Database } from '../db.ts';
import type { AuthConfig } from './config.ts';
import type { Role } from './policy.ts';
import { membershipsTable, organizationsTable, sessionsTable, usersTable } from './tables.ts';

export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Who is asking, read from the database for every request. */
export interface Auth {
  readonly sessionId: number;
  readonly userId: number;
  readonly organizationId: number;
  readonly role: Role;
  readonly name: string;
  readonly email: string;
  readonly organizationName: string;
}

const COOKIE = __COOKIE__;
/** Browsers accept this prefix only from the exact host, over https, for the whole site. */
const HOST_COOKIE = '__Host-' + COOKIE;

/** 256 random bits. Only the hash is stored, so a copy of the database opens no session. */
export const newToken = (): string => randomBytes(32).toString('base64url');
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

/** The cookies that may name a session. Without APP_ORIGIN the app cannot know if it is served over https. */
const cookieNames = (config: AuthConfig): readonly string[] => {
  if (config.embedded || config.origin?.startsWith('https:')) return [HOST_COOKIE];
  return config.origin === null ? [HOST_COOKIE, COOKIE] : [COOKIE];
};

const presentedTokens = (c: Context, config: AuthConfig): string[] =>
  cookieNames(config)
    .map((name) => getCookie(c, name) ?? '')
    .filter((token) => /^[A-Za-z0-9_-]{43}$/u.test(token));

/** The browser says in Origin whether the page is on https. Only the person's own cookie depends on it. */
const isSecure = (c: Context, config: AuthConfig): boolean =>
  config.embedded || (config.origin ?? c.req.header('origin') ?? '').startsWith('https:');

const writeCookie = (c: Context, config: AuthConfig, value: string, maxAge: number): void => {
  const secure = isSecure(c, config);
  setCookie(c, secure ? HOST_COOKIE : COOKIE, value, {
    path: '/',
    httpOnly: true,
    secure,
    sameSite: config.embedded ? 'None' : 'Strict',
    maxAge,
    // In a frame, the browser keeps one cookie for each site that embeds the app, never a shared one.
    ...(config.embedded ? { partitioned: true } : {}),
  });
};

export const giveSession = (c: Context, config: AuthConfig, token: string): void =>
  writeCookie(c, config, token, config.maxSeconds);
export const clearCookie = (c: Context, config: AuthConfig): void => writeCookie(c, config, '', 0);

export const readSession = async (c: Context, db: Database, config: AuthConfig): Promise<Auth | null> => {
  for (const token of presentedTokens(c, config)) {
    const [row] = await db
      .select({ session: sessionsTable, user: usersTable, organization: organizationsTable, role: membershipsTable.role })
      .from(sessionsTable)
      .innerJoin(
        membershipsTable,
        and(
          eq(membershipsTable.organization_id, sessionsTable.organization_id),
          eq(membershipsTable.user_id, sessionsTable.user_id),
        ),
      )
      .innerJoin(usersTable, eq(usersTable.id, sessionsTable.user_id))
      .innerJoin(organizationsTable, eq(organizationsTable.id, sessionsTable.organization_id))
      .where(eq(sessionsTable.token_hash, hashToken(token)))
      .limit(1);
    if (row === undefined) continue;
    const now = Date.now();
    const idle = now - row.session.last_seen_at.getTime();
    if (row.session.expires_at.getTime() <= now || idle >= config.idleSeconds * 1000) {
      await db.delete(sessionsTable).where(eq(sessionsTable.id, row.session.id));
      continue;
    }
    // Written now and then rather than on every request.
    if (idle > Math.min(60000, config.idleSeconds * 100))
      await db.update(sessionsTable).set({ last_seen_at: new Date(now) }).where(eq(sessionsTable.id, row.session.id));
    return {
      sessionId: row.session.id,
      userId: row.user.id,
      organizationId: row.organization.id,
      role: row.role as Role,
      name: row.user.name,
      email: row.user.email,
      organizationName: row.organization.name,
    };
  }
  return null;
};

/** Always a new token: one the browser brought along, from anywhere, never becomes a signed-in session. */
export const openSession = async (
  tx: Tx,
  config: AuthConfig,
  userId: number,
  organizationId: number,
): Promise<string> => {
  const token = newToken();
  const now = new Date();
  await tx.delete(sessionsTable).where(lt(sessionsTable.expires_at, now));
  await tx.insert(sessionsTable).values({
    token_hash: hashToken(token),
    user_id: userId,
    organization_id: organizationId,
    created_at: now,
    last_seen_at: now,
    expires_at: new Date(now.getTime() + config.maxSeconds * 1000),
  });
  return token;
};

/** Ends the session this browser had before it signed in again. */
export const endPresentedSessions = async (c: Context, tx: Tx, config: AuthConfig): Promise<void> => {
  for (const token of presentedTokens(c, config))
    await tx.delete(sessionsTable).where(eq(sessionsTable.token_hash, hashToken(token)));
};
`;

export const GUARD_TS = String.raw`import type { Context, MiddlewareHandler } from 'hono';
import type { Database } from '../db.ts';
import { ApiError } from '../errors.ts';
import type { AuthConfig } from './config.ts';
import { ruleFor } from './policy.ts';
import { readSession, type Auth } from './sessions.ts';

/** The connection, as the Node server hands it over. Tests that call the app directly have none. */
interface Connection {
  readonly incoming?: { readonly socket?: { readonly remoteAddress?: string } };
}
export type AppEnv = { Bindings: Connection; Variables: { auth: Auth } };

/** Entry n from the right was added by the nth proxy. Everything further left can be made up. */
const forwarded = (header: string | undefined, hops: number): string | undefined =>
  hops === 0 ? undefined : header?.split(',').at(-hops)?.trim();

/** The address attempts are counted by. An IPv6 customer usually has a whole /64. */
export const clientAddress = (c: Context<AppEnv>, config: AuthConfig): string => {
  const connection = c.env as Connection | undefined;
  const address =
    forwarded(c.req.header('x-forwarded-for'), config.trustedProxies) ??
    connection?.incoming?.socket?.remoteAddress ??
    'unknown';
  const plain = address.replace(/^::ffff:/iu, '').toLowerCase().slice(0, 64);
  if (!plain.includes(':')) return plain;
  const [head = '', tail] = plain.split('::');
  const parts = (text: string): string[] => text.split(':').filter((part) => part !== '');
  const left = parts(head);
  const right = parts(tail ?? '');
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  return [...left, ...Array<string>(zeros).fill('0'), ...right].slice(0, 4).join(':');
};

/** A name that always means the computer the browser runs on. */
const isThisComputer = (hostname: string): boolean =>
  hostname === '[::1]' || /^(?:.+\.)?localhost$|^127(?:\.\d+){3}$/u.test(hostname);

/**
 * Whether the request was sent by a page of this app. Browsers set both headers themselves and
 * a page cannot change them. A request without Origin is refused, also from a script. Plain http
 * to another computer can be read and changed on the way, so it needs APP_ORIGIN to say so.
 */
const fromThisApp = (c: Context<AppEnv>, config: AuthConfig): boolean => {
  const site = c.req.header('sec-fetch-site');
  if (site !== undefined && site !== 'same-origin') return false;
  const origin = c.req.header('origin') ?? '';
  if (config.origin !== null) return origin === config.origin;
  const url = URL.canParse(origin) ? new URL(origin) : null;
  if (url === null || url.origin !== origin) return false;
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isThisComputer(url.hostname))) return false;
  const host = forwarded(c.req.header('x-forwarded-host'), Math.min(1, config.trustedProxies));
  return url.host === (host ?? new URL(c.req.url).host);
};

const JSON_BODY = /^application\/json\s*(?:;\s*charset=["\w-]+\s*)?$/iu;

/**
 * The one place that decides whether a request may reach a route. It runs before every /api
 * route. A route without a rule in policy.ts is never reached, so a new one is closed until
 * someone says who may use it.
 */
export const guard =
  (db: Database, config: AuthConfig): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    c.header('cache-control', 'no-store');
    c.header('x-content-type-options', 'nosniff');
    c.header('cross-origin-resource-policy', 'same-origin');
    const method = c.req.method === 'HEAD' ? 'GET' : c.req.method;
    if (method !== 'GET') {
      if (!fromThisApp(c, config))
        throw new ApiError(403, 'FORBIDDEN_ORIGIN', 'This request did not come from the app itself. Over plain http from another computer, the app needs APP_ORIGIN.');
      if (method !== 'DELETE' && !JSON_BODY.test(c.req.header('content-type') ?? ''))
        throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send the body as application/json.');
    }
    const rule = ruleFor(method, c.req.path);
    if (rule === 'public') return next();
    const auth = await readSession(c, db, config);
    if (auth === null) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    if (rule === undefined) throw new ApiError(404, 'NOT_FOUND', 'No such API route.');
    if (rule !== 'signed-in' && !rule.includes(auth.role))
      throw new ApiError(403, 'FORBIDDEN', 'Your role does not allow this.');
    c.set('auth', auth);
    return next();
  };
`;

export const AUTH_TABLES_TS = String.raw`import { index, integer, pgTable, text, timestamp, unique } from 'drizzle-orm/pg-core';

// Accounts and organizations. The constraints, including the roles, are in drizzle/0000_init.sql.

const when = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const id = () => integer('id').primaryKey().generatedAlwaysAsIdentity();

export const usersTable = pgTable('users', {
  id: id(),
  email: text('email').notNull().unique('users_email_uq'),
  name: text('name').notNull(),
  password_hash: text('password_hash').notNull(),
  created_at: when('created_at').notNull().defaultNow(),
  updated_at: when('updated_at').notNull().defaultNow(),
});

export const organizationsTable = pgTable('organizations', {
  id: id(),
  name: text('name').notNull(),
  created_at: when('created_at').notNull().defaultNow(),
});

export const membershipsTable = pgTable(
  'memberships',
  {
    id: id(),
    organization_id: integer('organization_id').notNull(),
    // One organization for each account. Dropping this constraint is the first step to allow more.
    user_id: integer('user_id').notNull().unique('memberships_user_uq'),
    role: text('role').notNull(),
    created_at: when('created_at').notNull().defaultNow(),
  },
  (table) => [unique('memberships_organization_user_uq').on(table.organization_id, table.user_id)],
);

export const sessionsTable = pgTable(
  'sessions',
  {
    id: id(),
    token_hash: text('token_hash').notNull().unique('sessions_token_uq'),
    user_id: integer('user_id').notNull(),
    organization_id: integer('organization_id').notNull(),
    created_at: when('created_at').notNull(),
    last_seen_at: when('last_seen_at').notNull(),
    expires_at: when('expires_at').notNull(),
  },
  (table) => [
    index('sessions_member_idx').on(table.organization_id, table.user_id),
    index('sessions_expires_idx').on(table.expires_at),
  ],
);

export const invitationsTable = pgTable(
  'invitations',
  {
    id: id(),
    organization_id: integer('organization_id').notNull(),
    email: text('email').notNull(),
    role: text('role').notNull(),
    token_hash: text('token_hash').notNull().unique('invitations_token_uq'),
    created_by: integer('created_by').notNull(),
    created_at: when('created_at').notNull().defaultNow(),
    expires_at: when('expires_at').notNull(),
    accepted_at: when('accepted_at'),
    revoked_at: when('revoked_at'),
  },
  (table) => [index('invitations_organization_idx').on(table.organization_id)],
);

export const attemptsTable = pgTable(
  'auth_attempts',
  {
    bucket: text('bucket').primaryKey(),
    count: integer('count').notNull(),
    window_ends_at: when('window_ends_at').notNull(),
  },
  (table) => [index('auth_attempts_window_idx').on(table.window_ends_at)],
);
`;
