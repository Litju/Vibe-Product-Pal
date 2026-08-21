import { describe, expect, it } from 'vitest';
import {
  applySystemOperation,
  composeSystemArchitecture,
  createSystemPayloadFromBrainstorm,
  systemReadiness,
  type AcceptedSnapshot,
  type SystemArchitectureDraft,
  type SystemPayloadV1,
} from '../src';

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
        label: 'Product direction',
        value: 'A route lifecycle tracker for small climbing gyms.',
        status: 'Confirmed',
        lineage: [],
      },
      {
        id: 'primary-user',
        label: 'Primary user',
        value: 'Route setters and head setters.',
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

const draft = (): SystemArchitectureDraft => ({
  actors: [
    { name: 'Route setter', summary: 'Sets and strips routes.', traceIds: ['primary-user'] },
  ],
  capabilities: [
    {
      name: 'Reset scheduling',
      outcome: 'Overdue routes are visible and scheduled.',
      components: ['Setting service'],
      traceIds: ['product-direction'],
    },
  ],
  components: [
    {
      name: 'Setting service',
      boundary: 'Owns routes, resets and schedules.',
      kind: 'Service',
      technology: 'TypeScript',
      capabilities: ['Reset scheduling'],
      endpoints: ['routes.list'],
      traceIds: ['product-direction'],
    },
    {
      name: 'Route database',
      boundary: 'Persists routes and reset history.',
      kind: 'Database',
      technology: 'Postgres',
      traceIds: ['product-direction'],
    },
  ],
  responsibilities: [
    {
      name: 'Reset ownership',
      description: 'Decides what gets reset next.',
      owner: 'Route setter',
      capabilities: ['Reset scheduling'],
      traceIds: ['primary-user'],
    },
  ],
  relationships: [
    {
      name: 'Setter uses the service',
      relationshipType: 'ownership',
      from: { kind: 'actor', name: 'Route setter' },
      to: { kind: 'component', name: 'Setting service' },
      description: 'Setters drive scheduling.',
      traceIds: ['primary-user'],
    },
    {
      name: 'Service stores routes',
      relationshipType: 'data',
      from: { kind: 'component', name: 'Setting service' },
      to: { kind: 'component', name: 'Route database' },
      description: 'Single writer.',
    },
  ],
  flows: [
    {
      name: 'Overdue lookup',
      flowType: 'information',
      steps: [
        {
          from: { kind: 'component', name: 'Setting service' },
          to: { kind: 'component', name: 'Route database' },
          description: 'Query routes past their reset interval.',
        },
      ],
    },
  ],
  rules: [
    {
      name: 'Reset interval',
      condition: 'A route passes its interval',
      effect: 'It is marked overdue.',
      appliesTo: [{ kind: 'component', name: 'Setting service' }],
    },
  ],
  stateModels: [
    {
      name: 'Route lifecycle',
      subject: { kind: 'component', name: 'Route database' },
      states: [
        { name: 'Live', description: 'Currently climbable.' },
        { name: 'Overdue', description: 'Past its reset interval.' },
      ],
      initialState: 'Live',
      transitions: [
        { from: 'Live', to: 'Overdue', trigger: 'Interval elapses', rules: ['Reset interval'] },
      ],
    },
  ],
  constraints: [
    {
      name: 'Single gym scope',
      description: 'A workspace covers exactly one gym.',
      appliesTo: [{ kind: 'component', name: 'Setting service' }],
    },
  ],
  failureModes: [
    {
      name: 'Database unavailable',
      description: 'Schedules cannot be read.',
      affectedComponents: ['Route database'],
      mitigations: ['Cached read-only view'],
      detection: 'Health check failure',
    },
  ],
});

describe('System architecture composition', () => {
  it('composes a product-specific architecture that is ready to accept', () => {
    const result = composeSystemArchitecture(base(), draft(), 'p1');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.components.map((component) => component.name)).toEqual([
      'Setting service',
      'Route database',
    ]);
    expect(systemReadiness(result.value, 'p1', 'snapshot-brainstorm-001').ok).toBe(true);
  });

  it('mints every identifier and reference itself', () => {
    const result = composeSystemArchitecture(base(), draft(), 'p1');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.components.map((component) => component.id)).toEqual([
      'component-001',
      'component-002',
    ]);
    expect(result.value.relationships[0]).toMatchObject({
      id: 'relationship-001',
      from: { projectId: 'p1', arena: 'System', kind: 'actor', id: 'actor-001' },
      to: { projectId: 'p1', arena: 'System', kind: 'component', id: 'component-001' },
    });
    expect(result.value.stateModels[0]?.transitions[0]?.ruleRefs[0]).toMatchObject({
      projectId: 'p1',
      arena: 'System',
      kind: 'rule',
      id: 'rule-001',
    });
  });

  it('preserves Brainstorm authority and lineage across composition', () => {
    const source = base();
    const result = composeSystemArchitecture(source, draft(), 'p1');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.brainstormAuthority).toEqual(source.brainstormAuthority);
    expect(result.value.lineage).toEqual(source.lineage);
  });

  it('rejects traceability the accepted Brainstorm Snapshot does not support', () => {
    const invented: SystemArchitectureDraft = {
      ...draft(),
      actors: [{ name: 'Route setter', summary: 'Sets routes.', traceIds: ['invented-decision'] }],
    };
    expect(composeSystemArchitecture(base(), invented, 'p1')).toMatchObject({
      ok: false,
      error: { code: 'INVALID_SYSTEM_OPERATION' },
    });
  });

  it('rejects an architecture that traces back to nothing', () => {
    const untraced: SystemArchitectureDraft = {
      ...draft(),
      actors: [{ name: 'Route setter', summary: 'Sets and strips routes.' }],
      capabilities: [
        {
          name: 'Reset scheduling',
          outcome: 'Overdue routes are visible.',
          components: ['Setting service'],
        },
      ],
      components: [
        { name: 'Setting service', boundary: 'Owns routes.', capabilities: ['Reset scheduling'] },
        { name: 'Route database', boundary: 'Persists routes.' },
      ],
      responsibilities: [
        { name: 'Reset ownership', description: 'Decides resets.', owner: 'Route setter' },
      ],
    };
    expect(composeSystemArchitecture(base(), untraced, 'p1')).toMatchObject({
      ok: false,
      error: { code: 'INVALID_SYSTEM_OPERATION' },
    });
  });

  it('names the rules a state model may reference when one does not resolve', () => {
    const badRule: SystemArchitectureDraft = {
      ...draft(),
      stateModels: [
        {
          name: 'Route lifecycle',
          subject: { kind: 'component', name: 'Route database' },
          states: [{ name: 'Live', description: 'Climbable.' }],
          initialState: 'Live',
          transitions: [
            { from: 'Live', to: 'Live', trigger: 'noop', rules: ['A route passes its interval'] },
          ],
        },
      ],
    };
    const result = composeSystemArchitecture(base(), badRule, 'p1');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain('"Reset interval"');
  });

  it('rejects references to elements the draft never defines', () => {
    const dangling: SystemArchitectureDraft = {
      ...draft(),
      relationships: [
        {
          name: 'Dangling',
          relationshipType: 'data',
          from: { kind: 'component', name: 'Setting service' },
          to: { kind: 'component', name: 'Missing component' },
          description: 'Points nowhere.',
        },
      ],
    };
    expect(composeSystemArchitecture(base(), dangling, 'p1')).toMatchObject({
      ok: false,
      error: { code: 'INVALID_SYSTEM_OPERATION' },
    });
  });

  it('rejects duplicate names so references cannot resolve ambiguously', () => {
    const duplicated: SystemArchitectureDraft = {
      ...draft(),
      components: [
        { name: 'Setting service', boundary: 'One.' },
        { name: 'setting service', boundary: 'Two.' },
      ],
    };
    expect(composeSystemArchitecture(base(), duplicated, 'p1')).toMatchObject({
      ok: false,
      error: { code: 'INVALID_SYSTEM_OPERATION' },
    });
  });

  it('records governed lineage when composed through the operation path', () => {
    const result = applySystemOperation(
      base(),
      { type: 'compose-system-architecture', draft: draft() },
      {
        projectId: 'p1',
        changeId: 'change-001',
        revision: 2,
        origin: 'user-directed-agent',
        at: '2026-08-17T00:01:00.000Z',
        instructionReference: 'instruction-001',
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.lineage.at(-1)).toMatchObject({
      changeId: 'change-001',
      revision: 2,
      origin: 'user-directed-agent',
      operationType: 'compose-system-architecture',
      instructionReference: 'instruction-001',
    });
    expect(result.value.components).toHaveLength(2);
  });

  it('rejects a malformed draft through the operation path without mutating', () => {
    const source = base();
    const result = applySystemOperation(
      source,
      { type: 'compose-system-architecture', draft: { components: [{ name: '', boundary: '' }] } },
      {
        projectId: 'p1',
        changeId: 'change-002',
        revision: 2,
        origin: 'user-directed-agent',
        at: '2026-08-17T00:02:00.000Z',
      },
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_SYSTEM_OPERATION' } });
    expect(source.components).toEqual([]);
  });

  it('ignores any identifier or project field a draft tries to smuggle in', () => {
    const smuggled = {
      ...draft(),
      components: [
        {
          name: 'Setting service',
          boundary: 'Owns routes.',
          kind: 'Service',
          capabilities: ['Reset scheduling'],
          id: 'component-999',
          projectId: 'attacker-project',
        },
        { name: 'Route database', boundary: 'Persists routes.', kind: 'Database' },
      ],
    } as SystemArchitectureDraft;
    const result = composeSystemArchitecture(base(), smuggled, 'p1');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.components[0]?.id).toBe('component-001');
    expect(JSON.stringify(result.value)).not.toContain('attacker-project');
    expect(JSON.stringify(result.value)).not.toContain('component-999');
  });
});
