import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createDesignSceneArtifact,
  createSystemPayloadFromBrainstorm,
  deriveImplementationSpec,
  parseSystemDataModel,
  type EntityField,
  type EntityInvariant,
  type ImplementationSpecV1,
  type SystemDataModel,
  type SystemEntity,
} from '@vibeproductpal/domain';
import { observeRequirements } from '../src';
import { FormEntries } from '../src/acceptance/form-entries.mjs';
import { referenceApp, type Defect, type Habits } from './reference-app';

const projectId = 'reference';

// --- plans ------------------------------------------------------------------

const ALL = ['list', 'read', 'create', 'update', 'delete'] as const;
type Rule = EntityInvariant extends infer One
  ? One extends unknown
    ? Omit<One, 'message'>
    : never
  : never;
type Line = Partial<Omit<EntityField, 'name' | 'type'>>;
const field = (name: string, type: EntityField['type'], more: Line = {}): EntityField => ({
  name,
  label: name.replaceAll('_', ' '),
  type,
  required: true,
  ...more,
});
const optional = { required: false } as const;
const to = (references: string, more: Line = {}) =>
  field(`${references}_id`, 'reference', { references, onDelete: 'restrict', ...more });
const entity = (
  name: string,
  fields: readonly EntityField[],
  rules: readonly Rule[] = [],
  more: Partial<SystemEntity> = {},
): SystemEntity => ({
  name,
  plural: `${name}s`,
  label: name,
  description: name,
  fields,
  operations: ALL,
  invariants: rules.map(
    (rule) => ({ ...rule, message: `${rule.id} is broken.` }) as EntityInvariant,
  ),
  brainstormRefs: ['core-use-cases'],
  ...more,
});
const without = (...operations: string[]) => ({
  operations: ALL.filter((operation) => !operations.includes(operation)),
});
const plan = (...entities: SystemEntity[]): SystemDataModel => {
  const parsed = parseSystemDataModel({ entities });
  if (!parsed.ok) throw new Error(`${parsed.path}: ${parsed.message}`);
  return parsed.value;
};

const room = entity('room', [
  field('name', 'text', { unique: true, maxLength: 40 }),
  field('capacity', 'integer', { min: 1, max: 200 }),
  field('kind', 'enum', { values: ['open', 'quiet', 'workshop'], defaultValue: 'open' }),
  field('note', 'text', optional),
]);
const range = (more: object = {}): Rule => ({
  kind: 'no-overlap',
  id: 'free',
  start: 'starts_at',
  end: 'ends_at',
  scope: ['room_id'],
  ...more,
});
const ordered = (left: string, right: string): Rule => ({
  kind: 'ordered',
  id: 'range',
  left,
  right,
});
const flow: Rule = {
  kind: 'transitions',
  id: 'flow',
  field: 'status',
  initial: 'held',
  allowed: [
    { from: 'held', to: 'confirmed' },
    { from: 'held', to: 'cancelled' },
    { from: 'confirmed', to: 'done' },
  ],
};
const status = field('status', 'enum', { values: ['held', 'confirmed', 'cancelled', 'done'] });
const times = [field('starts_at', 'datetime'), field('ends_at', 'datetime')];
const booking = plan(
  room,
  entity(
    'booking',
    [
      to('room'),
      field('title', 'text', { maxLength: 80 }),
      ...times,
      status,
      field('note', 'text', optional),
    ],
    [
      ordered('starts_at', 'ends_at'),
      range({ ignoreWhen: { field: 'status', values: ['cancelled'] } }),
      flow,
    ],
  ),
);
/** Nothing but the no-overlap rule says that a range ends after it starts. */
const unordered = plan(
  room,
  entity('booking', [to('room'), field('title', 'text'), ...times], [range()]),
);
const stay = plan(
  entity(
    'stay',
    [field('starts_on', 'date'), field('ends_on', 'date')],
    [ordered('starts_on', 'ends_on')],
  ),
);
const byWing = (rule: Rule) =>
  plan(
    room,
    entity(
      'booking',
      [to('room'), field('wing', 'text', { ...optional, maxLength: 20 }), ...times],
      [rule],
    ),
  );
const wing = {
  overlap: byWing(range({ scope: ['room_id', 'wing'] })),
  limit: byWing({ kind: 'limit', id: 'few', max: 2, scope: ['room_id', 'wing'] }),
  together: byWing({ kind: 'unique-together', id: 'once', fields: ['room_id', 'wing'] }),
};

// --- running the checks -----------------------------------------------------

const specFor = (dataModel: SystemDataModel): ImplementationSpecV1 => {
  const system = createSystemPayloadFromBrainstorm(projectId, {
    id: 'b-1',
    projectId,
    arena: 'Brainstorm',
    version: 1,
    sourceWorkingRevision: 1,
    acceptedAt: '2026-12-24T00:00:00.000Z',
    origin: 'user-manual',
    dependencySnapshotIds: [],
    payload: {
      decisions: [
        {
          id: 'core-use-cases',
          label: 'Use cases',
          value: 'Keep it.',
          status: 'Confirmed',
          lineage: [],
        },
      ],
      directions: [],
      unresolvedItems: [],
      contradictions: [],
    },
  });
  if (!system.ok) throw new Error(system.error.message);
  return deriveImplementationSpec({
    projectId,
    brainstormSnapshotId: 'b-1',
    systemSnapshotId: 's-1',
    designSnapshotId: 'd-1',
    system: { ...system.value, dataModel },
    design: createDesignSceneArtifact(projectId, 's-1', { productName: 'Reference', dataModel }),
  });
};

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});
const judge = async (
  dataModel: SystemDataModel,
  options: { readonly defect?: Defect; readonly habits?: Habits; readonly seeded?: boolean } = {},
) => {
  const { url, server } = await referenceApp(dataModel, options).listen();
  servers.push(server);
  const { observations, failures } = await observeRequirements({
    spec: specFor(dataModel),
    target: { url, restart: async () => url },
  });
  const http = observations.filter(({ predicateId }) => !predicateId.startsWith('ui-'));
  const named = (wanted: string) =>
    http.filter((one) => one.status === wanted).map(({ predicateId }) => predicateId);
  return { observations: http, failures, failed: named('failed'), open: named('not-observed') };
};

// --- broken apps ------------------------------------------------------------

type Broken = readonly [Defect, SystemDataModel, string, RegExp];
const FREE = 'invariant:booking.free';
const FLOW = 'invariant:booking.flow';
const CHECKED = 'api-validation:booking.create';
const BROKEN: readonly Broken[] = [
  [
    'overlap-only-same-start',
    booking,
    FREE,
    /over the start of a taken one.*expected 409, got 201/u,
  ],
  ['overlap-misses-left-edge', booking, FREE, /over the start of a taken one/u],
  ['overlap-misses-right-edge', booking, FREE, /over the end of a taken one/u],
  ['overlap-misses-inside', booking, FREE, /inside a taken one/u],
  ['overlap-misses-around', booking, FREE, /around a taken one/u],
  ['overlap-refuses-touching', booking, FREE, /just before a taken one must be accepted/u],
  ['overlap-ignores-scope', booking, FREE, /another room_id must be accepted/u],
  ['overlap-only-on-create', booking, FREE, /moving a row/u],
  ['patch-unvalidated', booking, CHECKED, /changing a row with .*expected 422, got 200/u],
  ['enum-any', booking, CHECKED, /status set to a value that is not an option/u],
  [
    'enum-any',
    plan(room),
    'api-validation:room.create',
    /kind set to a value that is not an option/u,
  ],
  [
    'patch-empties-optional',
    booking,
    'api-update:booking.update',
    /note was not sent and changed/u,
  ],
  [
    'patch-restores-defaults',
    plan(room),
    'api-update:room.update',
    /kind was not sent and changed/u,
  ],
  [
    'unique-only-on-create',
    plan(room),
    'db-unique:room.name',
    /changing name to a value another room has/u,
  ],
  ['unique-counts-itself', plan(room), 'db-unique:room.name', /may keep its own name/u],
  ['any-first-state', booking, FLOW, /already confirmed.*expected 409, got 201/u],
  ['flow-only-from-start', booking, FLOW, /moving status from confirmed to held/u],
  ['offset-ignored', booking, 'api-create-read:booking.create', /rows of list|total must count/u],
  ['total-of-one', booking, 'api-create-read:booking.create', /missing from list|total/u],
  ['blanks-differ', wing.overlap, FREE, /wing left out before and "" now/u],
  ['blanks-differ', wing.limit, 'invariant:booking.few', /which is "" now/u],
  ['blanks-differ', wing.together, 'db-unique:booking.once', /wing left out before and "" now/u],
  ['null-is-not-left-out', wing.overlap, FREE, /wing left out before and null now/u],
  ['null-is-not-left-out', wing.limit, 'invariant:booking.few', /without wing/u],
  [
    'null-is-not-left-out',
    wing.together,
    'db-unique:booking.once',
    /left out before and null now/u,
  ],
  ['nulls-never-equal', wing.overlap, FREE, /wing left out before and left out now/u],
  ['nulls-never-equal', wing.limit, 'invariant:booking.few', /without wing/u],
  [
    'nulls-never-equal',
    wing.together,
    'db-unique:booking.once',
    /left out before and left out now/u,
  ],
  ['range-may-be-inverted', unordered, FREE, /expected 422, got 201/u],
  ['range-may-be-empty', unordered, FREE, /expected 422, got 201/u],
  ['nul-crashes', booking, CHECKED, /NUL character in title answered 500/u],
  ['blank-required-text', booking, CHECKED, /title set to empty text/u],
  ['ordered-allows-equal', stay, 'invariant:stay.range', /expected 422, got 201/u],
  ['ordered-only-on-create', stay, 'invariant:stay.range', /changing a row to/u],
  [
    'together-compares-first-only',
    wing.together,
    'db-unique:booking.once',
    /differs in wing must be accepted/u,
  ],
  [
    'limit-ignores-second-scope',
    wing.limit,
    'invariant:booking.few',
    /another wing must be accepted/u,
  ],
  ['limit-one-too-many', wing.limit, 'invariant:booking.few', /adding row 3/u],
  [
    'dangling-reference',
    booking,
    'db-reference:booking.room_id',
    /does not exist.*expected 422, got 201/u,
  ],
  [
    'drops-first-row',
    plan(room),
    'persistence-restart:room',
    /never deleted, and gone before the restart/u,
  ],
];

describe('an app that breaks its plan', () => {
  it.each(BROKEN)('is seen: %s', async (defect, model, predicate, why) => {
    const { observations } = await judge(model, { defect });
    expect(observations.find(({ predicateId }) => predicateId === predicate)).toMatchObject({
      status: 'failed',
      detail: expect.stringMatching(why),
    });
  });

  it('is seen when a filter by an enum lists everything', async () => {
    const { failures } = await judge(booking, { defect: 'enum-filter-ignored' });
    expect(failures.join('\n')).toMatch(/api:booking:filters: filter by status=/u);
    expect(failures.join('\n')).toMatch(/api:room:filters: filter by kind=/u);
  });

  it('is seen when ranges that overlap in part are saved at once', async () => {
    const { failures } = await judge(booking, { defect: 'overlap-reads-before-it-waits' });
    expect(failures).toEqual([
      expect.stringMatching(/^api:booking:race:free: exactly one .* expected 1, got 4$/u),
    ]);
  });

  it('is seen when rows stay behind without their parent', async () => {
    const model = plan(room, entity('booking', [to('room', { onDelete: 'cascade' })]));
    const { failed } = await judge(model, { defect: 'cascade-keeps-rows' });
    expect(failed).toContain('db-reference:booking.room_id');
  });
});

// --- correct apps -------------------------------------------------------------

/** Plans the parser accepts, and the predicates nothing in them can show. */
const CORRECT: Readonly<
  Record<string, readonly [model: SystemDataModel, uncovered?: readonly string[]]>
> = {
  'bookings with a state': [booking],
  'ranges without an ordered rule': [unordered],
  'an optional field in the scope of no-overlap': [wing.overlap],
  'an optional field in the scope of a limit': [wing.limit],
  'an optional field in unique-together': [wing.together],
  'an optional reference that restricts': [
    plan(room, entity('booking', [field('title', 'text'), to('room', optional)])),
  ],
  'an optional reference that cascades': [
    plan(
      room,
      entity('booking', [field('title', 'text'), to('room', { ...optional, onDelete: 'cascade' })]),
    ),
  ],
  'an optional reference to the same entity': [
    plan(entity('task', [field('title', 'text'), to('task', optional)])),
  ],
  'an optional reference to the same entity that cascades': [
    plan(
      entity('task', [field('title', 'text'), to('task', { ...optional, onDelete: 'cascade' })]),
    ),
  ],
  'a parent nobody deletes': [
    plan({ ...room, ...without('delete') }, entity('booking', [to('room')])),
  ],
  'a parent nobody can add': [
    plan({ ...room, ...without('create') }, entity('booking', [to('room')])),
    [
      'api-create-read:booking.create',
      'api-update:booking.update',
      'api-delete:booking.delete',
      'api-validation:booking.create',
      'api-not-found:booking.read',
      'persistence-restart:booking',
      'db-reference:booking.room_id',
      'api-update:room.update',
      'api-delete:room.delete',
      'api-validation:room.update',
      'db-unique:room.name',
    ],
  ],
  'ordered whole numbers': [
    plan(
      entity('band', [field('low', 'integer'), field('high', 'integer')], [ordered('low', 'high')]),
    ),
  ],
  'ordered whole numbers in a narrow range': [
    plan(
      entity(
        'band',
        [field('low', 'integer', { min: 0, max: 3 }), field('high', 'integer', { min: 0, max: 3 })],
        [ordered('low', 'high')],
      ),
    ),
  ],
  'ordered numbers between zero and one': [
    plan(
      entity(
        'band',
        [field('low', 'number', { min: 0, max: 1 }), field('high', 'number', { min: 0, max: 1 })],
        [ordered('low', 'high')],
      ),
    ),
  ],
  'an end that is declared before its start': [
    plan(
      entity(
        'stay',
        [
          field('ends_on', 'date'),
          field('starts_on', 'date'),
          field('top', 'number'),
          field('bottom', 'number'),
        ],
        [ordered('starts_on', 'ends_on'), { ...ordered('bottom', 'top'), id: 'sizes' }],
      ),
    ),
  ],
  'three dates in a row, declared backwards': [
    plan(
      entity(
        'trip',
        [field('back_on', 'date'), field('out_on', 'date'), field('booked_on', 'date')],
        [ordered('out_on', 'back_on'), { ...ordered('booked_on', 'out_on'), id: 'early' }],
      ),
    ),
  ],
  'optional ordered fields': [
    plan(
      entity(
        'stay',
        [
          field('title', 'text'),
          field('starts_on', 'date', optional),
          field('ends_on', 'date', optional),
        ],
        [ordered('starts_on', 'ends_on')],
      ),
    ),
  ],
  'ordered fields that never change': [
    plan(
      entity(
        'stay',
        [field('starts_on', 'date'), field('ends_on', 'date')],
        [ordered('starts_on', 'ends_on')],
        without('update'),
      ),
    ),
  ],
  'limits that already keep the order': [
    plan(
      entity(
        'band',
        [field('low', 'integer', { min: 0, max: 5 }), field('high', 'integer', { min: 6, max: 9 })],
        [ordered('low', 'high')],
      ),
    ),
    ['invariant:band.range'],
  ],
  'unique optional text': [
    plan(
      entity('card', [
        field('title', 'text'),
        field('code', 'text', { ...optional, unique: true, maxLength: 4 }),
      ]),
    ),
  ],
  'unique numbers, days, times and options': [
    plan(
      entity('card', [
        field('number', 'integer', { unique: true, min: 1, max: 6 }),
        field('due_on', 'date', { unique: true }),
        field('due_at', 'datetime', { unique: true }),
        field('weight', 'number', { unique: true, min: 0, max: 1 }),
      ]),
      entity('flag', [field('colour', 'enum', { unique: true, values: ['red', 'green', 'blue'] })]),
    ),
  ],
  'unique-together on a whole number and an option': [
    plan(
      entity(
        'slot',
        [
          field('hour', 'integer', { min: 1, max: 3 }),
          field('day', 'enum', { values: ['mon', 'tue', 'wed'] }),
        ],
        [{ kind: 'unique-together', id: 'once', fields: ['hour', 'day'] }],
      ),
    ),
  ],
  'unique-together with an optional reference': [
    plan(
      room,
      entity(
        'slot',
        [to('room', optional), field('day', 'enum', { values: ['mon', 'tue'] })],
        [{ kind: 'unique-together', id: 'once', fields: ['room_id', 'day'] }],
      ),
    ),
  ],
  'rows nobody can list': [plan({ ...room, ...without('list') })],
  'rows that can only be listed': [plan({ ...room, ...without('read') })],
  'rows nobody can read again': [
    plan({ ...room, ...without('read', 'list') }),
    ['persistence-restart:room'],
  ],
  'rows that can only be changed, and none is there': [
    plan({ ...room, ...without('create') }),
    [
      'api-update:room.update',
      'api-delete:room.delete',
      'api-validation:room.update',
      'db-unique:room.name',
    ],
  ],
  'rows that are only added': [plan({ ...room, ...without('update', 'delete') })],
  'no-overlap on whole hours of one table': [
    plan(
      entity(
        'shift',
        [
          field('from_hour', 'integer', { min: 0, max: 23 }),
          field('to_hour', 'integer', { min: 0, max: 24 }),
        ],
        [{ kind: 'no-overlap', id: 'free', start: 'from_hour', end: 'to_hour', scope: [] }],
      ),
    ),
  ],
  'no-overlap that counts only confirmed rows': [
    plan(
      room,
      entity(
        'booking',
        [to('room'), ...times, status],
        [range({ ignoreWhen: { field: 'status', values: ['held', 'cancelled'] } }), flow],
      ),
    ),
  ],
  'no-overlap by days, with a state without rules': [
    plan(
      room,
      entity(
        'booking',
        [
          to('room'),
          field('ends_at', 'date'),
          field('starts_at', 'date'),
          field('status', 'enum', { values: ['off', 'on'] }),
        ],
        [range({ ignoreWhen: { field: 'status', values: ['off'] } })],
        without('update'),
      ),
    ),
  ],
  'a limit without states or changes': [
    plan(
      room,
      entity(
        'booking',
        [to('room')],
        [{ kind: 'limit', id: 'few', max: 1, scope: ['room_id'] }],
        without('update'),
      ),
    ),
  ],
  'states that may all follow each other': [
    plan(
      entity(
        'lamp',
        [field('status', 'enum', { values: ['off', 'on'] })],
        [
          {
            kind: 'transitions',
            id: 'flow',
            field: 'status',
            initial: 'off',
            allowed: [
              { from: 'off', to: 'on' },
              { from: 'on', to: 'off' },
            ],
          },
        ],
      ),
    ),
  ],
  'a loan that is closed with a later day': [
    plan(
      room,
      entity(
        'loan',
        [
          to('room'),
          field('back_on', 'date', optional),
          field('out_on', 'date'),
          field('condition', 'text', optional),
          field('status', 'enum', { values: ['out', 'back'] }),
        ],
        [
          ordered('out_on', 'back_on'),
          {
            kind: 'transitions',
            id: 'flow',
            field: 'status',
            initial: 'out',
            allowed: [{ from: 'out', to: 'back' }],
          },
          {
            kind: 'required-when',
            id: 'day',
            field: 'back_on',
            when: { field: 'status', values: ['back'] },
          },
          {
            kind: 'required-when',
            id: 'state',
            field: 'condition',
            when: { field: 'status', values: ['back'] },
          },
          { kind: 'locked-when', id: 'closed', when: { field: 'status', values: ['back'] } },
          {
            kind: 'limit',
            id: 'few',
            max: 2,
            scope: ['room_id'],
            ignoreWhen: { field: 'status', values: ['back'] },
          },
        ],
      ),
    ),
  ],
};

describe('an app that keeps its plan', () => {
  it.each(Object.entries(CORRECT))('passes: %s', async (_name, [model, uncovered = []]) => {
    const { failures, open } = await judge(model);
    expect(failures).toEqual([]);
    expect(open.sort()).toEqual([...uncovered].sort());
  });

  const HABITS: readonly Habits[] = [
    { clampsLimit: true, newestFirst: true, firstId: 5000, otherWords: true },
    { keepsBlankText: true, storesNul: true },
    { refusesBlankText: true },
  ];
  it.each(HABITS)('passes with other habits: %o', async (habits) => {
    for (const model of [booking, wing.overlap, wing.limit, wing.together]) {
      const { failures, open } = await judge(model, { habits });
      expect(failures).toEqual([]);
      expect(open).toEqual([]);
    }
  });

  const seed = [
    { name: 'North', capacity: 4 },
    { name: 'South', capacity: 6 },
  ];
  it('is judged by the rows that are there where nobody can add any', async () => {
    const model = plan({ ...room, ...without('create'), seed }, entity('booking', [to('room')]));
    const { failures, open } = await judge(model, { seeded: true });
    expect(failures).toEqual([]);
    expect(open).toEqual([]);
    const broken = await judge(model, { seeded: true, defect: 'unique-only-on-create' });
    expect(broken.failed).toEqual(['db-unique:room.name']);
    const loose = await judge(model, { seeded: true, defect: 'patch-unvalidated' });
    expect(loose.failed).toContain('api-validation:room.update');
  });
});

describe('what the evaluator types into a form', () => {
  const entries = async (model: SystemDataModel, name: string, times = 1) => {
    const { url, server } = await referenceApp(model).listen();
    servers.push(server);
    const forms = new FormEntries({ url, entities: model.entities });
    const wanted = model.entities.find((one) => one.name === name)!;
    const out: Record<string, string>[] = [];
    for (let count = 0; count < times; count += 1) {
      const values = await forms.entriesFor(wanted);
      out.push(Object.fromEntries(values.map(({ name: key, value }) => [key, value])));
    }
    return out;
  };

  it('keeps every pair in order, whatever its type and place', async () => {
    const pairs: readonly [EntityField['type'], Line][] = [
      ['date', {}],
      ['datetime', {}],
      ['integer', {}],
      ['integer', { min: 1, max: 9 }],
      ['number', { min: 0, max: 1 }],
    ];
    for (const [type, limits] of pairs) {
      const model = plan(
        entity(
          'pair',
          [field('last', type, limits), field('first', type, limits)],
          [ordered('first', 'last')],
        ),
      );
      const rank = (value: string) => (type.startsWith('date') ? Date.parse(value) : Number(value));
      for (const { first, last } of await entries(model, 'pair', 12))
        expect(rank(first!), `${type} ${first} ${last}`).toBeLessThan(rank(last!));
    }
  });

  it('does not come round to a value that is taken', async () => {
    const model = plan(
      entity('seat', [
        field('number', 'integer', { unique: true, min: 1, max: 12 }),
        field('code', 'integer', { unique: true }),
      ]),
    );
    const typed = await entries(model, 'seat', 12);
    expect(new Set(typed.map(({ number }) => number)).size).toBe(12);
    expect(new Set(typed.map(({ code }) => code)).size).toBe(12);
    // Thirty-two times in one day do not run into the next one.
    const many = Array.from({ length: 31 }, (_, index) => field(`at_${index}`, 'datetime'));
    const [one, two] = await entries(plan(entity('day', many)), 'day', 2);
    expect(Math.max(...Object.values(one!).map(Date.parse))).toBeLessThan(
      Math.min(...Object.values(two!).map(Date.parse)),
    );
  });
});

describe('the time there is', () => {
  it('ends the observation without a word against the app', async () => {
    const model = plan(entity('room', [field('name', 'text')]));
    const { url, server } = await referenceApp(model, {}).listen();
    servers.push(server);
    const seen = await observeRequirements({
      spec: specFor(model),
      target: { url, restart: async () => url },
      until: Date.now() - 1,
    });
    expect(seen).toMatchObject({ complete: false, outOfTime: true, failures: [] });
    expect(new Set(seen.observations.map(({ status }) => status))).toEqual(
      new Set(['not-observed']),
    );
  });
});
