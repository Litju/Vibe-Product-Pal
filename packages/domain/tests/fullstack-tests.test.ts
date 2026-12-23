import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import {
  composeSystemArchitecture,
  createSystemPayloadFromBrainstorm,
  deriveImplementationSpec,
  type AcceptedSnapshot,
  type DeriveImplementationSpecInput,
  type SystemArchitectureDraft,
  type SystemDataModel,
  type SystemPayloadV1,
} from '../src';
import type { ImplementationSpecV1 } from '../src/implementation-spec';
import { generateTestFiles } from '../src/fullstack/tests';

/* Fixture copied from implementation-spec.test.ts, the derivation test. */
const snapshot = (direction = 'Track expenses for freelancers.'): AcceptedSnapshot => ({
  id: 'snap-brainstorm-1',
  projectId: 'spec-app',
  arena: 'Brainstorm',
  version: 1,
  sourceWorkingRevision: 2,
  acceptedAt: '2026-08-17T00:00:00.000Z',
  origin: 'user-manual',
  dependencySnapshotIds: [],
  payload: {
    decisions: [
      {
        id: 'product-direction',
        label: 'Direction',
        value: direction,
        status: 'Confirmed',
        lineage: [],
      },
      {
        id: 'core-use-cases',
        label: 'Use cases',
        value: 'Record spending.',
        status: 'Confirmed',
        lineage: [],
      },
      {
        id: 'primary-user',
        label: 'User',
        value: 'A freelancer.',
        status: 'Confirmed',
        lineage: [],
      },
    ],
    directions: [],
    unresolvedItems: [],
    contradictions: [],
  },
});

const model: SystemDataModel = {
  entities: [
    {
      name: 'expense',
      plural: 'expenses',
      label: 'Expense',
      description: 'One spend.',
      fields: [
        { name: 'amount', label: 'Amount', type: 'number', required: true, min: 0, max: 100 },
        {
          name: 'receipt_no',
          label: 'Receipt',
          type: 'text',
          required: true,
          unique: true,
          maxLength: 20,
        },
      ],
      operations: ['list', 'read', 'create', 'update', 'delete'],
      invariants: [],
      brainstormRefs: ['core-use-cases'],
    },
    {
      name: 'note',
      plural: 'notes',
      label: 'Note',
      description: 'Free text.',
      fields: [{ name: 'body', label: 'Body', type: 'text', required: true, maxLength: 200 }],
      operations: ['list'],
      invariants: [],
      brainstormRefs: [],
    },
  ],
};

const draft = (
  extra: Partial<SystemArchitectureDraft> = {},
  withModel = true,
): SystemArchitectureDraft => ({
  actors: [{ name: 'Freelancer', summary: 'Records spending.', traceIds: ['primary-user'] }],
  components: [
    {
      name: 'Web app',
      boundary: 'Screens.',
      kind: 'Client',
      capabilities: ['Record'],
      traceIds: ['core-use-cases'],
    },
    {
      name: 'API',
      boundary: 'Rules.',
      kind: 'API',
      capabilities: ['Record'],
      traceIds: ['core-use-cases'],
    },
    {
      name: 'Store',
      boundary: 'Data.',
      kind: 'Database',
      capabilities: ['Record'],
      traceIds: ['core-use-cases'],
    },
    { name: 'Login', boundary: 'Accounts.', kind: 'Auth', traceIds: ['primary-user'] },
    { name: 'Mailer', boundary: 'Email.', kind: 'ExternalService', traceIds: ['core-use-cases'] },
    { name: 'Sync', boundary: 'Background jobs.', kind: 'Worker', traceIds: ['core-use-cases'] },
    { name: 'Jobs', boundary: 'Queue.', kind: 'Queue', traceIds: ['core-use-cases'] },
  ],
  capabilities: [
    {
      name: 'Record',
      outcome: 'Spend is recorded.',
      components: ['API', 'Store'],
      traceIds: ['core-use-cases'],
    },
  ],
  responsibilities: [
    {
      name: 'Keep',
      description: 'Keeps records.',
      owner: 'Freelancer',
      capabilities: ['Record'],
      traceIds: ['core-use-cases'],
    },
  ],
  flows: [
    {
      name: 'Record flow',
      flowType: 'information',
      steps: [
        {
          from: { kind: 'actor', name: 'Freelancer' },
          to: { kind: 'component', name: 'API' },
          description: 'Send.',
        },
      ],
    },
    {
      name: 'Approve',
      flowType: 'control',
      steps: [
        {
          from: { kind: 'component', name: 'API' },
          to: { kind: 'component', name: 'Store' },
          description: 'Approve.',
        },
      ],
    },
  ],
  rules: [
    {
      name: 'Positive',
      condition: 'Amount is negative.',
      effect: 'Refuse.',
      appliesTo: [{ kind: 'component', name: 'API' }],
    },
  ],
  constraints: [{ name: 'Exact money', description: 'Store cents.', traceIds: ['core-use-cases'] }],
  failureModes: [
    {
      name: 'Store down',
      description: 'No database.',
      affectedComponents: ['Store'],
      mitigations: ['Retry'],
      detection: 'Health',
      traceIds: ['core-use-cases'],
    },
  ],
  stateModels: [
    {
      name: 'Receipt state',
      subject: { kind: 'component', name: 'API' },
      states: [
        { name: 'open', description: 'Open.' },
        { name: 'done', description: 'Done.' },
      ],
      initialState: 'open',
      transitions: [{ from: 'open', to: 'done', trigger: 'Close' }],
    },
  ],
  ...(withModel
    ? {
        dataModel: {
          entities: model.entities.map((entity) => ({
            ...entity,
            traceIds: [...entity.brainstormRefs],
          })),
        } as never,
      }
    : {}),
  ...extra,
});

const composed = (direction?: string, withModel = true): SystemPayloadV1 => {
  const base = createSystemPayloadFromBrainstorm('spec-app', snapshot(direction));
  if (!base.ok) throw new Error(base.error.message);
  const result = composeSystemArchitecture(base.value, draft({}, withModel), 'spec-app');
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

const input = (
  overrides: Partial<DeriveImplementationSpecInput> = {},
): DeriveImplementationSpecInput => ({
  projectId: 'spec-app',
  brainstormSnapshotId: 'snap-brainstorm-1',
  systemSnapshotId: 'snap-system-1',
  designSnapshotId: 'snap-design-1',
  system: composed(),
  design: {
    projectId: 'spec-app',
    upstreamSystemSnapshotId: 'snap-system-1',
    screens: [{ id: 'screen-main', name: 'Expenses', route: '/', rootNodeId: 'n1' }],
    nodes: [
      {
        id: 'n1',
        screenId: 'screen-main',
        parentId: null,
        order: 0,
        kind: 'frame',
        x: 0,
        y: 0,
        width: 400,
        height: 300,
      },
    ],
  } as never,
  ...overrides,
});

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
      target: 'booking.i-ordered',
    },
    {
      id: 'p-booking-no-overlap',
      kind: 'invariant',
      statement: 'A room cannot be double booked.',
      requirementIds: ['req-bookings'],
      target: 'booking.i-no-overlap',
    },
    {
      id: 'p-booking-transitions',
      kind: 'invariant',
      statement: 'Booking status moves only along allowed transitions.',
      requirementIds: ['req-bookings'],
      target: 'booking.i-transitions',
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
      statement: 'Screen "Room" renders at /rooms.',
      requirementIds: ['req-rooms'],
      target: 'room',
    },
    {
      id: 'p-bookings-screen',
      kind: 'ui-screen',
      statement: 'Screen "Booking" renders at /bookings.',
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

/* api shards (tests/api-2.test.ts and so on) are API tests too. */
const normalise = (file: string): string =>
  file.startsWith('tests/api') ? 'tests/api.test.ts' : file;

const titlesIn = (content: string): string[] =>
  [...content.matchAll(/it\(["']\[([^\]]+)\]/g)].map((match) => match[1] ?? '');

describe('generated test suite', () => {
  const files = generateTestFiles(spec);
  const byPath = Object.fromEntries(files.map((file) => [file.path, file.content]));

  it('emits helpers, api, persistence and ui tests', () => {
    expect(
      Object.keys(byPath)
        .filter((path) => !path.startsWith('tests/api-'))
        .sort(),
    ).toEqual([
      'tests/api.test.ts',
      'tests/helpers.ts',
      'tests/persistence.test.ts',
      'tests/run.ts',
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
      expect(hits.map(normalise), predicate.id).toEqual([path]);
    }
  });

  it('emits no navigation or form test without a client that has the screen or the form', () => {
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

/* The derivation's own targets must generate cleanly, so the two cannot drift apart. */
describe('a derived spec goes through the generator without drift', () => {
  const derived = deriveImplementationSpec(input());
  const derivedFiles = generateTestFiles(derived);
  const contentOf = Object.fromEntries(derivedFiles.map((file) => [file.path, file.content]));
  const expectedFile = (kind: string): string | null => {
    if (kind === 'persistence-restart') return 'tests/persistence.test.ts';
    if (kind === 'ui-screen') return 'tests/ui.test.tsx';
    if (kind === 'ui-navigation' || kind === 'ui-form-submit') return null;
    return 'tests/api.test.ts';
  };

  it('gives every derived predicate one test in its expected file, and omits only what it cannot assert', () => {
    for (const predicate of derived.predicates) {
      const path = expectedFile(predicate.kind);
      const hits = Object.entries(contentOf)
        .filter(([, content]) => titlesIn(content).includes(predicate.id))
        .map(([file]) => file);
      if (path === null) {
        expect(hits, predicate.id).toEqual([]);
      } else if (predicate.kind === 'ui-screen') {
        expect(hits.length, predicate.id).toBeLessThanOrEqual(1);
        expect(
          hits.map(normalise).every((file) => file === path),
          predicate.id,
        ).toBe(true);
      } else {
        expect(hits.map(normalise), predicate.id).toEqual([path]);
      }
    }
  });

  it('never emits a test whose predicate target fails to resolve', () => {
    for (const content of Object.values(contentOf)) {
      expect(content).not.toContain('does not resolve');
      expect(content).not.toContain('no refused transition');
      expect(content).not.toContain('no updatable field');
    }
  });

  it('tests the derived screen the design asks for, with its route', () => {
    const screens = derived.predicates.filter((predicate) => predicate.kind === 'ui-screen');
    expect(screens.length).toBeGreaterThan(0);
    for (const screen of screens) {
      expect(titlesIn(contentOf['tests/ui.test.tsx'] ?? '')).toContain(screen.id);
    }
  });
});

describe('tests/run.ts, the generated test script', () => {
  const source =
    generateTestFiles(spec).find((file) => file.path === 'tests/run.ts')?.content ?? '';

  /** Runs the real script against a stand-in for Vitest that behaves as `body` says. */
  const runWith = (body: string) => {
    const root = mkdtempSync(join(tmpdir(), 'vpp-run-ts-'));
    try {
      mkdirSync(join(root, 'tests'));
      mkdirSync(join(root, 'node_modules', 'vitest'), { recursive: true });
      writeFileSync(join(root, 'package.json'), '{"type":"module"}');
      writeFileSync(join(root, 'tests', 'run.ts'), source);
      writeFileSync(join(root, 'tests', 'a.test.ts'), '');
      writeFileSync(join(root, 'tests', 'b.test.ts'), '');
      writeFileSync(
        join(root, 'node_modules', 'vitest', 'vitest.mjs'),
        `import { writeFileSync } from 'node:fs';
const out = process.argv.find((arg) => arg.startsWith('--outputFile.json=')).split('=')[1];
const report = (names, extra = {}) => writeFileSync(out, JSON.stringify({ success: true, numTotalTests: names.length, testResults: names.map((name) => ({ name: '/app/tests/' + name })), ...extra }));
${body}`,
      );
      const run = spawnSync(process.execPath, [join(root, 'tests', 'run.ts')], {
        encoding: 'utf8',
      });
      return { code: run.status, stderr: run.stderr, stdout: run.stdout };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  it('prints which requirements a passing test proved, and a failure beats a pass', () => {
    const titled = (title: string, status: string) => ({ title: title, status: status });
    const results = [
      {
        name: '/app/tests/a.test.ts',
        assertionResults: [titled('[p1] one', 'passed'), titled('[p2] two', 'passed')],
      },
      {
        name: '/app/tests/b.test.ts',
        assertionResults: [titled('[p2] two again', 'failed'), titled('plain', 'passed')],
      },
    ];
    const outcome = runWith(
      `report(['a.test.ts', 'b.test.ts'], { testResults: ${JSON.stringify(results)} });`,
    );
    expect(outcome.stdout).toContain('Requirement results: {"passed":["p1"],"failed":["p2"]}');
  });

  it('passes when every test file reported and passed', () => {
    expect(runWith("report(['a.test.ts', 'b.test.ts']);").code).toBe(0);
  });

  it.each([
    ['Vitest exits 0 and reports nothing', '', 'before it reported a result'],
    ['no test ran', 'report([]);', 'no test ran'],
    ['a test file never reported', "report(['a.test.ts']);", 'b.test.ts'],
    [
      'a test failed but the exit code says 0',
      "report(['a.test.ts', 'b.test.ts'], { success: false });",
      'a test failed',
    ],
  ])('fails when %s', (_name, body, message) => {
    const outcome = runWith(body);
    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toContain(message);
  });
});
