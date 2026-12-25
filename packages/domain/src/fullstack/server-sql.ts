import type {
  EntityField,
  EntityInvariant,
  SystemDataModel,
  SystemEntity,
} from '../system-data-model';
import { accessTablesSql } from './access-server';
import { constraintNames, jsLiteral, jsString, quoteIdent, sqlString } from './naming';

/** The migration file name; the journal and the migrator refer to it by tag. */
export const MIGRATION_TAG = '0000_init';
const BREAKPOINT = '--> statement-breakpoint';
/** A fixed folder timestamp keeps the journal byte-identical for the same model. */
const FOLDER_MILLIS = 1767225600000;

const SQL_TYPES: Readonly<Record<EntityField['type'], string>> = {
  text: 'text',
  integer: 'integer',
  number: 'double precision',
  boolean: 'boolean',
  date: 'date',
  datetime: 'timestamp with time zone',
  enum: 'text',
  reference: 'integer',
};

const sqlLiteral = (value: string | number | boolean): string => {
  if (typeof value === 'string') return sqlString(value);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return String(value);
};

/** Tables are created first and foreign keys added afterwards, so reference cycles need no special order. */
export const dependencyOrder = (entities: readonly SystemEntity[]): SystemEntity[] => {
  const byName = new Map(entities.map((entity) => [entity.name, entity] as const));
  const done = new Set<string>();
  const ordered: SystemEntity[] = [];
  const visit = (entity: SystemEntity, stack: Set<string>): void => {
    if (done.has(entity.name) || stack.has(entity.name)) return;
    stack.add(entity.name);
    for (const field of entity.fields) {
      const target =
        field.type === 'reference' && field.references !== undefined
          ? byName.get(field.references)
          : undefined;
      if (target !== undefined) visit(target, stack);
    }
    stack.delete(entity.name);
    done.add(entity.name);
    ordered.push(entity);
  };
  for (const entity of entities) visit(entity, new Set());
  return ordered;
};

const fieldChecks = (field: EntityField): string[] => {
  const column = quoteIdent(field.name);
  const checks: string[] = [];
  if (field.type === 'enum')
    checks.push(column + ' IN (' + (field.values ?? []).map(sqlString).join(', ') + ')');
  if (field.min !== undefined) checks.push(column + ' >= ' + String(field.min));
  if (field.max !== undefined) checks.push(column + ' <= ' + String(field.max));
  if (field.type === 'text' && field.maxLength !== undefined)
    checks.push('char_length(' + column + ') <= ' + String(field.maxLength));
  return checks;
};

/** Whether a unique-together rule names a field that may be empty. Empty then counts as one value. */
const mayBeEmpty = (
  entity: SystemEntity,
  { fields }: Extract<EntityInvariant, { kind: 'unique-together' }>,
): boolean => entity.fields.some(({ name, required }) => !required && fields.includes(name));

const orderedCheck = (invariant: Extract<EntityInvariant, { kind: 'ordered' }>): string =>
  quoteIdent(invariant.left) + ' < ' + quoteIdent(invariant.right);

/** With an access contract every row belongs to one organization, and the database holds it to that. */
const organizationColumns = (plural: string): string[] => [
  '"organization_id" integer NOT NULL CONSTRAINT ' +
    quoteIdent(constraintNames.organization(plural)) +
    ' REFERENCES "organizations" ("id") ON DELETE CASCADE',
  '"created_by" integer NOT NULL CONSTRAINT ' +
    quoteIdent(constraintNames.creator(plural)) +
    ' REFERENCES "users" ("id")',
];

const createTable = (entity: SystemEntity, scoped: boolean): string => {
  const lines: string[] = ['"id" integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY'];
  if (scoped) lines.push(...organizationColumns(entity.plural));
  for (const field of entity.fields) {
    const parts = [quoteIdent(field.name), SQL_TYPES[field.type]];
    if (field.required) parts.push('NOT NULL');
    if (field.defaultValue !== undefined) parts.push('DEFAULT ' + sqlLiteral(field.defaultValue));
    if (field.unique && !scoped)
      parts.push(
        'CONSTRAINT ' + quoteIdent(constraintNames.unique(entity.plural, field.name)) + ' UNIQUE',
      );
    lines.push(parts.join(' '));
  }
  lines.push('"created_at" timestamp with time zone DEFAULT now() NOT NULL');
  lines.push('"updated_at" timestamp with time zone DEFAULT now() NOT NULL');
  if (scoped) {
    // The target of every reference to this table, so a row can only name one of its own organization.
    lines.push(
      'CONSTRAINT ' +
        quoteIdent(constraintNames.organizationRow(entity.plural)) +
        ' UNIQUE ("organization_id", "id")',
    );
    for (const field of entity.fields)
      if (field.unique)
        lines.push(
          'CONSTRAINT ' +
            quoteIdent(constraintNames.unique(entity.plural, field.name)) +
            ' UNIQUE ("organization_id", ' +
            quoteIdent(field.name) +
            ')',
        );
  }
  for (const field of entity.fields) {
    const checks = fieldChecks(field);
    if (checks.length > 0)
      lines.push(
        'CONSTRAINT ' +
          quoteIdent(constraintNames.check(entity.plural, field.name)) +
          ' CHECK (' +
          checks.join(' AND ') +
          ')',
      );
  }
  for (const invariant of entity.invariants) {
    if (invariant.kind === 'unique-together')
      lines.push(
        'CONSTRAINT ' +
          quoteIdent(constraintNames.uniqueTogether(entity.plural, invariant.id)) +
          (mayBeEmpty(entity, invariant) ? ' UNIQUE NULLS NOT DISTINCT (' : ' UNIQUE (') +
          [...(scoped ? ['organization_id'] : []), ...invariant.fields].map(quoteIdent).join(', ') +
          ')',
      );
    if (invariant.kind === 'ordered')
      lines.push(
        'CONSTRAINT ' +
          quoteIdent(constraintNames.orderedCheck(entity.plural, invariant.id)) +
          ' CHECK (' +
          orderedCheck(invariant) +
          ')',
      );
  }
  return 'CREATE TABLE ' + quoteIdent(entity.plural) + ' (\n  ' + lines.join(',\n  ') + '\n)';
};

/** The first migration. Statements are separated by Drizzle's breakpoint marker, which the migrator splits on. */
export const migrationSql = (model: SystemDataModel): string => {
  const scoped = model.access !== undefined;
  const statements: string[] = model.access === undefined ? [] : [...accessTablesSql(model.access)];
  const ordered = dependencyOrder(model.entities);
  for (const entity of ordered) statements.push(createTable(entity, scoped));
  for (const entity of ordered) {
    for (const field of entity.fields) {
      if (field.type !== 'reference' || field.references === undefined) continue;
      const target = model.entities.find((candidate) => candidate.name === field.references);
      if (target === undefined) continue;
      const action = field.onDelete === 'cascade' ? 'CASCADE' : 'RESTRICT';
      statements.push(
        'ALTER TABLE ' +
          quoteIdent(entity.plural) +
          ' ADD CONSTRAINT ' +
          quoteIdent(constraintNames.foreignKey(entity.plural, field.name)) +
          ' FOREIGN KEY (' +
          (scoped ? '"organization_id", ' : '') +
          quoteIdent(field.name) +
          ') REFERENCES ' +
          quoteIdent(target.plural) +
          ' (' +
          (scoped ? '"organization_id", ' : '') +
          quoteIdent('id') +
          ') ON DELETE ' +
          action,
      );
      statements.push(
        'CREATE INDEX ' +
          quoteIdent(constraintNames.index(entity.plural, field.name)) +
          ' ON ' +
          quoteIdent(entity.plural) +
          ' (' +
          quoteIdent(field.name) +
          ')',
      );
    }
  }
  if (statements.length === 0) return '-- The data model declares no entities.\n';
  return statements.join(';\n' + BREAKPOINT + '\n') + ';\n';
};

export const migrationJournal = (): string =>
  JSON.stringify(
    {
      version: '7',
      dialect: 'postgresql',
      entries: [
        { idx: 0, version: '7', when: FOLDER_MILLIS, tag: MIGRATION_TAG, breakpoints: true },
      ],
    },
    null,
    2,
  ) + '\n';

/** Which database constraint names map to which API field names. Read by errors.ts. */
const constraintFieldMap = (model: SystemDataModel): Record<string, string[]> => {
  const map: Record<string, string[]> = {};
  for (const entity of model.entities) {
    for (const field of entity.fields) {
      if (field.unique) map[constraintNames.unique(entity.plural, field.name)] = [field.name];
      if (field.type === 'reference')
        map[constraintNames.foreignKey(entity.plural, field.name)] = [field.name];
      if (fieldChecks(field).length > 0)
        map[constraintNames.check(entity.plural, field.name)] = [field.name];
    }
    for (const invariant of entity.invariants) {
      if (invariant.kind === 'unique-together')
        map[constraintNames.uniqueTogether(entity.plural, invariant.id)] = [...invariant.fields];
      if (invariant.kind === 'ordered')
        map[constraintNames.orderedCheck(entity.plural, invariant.id)] = [invariant.right];
    }
  }
  return map;
};

/** The plan's own words for a rule the database enforces, by constraint name. */
const constraintMessageMap = (model: SystemDataModel): Record<string, string> =>
  Object.fromEntries(
    model.entities.flatMap((entity) =>
      entity.invariants.flatMap((invariant): [string, string][] => {
        if (invariant.kind === 'unique-together')
          return [[constraintNames.uniqueTogether(entity.plural, invariant.id), invariant.message]];
        if (invariant.kind === 'ordered')
          return [[constraintNames.orderedCheck(entity.plural, invariant.id), invariant.message]];
        return [];
      }),
    ),
  );

const columnExpression = (field: EntityField, plural: string, scoped: boolean): string => {
  const name = jsString(field.name);
  let base: string;
  switch (field.type) {
    case 'text':
    case 'enum':
      base = 'text(' + name + ')';
      break;
    case 'integer':
    case 'reference':
      base = 'integer(' + name + ')';
      break;
    case 'number':
      base = 'doublePrecision(' + name + ')';
      break;
    case 'boolean':
      base = 'boolean(' + name + ')';
      break;
    case 'date':
      base = 'date(' + name + ", { mode: 'string' })";
      break;
    case 'datetime':
      base = 'timestamp(' + name + ", { withTimezone: true, mode: 'date' })";
      break;
  }
  if (field.required) base += '.notNull()';
  if (field.unique && !scoped)
    base += '.unique(' + jsString(constraintNames.unique(plural, field.name)) + ')';
  return base;
};

const tableFor = (entity: SystemEntity, scoped: boolean): string => {
  const columns = entity.fields.map(
    (field) => '    ' + field.name + ': ' + columnExpression(field, entity.plural, scoped),
  );
  columns.push(
    "    created_at: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow()",
  );
  columns.push(
    "    updated_at: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow()",
  );
  if (scoped)
    columns.unshift(
      "    organization_id: integer('organization_id').notNull()",
      "    created_by: integer('created_by').notNull()",
    );
  columns.unshift("    id: integer('id').primaryKey().generatedAlwaysAsIdentity()");
  const extras: string[] = [];
  if (scoped) {
    extras.push(
      'unique(' +
        jsString(constraintNames.organizationRow(entity.plural)) +
        ').on(table.organization_id, table.id)',
    );
    for (const field of entity.fields)
      if (field.unique)
        extras.push(
          'unique(' +
            jsString(constraintNames.unique(entity.plural, field.name)) +
            ').on(table.organization_id, table.' +
            field.name +
            ')',
        );
  }
  for (const invariant of entity.invariants)
    if (invariant.kind === 'unique-together')
      extras.push(
        'unique(' +
          jsString(constraintNames.uniqueTogether(entity.plural, invariant.id)) +
          ').on(' +
          [...(scoped ? ['organization_id'] : []), ...invariant.fields]
            .map((name) => 'table.' + name)
            .join(', ') +
          ')' +
          (mayBeEmpty(entity, invariant) ? '.nullsNotDistinct()' : ''),
      );
  for (const field of entity.fields)
    if (field.type === 'reference')
      extras.push(
        'index(' +
          jsString(constraintNames.index(entity.plural, field.name)) +
          ').on(table.' +
          field.name +
          ')',
      );
  const tableName = entity.plural + 'Table';
  const head =
    'export const ' +
    tableName +
    ' = pgTable(' +
    jsString(entity.plural) +
    ', {\n' +
    columns.join(',\n') +
    '\n}';
  return extras.length === 0
    ? head + ');'
    : head + ',\n  (table) => [\n    ' + extras.join(',\n    ') + ',\n  ]);';
};

/** Drizzle table definitions. Columns mirror the migration; the constraints live in the SQL. */
export const schemaTs = (model: SystemDataModel): string => {
  const used = [
    'boolean',
    'date',
    'doublePrecision',
    'index',
    'integer',
    'pgTable',
    'text',
    'timestamp',
    'unique',
  ];
  const tables = model.entities.map((entity) => tableFor(entity, model.access !== undefined));
  const names = model.entities.map((entity) => entity.plural + 'Table');
  const map = constraintFieldMap(model);
  const body = [
    '// Generated from the System data model. Constraints are defined in drizzle/0000_init.sql.',
    'import { ' + used.join(', ') + " } from 'drizzle-orm/pg-core';",
    '',
    ...tables.flatMap((table) => [table, '']),
    '/** Constraint name to the API field names it concerns, used to report database errors. */',
    'export const constraintFields: Readonly<Record<string, readonly string[]>> = ' +
      jsLiteral(map) +
      ';',
    '',
    '/** What to tell the person when a named rule is broken. */',
    'export const constraintMessages: Readonly<Record<string, string>> = ' +
      jsLiteral(constraintMessageMap(model)) +
      ';',
    '',
    'export const schema = { ' + names.join(', ') + ' };',
    '',
  ];
  return body.join('\n');
};
