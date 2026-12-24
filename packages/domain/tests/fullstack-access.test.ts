import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { FULLSTACK_DEPENDENCIES, parseSystemDataModel, type SystemDataModel } from '../src';
import { migrationSql } from '../src/fullstack/server-sql';
import { routeFileTs } from '../src/fullstack/server-routes';
import { buildLifecycleApp, lifecycleApp } from './support/lifecycle-app';

const { spec, source } = buildLifecycleApp(lifecycleApp('claimwell'));
const files = new Map(source.files.map(({ path, content }) => [path, content] as const));
const file = (path: string): string => files.get(path) ?? '';

/** A calendar without a parent, so nothing but the organization separates two tenants. */
const calendar: SystemDataModel = {
  entities: [
    {
      name: 'slot',
      plural: 'slots',
      label: 'Slot',
      description: 'A slot.',
      fields: [
        { name: 'starts_on', label: 'Starts on', type: 'date', required: true },
        { name: 'ends_on', label: 'Ends on', type: 'date', required: true },
        { name: 'code', label: 'Code', type: 'text', required: true },
      ],
      operations: ['list', 'read', 'create'],
      invariants: [
        {
          kind: 'no-overlap',
          id: 'free',
          start: 'starts_on',
          end: 'ends_on',
          scope: [],
          message: 'Taken.',
        },
        { kind: 'unique-together', id: 'one', fields: ['starts_on', 'code'], message: 'Twice.' },
      ],
      brainstormRefs: [],
    },
  ],
  access: {
    roles: [
      { name: 'admin', label: 'Administrator' },
      { name: 'member', label: 'Member' },
    ],
    entities: [
      {
        entity: 'slot',
        allow: { list: ['admin'], read: ['admin'], create: ['admin'] },
      },
    ],
    brainstormRefs: [],
  },
};

describe('an app with an access contract', () => {
  it('adds no dependency, because the lockfile is fixed', () => {
    expect(source.dependencies).toEqual(FULLSTACK_DEPENDENCIES);
  });

  it('writes code that parses', () => {
    for (const { path, content } of source.files.filter((item) => /\.tsx?$/u.test(item.path))) {
      const { diagnostics } = ts.transpileModule(content, {
        fileName: path,
        reportDiagnostics: true,
        compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
      });
      expect(diagnostics, path).toEqual([]);
    }
  });

  it('gives every entity table an organization that its references include', () => {
    const sql = file('drizzle/0000_init.sql');
    for (const { plural } of spec.dataModel.entities) {
      const table = sql.slice(sql.indexOf(`CREATE TABLE "${plural}"`)).split(';')[0]!;
      expect(table).toContain('"organization_id" integer NOT NULL');
      expect(table).toContain('UNIQUE ("organization_id", "id")');
    }
    const references = sql.split('\n').filter((line) => line.startsWith('ALTER TABLE'));
    expect(references).toHaveLength(2);
    for (const line of references)
      expect(line).toMatch(
        /FOREIGN KEY \("organization_id", "\w+"\) REFERENCES "\w+" \("organization_id", "id"\)/u,
      );
  });

  it('scopes every rule of a table to one organization', () => {
    expect(parseSystemDataModel(calendar).ok).toBe(true);
    expect(migrationSql(calendar)).toContain(
      '"slots_one_uq" UNIQUE ("organization_id", "starts_on", "code")',
    );
    expect(routeFileTs(calendar.entities[0]!, calendar)).toContain(
      'eq(slotsTable.organization_id, merged.organization_id)',
    );
  });

  it('never selects, changes or deletes rows without the condition for one person', () => {
    for (const { plural } of spec.dataModel.entities) {
      const conditions = file(`server/routes/${plural}.ts`)
        .split('\n')
        .filter((line) => /(?:db|tx)\.(?:select|update|delete)\(/u.test(line))
        .filter((line) => !line.includes('.where(and(visible(auth)'));
      // The list and its total share `where`, which starts with visible(auth).
      expect(
        conditions.every((line) => /\.where\((?:where|and\(\.\.\.clashes\))\)/u.test(line)),
      ).toBe(true);
      expect(file(`server/routes/${plural}.ts`)).toContain('= [visible(auth)];');
    }
  });

  it('refuses a reference to a row the person cannot see', () => {
    const [slot] = calendar.entities;
    const member = ['admin', 'member'];
    const linked: SystemDataModel = {
      entities: [
        slot!,
        {
          ...slot!,
          name: 'note',
          plural: 'notes',
          invariants: [],
          fields: [
            {
              name: 'slot_id',
              label: 'Slot',
              type: 'reference',
              required: true,
              references: 'slot',
              onDelete: 'restrict',
            },
          ],
        },
      ],
      access: {
        ...calendar.access!,
        entities: [
          {
            entity: 'slot',
            allow: { list: member, read: member, create: member },
            ownRows: { roles: ['member'], operations: ['read'] },
          },
          { entity: 'note', allow: { list: member, read: member, create: member } },
        ],
      },
    };
    expect(parseSystemDataModel(linked).ok).toBe(true);
    const route = routeFileTs(linked.entities[1]!, linked);
    expect(route).toContain('await checkReferences(tx, auth, values);');
    expect(route).toContain('eq(slotsTable.created_by, auth.userId)');
    expect(routeFileTs(linked.entities[0]!, linked)).not.toContain('checkReferences');
  });

  it('has a rule for each route the specification names, and guards before any of them', () => {
    for (const { method, path } of spec.endpoints)
      expect(file('server/auth/policy.ts')).toContain(`"${method} ${path}": [`);
    const app = file('server/app.ts');
    expect(app.indexOf('guard(db, config)')).toBeGreaterThan(0);
    expect(app.indexOf('guard(db, config)')).toBeLessThan(app.indexOf('app.openapi('));
  });

  it('creates no account in the seed', () => {
    const seed = file('server/seed.ts');
    expect(seed).not.toMatch(/insert\((?:users|organizations|memberships)Table\)/u);
    expect(seed).not.toMatch(/password/iu);
    expect(seed).toContain('...owner');
  });

  it('says what it does not do', () => {
    const readme = file('README.md');
    for (const missing of ['Email verification', 'forgotten password', 'OAuth', 'second factor'])
      expect(readme).toContain(missing);
    expect(readme).toContain('SESSION_COOKIE');
    expect(readme).not.toContain('There is no sign-in');
    expect(readme.toLowerCase()).not.toMatch(/verified (?:email|address)/u);
  });

  it('has one test for each auth predicate', () => {
    const tests = file('tests/api.test.ts') + file('tests/ui.test.tsx');
    const auth = spec.predicates.filter(({ kind }) => /^(auth-|ui-auth)/u.test(kind));
    for (const { id } of auth) expect(tests.split(`"[${id}] `), id).toHaveLength(2);
    expect(tests).not.toContain('does not resolve');
  });
});
