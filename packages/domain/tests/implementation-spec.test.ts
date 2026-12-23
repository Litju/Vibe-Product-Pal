import { describe, expect, it } from 'vitest';
import { asksForAccessControl } from '../src/implementation-spec';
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

describe('deriveImplementationSpec', () => {
  it('keeps the fingerprint of a plan saved before requirements had versions', () => {
    // Computed by the generator that shipped before them. It must never move.
    expect(deriveImplementationSpec(input()).specFingerprint).toBe(
      'caff8bd0600f1c82508b30338096e951dc339daefa955d118b33a456f8fdc556',
    );
  });

  it('chooses the full-stack profile when the System has entities', () => {
    const spec = deriveImplementationSpec(input());
    expect(spec.profile).toBe('fullstack-hono-pglite.v1');
    expect(spec.format).toBe('vpp-implementation-spec.v1');
  });

  it('keeps the frontend-only profile when the System has no data model', () => {
    const spec = deriveImplementationSpec(input({ system: composed(undefined, false) }));
    expect(spec.profile).toBe('frontend-only.v1');
    expect(spec.endpoints).toEqual([]);
    expect(spec.dataModel.entities).toEqual([]);
  });

  it('derives one endpoint per entity operation with the statuses the contract names', () => {
    const spec = deriveImplementationSpec(input());
    const byId = new Map(spec.endpoints.map((endpoint) => [endpoint.id, endpoint] as const));
    expect(spec.endpoints).toHaveLength(6);
    expect(byId.get('expense.create')).toMatchObject({
      method: 'POST',
      path: '/api/expenses',
      successStatus: 201,
      errorStatuses: [400, 409, 422],
    });
    expect(byId.get('expense.read')).toMatchObject({
      method: 'GET',
      path: '/api/expenses/{id}',
      successStatus: 200,
      errorStatuses: [404],
    });
    expect(byId.get('expense.delete')).toMatchObject({
      method: 'DELETE',
      successStatus: 204,
      errorStatuses: [404, 409],
    });
    expect(byId.get('note.list')).toMatchObject({ path: '/api/notes', errorStatuses: [422] });
  });

  it('ties predicates to requirements through the entity traces, and leaves an untraced entity with an empty list', () => {
    const spec = deriveImplementationSpec(input());
    const invariantLess = spec.predicates.find(
      (predicate) => predicate.kind === 'api-create-read' && predicate.target === 'expense.create',
    );
    expect(invariantLess?.requirementIds).toEqual(['core-use-cases']);
    const untraced = spec.predicates.filter((predicate) => predicate.target.startsWith('note.'));
    expect(untraced.length).toBeGreaterThan(0);
    expect(untraced.every((predicate) => predicate.requirementIds.length === 0)).toBe(true);
    expect(
      spec.predicates.some(
        (predicate) => predicate.kind === 'db-unique' && predicate.target === 'expense.receipt_no',
      ),
    ).toBe(true);
    expect(
      spec.predicates.some(
        (predicate) => predicate.kind === 'ui-screen' && predicate.target === 'screen-main',
      ),
    ).toBe(true);
  });

  it('reports a requirement that no entity traces to as a gap, and does not report a traced one', () => {
    const spec = deriveImplementationSpec(input());
    expect(spec.gaps.some((gap) => gap.id === 'gap-requirement-primary-user')).toBe(true);
    expect(spec.gaps.some((gap) => gap.id === 'gap-requirement-core-use-cases')).toBe(false);
  });

  it('reports every control flow, rule, constraint, failure mode, state model and unimplemented component as a gap', () => {
    const spec = deriveImplementationSpec(input());
    const reasons = spec.gaps.map((gap) => gap.reason).join('\n');
    expect(reasons).toContain('Control flow "Approve"');
    expect(reasons).toContain('System rule "Positive"');
    expect(reasons).toContain('Constraint "Exact money"');
    expect(reasons).toContain('Failure mode "Store down"');
    expect(reasons).toContain('State model "Receipt state"');
    expect(reasons).toContain('Auth component "Login"');
    expect(reasons).toContain('ExternalService component "Mailer"');
    expect(reasons).toContain('Worker component "Sync"');
    expect(reasons).toContain('Queue component "Jobs"');
    expect(spec.gaps.some((gap) => gap.reason.includes('Record flow'))).toBe(false);
  });

  it('traces entities and requirements to real generated server paths', () => {
    const spec = deriveImplementationSpec(input());
    const entity = spec.traces.find(
      (trace) => trace.sourceKind === 'entity' && trace.sourceId === 'expense',
    );
    expect(entity?.paths).toEqual([
      'server/schema.ts',
      'drizzle/0000_init.sql',
      'server/routes/expenses.ts',
    ]);
    const requirement = spec.traces.find(
      (trace) => trace.sourceKind === 'requirement' && trace.sourceId === 'core-use-cases',
    );
    expect(requirement?.paths).toContain('server/routes/expenses.ts');
    const primary = spec.traces.find(
      (trace) => trace.sourceKind === 'requirement' && trace.sourceId === 'primary-user',
    );
    expect(primary?.paths).toEqual([]);
  });

  it('is deterministic, and its fingerprint changes when an upstream snapshot or the design changes', () => {
    const first = deriveImplementationSpec(input());
    expect(JSON.stringify(deriveImplementationSpec(input()))).toBe(JSON.stringify(first));
    expect(
      deriveImplementationSpec(input({ designSnapshotId: 'snap-design-2' })).specFingerprint,
    ).not.toBe(first.specFingerprint);
    expect(
      deriveImplementationSpec(input({ systemSnapshotId: 'snap-system-2' })).specFingerprint,
    ).not.toBe(first.specFingerprint);
    const renamed = input({
      design: {
        projectId: 'spec-app',
        upstreamSystemSnapshotId: 'snap-system-1',
        screens: [{ id: 'screen-main', name: 'Ledger', route: '/', rootNodeId: 'n1' }],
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
    });
    expect(deriveImplementationSpec(renamed).specFingerprint).not.toBe(first.specFingerprint);
  });

  it('names the product from the direction decision, and falls back to the project id', () => {
    expect(deriveImplementationSpec(input()).productName).toBe('Track expenses for freelancers');
    expect(deriveImplementationSpec(input({ system: composed('') })).productName).toBe('spec-app');
  });
});

describe('access control that the profile does not generate', () => {
  it.each([
    'Staff sign in with a password.',
    'Only managers can approve a request.',
    'There are two roles, editor and viewer.',
    'Each tenant has its own data. No email is sent.',
    'No email is needed, but users log in with a code.',
    'Users may only view their own invoices.',
    'Users with no roles may not approve invoices.',
    'Each client sees only their own bookings.',
    'Visitors cannot edit anything.',
    'Notes are private to the therapist.',
  ])('is reported when a decision asks for it: %s', (statement) => {
    expect(asksForAccessControl(statement)).toBe(true);
  });

  it.each([
    'One office, one computer, no sign-in is needed.',
    'It has to work on a phone at the desk, no sign-in is needed, and it should run on one computer.',
    'Use made-up data only, without logins.',
    'The coordinator adds rooms and books them.',
    'A drill bit rolls off the bench.',
    'Sign-in is not needed for this.',
    'I must not be able to delete an exercise that is assigned to someone.',
    'It is only for me at my practice, one computer, no sign-in.',
    'Two people use one shared log, no accounts to manage.',
  ])('is not reported otherwise: %s', (statement) => {
    expect(asksForAccessControl(statement)).toBe(false);
  });
});
