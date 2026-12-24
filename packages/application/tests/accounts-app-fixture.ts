import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AccessRole, SystemDataModel, SystemEntity } from '@vibeproductpal/domain';

/**
 * An app with accounts that keeps everything in memory. It follows the profile and shares no code
 * with the generated one, so it shows that the checks accept another correct app. Each defect
 * leaves out one thing, so it also shows that the checks see it.
 */
export type Defect =
  | 'guard-covers-one-value'
  | 'guard-not-checked-on-create'
  | 'own-rows-lost-with-a-filter'
  | 'own-rows-lost-with-an-offset'
  | 'own-rows-only-for-the-first-role'
  | 'last-role-manages-members'
  | 'removed-admin-keeps-invitations'
  | 'older-invitation-works'
  | 'one-address-locks-the-account'
  | 'account-not-limited'
  | 'address-not-limited'
  | 'password-change-not-limited'
  | 'email-called-verified'
  | 'stack-in-answer'
  | 'unique-together-for-everyone'
  | 'moved-to-a-hidden-row'
  | 'moved-to-a-foreign-row'
  | 'plain-http-from-anywhere';

type Row = Record<string, unknown> & { id: number };
interface User {
  readonly id: number;
  readonly email: string;
  readonly name: string;
  password: string;
}
interface Member {
  readonly id: number;
  readonly org: number;
  readonly user: number;
  role: string;
}
interface Session {
  readonly user: number;
  readonly org: number;
  readonly opened: number;
  seen: number;
}
interface Invitation {
  readonly id: number;
  readonly org: number;
  readonly email: string;
  readonly role: string;
  readonly token: string;
  readonly by: number;
  readonly until: number;
  state: 'pending' | 'accepted' | 'cancelled';
}

class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: Record<string, string>,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}
const invalid = (fields: Record<string, string>) =>
  new Refusal(422, 'VALIDATION_FAILED', 'Some fields are invalid.', fields);
const missing = () => new Refusal(404, 'NOT_FOUND', 'Not found.');
const conflict = (message: string) => new Refusal(409, 'CONFLICT', message);
const denied = () => new Refusal(403, 'FORBIDDEN', 'Your role does not allow this.');

export const startAccountsApp = async (
  model: SystemDataModel,
  {
    defect,
    proxied = false,
    idle = 28800,
    max = 604800,
    invitation = 259200,
  }: {
    readonly defect?: Defect;
    readonly proxied?: boolean;
    readonly idle?: number;
    readonly max?: number;
    readonly invitation?: number;
  } = {},
): Promise<{ readonly url: string; readonly close: () => Promise<void> }> => {
  const access = model.access!;
  const ids = { row: 0, user: 0, org: 0, member: 0, invitation: 0 };
  const orgs = new Map<number, string>();
  const users: User[] = [];
  let members: Member[] = [];
  const sessions = new Map<string, Session>();
  const invitations: Invitation[] = [];
  const rows = new Map<string, Row[]>(model.entities.map(({ name }) => [name, []]));
  const counts = new Map<string, number>();

  // Slow enough that two requests overlap, as they do around a real password hash.
  const hash = async (password: string) => {
    await new Promise((done) => setTimeout(done, 4));
    return createHash('sha256').update(password).digest('hex');
  };
  /** Counts an attempt in each bucket in turn and stops at the first that is full. */
  const count = (buckets: readonly (readonly [string, number])[]) => {
    for (const [bucket, limit] of buckets) {
      const now = (counts.get(bucket) ?? 0) + 1;
      counts.set(bucket, now);
      if (now > limit)
        throw new Refusal(429, 'RATE_LIMITED', 'Too many attempts.', undefined, {
          'retry-after': '60',
        });
    }
    return () => buckets.forEach(([bucket]) => counts.set(bucket, counts.get(bucket)! - 1));
  };
  const signInBuckets = (email: string, address: string) => {
    const never = Number.MAX_SAFE_INTEGER;
    const byAddress = [
      `address ${address}`,
      defect === 'address-not-limited' ? never : 100,
    ] as const;
    const pair = [`pair ${email} ${address}`, 10] as const;
    const account = [`account ${email}`, defect === 'account-not-limited' ? never : 50] as const;
    return defect === 'one-address-locks-the-account'
      ? [byAddress, account, pair]
      : [byAddress, pair, account];
  };

  const describe = (user: User, member: Member) => ({
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      ...(defect === 'email-called-verified' ? { email_verified: true } : {}),
    },
    organization: { id: member.org, name: orgs.get(member.org) },
    role: member.role,
  });
  const cookieOf = (request: IncomingMessage) =>
    /(?:^|; )room=([^;]+)/u.exec(request.headers.cookie ?? '')?.[1] ?? '';
  const sessionOf = (request: IncomingMessage) => {
    const session = sessions.get(cookieOf(request));
    const member = members.find(({ user, org }) => user === session?.user && org === session.org);
    if (session === undefined || member === undefined) return null;
    const now = Date.now();
    if (now - session.seen >= idle * 1000 || now - session.opened >= max * 1000) return null;
    session.seen = now;
    return { user: users.find(({ id }) => id === session.user)!, member };
  };
  const endSessions = (user: number) => {
    for (const [token, session] of sessions) if (session.user === user) sessions.delete(token);
  };
  const open = (request: IncomingMessage, member: Member) => {
    sessions.delete(cookieOf(request));
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    sessions.set(token, { user: member.user, org: member.org, opened: now, seen: now });
    return { 'set-cookie': `room=${token}; Path=/; HttpOnly; SameSite=Strict` };
  };
  const dropped = { 'set-cookie': 'room=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict' };

  const text = (body: Row, name: string, least = 1): string => {
    const value = body[name];
    if (typeof value !== 'string' || value.trim().length < least)
      throw invalid({ [name]: 'is too short' });
    return value.trim();
  };
  const only = (body: Row, names: readonly string[]) => {
    const other = Object.keys(body).find((name) => !names.includes(name));
    if (other !== undefined) throw invalid({ [other]: 'is not a field' });
  };
  const works = (item: Invitation) => item.state === 'pending' && item.until > Date.now();

  type Answer = readonly [status: number, body?: unknown, headers?: Record<string, string>];
  const publicRoutes: Record<
    string,
    (request: IncomingMessage, body: Row, address: string) => Promise<Answer>
  > = {
    'GET /api/health': async () => [200, { status: 'ok', database: 'ok' }],
    'GET /api/openapi.json': async () => [200, { openapi: '3.1.0', paths: documented() }],
    'GET /api/auth/session': async (request) => {
      const auth = sessionOf(request);
      return [200, { session: auth === null ? null : describe(auth.user, auth.member) }];
    },
    'POST /api/auth/register': async (request, body, address) => {
      only(body, ['organization_name', 'name', 'email', 'password']);
      const password = text(body, 'password', 12);
      const email = text(body, 'email').toLowerCase();
      count([[`register ${address}`, 30]]);
      const hashed = await hash(password);
      if (users.some((user) => user.email === email)) throw conflict('This email has an account.');
      const user = { id: (ids.user += 1), email, name: text(body, 'name'), password: hashed };
      const org = (ids.org += 1);
      orgs.set(org, text(body, 'organization_name'));
      const member = { id: (ids.member += 1), org, user: user.id, role: 'admin' };
      users.push(user);
      members.push(member);
      return [201, describe(user, member), open(request, member)];
    },
    'POST /api/auth/sign-in': async (request, body, address) => {
      const email = text(body, 'email').toLowerCase();
      const takeBack = count(signInBuckets(email, address));
      const user = users.find((candidate) => candidate.email === email);
      const hashed = await hash(text(body, 'password'));
      if (user === undefined || user.password !== hashed)
        throw new Refusal(401, 'INVALID_CREDENTIALS', 'The email or password is not correct.');
      const member = members.find((candidate) => candidate.user === user.id);
      if (member === undefined)
        throw new Refusal(403, 'NO_ORGANIZATION', 'Ask for a new invitation.');
      takeBack();
      return [200, describe(user, member), open(request, member)];
    },
    'POST /api/auth/invitations/inspect': async (_request, body, address) => {
      const takeBack = count([[`invitation ${address}`, 60]]);
      const found = invitations.find((item) => item.token === body.token && works(item));
      if (found === undefined) throw new Refusal(404, 'INVITATION_INVALID', 'Ask for a new link.');
      takeBack();
      return [
        200,
        { organization_name: orgs.get(found.org), email: found.email, role: found.role },
      ];
    },
    'POST /api/auth/invitations/accept': async (request, body, address) => {
      only(body, ['token', 'name', 'password']);
      const takeBack = count([[`invitation ${address}`, 60]]);
      const refuse = () => new Refusal(404, 'INVITATION_INVALID', 'Ask for a new link.');
      const found = invitations.find((item) => item.token === body.token && works(item));
      if (found === undefined) throw refuse();
      const hashed = await hash(text(body, 'password', 12));
      let user = users.find(({ email }) => email === found.email);
      if (user !== undefined && user.password !== hashed)
        throw new Refusal(401, 'INVALID_CREDENTIALS', 'Enter its password.');
      if (!works(found)) throw refuse();
      if (user !== undefined && members.some((member) => member.user === user!.id))
        throw conflict('This account is in an organization.');
      if (user === undefined) {
        user = {
          id: (ids.user += 1),
          email: found.email,
          name: text(body, 'name'),
          password: hashed,
        };
        users.push(user);
      }
      found.state = 'accepted';
      const member = { id: (ids.member += 1), org: found.org, user: user.id, role: found.role };
      members.push(member);
      takeBack();
      return [201, describe(user, member), open(request, member)];
    },
  };

  interface Person {
    readonly user: User;
    readonly member: Member;
  }
  const lastRole = access.roles.at(-1)!.name;
  const manages = ({ role }: Member) =>
    role === 'admin' || (defect === 'last-role-manages-members' && role === lastRole);
  const listedInvitation = ({ id, email, role, state }: Invitation) => ({
    id,
    email,
    role,
    status: state,
  });
  const accountRoute = async (
    route: string,
    id: number,
    request: IncomingMessage,
    body: Row,
    me: Person,
  ): Promise<Answer | undefined> => {
    const { org } = me.member;
    if (route === 'POST /api/auth/sign-out') {
      sessions.delete(cookieOf(request));
      return [204, undefined, dropped];
    }
    if (route === 'POST /api/auth/sign-out-everywhere') {
      endSessions(me.user.id);
      return [204, undefined, dropped];
    }
    if (route === 'POST /api/auth/password') {
      const limit = defect === 'password-change-not-limited' ? Number.MAX_SAFE_INTEGER : 10;
      const takeBack = count([[`password ${me.user.id}`, limit]]);
      const next = text(body, 'new_password', 12);
      if ((await hash(text(body, 'current_password'))) !== me.user.password)
        throw invalid({ current_password: 'is not correct' });
      me.user.password = await hash(next);
      endSessions(me.user.id);
      takeBack();
      return [204, undefined, open(request, me.member)];
    }
    if (!/^\w+ \/api\/auth\/(?:members|invitations)/u.test(route)) return undefined;
    if (!manages(me.member)) throw denied();
    const here = members.filter((member) => member.org === org);
    if (route === 'GET /api/auth/members') {
      const items = here.map(({ id: member, user, role }) => {
        const { name, email } = users.find((candidate) => candidate.id === user)!;
        return { id: member, user_id: user, name, email, role };
      });
      return [200, { items, total: items.length }];
    }
    if (route === 'GET /api/auth/invitations') {
      const items = invitations.filter((item) => item.org === org).map(listedInvitation);
      return [200, { items, total: items.length }];
    }
    if (route === 'POST /api/auth/invitations') {
      const email = text(body, 'email').toLowerCase();
      if (defect !== 'older-invitation-works')
        for (const item of invitations)
          if (item.org === org && item.email === email && works(item)) item.state = 'cancelled';
      const made: Invitation = {
        id: (ids.invitation += 1),
        org,
        email,
        role: text(body, 'role'),
        token: randomBytes(32).toString('base64url'),
        by: me.user.id,
        until: Date.now() + invitation * 1000,
        state: 'pending',
      };
      invitations.push(made);
      return [201, { ...listedInvitation(made), token: made.token }];
    }
    if (route === 'DELETE /api/auth/invitations/{id}') {
      const found = invitations.find((item) => item.id === id && item.org === org);
      if (found === undefined) throw missing();
      if (found.state === 'accepted') throw conflict('It was used.');
      found.state = 'cancelled';
      return [204];
    }
    const target = here.find((member) => member.id === id);
    if (target === undefined) throw missing();
    const lastAdmin =
      target.role === 'admin' && here.filter(({ role }) => role === 'admin').length === 1;
    const cancelLinks = () => {
      for (const item of invitations)
        if (item.org === org && item.by === target.user && works(item)) item.state = 'cancelled';
    };
    if (route === 'PATCH /api/auth/members/{id}') {
      const role = text(body, 'role');
      if (role === target.role) return [200, { id, role }];
      if (lastAdmin) throw conflict('An organization needs an administrator.');
      if (target.role === 'admin') cancelLinks();
      target.role = role;
      endSessions(target.user);
      return [200, { id, role }];
    }
    if (route !== 'DELETE /api/auth/members/{id}') return undefined;
    if (lastAdmin) throw conflict('An organization needs an administrator.');
    if (defect !== 'removed-admin-keeps-invitations') cancelLinks();
    members = members.filter((member) => member !== target);
    endSessions(target.user);
    return [204];
  };

  const documented = () => {
    const paths: Record<string, Record<string, object>> = {};
    const add = (method: string, path: string) =>
      ((paths[path] ??= {})[method.toLowerCase()] = { responses: {} });
    for (const route of Object.keys(publicRoutes)) add(...(route.split(' ') as [string, string]));
    for (const { plural, operations } of model.entities)
      for (const operation of operations) {
        const method = {
          list: 'get',
          read: 'get',
          create: 'post',
          update: 'patch',
          delete: 'delete',
        };
        const one = operation === 'list' || operation === 'create' ? '' : '/{id}';
        add(method[operation], `/api/${plural}${one}`);
      }
    return paths;
  };

  const ruleOf = (entity: SystemEntity) =>
    access.entities.find((rule) => rule.entity === entity.name)!;
  /** Whether the role reaches only its own rows with the operation. */
  const limited = (entity: SystemEntity, role: string, operation: 'read' | 'update' | 'delete') => {
    const own = ruleOf(entity).ownRows;
    if (own === undefined || !own.roles.includes(role)) return false;
    if (defect === 'own-rows-only-for-the-first-role' && role !== own.roles[0]) return false;
    return own.operations.includes('read') || own.operations.includes(operation);
  };
  const sees = (entity: SystemEntity, { member, user }: Person, row: Row) =>
    row.organization_id === member.org &&
    (!limited(entity, member.role, 'read') || row.created_by === user.id);
  const shown = ({ organization_id: _hidden, ...row }: Row) => row;

  const checkGuards = (entity: SystemEntity, { member }: Person, ...states: Partial<Row>[]) => {
    for (const { field, values, roles } of ruleOf(entity).guards ?? []) {
      const guarded = defect === 'guard-covers-one-value' ? values.slice(0, 1) : values;
      if (roles.includes(member.role)) continue;
      if (states.some((state) => guarded.includes(state[field] as string))) throw denied();
    }
  };
  const checkBody = (entity: SystemEntity, me: Person, body: Row, before?: Row): Row => {
    only(
      body,
      entity.fields.map(({ name }) => name),
    );
    const next: Row = { ...before, ...body } as Row;
    for (const field of entity.fields) {
      const flow = entity.invariants.find(
        (rule) => rule.kind === 'transitions' && rule.field === field.name,
      );
      const start = flow?.kind === 'transitions' ? flow.initial : field.defaultValue;
      const value = (next[field.name] ??= start ?? null);
      if (value === null && field.required) throw invalid({ [field.name]: 'is required' });
      if (typeof value === 'string' && value.includes('\u0000'))
        throw new Error('cannot store NUL');
      if (field.type === 'enum' && value !== null && !field.values!.includes(value as string))
        throw invalid({ [field.name]: 'is not a value' });
      if (field.type === 'reference' && value !== null && field.name in body) {
        const target = model.entities.find(({ name }) => name === field.references)!;
        const row = rows.get(target.name)!.find(({ id }) => id === value);
        const allowed =
          row !== undefined &&
          (sees(target, me, row) ||
            (before !== undefined &&
              ((defect === 'moved-to-a-hidden-row' && row.organization_id === me.member.org) ||
                (defect === 'moved-to-a-foreign-row' && row.organization_id !== me.member.org))));
        if (!allowed) throw invalid({ [field.name]: 'must reference an existing row' });
      }
      const moved = before === undefined ? value !== start : value !== before[field.name];
      if (flow?.kind === 'transitions' && moved)
        if (!flow.allowed.some(({ from, to }) => from === before?.[field.name] && to === value))
          throw conflict('That change is not allowed.');
    }
    const rest = rows.get(entity.name)!.filter((row) => row !== before);
    const unique = [
      ...entity.fields.filter((field) => field.unique).map(({ name }) => [name]),
      ...entity.invariants.flatMap((rule) =>
        rule.kind === 'unique-together' ? [rule.fields] : [],
      ),
    ];
    for (const names of unique) {
      const everywhere = defect === 'unique-together-for-everyone' && names.length > 1;
      const twin = rest.find(
        (row) =>
          (everywhere || row.organization_id === me.member.org) &&
          names.every((name) => row[name] === next[name]),
      );
      if (twin !== undefined) throw conflict('It exists already.');
    }
    return next;
  };

  const entityRoute = (
    method: string,
    entity: SystemEntity,
    id: string | undefined,
    query: URLSearchParams,
    body: Row,
    me: Person,
  ): Answer => {
    const operations: Record<string, SystemEntity['operations'][number]> =
      id === undefined
        ? { GET: 'list', POST: 'create' }
        : { GET: 'read', PATCH: 'update', DELETE: 'delete' };
    const operation = operations[method];
    if (operation === undefined || !entity.operations.includes(operation)) throw missing();
    if (!ruleOf(entity).allow[operation]!.includes(me.member.role)) throw denied();
    const table = rows.get(entity.name)!;
    if (operation === 'list') {
      const filters = [...query].filter(([name]) => name !== 'limit' && name !== 'offset');
      const open =
        (defect === 'own-rows-lost-with-a-filter' && filters.length > 0) ||
        (defect === 'own-rows-lost-with-an-offset' && query.has('offset'));
      const found = table.filter(
        (row) =>
          (open ? row.organization_id === me.member.org : sees(entity, me, row)) &&
          filters.every(([name, value]) => String(row[name]) === value),
      );
      const from = Number(query.get('offset') ?? 0);
      if (!(from >= 0)) throw invalid({ offset: 'is not a number' });
      const items = found.slice(from, from + Number(query.get('limit') ?? 50)).map(shown);
      return [200, { items, total: found.length }];
    }
    if (operation === 'create') {
      if (defect !== 'guard-not-checked-on-create') checkGuards(entity, me, body);
      const now = new Date().toISOString();
      const row = {
        ...checkBody(entity, me, body),
        id: (ids.row += 1),
        organization_id: me.member.org,
        created_by: me.user.id,
        created_at: now,
        updated_at: now,
      };
      table.push(row);
      return [201, shown(row)];
    }
    const row = table.find(
      (candidate) => String(candidate.id) === id && sees(entity, me, candidate),
    );
    if (row === undefined) throw missing();
    if (operation === 'read') return [200, shown(row)];
    if (limited(entity, me.member.role, operation) && row.created_by !== me.user.id) throw denied();
    if (operation === 'update') {
      checkGuards(entity, me, row, body);
      Object.assign(row, checkBody(entity, me, body, row));
      return [200, shown(row)];
    }
    checkGuards(entity, me, row);
    for (const child of model.entities)
      for (const field of child.fields)
        if (field.references === entity.name)
          if (rows.get(child.name)!.some((item) => item[field.name] === row.id))
            throw conflict('The row is still referenced.');
    table.splice(table.indexOf(row), 1);
    return [204];
  };

  const fromThisApp = (request: IncomingMessage) => {
    const { origin = '', host = '', 'sec-fetch-site': site } = request.headers;
    if (site !== undefined && site !== 'same-origin') return false;
    if (origin !== `https://${host}` && origin !== `http://${host}`) return false;
    return (
      origin.startsWith('https:') ||
      defect === 'plain-http-from-anywhere' ||
      /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/u.test(host)
    );
  };
  const readBody = async (request: IncomingMessage): Promise<Row> => {
    let raw = '';
    for await (const part of request) raw += String(part);
    if (raw === '') return {} as Row;
    try {
      return JSON.parse(raw) as Row;
    } catch {
      throw new Refusal(400, 'MALFORMED_REQUEST', 'The body is not JSON.');
    }
  };

  const answer = async (request: IncomingMessage): Promise<Answer> => {
    const method = request.method === 'HEAD' ? 'GET' : request.method!;
    const url = new URL(request.url!, 'http://app');
    if (method !== 'GET') {
      if (!fromThisApp(request)) throw new Refusal(403, 'FORBIDDEN_ORIGIN', 'Another site.');
      if (method !== 'DELETE' && request.headers['content-type'] !== 'application/json')
        throw new Refusal(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send JSON.');
    }
    const forwarded = proxied ? String(request.headers['x-forwarded-for'] ?? '') : '';
    const address = forwarded === '' ? 'here' : forwarded;
    const open = publicRoutes[`${method} ${url.pathname}`];
    if (open !== undefined) return open(request, await readBody(request), address);
    const me = sessionOf(request);
    if (me === null) throw new Refusal(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    const body = await readBody(request);
    const [, , first = '', second, third] = url.pathname.split('/');
    if (first === 'auth') {
      const route = `${method} /api/auth/${second}${third === undefined ? '' : '/{id}'}`;
      const reply = await accountRoute(route, Number(third), request, body, me);
      if (reply !== undefined) return reply;
    }
    const entity = model.entities.find(({ plural }) => plural === first);
    if (entity === undefined) throw missing();
    return entityRoute(method, entity, second, url.searchParams, body, me);
  };

  const send = (response: ServerResponse, [status, body, headers = {}]: Answer) => {
    response.writeHead(status, { 'content-type': 'application/json', ...headers });
    response.end(body === undefined ? undefined : JSON.stringify(body));
  };
  const server = createServer((request, response) => {
    answer(request).then(
      (reply) => send(response, reply),
      (error: Error) => {
        if (error instanceof Refusal) {
          const { status, code, message, fields, headers } = error;
          return send(response, [status, { error: { code, message, fields } }, headers]);
        }
        const message = defect === 'stack-in-answer' ? String(error.stack) : 'Unexpected error.';
        send(response, [500, { error: { code: 'INTERNAL_ERROR', message } }]);
      },
    );
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const at = server.address();
  if (at === null || typeof at === 'string') throw new Error('no port');
  return {
    url: `http://127.0.0.1:${at.port}`,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
};

/* --- a plan with every shape the checks have to cope with ------------------ */

const roles: readonly AccessRole[] = [
  { name: 'admin', label: 'Administrator' },
  { name: 'auditor', label: 'Auditor' },
  { name: 'member', label: 'Member' },
  { name: 'lead', label: 'Lead' },
];
const all = ['admin', 'auditor', 'member', 'lead'];
const workers = ['admin', 'member', 'lead'];
const entity = (
  name: string,
  operations: SystemEntity['operations'],
  fields: SystemEntity['fields'],
  invariants: SystemEntity['invariants'] = [],
): SystemEntity => ({
  name,
  plural: `${name}s`,
  label: name,
  description: `One ${name}.`,
  fields,
  operations,
  invariants,
  brainstormRefs: ['core-use-cases'],
});
const words = (name: string) => ({ name, label: name, type: 'text', required: true }) as const;
const pointer = (to: string, required = true) =>
  ({
    name: `${to}_id`,
    label: to,
    type: 'reference',
    required,
    references: to,
    onDelete: 'restrict',
  }) as const;

export const oddModel: SystemDataModel = {
  entities: [
    // The first entity cannot be listed, added or changed in the usual ways.
    entity('policy', ['read', 'update'], [words('body')]),
    entity('notice', ['list'], [words('body')]),
    // Only an administrator adds one, and every trip needs one.
    entity(
      'project',
      ['list', 'read', 'create', 'update', 'delete'],
      [{ ...words('title'), unique: true }],
    ),
    // People see only their own trips.
    entity(
      'trip',
      ['list', 'read', 'create', 'update', 'delete'],
      [
        words('goal'),
        { name: 'day', label: 'day', type: 'date', required: true },
        { name: 'far', label: 'far', type: 'boolean', required: true, defaultValue: false },
        {
          name: 'state',
          label: 'state',
          type: 'enum',
          required: true,
          values: ['open', 'sent', 'approved', 'paid'],
          defaultValue: 'open',
        },
        pointer('project'),
      ],
      [
        { kind: 'unique-together', id: 'once', fields: ['goal', 'day'], message: 'Twice.' },
        {
          kind: 'transitions',
          id: 'flow',
          field: 'state',
          initial: 'open',
          allowed: [
            { from: 'open', to: 'sent' },
            { from: 'sent', to: 'approved' },
            { from: 'approved', to: 'paid' },
          ],
          message: 'Not now.',
        },
      ],
    ),
    // A child of a row that only its owner sees, whose own parent only an administrator can add.
    entity('receipt', ['list', 'read', 'create', 'update'], [words('shop'), pointer('trip')]),
    // Never changed, so a value only some may give is given when the row is added.
    entity(
      'vote',
      ['create', 'list'],
      [
        words('reason'),
        {
          name: 'kind',
          label: 'kind',
          type: 'enum',
          required: true,
          values: ['normal', 'official', 'final'],
          defaultValue: 'normal',
        },
      ],
    ),
    entity('signal', ['create'], [words('body'), pointer('project', false)]),
    entity('archive', ['read', 'delete'], [words('body')]),
  ],
  access: {
    roles,
    entities: [
      { entity: 'policy', allow: { read: all, update: ['admin', 'lead'] } },
      { entity: 'notice', allow: { list: all } },
      {
        entity: 'project',
        allow: { list: all, read: all, create: ['admin'], update: ['admin'], delete: ['admin'] },
      },
      {
        entity: 'trip',
        allow: {
          list: all,
          read: all,
          create: workers,
          update: workers,
          delete: ['admin', 'member'],
        },
        ownRows: { roles: ['member', 'lead'], operations: ['read'] },
        guards: [
          {
            id: 'answer',
            field: 'state',
            values: ['approved', 'paid'],
            roles: ['admin'],
            message: 'Ask an administrator.',
          },
        ],
      },
      {
        entity: 'receipt',
        allow: { list: workers, read: workers, create: workers, update: workers },
        ownRows: { roles: ['member', 'lead'], operations: ['read'] },
      },
      {
        entity: 'vote',
        allow: { create: workers, list: all },
        guards: [
          {
            id: 'weight',
            field: 'kind',
            values: ['official', 'final'],
            roles: ['admin', 'lead'],
            message: 'Only a lead.',
          },
        ],
      },
      { entity: 'signal', allow: { create: workers } },
      { entity: 'archive', allow: { read: ['admin'], delete: ['admin'] } },
    ],
    brainstormRefs: ['primary-user', 'constraints-and-boundaries'],
  },
};
