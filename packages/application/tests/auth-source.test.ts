import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SystemDataModel } from '@vibeproductpal/domain';
import { authSourceFindings } from '../src/acceptance/auth-source.mjs';
import { generatedApp } from './generated-app-fixture';

const { spec, files } = generatedApp('claimwell');
const good = Object.fromEntries(files.map(({ path, content }) => [path, content]));
/** The export with one exact passage changed. */
const changed = (path: string, from: string, to: string): Record<string, string> => {
  expect(good[path]!.split(from)).toHaveLength(2);
  return { ...good, [path]: good[path]!.replace(from, () => to) };
};
const findings = (given: Record<string, string>) => authSourceFindings({ spec, files: given });

describe('what the source of an app says about its accounts', () => {
  it('finds nothing wrong with a generated app, and leaves nothing open', () => {
    expect(findings(good)).toEqual({ problems: [], unproved: [] });
  });

  it.each([
    ['server/auth/passwords.ts', 'N: 32768', 'N: 1024', /N=1024/u],
    ['server/auth/passwords.ts', 'p: 3 }', 'p: 1 }', /p=1/u],
    [
      'server/auth/passwords.ts',
      "return ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64url'), key.toString('base64url')].join('$');",
      'return password;',
      /password_hash \(users\)/u,
    ],
    [
      'server/auth/routes.ts',
      'const password_hash = await hashPassword(input.new_password);',
      'const password_hash = input.new_password;',
      /password_hash \(users\)/u,
    ],
    [
      'server/auth/sessions.ts',
      "createHash('sha256').update(token).digest('hex')",
      'token',
      /token_hash/u,
    ],
    ['server/auth/sessions.ts', 'token_hash: hashToken(token)', 'token_hash: token', /token_hash/u],
    ['server/auth/routes.ts', 'token_hash: hashToken(token)', 'token_hash: token', /token_hash/u],
    [
      'drizzle/0000_init.sql',
      'FOREIGN KEY ("organization_id", "category_id") REFERENCES "categories" ("organization_id", "id") ON DELETE RESTRICT',
      'FOREIGN KEY ("category_id") REFERENCES "categories" ("id") ON DELETE RESTRICT',
      /claims\.category_id leaves out organization_id/u,
    ],
    [
      'drizzle/0000_init.sql',
      '"categories_name_uq" UNIQUE ("organization_id", "name")',
      '"categories_name_uq" UNIQUE ("name")',
      /categories \(name\) is unique across all/u,
    ],
  ])('sees a change in %s: %s', (path, from, to, message) => {
    const { problems } = findings(changed(path, from, to));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(message);
  });

  const model: SystemDataModel = {
    entities: [
      {
        name: 'note',
        plural: 'notes',
        label: 'Note',
        description: 'A note.',
        fields: [{ name: 'body', label: 'Body', type: 'text', required: true }],
        operations: ['list'],
        invariants: [],
        brainstormRefs: [],
      },
    ],
  };
  const tables = (token: string, password: string) =>
    `CREATE TABLE notes (id int PRIMARY KEY, organization_id int NOT NULL, body text);
     CREATE TABLE accounts (id int PRIMARY KEY, ${password} text NOT NULL);
     CREATE TABLE logins (${token} text PRIMARY KEY, account_id int);`;

  // Other correct ways to write the same. None may be called a problem.
  it.each([
    [
      'bcrypt and a digest in place',
      tables('token', 'password'),
      `import bcrypt from 'bcrypt';
export async function join(body) {
  const password = await bcrypt.hash(body.password, 12);
  await db.insert(accounts).values({ password });
  const raw = randomBytes(32).toString('hex');
  await db.insert(logins).values({ token: createHash('sha256').update(raw).digest('hex') });
  return { token: raw };
}`,
      [],
    ],
    [
      'argon2 and Web Crypto in a class',
      tables('token_digest', 'password_hash'),
      `import { hash } from '@node-rs/argon2';
class Accounts {
  async digest(value) { return Buffer.from(await crypto.subtle.digest('SHA-256', value)); }
  async open(value) { await db.insert(logins).values({ token_digest: await this.digest(value) }); }
  async add(password) { await db.insert(accounts).values({ password_hash: await hash(password) }); }
}`,
      [/token_digest \(logins\)/u, /password_hash \(accounts\)/u],
    ],
    [
      'pbkdf2 in a helper of another package',
      tables('token_hash', 'password_hash'),
      `import { protect, fingerprint } from '@acme/accounts';
const ITERATIONS = 600_000; // for pbkdf2
export const add = (body) => save({ password_hash: protect(body.password), token_hash: fingerprint(body.key) });`,
      [/token_hash/u, /password_hash/u],
    ],
  ])('does not fail %s', (_name, sql, code, open) => {
    const result = authSourceFindings({
      spec: { dataModel: model },
      files: new Map([
        ['drizzle/0000.sql', sql],
        ['server/accounts.ts', code],
      ]),
    });
    expect(result.problems).toEqual([]);
    for (const pattern of open)
      expect(result.unproved).toContainEqual(expect.stringMatching(pattern));
  });

  it('judges what a dump holds, and never repeats a secret', () => {
    const dump = `CREATE TABLE public.notes (
    id integer NOT NULL,
    organization_id integer NOT NULL,
    body text
);
ALTER TABLE ONLY public.notes ADD CONSTRAINT notes_body_uq UNIQUE (body);
COPY public.accounts (id, password_hash) FROM stdin;
1	scrypt$1024$8$1$c2FsdA$a2V5
2	hunter2 hunter2`;
    const { problems } = authSourceFindings({
      spec: { dataModel: model },
      files: { 'drizzle/0000.sql': tables('token_hash', 'password_hash') },
      dump,
      secrets: ['hunter2 hunter2', 'not in there'],
    });
    expect(problems).toEqual([
      'notes (body) is unique across all organizations',
      'a stored password uses scrypt with N=1024, r=8, p=1',
      '1 of 2 passwords and tokens are in the database as they were given',
    ]);
  });
});

interface Edit {
  readonly file: string;
  readonly from: string;
}
const defects = JSON.parse(
  readFileSync(
    new URL('../../../scripts/qualify/mutations/claimwell-auth.json', import.meta.url),
    'utf8',
  ),
) as readonly (Edit & { name: string; breaks: string; edits?: readonly Edit[] })[];

describe('the planted defects of Claimwell', () => {
  it.each(defects.map((defect) => [defect.name, defect] as const))(
    '%s fits the generated app once and names what it breaks',
    (_name, defect) => {
      for (const { file, from } of defect.edits ?? [defect])
        expect(good[file]?.split(from), file).toHaveLength(2);
      if (!/^(?:(?:api|pg):auth:|auth-source$)/u.test(defect.breaks))
        expect(spec.predicates.map(({ id }) => id)).toContain(defect.breaks);
    },
  );
});
