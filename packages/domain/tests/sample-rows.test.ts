import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { parseNewSystemDataModel, parseSystemDataModel, valueBounds } from '../src';
import { buildLifecycleApp, lifecycleApp, type LifecycleApp } from './support/lifecycle-app';

const all = ['list', 'read', 'create', 'update', 'delete'];

interface Plan {
  readonly fields: readonly object[];
  readonly invariants?: readonly object[];
  readonly operations?: readonly string[];
}

const field = (name: string, type: string, more: object = {}) => ({
  name,
  label: name,
  type,
  required: true,
  ...more,
});
const entity = ({ fields, invariants = [], operations = all }: Plan) => ({
  name: 'thing',
  plural: 'things',
  label: 'Thing',
  description: 'A thing.',
  fields,
  invariants: invariants.map((rule) => ({ message: 'No.', ...rule })),
  operations,
});
const filesOf = (plan: Plan) => {
  const base = lifecycleApp('moveplan');
  const app = {
    ...base,
    architecture: {
      ...base.architecture,
      rules: [],
      constraints: [],
      failureModes: [],
      dataModel: { entities: [{ ...entity(plan), traceIds: ['core-use-cases'] }] },
    },
  } as unknown as LifecycleApp;
  const { files } = buildLifecycleApp(app).source;
  return (path: string): string => files.find((file) => file.path === path)!.content;
};

type Row = Record<string, any>;
interface Helpers {
  readonly makeRow: (ctx: object, name: string, over?: Row, filled?: string[]) => Promise<Row>;
  readonly addRow: (ctx: object, name: string, over?: Row) => Promise<Row | null>;
  readonly changeOf: (ctx: object, name: string, row: Row) => Promise<Row>;
  readonly stateChange: (
    ctx: object,
    name: string,
    row: Row,
    state: string,
    value: string,
  ) => Promise<Row>;
}

/** The generated tests/helpers.ts itself, with an app and a database that only keep rows. */
const running = (plan: Plan) => {
  const { outputText } = ts.transpileModule(filesOf(plan)('tests/helpers.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 },
  });
  const helpers = {};
  new Function('exports', 'require', outputText)(helpers, () => ({
    schema: { thingsTable: {} },
    afterAll: () => undefined,
  }));
  const rows: Row[] = [];
  const ctx = {
    seq: 0,
    db: { select: () => ({ from: async () => rows }) },
    app: {
      request: async (_path: string, { body }: { body: string }) => {
        const row = { id: rows.length + 1, ...JSON.parse(body) };
        for (const { name } of plan.fields as { name: string }[]) row[name] ??= null;
        rows.push(row);
        return new Response(JSON.stringify(row), { status: 201 });
      },
    },
  };
  return { ...(helpers as Helpers), ctx, rows };
};

const forward = { kind: 'ordered', id: 'forward', left: 'low', right: 'high' };

describe('sample rows of the generated tests', () => {
  it.each([
    ['whole numbers', 'integer', {}],
    ['numbers in a small space', 'number', { min: 0, max: 0.5 }],
    ['whole numbers in a small space', 'integer', { min: 7, max: 9 }],
    ['dates', 'date', {}],
    ['datetimes', 'datetime', {}],
  ])('put the start before the end, also when the end comes first: %s', async (_n, type, more) => {
    const { makeRow, ctx, rows } = running({
      fields: [field('high', type, more), field('low', type, more)],
      invariants: [forward],
    });
    for (let count = 0; count < 5; count += 1) await makeRow(ctx, 'thing');
    expect(rows).toHaveLength(5);
    for (const { low, high } of rows) expect(low < high, `${low} < ${high}`).toBe(true);
  });

  it('fill optional fields only when a test asks for them', async () => {
    const { makeRow, ctx } = running({
      fields: [
        field('high', 'integer', { required: false }),
        field('low', 'integer', { required: false }),
      ],
      invariants: [forward],
    });
    expect(await makeRow(ctx, 'thing')).toMatchObject({ low: null, high: null });
    const full = await makeRow(ctx, 'thing', {}, ['low', 'high']);
    expect(full.low).toBeLessThan(full.high);
  });

  it('use every free combination of a small unique-together rule, and then say so', async () => {
    const { addRow, ctx, rows } = running({
      fields: [
        field('grade', 'integer', { min: 1, max: 2 }),
        field('kind', 'enum', { values: ['a', 'b'] }),
      ],
      invariants: [{ kind: 'unique-together', id: 'once', fields: ['grade', 'kind'] }],
    });
    for (let count = 0; count < 4; count += 1) await addRow(ctx, 'thing');
    expect(new Set(rows.map(({ grade, kind }) => `${grade}${kind}`)).size).toBe(4);
  });

  it('lay ranges side by side and find the values a state needs', async () => {
    const { makeRow, stateChange, changeOf, ctx, rows } = running({
      fields: [
        field('high', 'integer', { required: false }),
        field('low', 'integer'),
        field('state', 'enum', { values: ['open', 'done'] }),
      ],
      invariants: [
        {
          ...forward,
          kind: 'no-overlap',
          left: undefined,
          right: undefined,
          start: 'low',
          end: 'high',
          scope: [],
        },
        {
          kind: 'transitions',
          id: 'flow',
          field: 'state',
          initial: 'open',
          allowed: [{ from: 'open', to: 'done' }],
        },
      ].map((rule) => JSON.parse(JSON.stringify(rule))),
    });
    for (let count = 0; count < 3; count += 1) await makeRow(ctx, 'thing', {}, ['high']);
    for (const [index, one] of rows.entries())
      for (const other of rows.slice(index + 1))
        expect(one.low < other.high && other.low < one.high).toBe(false);
    expect(await stateChange(ctx, 'thing', rows[0]!, 'state', 'done')).toEqual({ state: 'done' });
    // The state may move only along its steps, so a change of something else is offered.
    expect(Object.keys(await changeOf(ctx, 'thing', rows[0]!))).toEqual(['high']);
  });
});

describe('the generated tests of an entity without every operation', () => {
  it.each(all)('ask for nothing the app lacks: %s', (missing) => {
    const operations = all.filter((it) => it !== missing);
    const tests = filesOf({
      fields: [field('low', 'integer'), field('high', 'integer')],
      invariants: [forward],
      operations,
    })('tests/api.test.ts');
    const rule = tests.slice(tests.indexOf('[invariant:thing.forward]'));
    if (missing === 'update') expect(rule).not.toContain("'PATCH'");
    if (missing === 'create') expect(rule).toContain('submit(ctx, "thing"');
    if (missing === 'read' || missing === 'list') expect(rule).not.toContain("'GET'");
    expect(tests).not.toContain('throw new Error');
  });

  it('leave a plan alone that numbered values suit', () => {
    const helpers = filesOf({ fields: [field('name', 'text'), field('size', 'integer')] })(
      'tests/helpers.ts',
    );
    expect(helpers).toContain('export const sampleValue');
    expect(helpers).not.toContain('const solve');
  });
});

describe('the form test', () => {
  it('finds a control by its label as a person reads it, also when two are the same', () => {
    const ui = filesOf({
      fields: [
        field('one', 'text', { label: 'Full  name ' }),
        field('two', 'text', { label: 'Full name' }),
        field('three', 'text', { label: 'Town' }),
      ],
    })('tests/ui.test.tsx');
    expect(ui).toContain('getAllByLabelText("Full name (required)")[0]!');
    expect(ui).toContain('getAllByLabelText("Full name (required)")[1]!');
    expect(ui).toContain('getByLabelText("Town (required)")');
  });
});

describe('a datetime with a default value', () => {
  it('reaches the database as a moment, not as text', () => {
    const route = filesOf({
      fields: [field('at', 'datetime', { defaultValue: '2026-01-01T00:00:00Z' })],
    })('server/routes/things.ts');
    expect(route).toContain('at: new Date("2026-01-01T00:00:00Z")');
  });
});

describe('rules that no row can keep', () => {
  const problem = (plan: Plan): string => {
    const model = { entities: [{ ...entity(plan), brainstormRefs: [] }] };
    // A saved model with such rules still opens.
    expect(parseSystemDataModel(model).ok).toBe(true);
    const parsed = parseNewSystemDataModel(model);
    return parsed.ok ? '' : parsed.message;
  };

  it('are refused in a new model', () => {
    const back = { ...forward, id: 'back', left: 'high', right: 'low' };
    const [low, high] = [field('low', 'date'), field('high', 'date')];
    expect(problem({ fields: [low, high], invariants: [forward] })).toBe('');
    expect(problem({ fields: [low, high], invariants: [forward, back] })).toContain(
      'No row can keep both',
    );
    const limits = [field('low', 'integer', { min: 5 }), field('high', 'integer', { max: 5 })];
    expect(problem({ fields: limits, invariants: [forward] })).toContain('limits of "low"');
    expect(problem({ fields: [field('n', 'integer', { min: 3e9 })] })).toContain('whole number');
  });

  it('narrow what each number can be', () => {
    const chain = {
      fields: [
        field('a', 'integer', { min: 0 }),
        field('b', 'integer'),
        field('c', 'integer', { max: 9 }),
      ],
      invariants: [
        { ...forward, id: 'one', left: 'a', right: 'b' },
        { ...forward, id: 'two', left: 'b', right: 'c' },
      ],
    };
    expect(Object.fromEntries(valueBounds(entity(chain) as any))).toEqual({
      a: { low: 0, high: 7 },
      b: { low: 1, high: 8 },
      c: { low: 2, high: 9 },
    });
  });
});
