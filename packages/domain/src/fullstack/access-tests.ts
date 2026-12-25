import { changeTo, wayTo } from '../rule-support';
import type { AcceptancePredicate, AcceptancePredicateKind } from '../implementation-spec';
import {
  entityAccessFor,
  limitedToOwnRows,
  rolesFor,
  type AccessGuard,
  type SystemAccess,
} from '../system-access';
import type { SystemDataModel, SystemEntity } from '../system-data-model';
import { swap } from './access-server';
import { isTight, needsCare } from './sample-rows';
import { mutableFieldOf, updateValue } from './tests-api';

/** The generated tests of an app with an access contract: one for each auth predicate. */

const lit = (value: unknown): string => JSON.stringify(value);

/**
 * Accounts and the database for tests/helpers.ts. Opening a database takes about a second, and
 * these apps have twice as many tests, so a file opens one and empties it before each test.
 */
const ACCOUNT_HELPERS = String.raw`export const PASSWORD = 'correct horse battery';
const ORIGIN = 'http://localhost';
const ACCOUNT_TABLES = ['users', 'organizations', 'memberships', 'sessions'];
const TABLES = [...ACCOUNT_TABLES, 'invitations', 'auth_attempts', ...ENTITIES.map((entity) => entity.plural)];

let shared: TestContext | null = null;
let people = 0;
afterAll(async () => {
  if (shared === null) return;
  await shared.close();
  await rm(shared.dir, { recursive: true, force: true });
});

const open = async (ctx: TestContext): Promise<void> => {
  process.env.DATA_DIR = ctx.dir;
  const handle = await openDatabase();
  await runMigrations(handle);
  ctx.db = handle.db;
  ctx.app = createApp(handle.db);
  ctx.close = handle.close;
};

const openShared = async (): Promise<TestContext> => {
  const dir = await mkdtemp(join(tmpdir(), 'vpp-test-'));
  const ctx: TestContext = { dir, seq: 0, app: undefined, db: undefined as unknown as Database, cookie: '', role: '', close: async () => {} };
  await open(ctx);
  // Hashing a password takes a moment, so the first administrator signs up once and is put back for each test.
  const first = await signUp(ctx, 'first');
  for (const table of ACCOUNT_TABLES) await ctx.db.execute(sql.raw('create table saved_' + table + ' as select * from ' + table));
  return { ...first, seq: 0 };
};

/** An empty app with one organization, seen by its administrator. */
export const openTestApp = async (): Promise<TestContext> => {
  shared ??= await openShared();
  await shared.db.execute(sql.raw('truncate table ' + TABLES.join(', ') + ' restart identity cascade'));
  for (const table of ACCOUNT_TABLES) {
    await shared.db.execute(sql.raw('insert into ' + table + ' overriding system value select * from saved_' + table));
    await shared.db.execute(sql.raw("select setval(pg_get_serial_sequence('" + table + "', 'id'), 1)"));
  }
  people = 0;
  return { ...shared };
};

export const restartTestApp = async (ctx: TestContext): Promise<void> => {
  await ctx.close();
  await open(ctx);
  shared = { ...ctx, seq: 0 };
};

/** The next test empties the database, so there is nothing to remove here. */
export const disposeTestApp = async (_ctx: TestContext): Promise<void> => {};

const cookieFrom = (response: Response): string => (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

const signedInBy = async (ctx: TestContext, path: string, body: Record<string, unknown>, role: string): Promise<TestContext> => {
  const response = await ctx.app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error('setup: POST ' + path + ' returned ' + response.status + ' ' + (await response.text()));
  people += 1;
  // Sample values are numbered. Each person starts at another number, so theirs never clash.
  return { ...ctx, cookie: cookieFrom(response), role, seq: people * 500 };
};

export const visitor = (ctx: TestContext): TestContext => ({ ...ctx, cookie: '', role: '' });

/** A new organization, seen by its administrator. */
export const signUp = (ctx: TestContext, name: string): Promise<TestContext> =>
  signedInBy(ctx, '/api/auth/register', { organization_name: name, name, email: name + '@example.com', password: PASSWORD }, 'admin');

export const signIn = (ctx: TestContext, name: string, password = PASSWORD): Promise<TestContext> =>
  signedInBy(ctx, '/api/auth/sign-in', { email: name + '@example.com', password }, ctx.role);

/** Someone who joins the organization of admin with an invitation. */
export const addMember = async (admin: TestContext, name: string, role: string): Promise<TestContext> => {
  const invitation = await call(admin, 'POST', '/api/auth/invitations', { email: name + '@example.com', role });
  return signedInBy(admin, '/api/auth/invitations/accept', { token: invitation.body.token, name, password: PASSWORD }, role);
};

`;

/** tests/helpers.ts where every request has a person behind it. */
export const accessHelpers = (source: string, access: SystemAccess, care: boolean): string => {
  const start = source.indexOf('const open = async');
  const end = source.indexOf('export interface Reply {');
  if (start < 0 || end < start) throw new Error('tests/helpers.ts has another shape.');
  const helpers = source.slice(0, start) + ACCOUNT_HELPERS + source.slice(end);
  return adaptHelpers(helpers) + actorHelpers(access, care);
};

const adaptHelpers = (helpers: string): string =>
  (
    [
      [
        "import { cp, mkdtemp, rm } from 'node:fs/promises';\n",
        "import { mkdtemp, rm } from 'node:fs/promises';\n",
      ],
      [
        "import { afterAll, expect } from 'vitest';\n",
        "import { sql } from 'drizzle-orm';\nimport { afterAll, expect } from 'vitest';\n",
      ],
      [
        "import { openDatabase } from '../server/db.ts';\n",
        "import { openDatabase, type Database } from '../server/db.ts';\n",
      ],
      [
        '  invariants: any[];\n}\n',
        '  invariants: any[];\n  /** Roles that can see only the rows they created. */\n  ownReadRoles: string[];\n}\n',
      ],
      [
        '  app: any;\n',
        "  app: any;\n  db: Database;\n  /** Who sends the requests. '' is a visitor. */\n  cookie: string;\n  role: string;\n",
      ],
      [
        '  text: string;\n  body: any;\n}\n',
        '  text: string;\n  body: any;\n  headers: Headers;\n}\n',
      ],
      [
        'headers?: Record<string, string>; body?: string } = { method };\n',
        "headers: Record<string, string>; body?: string } = { method, headers: { origin: ORIGIN } };\n  if (ctx.cookie !== '') init.headers.cookie = ctx.cookie;\n",
      ],
      [
        "  if (rawBody !== undefined) {\n    init.headers = { 'content-type': 'application/json' };\n",
        "  if (rawBody !== undefined) {\n    init.headers['content-type'] = 'application/json';\n",
      ],
      [
        "  } else if (payload !== undefined) {\n    init.headers = { 'content-type': 'application/json' };\n",
        "  } else if (payload !== undefined) {\n    init.headers['content-type'] = 'application/json';\n",
      ],
      [
        '  return { status: response.status, text, body };\n',
        '  return { status: response.status, text, body, headers: response.headers };\n',
      ],
    ] as const
  ).reduce((text, [from, to]) => swap(text, from, to), helpers);

const actorHelpers = (access: SystemAccess, care: boolean): string =>
  [
    '/**',
    ' * A body that actor may send. The rows it points at come from the administrator, except where',
    ' * the actor would not see them.',
    ' */',
    'export const bodyFor = async (actor: TestContext, admin: TestContext, entityName: string): Promise<Record<string, any>> => {',
    '  const parents: Record<string, unknown> = {};',
    '  for (const field of entityNamed(entityName).fields) {',
    "    if (field.type !== 'reference' || !field.required) continue;",
    "    const target = field.references ?? '';",
    '    const maker = entityNamed(target).ownReadRoles.includes(actor.role) ? actor : admin;',
    '    parents[field.name] = (await ' + (care ? 'anyRow' : 'makeRow') + '(maker, target)).id;',
    '  }',
    '  return buildBody(actor, entityName, parents);',
    '};',
    '',
    'export const makeRowAs = async (actor: TestContext, admin: TestContext, entityName: string): Promise<Record<string, any>> => {',
    "  const reply = await call(actor, 'POST', '/api/' + entityNamed(entityName).plural, await bodyFor(actor, admin, entityName));",
    "  if (reply.status !== 201) throw new Error('setup: ' + actor.role + ' could not add ' + entityName + ': ' + reply.status + ' ' + reply.text);",
    '  return reply.body;',
    '};',
    '',
    `export const ROLES: readonly string[] = ${lit(access.roles.map(({ name }) => name))};`,
    '',
  ].join('\n');

export const ownReadRoles = (access: SystemAccess, entity: string): string[] =>
  access.roles
    .map(({ name }) => name)
    .filter((role) => limitedToOwnRows(entityAccessFor(access, entity), role, 'read'));

const path = (entity: SystemEntity): string => lit('/api/' + entity.plural);
const one = (entity: SystemEntity, row: string): string => `${path(entity)} + '/' + ${row}.id`;

/** A change of `row`, written out, or null. Careful helpers work it out from the row itself. */
const patchFor = (entity: SystemEntity, care: boolean): string | null => {
  if (care) return `await changeOf(ctx, ${lit(entity.name)}, row, false)`;
  const field = mutableFieldOf(entity);
  return field === undefined ? null : lit({ [field.name]: updateValue(field) });
};

/** Whether a role can add a row: it needs every row it must point at. */
const canCreate = (
  model: SystemDataModel,
  access: SystemAccess,
  entity: SystemEntity,
  role: string,
): boolean =>
  rolesFor(entityAccessFor(access, entity.name), 'create').includes(role) &&
  entity.fields.every((field) => {
    if (field.type !== 'reference' || !field.required || field.references === entity.name)
      return true;
    const target = model.entities.find(({ name }) => name === field.references)!;
    return (
      !limitedToOwnRows(entityAccessFor(access, target.name), role, 'read') ||
      canCreate(model, access, target, role)
    );
  });

const tenantTest = (entity: SystemEntity, care: boolean): string[] => {
  const patch = patchFor(entity, care);
  const has = (operation: SystemEntity['operations'][number]) =>
    entity.operations.includes(operation);
  const unique = entity.fields.find((field) => field.unique && field.type !== 'reference');
  const reference = entity.fields.find((field) => field.type === 'reference');
  const writes = !care || has('create') || has('update');
  /** Sends a body of the other organization. An entity without `create` takes it as a change. */
  const sends = (body: string): string =>
    care
      ? 'await submit(other, ' + lit(entity.name) + ', ' + body + ')'
      : "await call(other, 'POST', " + path(entity) + ', ' + body + ')';
  return [
    'const row = await makeRow(ctx, ' +
      lit(entity.name) +
      (care && unique !== undefined ? ', {}, [' + lit(unique.name) + ']' : '') +
      ');',
    "const other = await signUp(ctx, 'other');",
    ...(has('read')
      ? [
          "expect((await call(other, 'GET', " + one(entity, 'row') + ')).status).toBe(404);',
          "expect((await call(ctx, 'GET', " + one(entity, 'row') + ')).status).toBe(200);',
        ]
      : []),
    ...(has('list')
      ? [
          "const listed = await call(other, 'GET', " + path(entity) + ');',
          'expect(listed.body).toEqual({ items: [], total: 0 });',
        ]
      : []),
    ...(has('update') && patch !== null
      ? [
          "expect((await call(other, 'PATCH', " +
            one(entity, 'row') +
            ', ' +
            patch +
            ')).status).toBe(404);',
        ]
      : []),
    ...(has('delete')
      ? ["expect((await call(other, 'DELETE', " + one(entity, 'row') + ')).status).toBe(404);']
      : []),
    ...(has('read')
      ? ["expect((await call(ctx, 'GET', " + one(entity, 'row') + ')).body).toEqual(row);']
      : []),
    ...(reference === undefined || !writes
      ? []
      : [
          'const foreign = await ' +
            (care ? 'anyRow' : 'makeRow') +
            '(ctx, ' +
            lit(reference.references) +
            ');',
          'const pointing = await buildBody(other, ' +
            lit(entity.name) +
            ', { ' +
            lit(reference.name) +
            ': foreign.id });',
          'const refused = ' + sends('pointing') + ';',
          'expect(refused.status).toBe(422);',
          'expect(typeof refused.body.error.fields[' + lit(reference.name) + "]).toBe('string');",
        ]),
    ...(unique === undefined || !writes
      ? []
      : [
          '// A value that must be unique is unique in one organization, not in all of them.',
          'const same = await buildBody(other, ' +
            lit(entity.name) +
            ', { ' +
            lit(unique.name) +
            ': row[' +
            lit(unique.name) +
            '] });',
          'expect((' + sends('same') + ').status).toBe(201);',
        ]),
  ];
};

const roleTest = (
  model: SystemDataModel,
  access: SystemAccess,
  entity: SystemEntity,
  care: boolean,
): string[] => {
  const rule = entityAccessFor(access, entity.name);
  const patch = patchFor(entity, care);
  // The plan may name the operations in any order, but a deleted row can no longer be changed.
  const last = (operation: string): number => (operation === 'delete' ? 1 : 0);
  const operations = [...entity.operations].sort((left, right) => last(left) - last(right));
  const lines: string[] = [];
  for (const { name: role } of access.roles.filter(({ name }) => name !== 'admin')) {
    const allowed = (operation: SystemEntity['operations'][number]) =>
      rolesFor(rule, operation).includes(role);
    lines.push('{', `  const actor = await addMember(ctx, ${lit(role)}, ${lit(role)});`);
    const tight = care && isTight(entity);
    // Where only a few rows fit, one of an earlier role serves as well.
    lines.push(
      tight
        ? `  const row = await anyRow(ctx, ${lit(entity.name)});`
        : '  const row = await makeRow(ctx, ' + lit(entity.name) + ');',
    );
    const expects = (request: string, status: number) =>
      lines.push(`  expect((await call(actor, ${request})).status).toBe(${status});`);
    for (const operation of operations) {
      const refused = !allowed(operation);
      if (operation === 'list') expects(`'GET', ${path(entity)}`, refused ? 403 : 200);
      if (operation === 'create') {
        if (refused)
          expects(`'POST', ${path(entity)}, await buildBody(ctx, ${lit(entity.name)})`, 403);
        else if (canCreate(model, access, entity, role) && tight)
          lines.push(
            `  expect([201, 409]).toContain((await call(actor, 'POST', ${path(entity)}, await bodyFor(actor, ctx, ${lit(entity.name)}))).status);`,
          );
        else if (canCreate(model, access, entity, role))
          expects(`'POST', ${path(entity)}, await bodyFor(actor, ctx, ${lit(entity.name)})`, 201);
      }
      // What a role may do only with its own rows has a test of its own.
      if (operation === 'list' || operation === 'create') continue;
      if (!refused && limitedToOwnRows(rule, role, operation)) continue;
      if (operation === 'read') expects(`'GET', ${one(entity, 'row')}`, refused ? 403 : 200);
      if (operation === 'update' && patch !== null)
        expects(`'PATCH', ${one(entity, 'row')}, ${patch}`, refused ? 403 : 200);
      if (operation === 'delete') expects(`'DELETE', ${one(entity, 'row')}`, refused ? 403 : 204);
    }
    lines.push('}');
  }
  return lines;
};

/** The role an own-rows test plays: one that is limited and can add a row. */
export const ownRowsActor = (
  model: SystemDataModel,
  access: SystemAccess,
  entity: SystemEntity,
): string | undefined =>
  entityAccessFor(access, entity.name).ownRows?.roles.find((role) =>
    canCreate(model, access, entity, role),
  );

const ownRowsTest = (
  access: SystemAccess,
  entity: SystemEntity,
  role: string,
  care: boolean,
): string[] => {
  const rule = entityAccessFor(access, entity.name);
  const patch = patchFor(entity, care);
  const hidden = limitedToOwnRows(rule, role, 'read');
  const allowed = (operation: SystemEntity['operations'][number]) =>
    entity.operations.includes(operation) && rolesFor(rule, operation).includes(role);
  const theirs = `{ status: ${hidden ? 404 : 403} }`;
  return [
    `const owner = await addMember(ctx, 'owner', ${lit(role)});`,
    `const other = await addMember(ctx, 'colleague', ${lit(role)});`,
    `const row = await makeRowAs(owner, ctx, ${lit(entity.name)});`,
    ...(hidden && allowed('read')
      ? [
          `expect(await call(other, 'GET', ${one(entity, 'row')})).toMatchObject({ status: 404 });`,
          `expect(await call(owner, 'GET', ${one(entity, 'row')})).toMatchObject({ status: 200 });`,
        ]
      : []),
    ...(hidden && allowed('list')
      ? [
          `expect((await call(other, 'GET', ${path(entity)})).body).toEqual({ items: [], total: 0 });`,
          `expect((await call(owner, 'GET', ${path(entity)})).body.total).toBe(1);`,
        ]
      : []),
    ...(allowed('update') && patch !== null && limitedToOwnRows(rule, role, 'update')
      ? [
          `expect(await call(other, 'PATCH', ${one(entity, 'row')}, ${patch})).toMatchObject(${theirs});`,
          `expect(await call(owner, 'PATCH', ${one(entity, 'row')}, ${patch})).toMatchObject({ status: 200 });`,
        ]
      : []),
    ...(allowed('delete') && limitedToOwnRows(rule, role, 'delete')
      ? [
          `expect(await call(other, 'DELETE', ${one(entity, 'row')})).toMatchObject(${theirs});`,
          `expect(await call(owner, 'DELETE', ${one(entity, 'row')})).toMatchObject({ status: 204 });`,
        ]
      : []),
  ];
};

const guardTest = (
  model: SystemDataModel,
  access: SystemAccess,
  entity: SystemEntity,
  guard: AccessGuard,
  care: boolean,
): string[] => {
  const rule = entityAccessFor(access, entity.name);
  const refusedRoles = access.roles.map(({ name }) => name).filter((r) => !guard.roles.includes(r));
  const role =
    refusedRoles.find((name) => rolesFor(rule, 'update').includes(name)) ?? refusedRoles[0];
  const steps = wayTo(entity, guard.field, guard.values);
  const change = (value: string) => lit(changeTo(entity, guard.field, value));
  if (role === undefined)
    return ['expect(ROLES.length).toBeGreaterThan(0); // Every role may do this.'];
  const actor = `const actor = await addMember(ctx, 'outsider', ${lit(role)});`;
  const name = lit(entity.name);
  if (care && !entity.operations.includes('create') && steps === null)
    return [
      actor,
      `const row = await makeRow(ctx, ${name});`,
      `expect([403, 404]).toContain((await call(actor, 'PATCH', ${one(entity, 'row')}, { ${lit(guard.field)}: ${lit(guard.values[0])} })).status);`,
    ];
  if (care && (!entity.operations.includes('update') || steps === null))
    return [
      actor,
      `const body = await buildBody(ctx, ${name}, { ${lit(guard.field)}: ${lit(guard.values[0])} });`,
      `expect((await call(actor, 'POST', ${path(entity)}, body)).status).toBe(403);`,
    ];
  if (!entity.operations.includes('update') || steps === null)
    return [
      actor,
      `const body = { ...(await buildBody(ctx, ${lit(entity.name)})), ...${change(guard.values[0]!)} };`,
      `expect((await call(actor, 'POST', ${path(entity)}, body)).status).toBe(403);`,
    ];
  const patch = patchFor(entity, care);
  const last = steps.at(-1)!;
  const maker = canCreate(model, access, entity, role)
    ? `await makeRowAs(actor, ctx, ${lit(entity.name)})`
    : `await makeRow(ctx, ${lit(entity.name)})`;
  // A role that cannot see the row at all is told that it does not exist.
  const refused = '.toSatisfy((status: number) => status === 403 || status === 404)';
  if (care)
    return [
      actor,
      `const start = ${maker};`,
      `let row = await advance(ctx, ${name}, start, ${lit(guard.field)}, ${lit(steps.slice(0, -1))});`,
      `const change = await stateChange(ctx, ${name}, row, ${lit(guard.field)}, ${lit(last)});`,
      `expect((await call(actor, 'PATCH', ${one(entity, 'row')}, change)).status)${refused};`,
      `const reply = await call(ctx, 'PATCH', ${one(entity, 'row')}, change);`,
      'expect(reply.status).toBe(200);',
      'row = reply.body;',
      `expect((await call(actor, 'PATCH', ${one(entity, 'row')}, ${patch!})).status)${refused};`,
      ...(entity.operations.includes('delete')
        ? [`expect((await call(actor, 'DELETE', ${one(entity, 'row')})).status)${refused};`]
        : []),
      `expect((await readBack(ctx, ${name}, row.id)).body).toEqual(row);`,
    ];
  return [
    actor,
    `const row = ${maker};`,
    ...steps
      .slice(0, -1)
      .map(
        (value) =>
          `expect((await call(ctx, 'PATCH', ${one(entity, 'row')}, ${change(value)})).status).toBe(200);`,
      ),
    `expect((await call(actor, 'PATCH', ${one(entity, 'row')}, ${change(last)})).status)${refused};`,
    `expect((await call(ctx, 'PATCH', ${one(entity, 'row')}, ${change(last)})).status).toBe(200);`,
    ...(patch === null
      ? []
      : [
          `expect((await call(actor, 'PATCH', ${one(entity, 'row')}, ${patch})).status)${refused};`,
        ]),
    ...(entity.operations.includes('delete')
      ? [`expect((await call(actor, 'DELETE', ${one(entity, 'row')})).status)${refused};`]
      : []),
    ...(entity.operations.includes('read')
      ? [
          `expect((await call(ctx, 'GET', ${one(entity, 'row')})).body[${lit(guard.field)}]).toBe(${lit(last)});`,
        ]
      : []),
  ];
};

/** Tests that are the same for every app: accounts, sessions, invitations and members. */
const FIXED: Readonly<Record<string, string>> = {
  'auth-registration:account': String.raw`const admin = await signUp(ctx, 'founder');
const session = await call(admin, 'GET', '/api/auth/session');
expect(session.body.session.role).toBe('admin');
expect(session.body.session.organization.name).toBe('founder');
const members = await call(admin, 'GET', '/api/auth/members');
expect(members.body.items.map((member: any) => member.email)).toEqual(['founder@example.com']);
const again = await call(visitor(ctx), 'POST', '/api/auth/register', { organization_name: 'Second', name: 'Someone', email: 'FOUNDER@example.com', password: PASSWORD });
expect(again.status).toBe(409);
const organizations = await ctx.db.execute(sql.raw("select count(*)::int as total from organizations where name = 'Second'"));
expect((organizations as any).rows[0].total).toBe(0);
const short = await call(visitor(ctx), 'POST', '/api/auth/register', { organization_name: 'Third', name: 'Someone', email: 'third@example.com', password: 'short' });
expect(short.status).toBe(422);
const stored = JSON.stringify((await ctx.db.execute(sql.raw('select * from users, sessions'))) as any);
expect(stored).not.toContain(PASSWORD);
expect(stored).not.toContain(admin.cookie.split('=')[1]);`,
  'auth-sign-in:account': String.raw`const anyone = visitor(ctx);
const wrong = await call(anyone, 'POST', '/api/auth/sign-in', { email: 'first@example.com', password: 'not the password' });
const unknown = await call(anyone, 'POST', '/api/auth/sign-in', { email: 'nobody@example.com', password: 'not the password' });
expect(wrong.status).toBe(401);
expect(unknown.status).toBe(401);
expect(unknown.body).toEqual(wrong.body);
const right = await call(ctx, 'POST', '/api/auth/sign-in', { email: ' First@Example.com ', password: PASSWORD });
expect(right.status).toBe(200);
const cookie = right.headers.get('set-cookie') ?? '';
expect(cookie).toContain('HttpOnly');
expect(cookie).toContain('SameSite=Strict');
expect(cookie).not.toContain(ctx.cookie.split('=')[1]);
// The session this browser had before is gone.
expect((await call(ctx, 'GET', '/api/auth/members')).status).toBe(401);`,
  'auth-session:sign-out': String.raw`const second = await signIn(ctx, 'first');
expect((await call(second, 'POST', '/api/auth/sign-out', {})).status).toBe(204);
expect((await call(second, 'GET', '/api/auth/members')).status).toBe(401);
expect((await call(ctx, 'GET', '/api/auth/members')).status).toBe(200);`,
  'auth-session:everywhere': String.raw`const second = await signIn(visitor(ctx), 'first');
expect((await call(second, 'GET', '/api/auth/members')).status).toBe(200);
expect((await call(ctx, 'POST', '/api/auth/sign-out-everywhere', {})).status).toBe(204);
expect((await call(second, 'GET', '/api/auth/members')).status).toBe(401);
expect((await call(ctx, 'GET', '/api/auth/members')).status).toBe(401);`,
  'auth-session:password': String.raw`const second = await signIn(visitor(ctx), 'first');
const wrong = await call(ctx, 'POST', '/api/auth/password', { current_password: 'not the password', new_password: 'another long password' });
expect(wrong.status).toBe(422);
const changed = await call(ctx, 'POST', '/api/auth/password', { current_password: PASSWORD, new_password: 'another long password' });
expect(changed.status).toBe(204);
expect((await call(second, 'GET', '/api/auth/members')).status).toBe(401);
expect((await call(ctx, 'GET', '/api/auth/members')).status).toBe(401);
const cookie = (changed.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
expect((await call({ ...ctx, cookie }, 'GET', '/api/auth/members')).status).toBe(200);
await expect(signIn(visitor(ctx), 'first')).rejects.toThrow('401');
await signIn(visitor(ctx), 'first', 'another long password');`,
  'auth-session:expiry': String.raw`const second = await signIn(visitor(ctx), 'first');
await ctx.db.execute(sql.raw("update sessions set last_seen_at = now() - interval '9 hours' where id = (select max(id) from sessions)"));
expect((await call(second, 'GET', '/api/auth/members')).status).toBe(401);
expect((await call(ctx, 'GET', '/api/auth/members')).status).toBe(200);
await ctx.db.execute(sql.raw("update sessions set expires_at = now() - interval '1 second'"));
expect((await call(ctx, 'GET', '/api/auth/members')).status).toBe(401);`,
  'auth-csrf:origin': String.raw`const send = (headers: Record<string, string>, method = 'POST') =>
  ctx.app.request('/api/auth/sign-out-everywhere', { method, headers: { cookie: ctx.cookie, 'content-type': 'application/json', ...headers }, body: '{}' });
const home = 'http://localhost';
expect((await send({ origin: 'https://evil.example' })).status).toBe(403);
expect((await send({ origin: 'null' })).status).toBe(403);
expect((await send({})).status).toBe(403);
expect((await send({ origin: home + '.evil.example' })).status).toBe(403);
expect((await send({ origin: home, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
expect((await send({ origin: home, 'sec-fetch-site': 'same-site' })).status).toBe(403);
expect((await send({ origin: home, 'content-type': 'text/plain' })).status).toBe(415);
expect((await send({ origin: home, 'content-type': 'application/json;text/plain' })).status).toBe(415);
// Without APP_ORIGIN, plain http counts only on this computer.
const at = (address: string) =>
  ctx.app.request(address + '/api/auth/sign-in', { method: 'POST', headers: { origin: address, 'content-type': 'application/json' }, body: JSON.stringify({ email: 'first@example.com', password: PASSWORD }) });
expect((await at('http://app.example')).status).toBe(403);
expect((await at('http://192.168.1.5:3000')).status).toBe(403);
expect((await at('http://localhost.evil.example')).status).toBe(403);
expect((await at('http://127.0.0.1:3000')).status).toBe(200);
expect((await at('https://app.example')).status).toBe(200);
expect((await call(ctx, 'GET', '/api/auth/members')).status).toBe(200);
expect((await send({ origin: home, 'sec-fetch-site': 'same-origin' })).status).toBe(204);`,
  'auth-rate-limit:sign-in': String.raw`const anyone = visitor(ctx);
const attempt = (email: string, password: string) => call(anyone, 'POST', '/api/auth/sign-in', { email, password });
for (const [others, email] of ['first@example.com', 'nobody@example.com'].entries()) {
  // The first two are real. The next seven are counted without the time that hashing takes.
  for (let count = 0; count < 2; count += 1) expect((await attempt(email, 'not the password')).status).toBe(401);
  await ctx.db.execute(sql.raw('update auth_attempts set count = 9 where count = 2'));
  expect((await attempt(email, 'not the password')).status).toBe(401);
  const refused = await attempt(email, 'not the password');
  expect(refused.status).toBe(429);
  expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
  // What this address is refused does not count for the account, which other addresses share.
  const spared = await ctx.db.execute(sql.raw('select count(*)::int as total from auth_attempts where count = 10'));
  expect((spared as any).rows[0].total).toBe(others + 1);
}
expect((await attempt('first@example.com', PASSWORD)).status).toBe(429);
// The count is in the database: a new process still knows it.
expect((await createApp(ctx.db).request('/api/auth/sign-in', { method: 'POST', headers: { origin: 'http://localhost', 'content-type': 'application/json' }, body: JSON.stringify({ email: 'first@example.com', password: PASSWORD }) })).status).toBe(429);
await ctx.db.execute(sql.raw("update auth_attempts set window_ends_at = now() - interval '1 second'"));
expect((await attempt('first@example.com', PASSWORD)).status).toBe(200);`,
  'auth-required:routes': String.raw`const anyone = visitor(ctx);
const document = (await call(anyone, 'GET', '/api/openapi.json')).body;
const open = ['GET /api/health', 'GET /api/auth/session', 'POST /api/auth/register', 'POST /api/auth/sign-in', 'POST /api/auth/invitations/inspect', 'POST /api/auth/invitations/accept'];
const answers: string[] = [];
for (const [path, methods] of Object.entries<any>(document.paths))
  for (const method of Object.keys(methods)) {
    const route = method.toUpperCase() + ' ' + path;
    if (open.includes(route)) continue;
    const reply = await call(anyone, method.toUpperCase(), path.replace('{id}', '1'), method === 'get' || method === 'delete' ? undefined : {});
    if (reply.status !== 401) answers.push(route + ' answered ' + reply.status);
  }
expect(answers).toEqual([]);
// A route somebody adds without deciding who may use it stays closed, also for an administrator.
const app: any = createApp(ctx.db);
app.get('/api/added-later', (c: any) => c.text('open'));
expect((await call({ ...anyone, app }, 'GET', '/api/added-later')).status).toBe(401);
expect((await call({ ...ctx, app }, 'GET', '/api/added-later')).status).toBe(404);`,
  'auth-invitation:single-use': String.raw`const invitation = (await call(ctx, 'POST', '/api/auth/invitations', { email: 'new@example.com', role: 'member' })).body;
expect(JSON.stringify((await call(ctx, 'GET', '/api/auth/invitations')).body)).not.toContain(invitation.token);
expect(JSON.stringify((await ctx.db.execute(sql.raw('select * from invitations'))) as any)).not.toContain(invitation.token);
const accept = () => call(visitor(ctx), 'POST', '/api/auth/invitations/accept', { token: invitation.token, name: 'New', password: PASSWORD });
const replies = await Promise.all([accept(), accept(), accept()]);
expect(replies.filter((reply) => reply.status === 201).length).toBe(1);
expect((await accept()).status).toBe(404);
const joined = replies.find((reply) => reply.status === 201);
expect(joined?.body.role).toBe('member');
expect(joined?.body.organization.name).toBe('first');
expect((await call(ctx, 'GET', '/api/auth/members')).body.total).toBe(2);`,
  'auth-invitation:expiry': String.raw`const invite = async (name: string) => (await call(ctx, 'POST', '/api/auth/invitations', { email: name + '@example.com', role: 'member' })).body;
const accept = (token: string) => call(visitor(ctx), 'POST', '/api/auth/invitations/accept', { token, name: 'New', password: PASSWORD });
const cancelled = await invite('cancelled');
const outsider = await signUp(ctx, 'outsider');
expect((await call(outsider, 'DELETE', '/api/auth/invitations/' + cancelled.id)).status).toBe(404);
expect((await call(ctx, 'DELETE', '/api/auth/invitations/' + cancelled.id)).status).toBe(204);
const refused = await accept(cancelled.token);
expect(refused.status).toBe(404);
const expired = await invite('expired');
await ctx.db.execute(sql.raw("update invitations set expires_at = now() - interval '1 second'"));
expect((await accept(expired.token)).body).toEqual(refused.body);
expect((await accept('made-up')).body).toEqual(refused.body);
const replaced = await invite('twice');
const latest = await invite('twice');
expect((await accept(replaced.token)).status).toBe(404);
expect((await accept(latest.token)).status).toBe(201);`,
  'auth-member:role': String.raw`const person = await addMember(ctx, 'person', 'member');
expect((await call(person, 'GET', '/api/auth/members')).status).toBe(403);
const members = (await call(ctx, 'GET', '/api/auth/members')).body.items;
const id = members.find((member: any) => member.email === 'person@example.com').id;
const outsider = await signUp(ctx, 'outsider');
expect((await call(outsider, 'PATCH', '/api/auth/members/' + id, { role: 'admin' })).status).toBe(404);
expect((await call(person, 'PATCH', '/api/auth/members/' + id, { role: 'admin' })).status).toBe(403);
expect((await call(ctx, 'PATCH', '/api/auth/members/' + id, { role: 'admin' })).status).toBe(200);
expect((await call(person, 'GET', '/api/auth/members')).status).toBe(401);
const again = await signIn(visitor(ctx), 'person');
expect((await call(again, 'GET', '/api/auth/members')).status).toBe(200);`,
  'auth-member:removal': String.raw`const person = await addMember(ctx, 'person', 'member');
const id = (await call(ctx, 'GET', '/api/auth/members')).body.items.find((member: any) => member.email === 'person@example.com').id;
const outsider = await signUp(ctx, 'outsider');
expect((await call(outsider, 'DELETE', '/api/auth/members/' + id)).status).toBe(404);
expect((await call(ctx, 'DELETE', '/api/auth/members/' + id)).status).toBe(204);
expect((await call(person, 'POST', '/api/auth/sign-out', {})).status).toBe(401);
await expect(signIn(visitor(ctx), 'person')).rejects.toThrow('403');
// Invited again, the person comes back with the password they had.
const back = await addMember(ctx, 'person', 'member');
expect((await call(back, 'GET', '/api/auth/session')).body.session.role).toBe('member');`,
  'auth-last-admin:organization': String.raw`const second = await addMember(ctx, 'second', 'admin');
const items = (await call(ctx, 'GET', '/api/auth/members')).body.items;
const idOf = (name: string) => items.find((member: any) => member.email === name + '@example.com').id;
// Each removes the other at the same moment.
await Promise.all([
  call(ctx, 'DELETE', '/api/auth/members/' + idOf('second')),
  call(second, 'PATCH', '/api/auth/members/' + idOf('first'), { role: 'member' }),
]);
const left = await ctx.db.execute(sql.raw("select user_id, id from memberships where role = 'admin'"));
expect((left as any).rows.length).toBe(1);
const last = (left as any).rows[0].id;
const admin = last === idOf('first') ? ctx : second;
expect((await call(admin, 'DELETE', '/api/auth/members/' + last)).status).toBe(409);
expect((await call(admin, 'PATCH', '/api/auth/members/' + last, { role: 'member' })).status).toBe(409);`,
};

/** The body of the test for one auth predicate, or null when the predicate does not resolve. */
export const authTestLines = (
  model: SystemDataModel,
  predicate: AcceptancePredicate,
): readonly string[] | null => {
  const fixed = FIXED[`${predicate.kind}:${predicate.target}`];
  if (fixed !== undefined) return fixed.split('\n');
  const { access } = model;
  const [name, guardId] = predicate.target.split('.');
  const entity = model.entities.find((candidate) => candidate.name === name);
  if (entity === undefined || access === undefined) return null;
  const care = needsCare(model);
  if (predicate.kind === 'auth-tenant') return tenantTest(entity, care);
  if (predicate.kind === 'auth-role') return roleTest(model, access, entity, care);
  if (predicate.kind === 'auth-own-rows') {
    const role = ownRowsActor(model, access, entity);
    return role === undefined ? null : ownRowsTest(access, entity, role, care);
  }
  const guard = entityAccessFor(access, entity.name).guards?.find(({ id }) => id === guardId);
  return predicate.kind === 'auth-guard' && guard !== undefined
    ? guardTest(model, access, entity, guard, care)
    : null;
};

export const isAuthKind = (kind: AcceptancePredicateKind): boolean => kind.startsWith('auth-');

/** What tests/ui.test.tsx needs so that its other tests run as a signed-in administrator. */
export const UI_SESSION = String.raw`const ADMIN: Session = {
  user: { id: 1, name: 'Test Admin', email: 'admin@example.com' },
  organization: { id: 1, name: 'Test organization' },
  role: 'admin',
};

interface Sent {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

/** A stand-in for the account routes. It is signed in once one of them has said so. */
const accountApi = (signedIn: boolean) => {
  let session: Session | null = signedIn ? ADMIN : null;
  const sent: Sent[] = [];
  const answer = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const path = new URL(String(input), 'http://app.test').pathname;
    const method = init?.method ?? 'GET';
    if (method !== 'GET') sent.push({ method, path, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
    if (path === '/api/auth/session') return jsonResponse({ session });
    if (path === '/api/auth/invitations/inspect') return jsonResponse({ organization_name: 'Test organization', email: 'new@example.com', role: 'member' });
    if (path === '/api/auth/invitations' && method === 'POST') return jsonResponse({ id: 1, email: 'new@example.com', role: 'member', token: 'the-token' });
    if (path === '/api/auth/sign-out') session = null;
    else if (method === 'POST') session = ADMIN;
    if (path === '/api/auth/sign-out') return new Response(null, { status: 204 });
    return jsonResponse(method === 'POST' ? ADMIN : { items: [], total: 0 });
  };
  return { answer, sent };
};

const openAt = (path: string, api: { answer: (input: unknown, init?: RequestInit) => Promise<Response> }, session: Session | null) => {
  const spy = vi.fn(api.answer);
  vi.stubGlobal('fetch', spy);
  setSession(session);
  window.history.pushState({}, '', path);
  return { ...render(<App />), spy };
};

const fill = (container: HTMLElement, id: string, values: Record<string, string>): HTMLFormElement => {
  const form = container.querySelector<HTMLFormElement>('form[data-form="' + id + '"]');
  if (form === null) throw new Error('The form ' + id + ' is not on the page.');
  for (const [label, value] of Object.entries(values)) fireEvent.change(within(form).getByLabelText(label), { target: { value } });
  return form;
};
`;

const UI_TESTS: Readonly<Record<string, string>> = {
  'sign-in': String.raw`const { container, spy } = openAt('/', accountApi(false), null);
expect(container.querySelector('form[data-form="sign-in"]')).not.toBeNull();
expect(container.querySelector('main[data-screen]')).toBeNull();
expect(urlsOf(spy)).toEqual([]);
fireEvent.submit(fill(container, 'sign-in', { Email: 'admin@example.com', Password: 'a long password' }));
await waitFor(() => expect(container.querySelector('main[data-screen]')).not.toBeNull());`,
  'sign-up': String.raw`const api = accountApi(false);
const { container } = openAt('/auth/sign-up', api, null);
fireEvent.submit(fill(container, 'sign-up', { Organization: 'Acme', 'Your name': 'Ada', Email: 'ada@example.com', Password: 'a long password' }));
await waitFor(() => expect(container.querySelector('main[data-screen]')).not.toBeNull());
expect(api.sent).toEqual([
  { method: 'POST', path: '/api/auth/register', body: { organization_name: 'Acme', name: 'Ada', email: 'ada@example.com', password: 'a long password' } },
]);
expect(window.location.pathname).toBe('/');`,
  'sign-out': String.raw`const api = accountApi(true);
const { container, getByText } = openAt('/', api, ADMIN);
fireEvent.click(getByText('Sign out'));
await waitFor(() => expect(container.querySelector('form[data-form="sign-in"]')).not.toBeNull());
expect(api.sent.map(({ path }) => path)).toEqual(['/api/auth/sign-out']);
expect(container.querySelector('main[data-screen]')).toBeNull();`,
  'accept-invite': String.raw`const api = accountApi(false);
const { container } = openAt('/auth/join#the-token', api, null);
await waitFor(() => expect(container.querySelector('form[data-form="join"]')).not.toBeNull());
expect(container.textContent).toContain('new@example.com');
fireEvent.submit(fill(container, 'join', { 'Your name': 'New', Password: 'a long password' }));
await waitFor(() => expect(container.querySelector('main[data-screen]')).not.toBeNull());
expect(api.sent.at(-1)).toEqual({ method: 'POST', path: '/api/auth/invitations/accept', body: { name: 'New', password: 'a long password', token: 'the-token' } });`,
  members: String.raw`const api = accountApi(true);
const { container } = openAt('/auth/members', api, ADMIN);
await waitFor(() => expect(container.textContent).toContain('No invitations yet.'));
fireEvent.submit(fill(container, 'invite', { Email: 'new@example.com', Role: 'member' }));
await waitFor(() => expect(container.querySelector<HTMLInputElement>('input[readonly]')?.value).toBe(window.location.origin + '/auth/join#the-token'));
expect(api.sent).toEqual([{ method: 'POST', path: '/api/auth/invitations', body: { email: 'new@example.com', role: 'member' } }]);
cleanup();
const { container: plain, spy } = openAt('/auth/members', accountApi(true), { ...ADMIN, role: 'member' });
expect(plain.querySelector('form')).toBeNull();
expect(urlsOf(spy)).toEqual([]);`,
};

export const uiAuthTest = (predicate: AcceptancePredicate): string | null => {
  const body = UI_TESTS[predicate.target];
  if (body === undefined) return null;
  return [
    `  it(${lit(`[${predicate.id}] ${predicate.statement}`)}, async () => {`,
    ...body.split('\n').map((line) => '    ' + line),
    '  }, 60000);',
  ].join('\n');
};
