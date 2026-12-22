import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import type { ImplementationSpecV1 } from '../src/implementation-spec';
import { generateTestFiles } from '../src/fullstack/tests';

/* A room-booking spec: rooms, and bookings with a reference, ordering, no-overlap and transitions. */
const spec = {
  format: 'vpp-implementation-spec.v1',
  profile: 'fullstack-hono-pglite.v1',
  projectId: 'ref-room-booking',
  productName: 'Room booking',
  upstream: { brainstormSnapshotId: 'b1', systemSnapshotId: 's1', designSnapshotId: 'd1' },
  specFingerprint: 'fp-room-booking-1',
  requirements: [
    { id: 'req-rooms', title: 'Rooms', statement: 'Staff keep a list of meeting rooms.' },
    {
      id: 'req-bookings',
      title: 'Bookings',
      statement: 'Staff book rooms without double booking.',
    },
  ],
  dataModel: {
    entities: [
      {
        name: 'room',
        plural: 'rooms',
        label: 'Room',
        description: 'A bookable room.',
        fields: [
          {
            name: 'name',
            label: 'Name',
            type: 'text',
            required: true,
            unique: true,
            maxLength: 80,
          },
          {
            name: 'capacity',
            label: 'Capacity',
            type: 'integer',
            required: true,
            min: 1,
            max: 500,
          },
          { name: 'active', label: 'Active', type: 'boolean', required: false, defaultValue: true },
        ],
        operations: ['list', 'read', 'create', 'update', 'delete'],
        invariants: [],
        seed: [{ name: 'Atlas', capacity: 8, active: true }],
        brainstormRefs: ['req-rooms'],
      },
      {
        name: 'booking',
        plural: 'bookings',
        label: 'Booking',
        description: 'A room reserved for a time range.',
        fields: [
          {
            name: 'reference',
            label: 'Reference',
            type: 'text',
            required: true,
            unique: true,
            maxLength: 40,
          },
          {
            name: 'room_id',
            label: 'Room',
            type: 'reference',
            required: true,
            references: 'room',
            onDelete: 'restrict',
          },
          { name: 'starts_at', label: 'Starts at', type: 'datetime', required: true },
          { name: 'ends_at', label: 'Ends at', type: 'datetime', required: true },
          {
            name: 'status',
            label: 'Status',
            type: 'enum',
            required: true,
            values: ['requested', 'confirmed', 'cancelled', 'completed'],
            defaultValue: 'requested',
          },
        ],
        operations: ['list', 'read', 'create', 'update', 'delete'],
        invariants: [
          {
            kind: 'ordered',
            id: 'i-ordered',
            left: 'starts_at',
            right: 'ends_at',
            message: 'A booking must end after it starts.',
          },
          {
            kind: 'no-overlap',
            id: 'i-no-overlap',
            start: 'starts_at',
            end: 'ends_at',
            scope: ['room_id'],
            ignoreWhen: { field: 'status', values: ['cancelled'] },
            message: 'The room is already booked for that time.',
          },
          {
            kind: 'transitions',
            id: 'i-transitions',
            field: 'status',
            initial: 'requested',
            allowed: [
              { from: 'requested', to: 'confirmed' },
              { from: 'requested', to: 'cancelled' },
              { from: 'confirmed', to: 'completed' },
              { from: 'confirmed', to: 'cancelled' },
            ],
            message: 'That status change is not allowed.',
          },
        ],
        seed: [],
        brainstormRefs: ['req-bookings'],
      },
    ],
  },
  endpoints: [],
  predicates: [
    {
      id: 'p-room-create-read',
      kind: 'api-create-read',
      statement: 'A room can be created and read back.',
      requirementIds: ['req-rooms'],
      target: 'room',
    },
    {
      id: 'p-room-validation',
      kind: 'api-validation',
      statement: 'Invalid room input is refused with field messages.',
      requirementIds: ['req-rooms'],
      target: 'room',
    },
    {
      id: 'p-room-update',
      kind: 'api-update',
      statement: 'A room can be changed.',
      requirementIds: ['req-rooms'],
      target: 'room',
    },
    {
      id: 'p-room-delete',
      kind: 'api-delete',
      statement: 'A room can be deleted.',
      requirementIds: ['req-rooms'],
      target: 'room',
    },
    {
      id: 'p-room-not-found',
      kind: 'api-not-found',
      statement: 'A missing room is a JSON 404.',
      requirementIds: ['req-rooms'],
      target: 'room',
    },
    {
      id: 'p-room-name-unique',
      kind: 'db-unique',
      statement: 'Room names are unique.',
      requirementIds: ['req-rooms'],
      target: 'room.name',
    },
    {
      id: 'p-booking-create-read',
      kind: 'api-create-read',
      statement: 'A booking can be created and read back.',
      requirementIds: ['req-bookings'],
      target: 'booking',
    },
    {
      id: 'p-booking-validation',
      kind: 'api-validation',
      statement: 'Invalid booking input is refused with field messages.',
      requirementIds: ['req-bookings'],
      target: 'booking',
    },
    {
      id: 'p-booking-update',
      kind: 'api-update',
      statement: 'A booking can be changed.',
      requirementIds: ['req-bookings'],
      target: 'booking',
    },
    {
      id: 'p-booking-delete',
      kind: 'api-delete',
      statement: 'A booking can be deleted.',
      requirementIds: ['req-bookings'],
      target: 'booking',
    },
    {
      id: 'p-booking-not-found',
      kind: 'api-not-found',
      statement: 'A missing booking is a JSON 404.',
      requirementIds: ['req-bookings'],
      target: 'booking',
    },
    {
      id: 'p-booking-reference-unique',
      kind: 'db-unique',
      statement: 'Booking references are unique.',
      requirementIds: ['req-bookings'],
      target: 'booking.reference',
    },
    {
      id: 'p-booking-room-reference',
      kind: 'db-reference',
      statement: 'A booking must point at an existing room.',
      requirementIds: ['req-bookings'],
      target: 'booking.room_id',
    },
    {
      id: 'p-booking-ordered',
      kind: 'invariant',
      statement: 'A booking ends after it starts.',
      requirementIds: ['req-bookings'],
      target: 'i-ordered',
    },
    {
      id: 'p-booking-no-overlap',
      kind: 'invariant',
      statement: 'A room cannot be double booked.',
      requirementIds: ['req-bookings'],
      target: 'i-no-overlap',
    },
    {
      id: 'p-booking-transitions',
      kind: 'invariant',
      statement: 'Booking status moves only along allowed transitions.',
      requirementIds: ['req-bookings'],
      target: 'i-transitions',
    },
    {
      id: 'p-booking-persistence',
      kind: 'persistence-restart',
      statement: 'Bookings survive a restart.',
      requirementIds: ['req-bookings'],
      target: 'booking',
    },
    {
      id: 'p-rooms-screen',
      kind: 'ui-screen',
      statement: 'The rooms screen lists rooms from the API.',
      requirementIds: ['req-rooms'],
      target: 'room',
    },
    {
      id: 'p-bookings-screen',
      kind: 'ui-screen',
      statement: 'The bookings screen lists bookings from the API.',
      requirementIds: ['req-bookings'],
      target: 'booking',
    },
    {
      id: 'p-booking-navigation',
      kind: 'ui-navigation',
      statement: 'Every link opens its screen.',
      requirementIds: ['req-bookings'],
      target: 'bookings',
    },
    {
      id: 'p-booking-form',
      kind: 'ui-form-submit',
      statement: 'Submitting the booking form creates a visible row.',
      requirementIds: ['req-bookings'],
      target: 'bookings',
    },
  ],
  traces: [],
  gaps: [],
} as unknown as ImplementationSpecV1;

const titlesIn = (content: string): string[] =>
  [...content.matchAll(/it\(["']\[([^\]]+)\]/g)].map((match) => match[1] ?? '');

describe('generated test suite', () => {
  const files = generateTestFiles(spec);
  const byPath = Object.fromEntries(files.map((file) => [file.path, file.content]));

  it('emits helpers, api, persistence and ui tests', () => {
    expect(Object.keys(byPath).sort()).toEqual([
      'tests/api.test.ts',
      'tests/helpers.ts',
      'tests/persistence.test.ts',
      'tests/ui.test.tsx',
    ]);
  });

  it('is deterministic', () => {
    expect(generateTestFiles(spec)).toEqual(files);
  });

  it('parses every generated file without syntax errors', () => {
    for (const file of files) {
      const kind = file.path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
      const source = ts.createSourceFile(
        file.path,
        file.content,
        ts.ScriptTarget.ES2022,
        true,
        kind,
      );
      const diagnostics = (source as unknown as { parseDiagnostics: unknown[] }).parseDiagnostics;
      expect(diagnostics, file.path).toEqual([]);
    }
  });

  it('gives every executable predicate exactly one titled test in the expected file', () => {
    const expectedFile: Record<string, string> = {
      'api-create-read': 'tests/api.test.ts',
      'api-update': 'tests/api.test.ts',
      'api-delete': 'tests/api.test.ts',
      'api-validation': 'tests/api.test.ts',
      'api-not-found': 'tests/api.test.ts',
      'db-unique': 'tests/api.test.ts',
      'db-reference': 'tests/api.test.ts',
      invariant: 'tests/api.test.ts',
      'persistence-restart': 'tests/persistence.test.ts',
      'ui-screen': 'tests/ui.test.tsx',
    };
    for (const predicate of spec.predicates) {
      const path = expectedFile[predicate.kind];
      if (!path) continue;
      const hits = Object.entries(byPath)
        .filter(([, content]) => titlesIn(content).includes(predicate.id))
        .map(([file]) => file);
      expect(hits, predicate.id).toEqual([path]);
    }
  });

  it('does not invent tests for ui-navigation or ui-form-submit predicates', () => {
    const all = files.flatMap((file) => titlesIn(file.content));
    expect(all).not.toContain('p-booking-navigation');
    expect(all).not.toContain('p-booking-form');
  });

  it('builds sample rows from the parent chain instead of hard-coded ids', () => {
    expect(byPath['tests/helpers.ts']).toContain('makeRow(ctx, field.references');
    expect(byPath['tests/api.test.ts']).not.toMatch(/room_id: 1\b/);
  });

  it('never asserts a constant truth', () => {
    for (const file of files) expect(file.content).not.toMatch(/expect\(true\)/);
  });
});
