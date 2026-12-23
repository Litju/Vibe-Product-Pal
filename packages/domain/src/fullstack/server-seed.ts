import type { EntityField, SystemDataModel, SystemEntity } from '../system-data-model';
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
): string => {
  const cells: string[] = [];
  for (const field of entity.fields) {
    const value = row[field.name];
    if (value === undefined) continue;
    cells.push(jsString(field.name) + ': ' + renderValue(field, value, plurals));
  }
  return '{ ' + cells.join(', ') + ' }';
};

const seedBlock = (entity: SystemEntity, plurals: ReadonlyMap<string, string>): string => {
  const table = entity.plural + 'Table';
  const existing = entity.plural + 'Existing';
  const inserts = (entity.seed ?? []).map(
    (row) =>
      '      ids.' +
      entity.plural +
      '.push(first(await tx.insert(' +
      table +
      ').values(' +
      rowLiteral(entity, row, plurals) +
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
    ...seeded.map((entity) => seedBlock(entity, plurals)),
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
  return lines.join('\n');
};
