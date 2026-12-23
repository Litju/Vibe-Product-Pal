import { describe, expect, it } from 'vitest';
import {
  DATA_MODEL_LIMITS,
  applySystemOperation,
  composeSystemArchitecture,
  createSystemPayloadFromBrainstorm,
  parseSystemDataModel,
  parseSystemPayload,
  type AcceptedSnapshot,
  type SystemArchitectureDraft,
  type SystemPayloadV1,
} from '../src';

const field = (overrides: Record<string, unknown>) => ({
  name: 'name',
  label: 'Name',
  type: 'text',
  required: true,
  ...overrides,
});

const entity = (overrides: Record<string, unknown> = {}) => ({
  name: 'room',
  plural: 'rooms',
  label: 'Room',
  description: 'A bookable room.',
  fields: [field({})],
  operations: ['list', 'read', 'create', 'update', 'delete'],
  invariants: [],
  brainstormRefs: ['core-use-cases'],
  ...overrides,
});

const model = (...entities: Record<string, unknown>[]) => ({ entities });

const failure = (value: unknown) => {
  const result = parseSystemDataModel(value);
  if (result.ok) throw new Error('expected the data model to be rejected');
  return result;
};

const bookingModel = () => ({
  entities: [
    entity({
      fields: [
        field({ name: 'name', unique: true, maxLength: 80 }),
        field({ name: 'capacity', label: 'Capacity', type: 'integer', min: 1, max: 500 }),
      ],
      seed: [{ name: 'Harbour', capacity: 8 }],
    }),
    entity({
      name: 'booking',
      plural: 'bookings',
      label: 'Booking',
      fields: [
        field({
          name: 'room_id',
          label: 'Room',
          type: 'reference',
          references: 'room',
          onDelete: 'restrict',
        }),
        field({ name: 'starts_at', label: 'Starts', type: 'datetime' }),
        field({ name: 'ends_at', label: 'Ends', type: 'datetime' }),
        field({
          name: 'status',
          label: 'Status',
          type: 'enum',
          values: ['requested', 'confirmed', 'cancelled'],
          defaultValue: 'requested',
        }),
      ],
      invariants: [
        {
          kind: 'ordered',
          id: 'start_before_end',
          left: 'starts_at',
          right: 'ends_at',
          message: 'Must end after it starts.',
        },
        {
          kind: 'no-overlap',
          id: 'no_clash',
          start: 'starts_at',
          end: 'ends_at',
          scope: ['room_id'],
          ignoreWhen: { field: 'status', values: ['cancelled'] },
          message: 'Already booked.',
        },
        {
          kind: 'transitions',
          id: 'status_flow',
          field: 'status',
          initial: 'requested',
          allowed: [
            { from: 'requested', to: 'confirmed' },
            { from: 'requested', to: 'cancelled' },
          ],
          message: 'Not allowed.',
        },
      ],
      seed: [
        {
          room_id: 1,
          starts_at: '2026-09-01T09:00:00Z',
          ends_at: '2026-09-01T10:00:00Z',
          status: 'confirmed',
        },
      ],
      brainstormRefs: ['core-use-cases'],
    }),
  ],
});

describe('parseSystemDataModel: accepts', () => {
  it('accepts a model with references, invariants and seeds', () => {
    const result = parseSystemDataModel(bookingModel());
    expect(result.ok).toBe(true);
  });

  it('accepts an empty model, which means the product stores no data', () => {
    expect(parseSystemDataModel({ entities: [] }).ok).toBe(true);
  });

  it('accepts optional reference cycles, which can be inserted in any order', () => {
    const cyclic = model(
      entity({
        fields: [
          field({
            name: 'owner_id',
            label: 'Owner',
            type: 'reference',
            required: false,
            references: 'person',
          }),
        ],
      }),
      entity({
        name: 'person',
        plural: 'people',
        label: 'Person',
        fields: [
          field({
            name: 'team_id',
            label: 'Team',
            type: 'reference',
            required: false,
            references: 'room',
          }),
        ],
      }),
    );
    expect(parseSystemDataModel(cyclic).ok).toBe(true);
  });
});

describe('parseSystemDataModel: rejects with a path and a reason', () => {
  const cases: [string, unknown, string, string][] = [
    [
      'a reserved SQL word as entity name',
      model(entity({ name: 'order', plural: 'orders' })),
      'dataModel.entities[0].name',
      'reserved',
    ],
    [
      'a reserved TypeScript word as field name',
      model(entity({ fields: [field({ name: 'class' })] })),
      'dataModel.entities[0].fields[0].name',
      'reserved',
    ],
    [
      'a non-snake-case entity name',
      model(entity({ name: 'Room' })),
      'dataModel.entities[0].name',
      'snake_case',
    ],
    [
      'a field named id',
      model(entity({ fields: [field({ name: 'id' })] })),
      'dataModel.entities[0].fields[0].name',
      'generated automatically',
    ],
    [
      'a field named created_at',
      model(entity({ fields: [field({ name: 'created_at' })] })),
      'dataModel.entities[0].fields[0].name',
      'generated automatically',
    ],
    [
      'a field named limit (an SQL word that would also collide with the list query)',
      model(entity({ fields: [field({ name: 'limit' })] })),
      'dataModel.entities[0].fields[0].name',
      'reserved',
    ],
    [
      'a duplicate entity name',
      model(entity(), entity({ plural: 'other' })),
      'dataModel.entities[1].name',
      'used twice',
    ],
    [
      'a duplicate plural',
      model(entity(), entity({ name: 'hall' })),
      'dataModel.entities[1].plural',
      'used twice',
    ],
    [
      'a plural that the API reserves',
      model(entity({ plural: 'health' })),
      'dataModel.entities[0].plural',
      'reserved by the generated API',
    ],
    [
      'an unknown key on an entity',
      model(entity({ extra: true })),
      'dataModel.entities[0]',
      'unknown key "extra"',
    ],
    [
      'a reference to a missing entity',
      model(
        entity({ fields: [field({ name: 'hall_id', type: 'reference', references: 'hall' })] }),
      ),
      'dataModel.entities[0].fields[0].references',
      'is not an entity',
    ],
    [
      'an enum with no values',
      model(entity({ fields: [field({ name: 'state', type: 'enum', values: [] })] })),
      'dataModel.entities[0].fields[0].values',
      '1 to 32 values',
    ],
    [
      'an enum with 33 values',
      model(
        entity({
          fields: [
            field({
              name: 'state',
              type: 'enum',
              values: Array.from({ length: 33 }, (_, i) => 'v' + String(i)),
            }),
          ],
        }),
      ),
      'dataModel.entities[0].fields[0].values',
      '1 to 32 values',
    ],
    [
      'an enum with duplicate values',
      model(entity({ fields: [field({ name: 'state', type: 'enum', values: ['a', 'a'] })] })),
      'dataModel.entities[0].fields[0].values',
      'distinct',
    ],
    [
      'values on a text field',
      model(entity({ fields: [field({ name: 'note', values: ['a'] })] })),
      'dataModel.entities[0].fields[0].values',
      'applies only to enum',
    ],
    [
      'min on a text field',
      model(entity({ fields: [field({ name: 'note', min: 1 })] })),
      'dataModel.entities[0].fields[0].min',
      'applies only to integer or number',
    ],
    [
      'maxLength on an integer',
      model(entity({ fields: [field({ name: 'count', type: 'integer', maxLength: 3 })] })),
      'dataModel.entities[0].fields[0].maxLength',
      'applies only to text',
    ],
    [
      'an integer default of the wrong type',
      model(entity({ fields: [field({ name: 'count', type: 'integer', defaultValue: 'x' })] })),
      'dataModel.entities[0].fields[0].defaultValue',
      'defaultValue must be a whole number',
    ],
    [
      'a default on a reference',
      model(
        entity({
          fields: [
            field({ name: 'hall_id', type: 'reference', references: 'room', defaultValue: 1 }),
          ],
        }),
      ),
      'dataModel.entities[0].fields[0].defaultValue',
      'cannot have a default',
    ],
    [
      'a default that forges a migration break',
      model(
        entity({ fields: [field({ name: 'note', defaultValue: 'x statement-breakpoint y' })] }),
      ),
      'dataModel.entities[0].fields[0].defaultValue',
      'control characters or a reserved marker',
    ],
    [
      'ordered on text fields',
      model(
        entity({
          fields: [field({ name: 'a' }), field({ name: 'b' })],
          invariants: [{ kind: 'ordered', id: 'ab', left: 'a', right: 'b', message: 'Order.' }],
        }),
      ),
      'dataModel.entities[0].invariants[0]',
      'orderable type',
    ],
    [
      'no-overlap on a boolean',
      model(
        entity({
          fields: [field({ name: 'a', type: 'boolean' }), field({ name: 'b', type: 'boolean' })],
          invariants: [
            { kind: 'no-overlap', id: 'ab', start: 'a', end: 'b', scope: [], message: 'Clash.' },
          ],
        }),
      ),
      'dataModel.entities[0].invariants[0]',
      'orderable',
    ],
    [
      'transitions on a text field',
      model(
        entity({
          fields: [field({ name: 'state' })],
          invariants: [
            {
              kind: 'transitions',
              id: 'flow',
              field: 'state',
              initial: 'a',
              allowed: [{ from: 'a', to: 'b' }],
              message: 'Flow.',
            },
          ],
        }),
      ),
      'dataModel.entities[0].invariants[0].field',
      'apply to an enum field',
    ],
    [
      'transitions with an initial state outside the enum',
      model(
        entity({
          fields: [field({ name: 'state', type: 'enum', values: ['a', 'b'] })],
          invariants: [
            {
              kind: 'transitions',
              id: 'flow',
              field: 'state',
              initial: 'z',
              allowed: [{ from: 'a', to: 'b' }],
              message: 'Flow.',
            },
          ],
        }),
      ),
      'dataModel.entities[0].invariants[0].initial',
      'initial must be one of',
    ],
    [
      'unique-together over one field',
      model(
        entity({
          fields: [field({ name: 'a' }), field({ name: 'b' })],
          invariants: [{ kind: 'unique-together', id: 'ab', fields: ['a'], message: 'Dup.' }],
        }),
      ),
      'dataModel.entities[0].invariants[0].fields',
      'needs 2 to 8',
    ],
    [
      'a duplicate invariant id',
      model(
        entity({
          fields: [field({ name: 'a' }), field({ name: 'b' })],
          invariants: [
            { kind: 'unique-together', id: 'dup', fields: ['a', 'b'], message: 'One.' },
            { kind: 'unique-together', id: 'dup', fields: ['a', 'b'], message: 'Two.' },
          ],
        }),
      ),
      'dataModel.entities[0].invariants[1].id',
      'used twice',
    ],
    [
      'an invariant message that is empty',
      model(
        entity({
          fields: [field({ name: 'a' }), field({ name: 'b' })],
          invariants: [{ kind: 'unique-together', id: 'ab', fields: ['a', 'b'], message: '  ' }],
        }),
      ),
      'dataModel.entities[0].invariants[0].message',
      'message must be',
    ],
    [
      'a seed reference beyond the target seed',
      model(
        entity({ seed: [{ name: 'A' }] }),
        entity({
          name: 'booking',
          plural: 'bookings',
          fields: [field({ name: 'room_id', type: 'reference', references: 'room' })],
          seed: [{ room_id: 2 }],
        }),
      ),
      'dataModel.entities[1].seed[0].room_id',
      'seed of "room"',
    ],
    [
      'a seed row missing a required field',
      model(
        entity({
          fields: [field({ name: 'name' }), field({ name: 'size', type: 'integer' })],
          seed: [{ name: 'A' }],
        }),
      ),
      'dataModel.entities[0].seed[0]',
      'required field "size"',
    ],
    [
      'a seed with a duplicate unique value',
      model(
        entity({
          fields: [field({ name: 'name', unique: true })],
          seed: [{ name: 'A' }, { name: 'A' }],
        }),
      ),
      'dataModel.entities[0].seed[1].name',
      'duplicate seeded value',
    ],
    [
      'a seed value outside the field limits',
      model(
        entity({
          fields: [field({ name: 'size', type: 'integer', min: 1, max: 3 })],
          seed: [{ size: 9 }],
        }),
      ),
      'dataModel.entities[0].seed[0].size',
      'at most 3',
    ],
    [
      'required references that form a cycle',
      model(
        entity({ fields: [field({ name: 'b_id', type: 'reference', references: 'person' })] }),
        entity({
          name: 'person',
          plural: 'people',
          fields: [field({ name: 'a_id', type: 'reference', references: 'room' })],
        }),
      ),
      'dataModel.entities',
      'form a cycle',
    ],
    [
      'a derived constraint name longer than PostgreSQL allows',
      model(
        entity({
          plural: 'a'.repeat(38),
          name: 'thing',
          fields: [field({ name: 'b'.repeat(30) })],
        }),
      ),
      'dataModel.entities[0].plural',
      'exceeds PostgreSQL',
    ],
  ];
  it.each(cases)('%s', (_label, value, path, message) => {
    const result = failure(value);
    expect(result.path).toBe(path);
    expect(result.message).toContain(message);
  });

  it('rejects more than the entity limit', () => {
    const many = Array.from({ length: DATA_MODEL_LIMITS.maxEntities + 1 }, (_, index) =>
      entity({ name: 'e' + String(index), plural: 'es' + String(index) }),
    );
    expect(failure(model(...many)).message).toContain(
      'at most ' + String(DATA_MODEL_LIMITS.maxEntities),
    );
  });
});

describe('System payload and composition with a data model', () => {
  const snapshot = (): AcceptedSnapshot => ({
    id: 'snapshot-brainstorm-001',
    projectId: 'p1',
    arena: 'Brainstorm',
    version: 1,
    sourceWorkingRevision: 3,
    acceptedAt: '2026-08-17T00:00:00.000Z',
    origin: 'user-manual',
    dependencySnapshotIds: [],
    payload: {
      decisions: [
        {
          id: 'product-direction',
          label: 'Direction',
          value: 'Room booking.',
          status: 'Confirmed',
          lineage: [],
        },
        {
          id: 'core-use-cases',
          label: 'Use cases',
          value: 'Book rooms.',
          status: 'Confirmed',
          lineage: [],
        },
      ],
      directions: [],
      unresolvedItems: [],
      contradictions: [],
    },
  });

  const base = (): SystemPayloadV1 => {
    const result = createSystemPayloadFromBrainstorm('p1', snapshot());
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  };

  const draft = (extra: Partial<SystemArchitectureDraft> = {}): SystemArchitectureDraft => ({
    actors: [{ name: 'Member', summary: 'Books rooms.', traceIds: ['core-use-cases'] }],
    components: [
      {
        name: 'API',
        boundary: 'Rules.',
        kind: 'API',
        capabilities: ['Book'],
        traceIds: ['core-use-cases'],
      },
    ],
    capabilities: [
      {
        name: 'Book',
        outcome: 'A room is held.',
        components: ['API'],
        traceIds: ['core-use-cases'],
      },
    ],
    responsibilities: [
      {
        name: 'Hold',
        description: 'Holds.',
        owner: 'Member',
        capabilities: ['Book'],
        traceIds: ['core-use-cases'],
      },
    ],
    ...extra,
  });

  it('parses a V1 payload without dataModel exactly as before', () => {
    const payload = base();
    expect(payload).not.toHaveProperty('dataModel');
    expect(parseSystemPayload(payload, 'p1').ok).toBe(true);
  });

  it('stores the model with decision traces taken from traceIds', () => {
    const composed = composeSystemArchitecture(
      base(),
      draft({
        dataModel: {
          entities: [
            {
              name: 'room',
              plural: 'rooms',
              label: 'Room',
              description: 'A room.',
              fields: [field({ name: 'name' })],
              operations: ['list', 'create'],
              invariants: [],
              traceIds: ['core-use-cases'],
            },
          ],
        } as never,
      }),
      'p1',
    );
    if (!composed.ok) throw new Error(composed.error.message);
    expect(composed.value.dataModel?.entities[0]?.brainstormRefs).toEqual(['core-use-cases']);
    expect(composed.value.dataModel?.entities[0]).not.toHaveProperty('traceIds');
  });

  it('refuses a model that traces a decision the snapshot does not contain', () => {
    const result = composeSystemArchitecture(
      base(),
      draft({
        dataModel: {
          entities: [
            {
              name: 'room',
              plural: 'rooms',
              label: 'Room',
              description: 'A room.',
              fields: [field({ name: 'name' })],
              operations: ['list'],
              invariants: [],
              traceIds: ['made-up'],
            },
          ],
        } as never,
      }),
      'p1',
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain('made-up');
  });

  it('replaces the previous model when a recomposition omits it', () => {
    const withModel = composeSystemArchitecture(
      base(),
      draft({
        dataModel: {
          entities: [
            {
              name: 'room',
              plural: 'rooms',
              label: 'Room',
              description: 'A room.',
              fields: [field({ name: 'name' })],
              operations: ['list'],
              invariants: [],
            },
          ],
        } as never,
      }),
      'p1',
    );
    if (!withModel.ok) throw new Error(withModel.error.message);
    const applied = applySystemOperation(
      withModel.value,
      { type: 'compose-system-architecture', draft: draft() },
      {
        projectId: 'p1',
        changeId: 'c1',
        revision: 1,
        origin: 'user-manual',
        at: '2026-08-18T00:00:00.000Z',
      },
    );
    if (!applied.ok) throw new Error(applied.error.message);
    expect(applied.value).not.toHaveProperty('dataModel');
  });

  it('rejects a stored payload whose data model is invalid', () => {
    const payload = {
      ...base(),
      dataModel: { entities: [entity({ name: 'order', plural: 'orders' })] },
    };
    const result = parseSystemPayload(payload, 'p1');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_SYSTEM_PAYLOAD');
  });
});
