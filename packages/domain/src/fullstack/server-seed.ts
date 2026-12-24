import { blankAsNull } from '../rule-support';
import type { EntityField, SystemDataModel, SystemEntity } from '../system-data-model';
import { swap } from './access-server';
import { jsLiteral, jsString } from './naming';
import { dependencyOrder } from './server-sql';

const renderValue = (
  field: EntityField,
  value: string | number | boolean | null,
  plurals: ReadonlyMap<string, string>,
): string => {
  if (value === null) return 'null';
  if (field.type === 'reference' && typeof value === 'number')
    return (
      'idAt(ids, ' +
      jsString(plurals.get(field.references ?? '') ?? field.references ?? '') +
      ', ' +
      String(value) +
      ')'
    );
  if (field.type === 'datetime' && typeof value === 'string')
    return 'new Date(' + jsString(value) + ')';
  return jsLiteral(value);
};

const rowLiteral = (
  entity: SystemEntity,
  row: Readonly<Record<string, string | number | boolean | null>>,
  plurals: ReadonlyMap<string, string>,
  scoped: boolean,
): string => {
  const cells: string[] = scoped ? ['...owner'] : [];
  const blanks = blankAsNull(entity);
  for (const field of entity.fields) {
    // The table type asks for a required column even when the database has a default for it.
    const value = row[field.name] ?? (scoped && field.required ? field.defaultValue : undefined);
    const stored = value ?? field.defaultValue;
    if (blanks.includes(field) && typeof stored === 'string' && stored.trim() === '') {
      cells.push(jsString(field.name) + ': null');
      continue;
    }
    if (value === undefined) continue;
    cells.push(jsString(field.name) + ': ' + renderValue(field, value, plurals));
  }
  return '{ ' + cells.join(', ') + ' }';
};

const seedBlock = (
  entity: SystemEntity,
  plurals: ReadonlyMap<string, string>,
  scoped: boolean,
): string => {
  const table = entity.plural + 'Table';
  const existing = entity.plural + 'Existing';
  const inserts = (entity.seed ?? []).map(
    (row) =>
      '      ids.' +
      entity.plural +
      '.push(first(await tx.insert(' +
      table +
      ').values(' +
      rowLiteral(entity, row, plurals, scoped) +
      ').returning({ id: ' +
      table +
      '.id })));',
  );
  return [
    '    // ' + entity.name,
    '    const ' +
      existing +
      ' = await tx.select({ id: ' +
      table +
      '.id }).from(' +
      table +
      (scoped ? ').where(eq(' + table + '.organization_id, owner.organization_id)' : '') +
      ').orderBy(asc(' +
      table +
      '.id));',
    '    if (' + existing + '.length > 0) {',
    '      ids.' + entity.plural + ' = ' + existing + '.map((row) => row.id);',
    '    } else {',
    ...inserts,
    '    }',
  ].join('\n');
};

/** seed.ts: synthetic rows in dependency order, each entity seeded only when its table is empty. */
export const seedTs = (model: SystemDataModel): string => {
  const scoped = model.access !== undefined;
  const seeded = dependencyOrder(model.entities).filter((entity) => (entity.seed ?? []).length > 0);
  const tables = seeded.map((entity) => entity.plural + 'Table');
  const keys = model.entities.map((entity) => entity.plural + ': []').join(', ');
  const plurals = new Map(model.entities.map((entity) => [entity.name, entity.plural] as const));
  const lines = [
    '// Generated synthetic rows. Idempotent: an entity whose table already has rows is left alone.',
    "import { asc } from 'drizzle-orm';",
    "import { fileURLToPath } from 'node:url';",
    "import { openDatabase, type OpenedDatabase } from './db.ts';",
    "import { runMigrations } from './migrate.ts';",
    'import { ' + (tables.length > 0 ? tables.join(', ') : 'schema') + " } from './schema.ts';",
    '',
    'type Ids = Record<string, number[]>;',
    '',
    'const idAt = (ids: Ids, entity: string, position: number): number => {',
    '  const id = ids[entity]?.[position - 1];',
    "  if (id === undefined) throw new Error('Seed row ' + String(position) + ' of ' + entity + ' has not been inserted before it is referenced.');",
    '  return id;',
    '};',
    '',
    'const first = (rows: { id: number }[]): number => {',
    '  const row = rows[0];',
    "  if (row === undefined) throw new Error('The insert returned no row.');",
    '  return row.id;',
    '};',
    '',
    'export const seedDatabase = async (opened: OpenedDatabase): Promise<void> => {',
    '  await opened.db.transaction(async (tx) => {',
    '    const ids: Ids = { ' + keys + ' };',
    ...seeded.map((entity) => seedBlock(entity, plurals, scoped)),
    '  });',
    '};',
    '',
    'if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {',
    '  const opened = await openDatabase();',
    '  try {',
    '    await runMigrations(opened);',
    '    await seedDatabase(opened);',
    "    console.log('Seed rows are in place (' + opened.kind + ').');",
    '  } finally {',
    '    await opened.close();',
    '  }',
    '}',
    '',
  ];
  const source = lines.join('\n');
  return scoped ? seedForAccount(source) : source;
};

/**
 * With accounts, the rows go to an organization that someone created by signing up. The seed
 * makes no account of its own: a known password would be a way in.
 */
const seedForAccount = (source: string): string =>
  (
    [
      ['an entity whose table already has rows is', 'what an organization already has rows of is'],
      ["import { asc } from 'drizzle-orm';", "import { asc, eq } from 'drizzle-orm';"],
      [
        "import { openDatabase, type OpenedDatabase } from './db.ts';",
        "import { membershipsTable, usersTable } from './auth/tables.ts';\nimport { openDatabase, type OpenedDatabase } from './db.ts';",
      ],
      [
        'export const seedDatabase = async (opened: OpenedDatabase): Promise<void> => {\n  await opened.db.transaction(async (tx) => {\n',
        [
          '/** Rows go to the organization of SEED_EMAIL, or to the only account there is. */',
          'export const seedDatabase = async (opened: OpenedDatabase, email = process.env.SEED_EMAIL): Promise<void> => {',
          '  await opened.db.transaction(async (tx) => {',
          '    const accounts = await tx',
          '      .select({ organization_id: membershipsTable.organization_id, created_by: membershipsTable.user_id })',
          '      .from(membershipsTable)',
          '      .innerJoin(usersTable, eq(usersTable.id, membershipsTable.user_id))',
          '      .where(email === undefined ? undefined : eq(usersTable.email, email.trim().toLowerCase()))',
          '      .limit(2);',
          '    const [owner] = accounts;',
          '    if (owner === undefined || accounts.length > 1)',
          "      throw new Error('Sign up in the app first, then set SEED_EMAIL to the email of that account. The seed creates no account.');",
          '',
        ].join('\n'),
      ],
    ] as const
  ).reduce((text, [from, to]) => swap(text, from, to), source);
