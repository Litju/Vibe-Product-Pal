import type { SystemDataModel } from '../system-data-model';
import { accessHelpers, ownReadRoles } from './access-tests';

/**
 * tests/helpers.ts for a generated repository. Fixture building and HTTP calls
 * through `createApp(db).request(...)`, with a fresh database directory per test.
 * The generated source avoids template literals so this file stays plain text.
 */
const HELPERS = `import { rmSync } from 'node:fs';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import { createApp } from '../server/app.ts';
import { openDatabase } from '../server/db.ts';
import { runMigrations } from '../server/migrate.ts';

export interface FieldMeta {
  name: string;
  label: string;
  type: string;
  required: boolean;
  unique?: boolean;
  values?: string[];
  min?: number;
  max?: number;
  maxLength?: number;
  references?: string;
  onDelete?: string;
  defaultValue?: string | number | boolean;
}

export interface EntityMeta {
  name: string;
  plural: string;
  label: string;
  fields: FieldMeta[];
  operations: string[];
  invariants: any[];
}

export const ENTITIES: EntityMeta[] = __ENTITIES__;

export interface TestContext {
  dir: string;
  seq: number;
  app: any;
  close: () => Promise<void>;
}

const DAY = 86400000;
const BASE = Date.UTC(2031, 0, 1, 9, 0, 0);

export const entityNamed = (name: string): EntityMeta => {
  const found = ENTITIES.find((entity) => entity.name === name);
  if (!found) throw new Error('unknown entity ' + name);
  return found;
};

const open = async (ctx: TestContext): Promise<void> => {
  const handle = await openDatabase();
  ctx.app = createApp(handle.db);
  ctx.close = handle.close;
};

// Migrations run once per test file, into a template database that is copied for each test.
// Every test still gets its own fresh, migrated database directory.
let template: string | null = null;

const templateData = async (): Promise<string> => {
  if (template === null) {
    const dir = await mkdtemp(join(tmpdir(), 'vpp-template-'));
    process.env.DATA_DIR = join(dir, 'data');
    const handle = await openDatabase();
    await runMigrations(handle);
    await handle.close();
    template = dir;
    process.on('exit', () => {
      rmSync(dir, { recursive: true, force: true });
    });
  }
  return join(template, 'data');
};

export const openTestApp = async (): Promise<TestContext> => {
  const dir = await mkdtemp(join(tmpdir(), 'vpp-test-'));
  const data = join(dir, 'data');
  await cp(await templateData(), data, { recursive: true });
  process.env.DATA_DIR = data;
  const ctx: TestContext = { dir, seq: 0, app: undefined, close: async () => {} };
  await open(ctx);
  return ctx;
};

export const restartTestApp = async (ctx: TestContext): Promise<void> => {
  await ctx.close();
  await open(ctx);
};

export const disposeTestApp = async (ctx: TestContext): Promise<void> => {
  await ctx.close();
  await rm(ctx.dir, { recursive: true, force: true });
};

export interface Reply {
  status: number;
  text: string;
  body: any;
}

export const call = async (
  ctx: TestContext,
  method: string,
  path: string,
  payload?: unknown,
  rawBody?: string,
): Promise<Reply> => {
  const init: { method: string; headers?: Record<string, string>; body?: string } = { method };
  if (rawBody !== undefined) {
    init.headers = { 'content-type': 'application/json' };
    init.body = rawBody;
  } else if (payload !== undefined) {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(payload);
  }
  const response = await ctx.app.request(path, init);
  const text = await response.text();
  let body: any = undefined;
  if (text !== '') {
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
  }
  return { status: response.status, text, body };
};

export const sampleValue = (
  entity: EntityMeta,
  field: FieldMeta,
  slot: number,
  index: number,
): any => {
  switch (field.type) {
    case 'text': {
      const suffix = ' ' + slot;
      const room = (field.maxLength ?? 60) - suffix.length;
      return field.label.slice(0, Math.max(0, room)) + suffix;
    }
    case 'integer':
    case 'number': {
      const low = field.min ?? 1;
      return Math.min(Math.max(low, 1), field.max ?? Number.MAX_SAFE_INTEGER);
    }
    case 'boolean':
      return true;
    case 'date':
      // The field index keeps a later date field later than an earlier one, so ordered invariants hold.
      return new Date(BASE + (slot * 10 + index) * DAY).toISOString().slice(0, 10);
    case 'datetime':
      return new Date(BASE + slot * DAY + index * 3600000).toISOString();
    case 'enum': {
      if (field.defaultValue !== undefined) return field.defaultValue;
      const transition = entity.invariants.find(
        (invariant) => invariant.kind === 'transitions' && invariant.field === field.name,
      );
      return transition ? transition.initial : (field.values ?? [])[0];
    }
    default:
      return undefined;
  }
};

export const buildBody = async (
  ctx: TestContext,
  entityName: string,
  overrides: Record<string, unknown> = {},
): Promise<Record<string, any>> => {
  const entity = entityNamed(entityName);
  ctx.seq += 1;
  const slot = ctx.seq;
  const body: Record<string, any> = {};
  let index = 0;
  for (const field of entity.fields) {
    index += 1;
    if (field.name in overrides || !field.required) continue;
    if (field.type === 'reference') {
      const parent = await makeRow(ctx, field.references ?? '');
      body[field.name] = parent.id;
    } else {
      body[field.name] = sampleValue(entity, field, slot, index);
    }
  }
  for (const [key, value] of Object.entries(overrides)) body[key] = value;
  return body;
};

export const makeRow = async (
  ctx: TestContext,
  entityName: string,
  overrides: Record<string, unknown> = {},
): Promise<Record<string, any>> => {
  const entity = entityNamed(entityName);
  const body = await buildBody(ctx, entityName, overrides);
  const reply = await call(ctx, 'POST', '/api/' + entity.plural, body);
  if (reply.status !== 201) {
    throw new Error('setup: POST /api/' + entity.plural + ' returned ' + reply.status + ' ' + reply.text);
  }
  return reply.body;
};

export const expectRowMatches = (
  row: Record<string, any>,
  sent: Record<string, any>,
  entityName: string,
): void => {
  const entity = entityNamed(entityName);
  for (const [name, value] of Object.entries(sent)) {
    const field = entity.fields.find((candidate) => candidate.name === name);
    if (field && field.type === 'datetime') expect(Date.parse(row[name])).toBe(Date.parse(value));
    else expect(row[name]).toEqual(value);
  }
};
`;

export const helpersSource = (model: SystemDataModel): string => {
  const slim = model.entities.map((entity) => ({
    name: entity.name,
    plural: entity.plural,
    label: entity.label,
    fields: entity.fields.map((field) => ({ ...field })),
    operations: [...entity.operations],
    invariants: entity.invariants.map((invariant) => ({ ...invariant })),
    ...(model.access === undefined
      ? {}
      : { ownReadRoles: ownReadRoles(model.access, entity.name) }),
  }));
  const json = JSON.stringify(slim, null, 2);
  const source = HELPERS.replace('__ENTITIES__', () => json) + '\n';
  return model.access === undefined ? source : accessHelpers(source, model.access);
};
