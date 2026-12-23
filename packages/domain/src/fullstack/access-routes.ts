/** server/auth/routes.ts of an app with an access contract: accounts, members and invitations. */
export const AUTH_ROUTES_TS = String.raw`import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { and, asc, count, desc, eq, gt, isNull } from 'drizzle-orm';
import type { Context } from 'hono';
import type { Database } from '../db.ts';
import { ApiError, ErrorEnvelope, notFound, parseId } from '../errors.ts';
import type { AuthConfig } from './config.ts';
import { clientAddress, type AppEnv } from './guard.ts';
import { countAttempt, invitationLimits, passwordLimits, registerLimits, signInLimits } from './limits.ts';
import { hashPassword, passwordMatches } from './passwords.ts';
import { ROLES, type Role } from './policy.ts';
import {
  clearCookie,
  endPresentedSessions,
  giveSession,
  hashToken,
  newToken,
  openSession,
  readSession,
  type Auth,
  type Tx,
} from './sessions.ts';
import { invitationsTable, membershipsTable, organizationsTable, sessionsTable, usersTable } from './tables.ts';

const Name = z.string().trim().min(1).max(100).regex(/^[^\p{Cc}]+$/u, 'must not contain control characters');
const Email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .regex(/^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+\.[^\s@\p{Cc}]+$/u, 'must be an email address');
const NewPassword = z.string().min(12, 'must be at least 12 characters').max(200);
const Password = z.string().min(1).max(200);
const Token = z.string().min(1).max(200);
const RoleName = z.enum(ROLES);
const IdParams = z.object({ id: z.string().min(1).max(12) });

const SessionBody = z
  .object({
    user: z.object({ id: z.number().int(), name: z.string(), email: z.string() }),
    organization: z.object({ id: z.number().int(), name: z.string() }),
    role: RoleName,
  })
  .openapi('AuthSession');
const MemberBody = z
  .object({
    id: z.number().int(),
    user_id: z.number().int(),
    name: z.string(),
    email: z.string(),
    role: RoleName,
    created_at: z.string(),
  })
  .openapi('AuthMember');
const invitationShape = {
  id: z.number().int(),
  email: z.string(),
  role: RoleName,
  status: z.enum(['pending', 'accepted', 'cancelled', 'expired']),
  created_at: z.string(),
  expires_at: z.string(),
};
const InvitationBody = z.object(invitationShape).openapi('AuthInvitation');
const NewInvitationBody = z.object({ ...invitationShape, token: z.string() }).openapi('AuthNewInvitation');

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const body = <T extends z.ZodType>(schema: T) => ({
  body: { content: { 'application/json': { schema } }, required: true },
});
const refused = json(ErrorEnvelope, 'Refused; the error code says why');

const LAST_ADMIN = 'An organization needs at least one administrator.';
const MAX_OPEN_INVITATIONS = 100;

const only = <T>(rows: readonly T[]): T => {
  const [row] = rows;
  if (row === undefined) throw new Error('The database returned no row.');
  return row;
};
const invalidCredentials = (): ApiError =>
  new ApiError(401, 'INVALID_CREDENTIALS', 'The email or password is not correct.');
/** The same answer for unknown, used, cancelled and expired links. */
const invalidInvitation = (): ApiError =>
  new ApiError(404, 'INVITATION_INVALID', 'This invitation link does not work any more. Ask for a new one.');

const sessionJson = (auth: Omit<Auth, 'sessionId'>) => ({
  user: { id: auth.userId, name: auth.name, email: auth.email },
  organization: { id: auth.organizationId, name: auth.organizationName },
  role: auth.role,
});

type Invitation = typeof invitationsTable.$inferSelect;

const statusOf = (row: Invitation) => {
  if (row.accepted_at !== null) return 'accepted' as const;
  if (row.revoked_at !== null) return 'cancelled' as const;
  return row.expires_at.getTime() <= Date.now() ? ('expired' as const) : ('pending' as const);
};
const invitationJson = (row: Invitation) => ({
  id: row.id,
  email: row.email,
  role: row.role as Role,
  status: statusOf(row),
  created_at: row.created_at.toISOString(),
  expires_at: row.expires_at.toISOString(),
});

/** Invitations whose link still works. */
const open = () =>
  and(
    isNull(invitationsTable.accepted_at),
    isNull(invitationsTable.revoked_at),
    gt(invitationsTable.expires_at, new Date()),
  );

/**
 * Runs a change to members or invitations for one administrator at a time. The organization row
 * is locked first and the role is read again, so two administrators who remove each other at the
 * same moment cannot both succeed.
 */
const asAdmin = <T>(db: Database, auth: Auth, work: (tx: Tx) => Promise<T>): Promise<T> =>
  db.transaction(async (tx) => {
    await tx
      .select({ id: organizationsTable.id })
      .from(organizationsTable)
      .where(eq(organizationsTable.id, auth.organizationId))
      .for('no key update');
    const [actor] = await tx
      .select({ role: membershipsTable.role })
      .from(membershipsTable)
      .where(and(eq(membershipsTable.organization_id, auth.organizationId), eq(membershipsTable.user_id, auth.userId)));
    if (actor?.role !== 'admin') throw new ApiError(403, 'FORBIDDEN', 'Your role does not allow this.');
    return work(tx);
  });

const memberOf = async (tx: Tx, auth: Auth, id: number) => {
  const [member] = await tx
    .select()
    .from(membershipsTable)
    .where(and(eq(membershipsTable.id, id), eq(membershipsTable.organization_id, auth.organizationId)));
  if (member === undefined) throw notFound('Member');
  return member;
};

const keepAnAdmin = async (tx: Tx, organizationId: number): Promise<void> => {
  const [admins] = await tx
    .select({ total: count() })
    .from(membershipsTable)
    .where(and(eq(membershipsTable.organization_id, organizationId), eq(membershipsTable.role, 'admin')));
  if (Number(admins?.total ?? 0) <= 1) throw new ApiError(409, 'CONFLICT', LAST_ADMIN);
};

/** Links made by someone who may no longer invite stop working. */
const cancelInvitationsOf = (tx: Tx, organizationId: number, userId: number) =>
  tx
    .update(invitationsTable)
    .set({ revoked_at: new Date() })
    .where(and(eq(invitationsTable.organization_id, organizationId), eq(invitationsTable.created_by, userId), open()));

export const registerAuth = (app: OpenAPIHono<AppEnv>, db: Database, config: AuthConfig): void => {
  /** Opens the session of an account whose password was checked a moment ago. */
  const signIn = (c: Context<AppEnv>, user: typeof usersTable.$inferSelect) =>
    db.transaction(async (tx) => {
      // The row is locked and compared, so a password changed since the check opens no session.
      const [current] = await tx
        .select({ id: usersTable.id })
        .from(usersTable)
        .where(and(eq(usersTable.id, user.id), eq(usersTable.password_hash, user.password_hash)))
        .for('share');
      if (current === undefined) throw invalidCredentials();
      const [place] = await tx
        .select({ role: membershipsTable.role, organization: organizationsTable })
        .from(membershipsTable)
        .innerJoin(organizationsTable, eq(organizationsTable.id, membershipsTable.organization_id))
        .where(eq(membershipsTable.user_id, user.id));
      if (place === undefined)
        throw new ApiError(403, 'NO_ORGANIZATION', 'This account does not belong to an organization any more. Ask for a new invitation.');
      await endPresentedSessions(c, tx, config);
      const token = await openSession(tx, config, user.id, place.organization.id);
      const signed = sessionJson({
        userId: user.id,
        name: user.name,
        email: user.email,
        organizationId: place.organization.id,
        organizationName: place.organization.name,
        role: place.role as Role,
      });
      return { token, signed };
    });

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/auth/session',
      responses: { 200: json(z.object({ session: SessionBody.nullable() }), 'The session, or null for a visitor') },
    }),
    async (c) => {
      const auth = await readSession(c, db, config);
      return c.json({ session: auth === null ? null : sessionJson(auth) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/auth/register',
      request: body(z.object({ organization_name: Name, name: Name, email: Email, password: NewPassword }).strict()),
      responses: { 201: json(SessionBody, 'Signed in as administrator of a new organization'), 409: refused, 422: refused, 429: refused },
    }),
    async (c) => {
      const input = c.req.valid('json');
      await countAttempt(db, registerLimits(clientAddress(c, config)));
      const password_hash = await hashPassword(input.password);
      const { user, organization, token } = await db.transaction(async (tx) => {
        const organization = only(await tx.insert(organizationsTable).values({ name: input.organization_name }).returning());
        const [user] = await tx
          .insert(usersTable)
          .values({ email: input.email, name: input.name, password_hash })
          .onConflictDoNothing()
          .returning();
        if (user === undefined)
          throw new ApiError(409, 'CONFLICT', 'An account with this email already exists.', { email: 'already has an account' });
        await tx.insert(membershipsTable).values({ organization_id: organization.id, user_id: user.id, role: 'admin' });
        await endPresentedSessions(c, tx, config);
        return { user, organization, token: await openSession(tx, config, user.id, organization.id) };
      });
      giveSession(c, config, token);
      const signed = sessionJson({
        userId: user.id,
        name: user.name,
        email: user.email,
        organizationId: organization.id,
        organizationName: organization.name,
        role: 'admin',
      });
      return c.json(signed, 201);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/auth/sign-in',
      request: body(z.object({ email: Email, password: Password }).strict()),
      responses: { 200: json(SessionBody, 'Signed in'), 401: refused, 403: refused, 422: refused, 429: refused },
    }),
    async (c) => {
      const { email, password } = c.req.valid('json');
      const takeBack = await countAttempt(db, signInLimits(email, clientAddress(c, config)));
      const [user] = await db.select().from(usersTable).where(eq(usersTable.email, email)).limit(1);
      const matches = await passwordMatches(password, user?.password_hash ?? null);
      if (user === undefined || !matches) throw invalidCredentials();
      const { token, signed } = await signIn(c, user);
      await takeBack();
      giveSession(c, config, token);
      return c.json(signed, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/auth/sign-out',
      responses: { 204: { description: 'This session has ended' }, 401: refused },
    }),
    async (c) => {
      await db.delete(sessionsTable).where(eq(sessionsTable.id, c.get('auth').sessionId));
      clearCookie(c, config);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/auth/sign-out-everywhere',
      responses: { 204: { description: 'Every session of this account has ended' }, 401: refused },
    }),
    async (c) => {
      await db.delete(sessionsTable).where(eq(sessionsTable.user_id, c.get('auth').userId));
      clearCookie(c, config);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/auth/password',
      request: body(z.object({ current_password: Password, new_password: NewPassword }).strict()),
      responses: { 204: { description: 'The password changed and every other session has ended' }, 401: refused, 409: refused, 422: refused, 429: refused },
    }),
    async (c) => {
      const auth = c.get('auth');
      const input = c.req.valid('json');
      const takeBack = await countAttempt(db, passwordLimits(auth.userId));
      const user = only(await db.select().from(usersTable).where(eq(usersTable.id, auth.userId)));
      if (!(await passwordMatches(input.current_password, user.password_hash)))
        throw new ApiError(422, 'VALIDATION_FAILED', 'The current password is not correct.', { current_password: 'is not correct' });
      const password_hash = await hashPassword(input.new_password);
      const token = await db.transaction(async (tx) => {
        const changed = await tx
          .update(usersTable)
          .set({ password_hash, updated_at: new Date() })
          .where(and(eq(usersTable.id, user.id), eq(usersTable.password_hash, user.password_hash)))
          .returning({ id: usersTable.id });
        if (changed.length === 0) throw new ApiError(409, 'CONFLICT', 'The password was changed at the same time. Sign in again.');
        await tx.delete(sessionsTable).where(eq(sessionsTable.user_id, user.id));
        return openSession(tx, config, user.id, auth.organizationId);
      });
      await takeBack();
      giveSession(c, config, token);
      return c.body(null, 204);
    },
  );

  // Members

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/auth/members',
      responses: {
        200: json(z.object({ items: z.array(MemberBody), total: z.number().int() }), 'Everyone in the organization'),
        401: refused,
        403: refused,
      },
    }),
    async (c) => {
      const rows = await db
        .select({ member: membershipsTable, name: usersTable.name, email: usersTable.email })
        .from(membershipsTable)
        .innerJoin(usersTable, eq(usersTable.id, membershipsTable.user_id))
        .where(eq(membershipsTable.organization_id, c.get('auth').organizationId))
        .orderBy(asc(membershipsTable.id));
      const items = rows.map(({ member, name, email }) => ({
        id: member.id,
        user_id: member.user_id,
        name,
        email,
        role: member.role as Role,
        created_at: member.created_at.toISOString(),
      }));
      return c.json({ items, total: items.length }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'patch',
      path: '/api/auth/members/{id}',
      request: { params: IdParams, ...body(z.object({ role: RoleName }).strict()) },
      responses: {
        200: json(z.object({ id: z.number().int(), role: RoleName }), 'The new role; the member has to sign in again'),
        401: refused,
        403: refused,
        404: refused,
        409: refused,
        422: refused,
      },
    }),
    async (c) => {
      const auth = c.get('auth');
      const id = parseId(c.req.valid('param').id, 'Member');
      const { role } = c.req.valid('json');
      await asAdmin(db, auth, async (tx) => {
        const member = await memberOf(tx, auth, id);
        if (member.role === role) return;
        if (member.role === 'admin') {
          await keepAnAdmin(tx, auth.organizationId);
          await cancelInvitationsOf(tx, auth.organizationId, member.user_id);
        }
        await tx.update(membershipsTable).set({ role }).where(eq(membershipsTable.id, member.id));
        await tx.delete(sessionsTable).where(eq(sessionsTable.user_id, member.user_id));
      });
      return c.json({ id, role }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/auth/members/{id}',
      request: { params: IdParams },
      responses: {
        204: { description: 'Removed; every session of the member has ended' },
        401: refused,
        403: refused,
        404: refused,
        409: refused,
      },
    }),
    async (c) => {
      const auth = c.get('auth');
      const id = parseId(c.req.valid('param').id, 'Member');
      await asAdmin(db, auth, async (tx) => {
        const member = await memberOf(tx, auth, id);
        if (member.role === 'admin') await keepAnAdmin(tx, auth.organizationId);
        await cancelInvitationsOf(tx, auth.organizationId, member.user_id);
        // The sessions go with the membership: the database deletes them.
        await tx.delete(membershipsTable).where(eq(membershipsTable.id, member.id));
      });
      return c.body(null, 204);
    },
  );

  // Invitations

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/auth/invitations',
      responses: {
        200: json(z.object({ items: z.array(InvitationBody), total: z.number().int() }), 'The latest 100 invitations, without their links'),
        401: refused,
        403: refused,
      },
    }),
    async (c) => {
      const rows = await db
        .select()
        .from(invitationsTable)
        .where(eq(invitationsTable.organization_id, c.get('auth').organizationId))
        .orderBy(desc(invitationsTable.id))
        .limit(100);
      return c.json({ items: rows.map(invitationJson), total: rows.length }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/auth/invitations',
      request: body(z.object({ email: Email, role: RoleName }).strict()),
      responses: {
        201: json(NewInvitationBody, 'The invitation with its token, which is never shown again'),
        401: refused,
        403: refused,
        409: refused,
        422: refused,
      },
    }),
    async (c) => {
      const auth = c.get('auth');
      const { email, role } = c.req.valid('json');
      const token = newToken();
      const row = await asAdmin(db, auth, async (tx) => {
        const [member] = await tx
          .select({ id: membershipsTable.id })
          .from(membershipsTable)
          .innerJoin(usersTable, eq(usersTable.id, membershipsTable.user_id))
          .where(and(eq(membershipsTable.organization_id, auth.organizationId), eq(usersTable.email, email)));
        if (member !== undefined)
          throw new ApiError(409, 'CONFLICT', 'This person is already a member.', { email: 'is already a member' });
        const here = eq(invitationsTable.organization_id, auth.organizationId);
        // A new link replaces the one sent before.
        await tx
          .update(invitationsTable)
          .set({ revoked_at: new Date() })
          .where(and(here, eq(invitationsTable.email, email), open()));
        const [waiting] = await tx.select({ total: count() }).from(invitationsTable).where(and(here, open()));
        if (Number(waiting?.total ?? 0) >= MAX_OPEN_INVITATIONS)
          throw new ApiError(409, 'CONFLICT', 'There are too many open invitations. Cancel some first.');
        const values = {
          organization_id: auth.organizationId,
          email,
          role,
          token_hash: hashToken(token),
          created_by: auth.userId,
          expires_at: new Date(Date.now() + config.invitationSeconds * 1000),
        };
        return only(await tx.insert(invitationsTable).values(values).returning());
      });
      return c.json({ ...invitationJson(row), token }, 201);
    },
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/auth/invitations/{id}',
      request: { params: IdParams },
      responses: { 204: { description: 'The link does not work any more' }, 401: refused, 403: refused, 404: refused, 409: refused },
    }),
    async (c) => {
      const auth = c.get('auth');
      const id = parseId(c.req.valid('param').id, 'Invitation');
      await asAdmin(db, auth, async (tx) => {
        const [row] = await tx
          .select()
          .from(invitationsTable)
          .where(and(eq(invitationsTable.id, id), eq(invitationsTable.organization_id, auth.organizationId)))
          .for('update');
        if (row === undefined) throw notFound('Invitation');
        if (row.accepted_at !== null) throw new ApiError(409, 'CONFLICT', 'This invitation was already used.');
        if (row.revoked_at === null)
          await tx.update(invitationsTable).set({ revoked_at: new Date() }).where(eq(invitationsTable.id, row.id));
      });
      return c.body(null, 204);
    },
  );

  const openInvitation = async (token: string): Promise<Invitation> => {
    const [row] = await db
      .select()
      .from(invitationsTable)
      .where(and(eq(invitationsTable.token_hash, hashToken(token)), open()));
    if (row === undefined) throw invalidInvitation();
    return row;
  };

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/auth/invitations/inspect',
      request: body(z.object({ token: Token }).strict()),
      responses: {
        200: json(z.object({ organization_name: z.string(), email: z.string(), role: RoleName }), 'What the link is for'),
        404: refused,
        422: refused,
        429: refused,
      },
    }),
    async (c) => {
      const takeBack = await countAttempt(db, invitationLimits(clientAddress(c, config)));
      const row = await openInvitation(c.req.valid('json').token);
      const organization = only(
        await db.select().from(organizationsTable).where(eq(organizationsTable.id, row.organization_id)),
      );
      await takeBack();
      return c.json({ organization_name: organization.name, email: row.email, role: row.role as Role }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/auth/invitations/accept',
      request: body(z.object({ token: Token, name: Name, password: NewPassword }).strict()),
      responses: {
        201: json(SessionBody, 'Signed in as a member of the organization'),
        401: refused,
        404: refused,
        409: refused,
        422: refused,
        429: refused,
      },
    }),
    async (c) => {
      const input = c.req.valid('json');
      const address = clientAddress(c, config);
      const takeBack = await countAttempt(db, invitationLimits(address));
      const invitation = await openInvitation(input.token);
      // Someone who was removed from an organization still has an account, and joins with its password.
      const [known] = await db.select().from(usersTable).where(eq(usersTable.email, invitation.email));
      if (known !== undefined) {
        const passwordWasRight = await countAttempt(db, signInLimits(invitation.email, address));
        if (!(await passwordMatches(input.password, known.password_hash)))
          throw new ApiError(401, 'INVALID_CREDENTIALS', 'This email already has an account. Enter its password.');
        await passwordWasRight();
      }
      const password_hash = known?.password_hash ?? (await hashPassword(input.password));
      const user = await db.transaction(async (tx) => {
        // The first request to get here takes the link. A second one waits for this row, then finds it used.
        const [claimed] = await tx
          .update(invitationsTable)
          .set({ accepted_at: new Date() })
          .where(and(eq(invitationsTable.id, invitation.id), open()))
          .returning();
        if (claimed === undefined) throw invalidInvitation();
        const [account] =
          known === undefined
            ? await tx
                .insert(usersTable)
                .values({ email: claimed.email, name: input.name, password_hash })
                .onConflictDoNothing()
                .returning()
            : [known];
        const joined =
          account === undefined
            ? []
            : await tx
                .insert(membershipsTable)
                .values({ organization_id: claimed.organization_id, user_id: account.id, role: claimed.role })
                .onConflictDoNothing()
                .returning();
        // Thrown inside the transaction, so the link can still be used.
        if (account === undefined || joined.length === 0)
          throw new ApiError(409, 'CONFLICT', 'This account already belongs to an organization. An account can be in one only.');
        return account;
      });
      const { token, signed } = await signIn(c, user);
      await takeBack();
      giveSession(c, config, token);
      return c.json(signed, 201);
    },
  );
};
`;
