import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type {
  EntityField,
  EntityInvariant,
  SystemDataModel,
  SystemEntity,
} from '@vibeproductpal/domain';

/**
 * A small app that keeps the HTTP contract of docs/GENERATED_FULLSTACK_PROFILE.md for any data
 * model, in memory. It exists to judge the evaluator: with a defect the checks must fail, and
 * without one, whatever its habits, they must pass. It shares no code with either side.
 */
export type Defect =
  | 'overlap-only-same-start'
  | 'overlap-misses-left-edge'
  | 'overlap-misses-right-edge'
  | 'overlap-misses-inside'
  | 'overlap-misses-around'
  | 'overlap-refuses-touching'
  | 'overlap-ignores-scope'
  | 'overlap-only-on-create'
  | 'overlap-reads-before-it-waits'
  | 'patch-unvalidated'
  | 'enum-any'
  | 'patch-empties-optional'
  | 'patch-restores-defaults'
  | 'unique-only-on-create'
  | 'unique-counts-itself'
  | 'any-first-state'
  | 'flow-only-from-start'
  | 'offset-ignored'
  | 'total-of-one'
  | 'enum-filter-ignored'
  | 'drops-first-row'
  | 'blanks-differ'
  | 'null-is-not-left-out'
  | 'nulls-never-equal'
  | 'range-may-be-inverted'
  | 'range-may-be-empty'
  | 'nul-crashes'
  | 'blank-required-text'
  | 'ordered-allows-equal'
  | 'ordered-only-on-create'
  | 'together-compares-first-only'
  | 'limit-ignores-second-scope'
  | 'limit-one-too-many'
  | 'cascade-keeps-rows'
  | 'dangling-reference';

/** Choices the contract leaves open. None of them is a defect. */
export interface Habits {
  readonly clampsLimit?: boolean;
  readonly newestFirst?: boolean;
  /** Ids start here and grow by seven. */
  readonly firstId?: number;
  readonly keepsBlankText?: boolean;
  readonly refusesBlankText?: boolean;
  readonly storesNul?: boolean;
  readonly otherWords?: boolean;
}

type Value = string | number | boolean | null;
type Row = Record<string, Value>;

class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly fields: readonly string[] = [],
  ) {
    super(code);
  }
}
const conflict = (...fields: string[]) => new Refusal(409, 'CONFLICT', fields);
const invalid = (...fields: string[]) => new Refusal(422, 'VALIDATION_FAILED', fields);

const NUL = String.fromCharCode(0);
const isDay = (text: string) =>
  /^\d{4}-\d\d-\d\d$/u.test(text) &&
  !Number.isNaN(Date.parse(text)) &&
  new Date(text).toISOString().startsWith(text);

export const referenceApp = (
  model: SystemDataModel,
  {
    defect,
    habits = {},
    seeded = false,
  }: { defect?: Defect; habits?: Habits; seeded?: boolean } = {},
) => {
  const has = (name: Defect) => defect === name;
  const tables = new Map(model.entities.map(({ name }) => [name, new Map<number, Row>()]));
  const rowsOf = (name: string) => tables.get(name)!;
  const apart = habits.firstId === undefined ? 1 : 7;
  let last = (habits.firstId ?? 1) - apart;
  const nextId = () => (last += apart);
  const stamp = '2026-12-24T00:00:00.000Z';

  const fits = (field: EntityField, value: unknown): value is Value => {
    switch (field.type) {
      case 'text':
        return (
          typeof value === 'string' &&
          value.length <= (field.maxLength ?? 10000) &&
          (!field.required || has('blank-required-text') || value.trim() !== '') &&
          !(habits.refusesBlankText === true && value.trim() === '') &&
          (habits.storesNul === true || !value.includes(NUL))
        );
      case 'integer':
      case 'number':
        return (
          typeof value === 'number' &&
          (field.type === 'number' || Number.isInteger(value)) &&
          value >= (field.min ?? -Infinity) &&
          value <= (field.max ?? Infinity)
        );
      case 'boolean':
        return typeof value === 'boolean';
      case 'date':
        return typeof value === 'string' && isDay(value);
      case 'datetime':
        return (
          typeof value === 'string' &&
          /T.+(Z|[+-]\d\d:\d\d)$/u.test(value) &&
          !Number.isNaN(Date.parse(value))
        );
      case 'enum':
        return typeof value === 'string' && (has('enum-any') || field.values!.includes(value));
      case 'reference':
        return Number.isInteger(value);
    }
  };

  /** The fields of a body, as they are stored. */
  const read = (entity: SystemEntity, body: unknown, unchecked: boolean): Row => {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw invalid('body');
    const out: Row = {};
    for (const [name, value] of Object.entries(body)) {
      const field = entity.fields.find((candidate) => candidate.name === name);
      if (field === undefined) throw invalid(name);
      if (has('nul-crashes') && typeof value === 'string' && value.includes(NUL))
        throw new Error('invalid byte sequence');
      if (!unchecked && !(value === null ? !field.required : fits(field, value)))
        throw invalid(name);
      const text = typeof value === 'string' && field.type === 'text';
      const keeps = habits.keepsBlankText === true || has('blanks-differ');
      out[name] =
        text && !field.required && value.trim() === '' && !keeps
          ? null
          : field.type === 'datetime' && typeof value === 'string'
            ? new Date(value).toISOString()
            : (value as Value);
    }
    return out;
  };

  const order = (entity: SystemEntity, name: string, value: Value) =>
    ['date', 'datetime'].includes(entity.fields.find((field) => field.name === name)!.type)
      ? Date.parse(String(value))
      : Number(value);

  /** One value for every way of leaving a field empty. */
  const bucket = (value: Value | undefined) => {
    if (has('null-is-not-left-out') && value === undefined) return 'left out';
    if (value === null || value === undefined)
      return has('nulls-never-equal') ? Symbol('null') : null;
    return typeof value === 'string' && value.trim() === '' && !has('blanks-differ') ? null : value;
  };
  const same = (names: readonly string[], a: Row, b: Row) =>
    names.every((name) => bucket(a[name]) === bucket(b[name]));

  const keep = (
    entity: SystemEntity,
    rule: EntityInvariant,
    row: Row,
    before: Row | null,
    now: readonly Row[],
  ) => {
    const others = now.filter(({ id }) => id !== row.id);
    const at = (name: string, of = row) => order(entity, name, of[name]!);
    const filled = (name: string) => row[name] !== null && row[name] !== undefined;
    switch (rule.kind) {
      case 'ordered': {
        if (!filled(rule.left) || !filled(rule.right)) return;
        if (before !== null && has('ordered-only-on-create')) return;
        if (has('ordered-allows-equal') && at(rule.left) === at(rule.right)) return;
        if (at(rule.left) >= at(rule.right)) throw invalid(rule.right);
        return;
      }
      case 'unique-together': {
        const names = has('together-compares-first-only') ? rule.fields.slice(0, 1) : rule.fields;
        if (others.some((other) => same(names, row, other))) throw conflict(...rule.fields);
        return;
      }
      case 'no-overlap': {
        if (!filled(rule.start) || !filled(rule.end)) return;
        const [start, end] = [at(rule.start), at(rule.end)];
        if (start > end && !has('range-may-be-inverted')) throw invalid(rule.end);
        if (start === end && !has('range-may-be-empty')) throw invalid(rule.end);
        const free = (one: Row) =>
          rule.ignoreWhen !== undefined &&
          rule.ignoreWhen.values.includes(String(one[rule.ignoreWhen.field]));
        if (free(row) || (before !== null && has('overlap-only-on-create'))) return;
        const clash = others.some((other) => {
          if (free(other) || other[rule.start] === null || other[rule.end] === null) return false;
          if (!has('overlap-ignores-scope') && !same(rule.scope, row, other)) return false;
          const [from, to] = [at(rule.start, other), at(rule.end, other)];
          if (has('overlap-only-same-start')) return start === from;
          if (has('overlap-refuses-touching')) return start <= to && end >= from;
          if (has('overlap-misses-left-edge') && start < from && end < to) return false;
          if (has('overlap-misses-right-edge') && start > from && end > to) return false;
          if (has('overlap-misses-inside') && start >= from && end <= to && end - start < to - from)
            return false;
          if (has('overlap-misses-around') && start < from && end > to) return false;
          return start < to && end > from;
        });
        if (clash) throw conflict(rule.start);
        return;
      }
      case 'transitions': {
        const state = row[rule.field];
        if (before === null) {
          if (state !== rule.initial && !has('any-first-state')) throw conflict(rule.field);
          return;
        }
        const was = before[rule.field];
        if (state === was || (has('flow-only-from-start') && was !== rule.initial)) return;
        if (!rule.allowed.some(({ from, to }) => from === was && to === state))
          throw conflict(rule.field);
        return;
      }
      case 'required-when': {
        const value = row[rule.field];
        const empty = value === null || value === undefined || String(value).trim() === '';
        if (rule.when.values.includes(String(row[rule.when.field])) && empty)
          throw invalid(rule.field);
        return;
      }
      case 'limit': {
        const free = (one: Row) =>
          rule.ignoreWhen !== undefined &&
          rule.ignoreWhen.values.includes(String(one[rule.ignoreWhen.field]));
        const scope = has('limit-ignores-second-scope') ? rule.scope.slice(0, 1) : rule.scope;
        const count = others.filter((other) => !free(other) && same(scope, row, other)).length;
        if (!free(row) && count >= rule.max + (has('limit-one-too-many') ? 1 : 0))
          throw conflict(rule.scope[0]!);
        return;
      }
      case 'locked-when':
        return;
    }
  };
  const closed = (entity: SystemEntity, row: Row, changes: Row | null) => {
    for (const rule of entity.invariants)
      if (
        rule.kind === 'locked-when' &&
        rule.when.values.includes(String(row[rule.when.field])) &&
        (changes === null || Object.keys(changes).join() !== rule.when.field)
      )
        throw conflict(rule.when.field);
  };

  const save = async (entity: SystemEntity, row: Row, before: Row | null) => {
    const table = rowsOf(entity.name);
    // Rules about other rows; the ones about the row itself are looked at first.
    const own = ['ordered', 'required-when'];
    const rules = [...entity.invariants].sort(
      (a, b) => Number(own.includes(b.kind)) - Number(own.includes(a.kind)),
    );
    const now = [...table.values()];
    if (has('overlap-reads-before-it-waits')) await new Promise((done) => setTimeout(done, 20));
    for (const field of entity.fields) {
      const value = row[field.name] ?? null;
      if (field.type === 'reference' && value !== null && !has('dangling-reference'))
        if (!rowsOf(field.references!).has(Number(value))) throw invalid(field.name);
      if (
        field.unique !== true ||
        value === null ||
        (before !== null && has('unique-only-on-create'))
      )
        continue;
      const taken = [...table.values()].some(
        (other) =>
          (has('unique-counts-itself') || other.id !== row.id) && other[field.name] === value,
      );
      if (taken) throw conflict(field.name);
    }
    for (const rule of rules) keep(entity, rule, row, before, now);
    table.set(Number(row.id), row);
    return row;
  };

  /** The rows that go with a deleted one, or a refusal when one of them holds it. */
  const remove = (entity: SystemEntity, id: number) => {
    const going: [string, number][] = [[entity.name, id]];
    for (const [name, gone] of going)
      for (const child of model.entities)
        for (const field of child.fields)
          if (field.type === 'reference' && field.references === name)
            for (const row of rowsOf(child.name).values()) {
              if (
                row[field.name] !== gone ||
                going.some(([a, b]) => a === child.name && b === row.id)
              )
                continue;
              if (field.onDelete !== 'cascade') throw conflict();
              if (!has('cascade-keeps-rows')) going.push([child.name, Number(row.id)]);
            }
    for (const [name, gone] of going) rowsOf(name).delete(gone);
  };

  /** What is sent: a field nobody named reads as null, whatever the table holds. */
  const shown = (entity: SystemEntity, row: Row) => ({
    ...row,
    ...Object.fromEntries(entity.fields.map(({ name }) => [name, row[name] ?? null])),
  });

  const list = (entity: SystemEntity, query: URLSearchParams) => {
    const number = (name: string, otherwise: number) => {
      const value = Number(query.get(name) ?? otherwise);
      if (!Number.isInteger(value) || value < 0) throw invalid(name);
      return value;
    };
    const asked = number('limit', 50);
    if (asked > 200 && habits.clampsLimit !== true) throw invalid('limit');
    const limit = Math.min(asked, 200);
    const offset = has('offset-ignored') ? 0 : number('offset', 0);
    let rows = [...rowsOf(entity.name).values()].map((row) => shown(entity, row));
    if (habits.newestFirst === true) rows.reverse();
    for (const field of entity.fields) {
      const wanted = query.get(field.name);
      if (wanted === null || !['enum', 'reference', 'boolean'].includes(field.type)) continue;
      if (field.type === 'enum' && has('enum-filter-ignored')) continue;
      rows = rows.filter((row) => String((row as Row)[field.name]) === wanted);
    }
    const total = has('total-of-one') ? Math.min(1, rows.length) : rows.length;
    return { items: rows.slice(offset, offset + limit), total };
  };

  const startOf = (entity: SystemEntity): Row => {
    const row: Row = {};
    for (const field of entity.fields) {
      if (field.defaultValue !== undefined) row[field.name] = field.defaultValue;
      for (const rule of entity.invariants)
        if (rule.kind === 'transitions' && rule.field === field.name)
          row[field.name] = rule.initial;
    }
    return row;
  };
  const defaultsOf = (entity: SystemEntity): Row =>
    Object.fromEntries(
      entity.fields.flatMap(({ name, defaultValue }) =>
        defaultValue === undefined ? [] : [[name, defaultValue]],
      ),
    );

  const answer = async (method: string, url: URL, text: string): Promise<[number, unknown?]> => {
    const [, api, plural, id, more] = url.pathname.split('/');
    if (api === 'api' && plural === 'openapi.json')
      return [200, { openapi: '3.1.0', paths: pathsOf(model) }];
    if (api === 'api' && plural === 'health') return [200, { status: 'ok', database: 'ok' }];
    const entity = model.entities.find((candidate) => candidate.plural === plural);
    const operation = {
      GET: id === undefined ? 'list' : 'read',
      POST: 'create',
      PATCH: 'update',
      DELETE: 'delete',
    }[method];
    if (
      entity === undefined ||
      more !== undefined ||
      !entity.operations.some((one) => one === operation)
    )
      throw new Refusal(404, 'NOT_FOUND');
    if ((operation === 'list' || operation === 'create') !== (id === undefined))
      throw new Refusal(404, 'NOT_FOUND');
    if (operation === 'list') return [200, list(entity, url.searchParams)];
    const table = rowsOf(entity.name);
    let body: unknown;
    if (operation === 'create' || operation === 'update')
      try {
        body = JSON.parse(text);
      } catch {
        throw new Refusal(400, 'MALFORMED_REQUEST');
      }
    if (operation === 'create') {
      const sent = read(entity, body, false);
      for (const field of entity.fields)
        if (
          field.required &&
          sent[field.name] === undefined &&
          startOf(entity)[field.name] === undefined
        )
          throw invalid(field.name);
      const row = {
        id: nextId(),
        created_at: stamp,
        updated_at: stamp,
        ...startOf(entity),
        ...sent,
      };
      const saved = await save(entity, row, null);
      if (has('drops-first-row') && table.size > 1 && entity === model.entities[0])
        table.delete(Math.min(...table.keys()));
      return [201, shown(entity, saved)];
    }
    const row = table.get(Number(id));
    if (row === undefined) throw new Refusal(404, 'NOT_FOUND');
    if (operation === 'read') return [200, shown(entity, row)];
    if (operation === 'delete') {
      closed(entity, row, null);
      remove(entity, Number(id));
      return [204];
    }
    const changes = read(entity, body, has('patch-unvalidated'));
    closed(entity, row, changes);
    const emptied = Object.fromEntries(
      entity.fields.flatMap(({ name, required }) => (required ? [] : [[name, null]])),
    );
    const next = {
      ...row,
      ...(has('patch-empties-optional') ? emptied : {}),
      ...(has('patch-restores-defaults') ? defaultsOf(entity) : {}),
      ...changes,
    };
    return [200, shown(entity, await save(entity, next, row))];
  };

  if (seeded)
    for (const entity of model.entities)
      for (const seed of entity.seed ?? []) {
        // References name the position of a seeded row, and every table starts at the first id.
        const id = rowsOf(entity.name).size + 1;
        rowsOf(entity.name).set(id, {
          id,
          created_at: stamp,
          updated_at: stamp,
          ...startOf(entity),
          ...seed,
        });
        last = Math.max(last, id);
      }

  const listen = async (): Promise<{ readonly url: string; readonly server: Server }> => {
    const server = createServer((request, response) => {
      let text = '';
      request.on('data', (chunk) => (text += chunk));
      request.on('end', async () => {
        const send = (status: number, body?: unknown) =>
          response
            .writeHead(status, { 'content-type': 'application/json' })
            .end(body === undefined ? undefined : JSON.stringify(body));
        try {
          send(...(await answer(request.method!, new URL(request.url!, 'http://app'), text)));
        } catch (error) {
          if (!(error instanceof Refusal)) {
            send(500, { error: { code: 'INTERNAL_ERROR', message: 'Unexpected.' } });
            return;
          }
          const say = habits.otherWords === true ? 'Das geht nicht.' : error.code;
          const fields = Object.fromEntries(error.fields.map((name) => [name, say]));
          send(error.status, {
            error: {
              code: error.code,
              message: say,
              ...(error.fields.length > 0 ? { fields } : {}),
            },
          });
        }
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  };
  return { listen, tables };
};

const pathsOf = (model: SystemDataModel) =>
  Object.fromEntries(
    model.entities.flatMap(({ plural, operations }) => {
      const doing = (names: Record<string, string>) =>
        Object.fromEntries(
          Object.entries(names).flatMap(([operation, method]) =>
            operations.some((one) => one === operation) ? [[method, {}]] : [],
          ),
        );
      const all = doing({ list: 'get', create: 'post' });
      const one = doing({ read: 'get', update: 'patch', delete: 'delete' });
      return [
        ...(Object.keys(all).length > 0 ? [[`/api/${plural}`, all]] : []),
        ...(Object.keys(one).length > 0 ? [[`/api/${plural}/{id}`, one]] : []),
      ];
    }),
  );
