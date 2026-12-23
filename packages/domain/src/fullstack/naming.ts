import type { SystemEntity } from '../system-data-model';

/** Shared naming for the generated full-stack profile: paths, constraint names and escaping. */

export const MIGRATION_PATH = 'drizzle/0000_init.sql';
export const SCHEMA_PATH = 'server/schema.ts';

/** The files that carry accounts, sessions and rules when the data model has an access contract. */
export const ACCESS_PATHS: readonly string[] = [
  'server/auth/guard.ts',
  'server/auth/policy.ts',
  'server/auth/routes.ts',
  'server/auth/tables.ts',
  'src/auth/Gate.tsx',
];

export const pascalCase = (value: string): string =>
  value
    .split(/[_\-\s]+/u)
    .filter((part) => part.length > 0)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join('');

/** A PostgreSQL identifier, quoted. Identifiers are validated snake_case, so this is defence in depth. */
export const quoteIdent = (value: string): string => `"${value.replace(/"/gu, '""')}"`;

/** A SQL string literal: single quotes doubled. Standard strings: backslashes are literal. */
export const sqlString = (value: string): string => `'${value.replace(/'/gu, "''")}'`;

/** A JavaScript or TypeScript string literal. JSON escaping is a valid JS literal, so no user text is ever raw in code. */
export const jsString = (value: string): string => JSON.stringify(value);

/** A JSON-compatible literal for embedding structured data in generated TypeScript. */
export const jsLiteral = (value: unknown): string => JSON.stringify(value);

export const routeFile = (entity: Pick<SystemEntity, 'plural'>): string =>
  `server/routes/${entity.plural}.ts`;

export const endpointPath = (entity: Pick<SystemEntity, 'plural'>, oneRow: boolean): string =>
  oneRow ? `/api/${entity.plural}/{id}` : `/api/${entity.plural}`;

/** The source paths one entity generates on the server. */
export const entityPaths = (entity: Pick<SystemEntity, 'plural'>): string[] => [
  SCHEMA_PATH,
  MIGRATION_PATH,
  routeFile(entity),
];

/** The client screen file for a design screen or entity. */
export const screenFile = (name: string): string => `src/screens/${pascalCase(name)}.tsx`;

/** Constraint names. Each stays under PostgreSQL's 63-byte limit (enforced by the model parser). */
export const constraintNames = {
  unique: (plural: string, field: string): string => `${plural}_${field}_uq`,
  uniqueTogether: (plural: string, id: string): string => `${plural}_${id}_uq`,
  foreignKey: (plural: string, field: string): string => `${plural}_${field}_fk`,
  check: (plural: string, field: string): string => `${plural}_${field}_ck`,
  orderedCheck: (plural: string, id: string): string => `${plural}_${id}_ck`,
  index: (plural: string, field: string): string => `${plural}_${field}_idx`,
  /** With an access contract. The endings differ from the ones above, so no field name can clash. */
  organizationRow: (plural: string): string => `${plural}_org_row`,
  organization: (plural: string): string => `${plural}_org_ref`,
  creator: (plural: string): string => `${plural}_creator_ref`,
};

/** The package name: a lowercase, npm-safe slug derived from the project id. */
export const packageSlug = (projectId: string): string => {
  const slug = projectId
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 60);
  return slug.length > 0 ? `vpp-${slug}` : 'vpp-product';
};
