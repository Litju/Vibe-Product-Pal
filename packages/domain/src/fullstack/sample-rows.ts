import { unorderedRange, valueBounds, wayTo } from '../rule-support';
import type {
  EntityField,
  EntityInvariant,
  SystemDataModel,
  SystemEntity,
} from '../system-data-model';
import type { SystemAccess } from '../system-access';

/**
 * Sample rows for the generated tests. Most plans are served by the plain helpers, which number
 * each value. Some are not: a whole number is the same in every row, an end may be declared before
 * its start, and a row of an entity without `create` cannot be added through the API. Those plans
 * get helpers that look for values that keep every rule next to the rows already there.
 */
const VARIES: readonly EntityField['type'][] = ['text', 'date', 'datetime', 'reference'];

/** Whether numbered values are different in every row, however many there are. */
const varies = ({ type, maxLength }: EntityField): boolean =>
  VARIES.includes(type) && (maxLength ?? 60) >= 6;

/**
 * Whether no other rule of the entity can answer for this one, or stop a row that this one lets
 * through. A unique field is no obstacle as long as this rule leaves it free and it can vary.
 */
export const actsAlone = (entity: SystemEntity, rule: EntityInvariant): boolean => {
  const names =
    rule.kind === 'unique-together'
      ? rule.fields
      : rule.kind === 'limit'
        ? rule.scope
        : rule.kind === 'no-overlap'
          ? [rule.start, rule.end, ...rule.scope]
          : [];
  return (
    entity.fields.every(
      (field) =>
        !field.unique || (!names.includes(field.name) && (!field.required || varies(field))),
    ) &&
    entity.invariants.every(
      (other) => other === rule || !['unique-together', 'no-overlap', 'limit'].includes(other.kind),
    )
  );
};

/** Whether the rules may leave place for only a few rows, however they are filled in. */
export const isTight = (entity: SystemEntity): boolean =>
  entity.fields.some(
    (field) =>
      field.unique &&
      !varies(field) &&
      (field.required ||
        field.defaultValue !== undefined ||
        entity.invariants.some((it) => it.kind === 'transitions' && it.field === field.name)),
  ) ||
  entity.invariants.some((rule) => {
    if (rule.kind === 'unique-together')
      return !entity.fields.some((field) => rule.fields.includes(field.name) && varies(field));
    // Only so many ranges fit side by side between narrow limits.
    return (
      rule.kind === 'no-overlap' &&
      [rule.start, rule.end].some((name) => {
        const range = valueBounds(entity).get(name);
        return range !== undefined && range.high - range.low < 60;
      })
    );
  });

/** Whether numbered values, and the tests written for them, suit the entity. */
const isPlain = (entity: SystemEntity, model: SystemDataModel): boolean => {
  const { fields, invariants, operations } = entity;
  const field = (name: string): EntityField => fields.find((it) => it.name === name)!;
  const position = (name: string): number => fields.indexOf(field(name));
  const forward = (start: string, end: string): boolean =>
    ['date', 'datetime'].includes(field(start).type) &&
    [start, end].every((name) => field(name).required) &&
    position(start) < position(end);
  const suits = (rule: EntityInvariant): boolean => {
    switch (rule.kind) {
      case 'ordered':
        return forward(rule.left, rule.right);
      case 'no-overlap': {
        const initial = invariants.find(
          (it) => it.kind === 'transitions' && it.field === rule.ignoreWhen?.field,
        );
        const state = rule.ignoreWhen === undefined ? undefined : field(rule.ignoreWhen.field);
        const start =
          initial?.kind === 'transitions'
            ? initial.initial
            : (state?.defaultValue ?? state?.values?.[0]);
        return (
          !unorderedRange(entity, rule) &&
          actsAlone(entity, rule) &&
          !(rule.ignoreWhen?.values ?? []).includes(String(start))
        );
      }
      case 'unique-together':
        return (
          actsAlone(entity, rule) &&
          rule.fields.every((name) => field(name).required) &&
          rule.fields.some((name) => varies(field(name)))
        );
      case 'limit': {
        const state = rule.ignoreWhen === undefined ? undefined : field(rule.ignoreWhen.field);
        return (
          actsAlone(entity, rule) &&
          !(rule.ignoreWhen?.values ?? []).includes(
            String(state?.defaultValue ?? state?.values?.[0]),
          ) &&
          rule.scope.every((name) => field(name).defaultValue === undefined)
        );
      }
      case 'transitions': {
        const { initial, allowed } = rule;
        const values = field(rule.field).values ?? [];
        const refuses = (from: string): boolean =>
          values.some(
            (to) => to !== from && !allowed.some((edge) => edge.from === from && edge.to === to),
          );
        const next = allowed.find(({ from }) => from === initial);
        return (
          field(rule.field).required && next !== undefined && (refuses(initial) || refuses(next.to))
        );
      }
      case 'required-when':
        return (
          field(rule.field).defaultValue === undefined &&
          invariants.every(
            (it) =>
              it === rule ||
              ((it.kind === 'ordered'
                ? ![it.left, it.right].includes(rule.field)
                : it.kind !== 'limit' || !it.scope.includes(rule.field)) &&
                !(it.kind === 'required-when' && it.field === rule.field)),
          )
        );
      case 'locked-when':
        return (
          invariants.filter(({ kind }) => kind === 'locked-when').length === 1 &&
          fields.every(
            ({ type, min, max }) =>
              !['integer', 'number'].includes(type) || (max ?? 9e9) >= Math.max(min ?? 1, 1) + 1,
          )
        );
    }
  };
  const inRules = new Set(
    invariants.flatMap((rule) =>
      rule.kind === 'ordered'
        ? [rule.left, rule.right]
        : rule.kind === 'no-overlap'
          ? [rule.start, rule.end, ...rule.scope]
          : rule.kind === 'required-when'
            ? [rule.field]
            : rule.kind === 'limit'
              ? rule.scope
              : [],
    ),
  );
  // The field an update test falls back to when no rule leaves one alone.
  const changeable = fields.some(
    ({ name, type, min, max }) =>
      type === 'text' ||
      (!inRules.has(name) &&
        (['date', 'datetime', 'boolean'].includes(type) ||
          (['integer', 'number'].includes(type) && (max ?? 9e9) >= Math.max(min ?? 1, 1) + 1))),
  );
  const first = fields.find(({ required }) => required);
  const referenced = model.entities.some((other) =>
    other.fields.some(({ references }) => references === entity.name),
  );
  return (
    (['list', 'read', 'create', 'update'] as const).every((it) => operations.includes(it)) &&
    (operations.includes('delete') || !referenced) &&
    // Someone's right to delete is tried last, once nothing else needs the row.
    (model.access === undefined ||
      !operations.includes('delete') ||
      operations.at(-1) === 'delete') &&
    first !== undefined &&
    first.defaultValue === undefined &&
    changeable &&
    fields.every(
      (it) =>
        (!it.unique || (it.required && varies(it))) &&
        (it.type !== 'text' || (it.maxLength ?? 60) >= 6) &&
        (it.type !== 'integer' || ((it.min ?? 0) >= -2147483648 && (it.min ?? 0) <= 2147483647)) &&
        [it.min, it.max].every((edge) => edge === undefined || Math.abs(edge) < 1e15),
    ) &&
    invariants.every(suits)
  );
};

export const needsCare = (model: SystemDataModel): boolean =>
  !model.entities.every((entity) => isPlain(entity, model));

/** What the careful helpers know of a field besides the plan: its range, and values to leave alone. */
export const sampleHints = (
  entity: SystemEntity,
  field: EntityField,
  access: SystemAccess | undefined,
): Readonly<Record<string, unknown>> => {
  const range = valueBounds(entity).get(field.name);
  const guards = access?.entities.find((rule) => rule.entity === entity.name)?.guards ?? [];
  const avoid = [
    ...guards.flatMap((guard) => (guard.field === field.name ? guard.values : [])),
    ...entity.invariants.flatMap((rule) => {
      const condition =
        rule.kind === 'required-when' || rule.kind === 'locked-when'
          ? rule.when
          : rule.kind === 'limit' || rule.kind === 'no-overlap'
            ? rule.ignoreWhen
            : undefined;
      return condition?.field === field.name ? condition.values : [];
    }),
  ];
  return {
    ...(range === undefined ? {} : range),
    ...(avoid.length === 0 ? {} : { avoid: [...new Set(avoid)] }),
  };
};

/** The careful counterpart of everything from `sampleValue` to `makeRow` in tests/helpers.ts. */
export const CAREFUL_HELPERS = String.raw`type Row = Record<string, any>;

const TURNS = 60;

/** What a field of a new row holds when nobody sends it. */
const leftOut = (entity: EntityMeta, field: FieldMeta): any => {
  const flow = entity.invariants.find((rule) => rule.kind === 'transitions' && rule.field === field.name);
  const value = flow?.initial ?? field.defaultValue ?? null;
  return field.type === 'datetime' && value !== null ? new Date(value).toISOString() : value;
};

/** Values to try for a field, the best first. They start at another place for each row. */
const choices = (entity: EntityMeta, field: FieldMeta, slot: number): any[] => {
  const turns = Array.from({ length: TURNS }, (_, turn) => slot + turn);
  switch (field.type) {
    case 'text': {
      const most = Math.min(field.maxLength ?? 60, 60);
      return turns.map((turn) => {
        const tail = most < 6 ? turn.toString(36).slice(-most) : ' ' + turn;
        return (field.label.trim().slice(0, Math.max(0, most - tail.length)) + tail).trim();
      });
    }
    case 'integer':
    case 'number': {
      const low = field.low ?? 0;
      const high = field.high ?? 0;
      if (high - low < TURNS && field.type === 'integer')
        return Array.from({ length: high - low + 1 }, (_, turn) => low + ((slot + turn) % (high - low + 1)));
      if (high - low < TURNS)
        return turns.map((turn) => Math.min(high, low + ((high - low) * (turn % (TURNS + 1))) / TURNS));
      const base = Math.max(Math.ceil(low), low < 1 ? Math.min(1, Math.floor(high) - TURNS) : low);
      const room = Math.max(1, Math.floor(high - base) - TURNS);
      return turns.map((_, turn) => base + (slot % room) + turn);
    }
    case 'boolean':
      return [true, false];
    case 'date':
      return turns.map((turn) => new Date(BASE + turn * DAY).toISOString().slice(0, 10));
    case 'datetime':
      return turns.map((turn) => new Date(BASE + turn * 3600000).toISOString());
    default: {
      const flow = entity.invariants.find((rule) => rule.kind === 'transitions' && rule.field === field.name);
      // A row that is not added through the API may have come further already.
      if (flow !== undefined)
        return entity.operations.includes('create') ? [flow.initial] : [...new Set([flow.initial, ...(field.values ?? [])])];
      const values = [...new Set([...(field.defaultValue === undefined ? [] : [field.defaultValue]), ...(field.values ?? [])])];
      const avoided = (value: any): boolean => (field.avoid ?? []).includes(value);
      return [...values.filter((value) => !avoided(value)), ...values.filter(avoided)];
    }
  }
};

const rulesOf = (entity: EntityMeta): any[] => [
  ...entity.invariants,
  ...entity.fields.filter((field) => field.unique).map((field) => ({ kind: 'unique', fields: [field.name] })),
];

const fieldsOf = (rule: any): string[] => {
  switch (rule.kind) {
    case 'unique':
    case 'unique-together':
      return rule.fields;
    case 'ordered':
      return [rule.left, rule.right];
    case 'required-when':
      return [rule.field, rule.when.field];
    case 'no-overlap':
    case 'limit':
      return [
        ...(rule.kind === 'limit' ? [] : [rule.start, rule.end]),
        ...rule.scope,
        ...(rule.ignoreWhen === undefined ? [] : [rule.ignoreWhen.field]),
      ];
    default:
      return [];
  }
};

/** Whether a row keeps one rule next to the other rows. */
const keeps = (rule: any, row: Row, others: Row[]): boolean => {
  const alike = (names: string[]) => (other: Row) => names.every((name) => other[name] === row[name]);
  const counts = (it: Row): boolean =>
    rule.ignoreWhen === undefined || !rule.ignoreWhen.values.includes(it[rule.ignoreWhen.field]);
  switch (rule.kind) {
    case 'unique':
      return row[rule.fields[0]] === null || !others.some(alike(rule.fields));
    case 'unique-together':
      return !others.some(alike(rule.fields));
    case 'ordered':
      return row[rule.left] === null || row[rule.right] === null || row[rule.left] < row[rule.right];
    case 'required-when':
      return row[rule.field] !== null || !rule.when.values.includes(row[rule.when.field]);
    case 'limit':
      return !counts(row) || others.filter(counts).filter(alike(rule.scope)).length < rule.max;
    case 'no-overlap': {
      const [start, end] = [row[rule.start], row[rule.end]];
      if (start === null || end === null) return true;
      const clashes = (other: Row): boolean =>
        other[rule.start] !== null && other[rule.end] !== null && other[rule.start] < end && start < other[rule.end];
      return start < end && (!counts(row) || !others.filter(counts).filter(alike(rule.scope)).some(clashes));
    }
    default:
      return true;
  }
};

/** The narrowest range next to a partner that has its value, so that many ranges fit side by side. */
const nextTo = (rules: any[], field: FieldMeta, row: Row): any[] =>
  rules.flatMap((rule) => {
    const [left, right] = rule.kind === 'ordered' ? [rule.left, rule.right] : [rule.start, rule.end];
    if (left === undefined || ![left, right].includes(field.name)) return [];
    const partner = row[field.name === left ? right : left];
    const step = field.name === left ? -1 : 1;
    if (partner === null || partner === undefined) return [];
    if (field.type === 'date') return [new Date(Date.parse(partner) + step * DAY).toISOString().slice(0, 10)];
    if (field.type === 'datetime') return [new Date(Date.parse(partner) + step * 3600000).toISOString()];
    const value = partner + step;
    return value >= (field.low ?? value) && value <= (field.high ?? value) ? [value] : [];
  });

/** A field that needs a value, with the values to try. */
interface Open {
  field: FieldMeta;
  values: any[];
}

/** Finds values for the open fields that keep every rule they take part in, or null. */
const solve = (entity: EntityMeta, fixed: Row, open: Open[], others: Row[]): Row | null => {
  const rules = rulesOf(entity).map((rule) => ({ rule, names: fieldsOf(rule) }));
  let steps = 0;
  const place = (row: Row, at: number): Row | null => {
    const next = open[at];
    if (next === undefined) return row;
    const { name } = next.field;
    // A field that may stay empty is tried empty first.
    const [first, ...rest] = next.values;
    const near = nextTo(entity.invariants, next.field, row);
    for (const value of first === null ? [first, ...near, ...rest] : [...near, ...next.values]) {
      steps += 1;
      if (steps > 20000) return null;
      const tried = { ...row, [name]: value };
      const known = rules.filter(({ names }) => names.includes(name) && names.every((it) => it in tried));
      const found = known.every(({ rule }) => keeps(rule, tried, others)) ? place(tried, at + 1) : null;
      if (found !== null) return found;
    }
    return null;
  };
  return place(fixed, 0);
};

const tableOf = (entity: EntityMeta): any => (schema as any)[entity.plural + 'Table'];

/** The rows of an entity as the API shows them, read from the database. */
const rowsOf = async (ctx: TestContext, entity: EntityMeta): Promise<Row[]> => {
  const rows: Row[] = JSON.parse(JSON.stringify(await (ctx.db as any).select().from(tableOf(entity))));
  return rows.sort((left, right) => left.id - right.id);
};

/** Adds a row to an entity that the API cannot add rows to. */
const insertRow = async (ctx: TestContext, entity: EntityMeta, body: Row): Promise<Row | null> => {
  const values: Row = { ...body };
  for (const field of entity.fields) {
    values[field.name] ??= field.name in body ? null : leftOut(entity, field);
    if (field.type === 'datetime' && values[field.name] !== null) values[field.name] = new Date(values[field.name]);
  }
  let row: Row;
  try {
    [row] = await (ctx.db as any).insert(tableOf(entity)).values(values).returning({ id: tableOf(entity).id });
  } catch (error) {
    if ((error as any).cause?.code === '23505') return null;
    throw error;
  }
  return (await rowsOf(ctx, entity)).find(({ id }) => id === row.id)!;
};

/** Rows a new one may point at: one of its own first, then those there are. */
const targetsOf = async (ctx: TestContext, field: FieldMeta, fresh: boolean): Promise<number[]> => {
  const target = entityNamed(field.references ?? '');
  const known = (await rowsOf(ctx, target)).map(({ id }) => id);
  if (!fresh) return known;
  const added = await addRow(ctx, target.name);
  if (added === null && known.length === 0) throw new Error('setup: no row of ' + target.name + ' can be added');
  return added === null ? known : [added.id, ...known];
};

/**
 * A body for a new row that keeps every rule next to the rows there are. Optional fields stay out,
 * except those in filled and those a rule needs. What is overridden is taken as it is: when that
 * already breaks a rule, the rest is only made sound in itself.
 */
export const buildBody = async (
  ctx: TestContext,
  entityName: string,
  overrides: Row = {},
  filled: readonly string[] = [],
): Promise<Row> => {
  const entity = entityNamed(entityName);
  ctx.seq += 1;
  const ruled = new Set(rulesOf(entity).flatMap(fieldsOf));
  const fixed: Row = {};
  const open: Open[] = [];
  for (const field of entity.fields) {
    const { name, required } = field;
    const wanted = required || filled.includes(name);
    if (name in overrides) fixed[name] = overrides[name] ?? null;
    else if (!wanted && !ruled.has(name)) fixed[name] = leftOut(entity, field);
    else {
      const values =
        field.type === 'reference' ? await targetsOf(ctx, field, wanted) : choices(entity, field, ctx.seq);
      open.push({ field, values: wanted ? (ruled.has(name) ? values : values.slice(0, 1)) : [leftOut(entity, field), ...values] });
    }
  }
  const others = await rowsOf(ctx, entity);
  const row = solve(entity, fixed, open, others) ?? solve(entity, fixed, open, []);
  if (row === null) throw new Error('setup: no values keep the rules of ' + entityName);
  const body: Row = {};
  for (const field of entity.fields) {
    const { name } = field;
    if (name in overrides) body[name] = overrides[name];
    else if (field.required || filled.includes(name) || row[name] !== leftOut(entity, field)) body[name] = row[name];
  }
  return body;
};

/** Adds a row, or answers null when the rules leave no place for one more. */
export const addRow = async (
  ctx: TestContext,
  entityName: string,
  overrides: Row = {},
  filled: readonly string[] = [],
): Promise<Row | null> => {
  const entity = entityNamed(entityName);
  const body = await buildBody(ctx, entityName, overrides, filled);
  if (!entity.operations.includes('create')) return insertRow(ctx, entity, body);
  const reply = await call(ctx, 'POST', '/api/' + entity.plural, body);
  if (reply.status === 409) return null;
  if (reply.status !== 201) {
    throw new Error('setup: POST /api/' + entity.plural + ' returned ' + reply.status + ' ' + reply.text);
  }
  return reply.body;
};

export const makeRow = async (
  ctx: TestContext,
  entityName: string,
  overrides: Row = {},
  filled: readonly string[] = [],
): Promise<Row> => {
  const row = await addRow(ctx, entityName, overrides, filled);
  if (row === null) throw new Error('setup: the rules leave no place for a row of ' + entityName);
  return row;
};

/** A new row, or one that is there when the rules leave no place for another. */
export const anyRow = async (ctx: TestContext, entityName: string): Promise<Row> =>
  (await addRow(ctx, entityName)) ?? (await rowsOf(ctx, entityNamed(entityName)))[0]!;

/**
 * Sends a body the way the app takes it: as a new row, or else as a change of one that is there.
 * A change also says what the body leaves out, so that the row holds the body and nothing else.
 */
export const submit = async (ctx: TestContext, entityName: string, body: Row, target?: Row): Promise<Reply> => {
  const entity = entityNamed(entityName);
  if (target === undefined && entity.operations.includes('create')) return call(ctx, 'POST', '/api/' + entity.plural, body);
  const differs = (row: Row): boolean => Object.keys(body).some((name) => row[name] !== body[name]);
  const row = target ?? (await addRow(ctx, entityName)) ?? (await rowsOf(ctx, entity)).reverse().find(differs);
  if (row === undefined) throw new Error('setup: there is no other row of ' + entityName);
  const rest = entity.fields.filter(
    ({ name, required }) =>
      !required && !(name in body) && !entity.invariants.some((rule) => rule.kind === 'transitions' && rule.field === name),
  );
  const change = { ...Object.fromEntries(rest.map((field) => [field.name, leftOut(entity, field)])), ...body };
  const reply = await call(ctx, 'PATCH', '/api/' + entity.plural + '/' + row.id, change);
  return { ...reply, status: reply.status === 200 ? 201 : reply.status };
};

/** One row through the API, or from the database when the app has no such request. */
export const readBack = async (ctx: TestContext, entityName: string, id: number): Promise<Reply> => {
  const entity = entityNamed(entityName);
  if (entity.operations.includes('read')) return call(ctx, 'GET', '/api/' + entity.plural + '/' + id);
  const row = (await rowsOf(ctx, entity)).find((candidate) => candidate.id === id);
  return { status: row === undefined ? 404 : 200, text: '', body: row ?? { error: { code: 'NOT_FOUND' } } } as Reply;
};

export const listAll = async (ctx: TestContext, entityName: string): Promise<Reply> => {
  const entity = entityNamed(entityName);
  if (entity.operations.includes('list')) return call(ctx, 'GET', '/api/' + entity.plural + '?limit=200');
  const items = await rowsOf(ctx, entity);
  return { status: 200, text: '', body: { items, total: items.length } } as Reply;
};

/** The change that brings a row to a state, with every field that state makes necessary. */
export const stateChange = async (ctx: TestContext, entityName: string, row: Row, state: string, value: string): Promise<Row> => {
  const entity = entityNamed(entityName);
  const needed = entity.invariants
    .filter((rule) => rule.kind === 'required-when' && rule.when.field === state && rule.when.values.includes(value))
    .map((rule) => rule.field);
  const open = entity.fields
    .filter(({ name }) => needed.includes(name))
    .map((field): Open => ({ field, values: choices(entity, field, ctx.seq + 1) }));
  const fixed = Object.fromEntries(Object.entries({ ...row, [state]: value }).filter(([name]) => !needed.includes(name)));
  const others = (await rowsOf(ctx, entity)).filter(({ id }) => id !== row.id);
  const found = solve(entity, fixed, open, others) ?? solve(entity, fixed, open, []);
  if (found === null) throw new Error('setup: no values bring a row of ' + entityName + ' to ' + value);
  return Object.fromEntries([state, ...needed].map((name) => [name, found[name]]));
};

/** Takes a row through states, one after the other, and answers with the row as it is then. */
export const advance = async (ctx: TestContext, entityName: string, row: Row, state: string, way: readonly string[]): Promise<Row> => {
  let now = row;
  for (const value of way) {
    const change = await stateChange(ctx, entityName, now, state, value);
    const reply = await call(ctx, 'PATCH', '/api/' + entityNamed(entityName).plural + '/' + row.id, change);
    if (reply.status !== 200) throw new Error('setup: moving to ' + value + ' returned ' + reply.status + ' ' + reply.text);
    now = reply.body;
  }
  return now;
};

/** A change the rules allow, of a field they leave alone when there is one. Empty when nothing can change. */
export const changeOf = async (ctx: TestContext, entityName: string, row: Row, pointing = true): Promise<Row> => {
  const entity = entityNamed(entityName);
  const rules = rulesOf(entity);
  const others = (await rowsOf(ctx, entity)).filter(({ id }) => id !== row.id);
  const rank = (field: FieldMeta): number =>
    (rules.some((rule) => fieldsOf(rule).includes(field.name)) ? 4 : 0) + (field.type === 'text' ? 0 : field.type === 'enum' ? 2 : 1);
  const works = (name: string, value: any): boolean =>
    value !== row[name] &&
    rules.filter((rule) => fieldsOf(rule).includes(name)).every((rule) => keeps(rule, { ...row, [name]: value }, others));
  for (const field of [...entity.fields].sort((left, right) => rank(left) - rank(right))) {
    if (field.type === 'reference') continue;
    const value = [...choices(entity, field, ctx.seq + 1), ...(field.required ? [] : [null])].find(
      (candidate) => !(field.avoid ?? []).includes(candidate) && works(field.name, candidate),
    );
    const moves = entity.invariants.some((rule) => rule.kind === 'transitions' && rule.field === field.name);
    if (value !== undefined && !moves) return { [field.name]: value };
  }
  for (const field of pointing ? entity.fields.filter(({ type }) => type === 'reference') : []) {
    const value = (await targetsOf(ctx, field, true)).find((id) => id !== row.id && works(field.name, id));
    if (value !== undefined) return { [field.name]: value };
  }
  return {};
};

/** Another value of the right type for a field, or the same one when there is no other. */
export const otherValue = (entityName: string, name: string, row: Row): any => {
  const entity = entityNamed(entityName);
  const field = entity.fields.find((candidate) => candidate.name === name)!;
  if (field.type === 'reference') return row[name];
  return choices(entity, field, 1).find((value) => value !== row[name]) ?? row[name];
};
`;

export const CAREFUL_IMPORTS = [
  'addRow',
  'advance',
  'anyRow',
  'buildBody',
  'call',
  'changeOf',
  'disposeTestApp',
  'expectRowMatches',
  'listAll',
  'makeRow',
  'openTestApp',
  'otherValue',
  'readBack',
  'restartTestApp',
  'stateChange',
  'submit',
];

/** The way from a new row to one of the values, without a start the plan does not fix. */
export const wayFromStart = (
  entity: SystemEntity,
  field: string,
  values: readonly string[],
): readonly string[] | null => {
  const flow = entity.invariants.find((it) => it.kind === 'transitions' && it.field === field);
  return flow?.kind === 'transitions' && values.includes(flow.initial)
    ? []
    : wayTo(entity, field, values);
};
