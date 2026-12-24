import { entityAccessFor, type SystemAccess } from '../system-access';
import type { SystemDataModel } from '../system-data-model';
import { AUTH_ROUTES_TS } from './access-routes';
import {
  AUTH_CONFIG_TS,
  AUTH_TABLES_TS,
  GUARD_TS,
  LIMITS_TS,
  PASSWORDS_TS,
  SESSIONS_TS,
} from './access-runtime';
import { jsLiteral, jsString, packageSlug, sqlString } from './naming';

/**
 * The server half of an access contract. An app without the contract never reaches this
 * file, so what it is generated as cannot change here.
 */

/** Replaces one exact passage. A passage that is missing or repeated is a mistake in the generator. */
export const swap = (source: string, from: string, to: string): string => {
  if (source.split(from).length !== 2) throw new Error(`Expected exactly once: ${from}`);
  return source.replace(from, () => to);
};

/** The tables of server/auth/tables.ts, as statements of the first migration. */
export const accessTablesSql = (access: SystemAccess): readonly string[] => {
  const id = '"id" integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY';
  const time = (name: string, rest = ' NOT NULL') => `"${name}" timestamp with time zone${rest}`;
  const now = ' DEFAULT now() NOT NULL';
  const roles = access.roles.map(({ name }) => sqlString(name)).join(', ');
  const roleCheck = (table: string) => `CONSTRAINT "${table}_role_ck" CHECK ("role" IN (${roles}))`;
  const table = (name: string, lines: readonly string[]) =>
    `CREATE TABLE "${name}" (\n  ${lines.join(',\n  ')}\n)`;
  return [
    table('users', [
      id,
      '"email" text NOT NULL CONSTRAINT "users_email_uq" UNIQUE',
      '"name" text NOT NULL',
      '"password_hash" text NOT NULL',
      time('created_at', now),
      time('updated_at', now),
    ]),
    table('organizations', [id, '"name" text NOT NULL', time('created_at', now)]),
    table('memberships', [
      id,
      '"organization_id" integer NOT NULL REFERENCES "organizations" ("id") ON DELETE CASCADE',
      '"user_id" integer NOT NULL CONSTRAINT "memberships_user_uq" UNIQUE REFERENCES "users" ("id") ON DELETE CASCADE',
      '"role" text NOT NULL',
      time('created_at', now),
      'CONSTRAINT "memberships_organization_user_uq" UNIQUE ("organization_id", "user_id")',
      roleCheck('memberships'),
    ]),
    // A session belongs to a membership: when the member is removed, the database ends it.
    table('sessions', [
      id,
      '"token_hash" text NOT NULL CONSTRAINT "sessions_token_uq" UNIQUE',
      '"user_id" integer NOT NULL',
      '"organization_id" integer NOT NULL',
      time('created_at'),
      time('last_seen_at'),
      time('expires_at'),
      'CONSTRAINT "sessions_member_fk" FOREIGN KEY ("organization_id", "user_id") REFERENCES "memberships" ("organization_id", "user_id") ON DELETE CASCADE',
    ]),
    'CREATE INDEX "sessions_member_idx" ON "sessions" ("organization_id", "user_id")',
    'CREATE INDEX "sessions_expires_idx" ON "sessions" ("expires_at")',
    table('invitations', [
      id,
      '"organization_id" integer NOT NULL REFERENCES "organizations" ("id") ON DELETE CASCADE',
      '"email" text NOT NULL',
      '"role" text NOT NULL',
      '"token_hash" text NOT NULL CONSTRAINT "invitations_token_uq" UNIQUE',
      '"created_by" integer NOT NULL REFERENCES "users" ("id")',
      time('created_at', now),
      time('expires_at'),
      time('accepted_at', ''),
      time('revoked_at', ''),
      roleCheck('invitations'),
    ]),
    'CREATE INDEX "invitations_organization_idx" ON "invitations" ("organization_id")',
    table('auth_attempts', [
      '"bucket" text PRIMARY KEY',
      '"count" integer NOT NULL',
      time('window_ends_at'),
    ]),
    'CREATE INDEX "auth_attempts_window_idx" ON "auth_attempts" ("window_ends_at")',
  ];
};

const METHODS = {
  list: 'GET',
  read: 'GET',
  create: 'POST',
  update: 'PATCH',
  delete: 'DELETE',
} as const;

const policyTs = (model: SystemDataModel, access: SystemAccess): string => {
  const rules = model.entities.flatMap((entity) =>
    entity.operations.map((operation) => {
      const one = operation === 'list' || operation === 'create' ? '' : '/{id}';
      const route = `${METHODS[operation]} /api/${entity.plural}${one}`;
      return `  ${jsString(route)}: ${jsLiteral(entityAccessFor(access, entity.name).allow[operation])},`;
    }),
  );
  const own = access.entities.flatMap(({ entity, ownRows }) =>
    ownRows === undefined
      ? []
      : [
          `  ${entity}: { roles: ${jsLiteral(ownRows.roles)}, operations: ${jsLiteral(ownRows.operations)} },`,
        ],
  );
  return [
    '// Generated from the approved access rules. Nothing is allowed unless a line here allows it.',
    '',
    `export const ROLES = ${jsLiteral(access.roles.map(({ name }) => name))} as const;`,
    'export type Role = (typeof ROLES)[number];',
    '',
    "/** 'public' needs no session, 'signed-in' any session, and a list one of its roles. */",
    "export type Rule = 'public' | 'signed-in' | readonly Role[];",
    '',
    'const RULES: Readonly<Record<string, Rule>> = {',
    "  'GET /api/health': 'public',",
    "  'GET /api/openapi.json': 'public',",
    "  'GET /api/auth/session': 'public',",
    "  'POST /api/auth/register': 'public',",
    "  'POST /api/auth/sign-in': 'public',",
    "  'POST /api/auth/invitations/inspect': 'public',",
    "  'POST /api/auth/invitations/accept': 'public',",
    "  'POST /api/auth/sign-out': 'signed-in',",
    "  'POST /api/auth/sign-out-everywhere': 'signed-in',",
    "  'POST /api/auth/password': 'signed-in',",
    "  'GET /api/auth/members': ['admin'],",
    "  'PATCH /api/auth/members/{id}': ['admin'],",
    "  'DELETE /api/auth/members/{id}': ['admin'],",
    "  'GET /api/auth/invitations': ['admin'],",
    "  'POST /api/auth/invitations': ['admin'],",
    "  'DELETE /api/auth/invitations/{id}': ['admin'],",
    ...rules,
    '};',
    '',
    'const PATTERNS = Object.entries(RULES).map(([route, rule]) => {',
    "  const [method = '', path = ''] = route.split(' ');",
    "  return { method, parts: path.split('/'), rule };",
    '});',
    '',
    '/** The rule for a request, or undefined when nobody has decided who may send it. */',
    'export const ruleFor = (method: string, path: string): Rule | undefined => {',
    "  const parts = path.split('/');",
    '  return PATTERNS.find(',
    '    (pattern) =>',
    '      pattern.method === method &&',
    '      pattern.parts.length === parts.length &&',
    "      pattern.parts.every((part, index) => part === parts[index] || (part === '{id}' && parts[index] !== '')),",
    '  )?.rule;',
    '};',
    '',
    "type OwnRowOperation = 'read' | 'update' | 'delete';",
    'interface OwnRows {',
    '  readonly roles: readonly Role[];',
    '  readonly operations: readonly OwnRowOperation[];',
    '}',
    '',
    '/** Roles that work only with rows they created. */',
    'const OWN_ROWS: Readonly<Record<string, OwnRows>> = {',
    ...own,
    '};',
    '',
    '/** A row that cannot be read cannot be changed or deleted either. */',
    'export const limitedToOwnRows = (role: Role, entity: string, operation: OwnRowOperation): boolean => {',
    '  const rule = OWN_ROWS[entity];',
    '  if (rule === undefined || !rule.roles.includes(role)) return false;',
    "  return rule.operations.includes(operation) || rule.operations.includes('read');",
    '};',
    '',
  ].join('\n');
};

export const accessServerFiles = (
  model: SystemDataModel,
  access: SystemAccess,
  projectId: string,
): readonly { readonly path: string; readonly content: string }[] => [
  { path: 'server/auth/config.ts', content: AUTH_CONFIG_TS },
  { path: 'server/auth/guard.ts', content: GUARD_TS },
  { path: 'server/auth/limits.ts', content: LIMITS_TS },
  { path: 'server/auth/passwords.ts', content: PASSWORDS_TS },
  { path: 'server/auth/policy.ts', content: policyTs(model, access) },
  { path: 'server/auth/routes.ts', content: AUTH_ROUTES_TS },
  {
    path: 'server/auth/sessions.ts',
    content: swap(SESSIONS_TS, '__COOKIE__', jsString(`${packageSlug(projectId)}-session`)),
  },
  { path: 'server/auth/tables.ts', content: AUTH_TABLES_TS },
];

/** errors.ts with the statuses sign-in needs, response headers, and an answer for a lost race. */
export const accessErrors = (source: string): string =>
  (
    [
      [
        '400 | 404 | 409 | 422 | 500 | 503',
        '400 | 401 | 403 | 404 | 409 | 415 | 422 | 429 | 500 | 503',
      ],
      [
        '  readonly fields: FieldErrors | undefined;\n',
        '  readonly fields: FieldErrors | undefined;\n  readonly headers: Record<string, string>;\n',
      ],
      [
        'message: string, fields?: FieldErrors) {\n    super',
        'message: string, fields?: FieldErrors, headers: Record<string, string> = {}) {\n    super',
      ],
      ['    this.fields = fields;\n', '    this.fields = fields;\n    this.headers = headers;\n'],
      ['error.fields), error.status);', 'error.fields), error.status, error.headers);'],
      [
        "    case '22001':\n",
        "    case '40P01':\n    case '40001':\n      return new ApiError(409, 'CONFLICT', 'Someone else changed this at the same time. Try again.');\n    case '22001':\n",
      ],
    ] as const
  ).reduce((text, [from, to]) => swap(text, from, to), source);

/** index.ts that hands the connection to the app, which counts attempts by address. */
export const accessIndex = (source: string): string =>
  (
    [
      [
        "import { createApp } from './app.ts';\n",
        "import { createApp } from './app.ts';\nimport type { AppEnv } from './auth/guard.ts';\n",
      ],
      ['(request: Request): Promise', "(request: Request, env: AppEnv['Bindings']): Promise"],
      [
        "startsWith('/api/')) return app.fetch(request);",
        "startsWith('/api/')) return app.fetch(request, env);",
      ],
      ['?? app.fetch(request);', '?? app.fetch(request, env);'],
      [
        'let closing = false;',
        "if (!['127.0.0.1', 'localhost', '::1'].includes(host) && (process.env.APP_ORIGIN ?? '') === '')\n  console.warn('Set APP_ORIGIN to the address people open. Until then, nobody can sign in over plain http from another computer.');\n\nlet closing = false;",
      ],
    ] as const
  ).reduce((text, [from, to]) => swap(text, from, to), source);

export const ACCESS_ENV_EXAMPLE = `
# The one address people open. Set it whenever the app is used from more than this computer:
# without it, plain http is accepted only from this computer.
# APP_ORIGIN=https://app.example.com

# How many proxies in front of the app set X-Forwarded-For and X-Forwarded-Host.
# TRUSTED_PROXIES=1

# Only for an app shown inside a frame of another site, such as a hosted preview. Needs https.
# SESSION_COOKIE=embedded

# How long a session may be idle, how long it lasts at most, and how long an invitation works.
# SESSION_IDLE_SECONDS=28800
# SESSION_MAX_SECONDS=604800
# INVITATION_SECONDS=259200
`;
