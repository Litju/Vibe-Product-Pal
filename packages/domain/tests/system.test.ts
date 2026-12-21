import { describe, expect, it } from 'vitest';
import {
  SYSTEM_COLLECTIONS,
  applySystemOperation,
  createProject,
  createSystemPayloadFromBrainstorm,
  deterministicSystemId,
  parseSystemPayload,
  systemPayloadAsJson,
  systemPayloadForAcceptedBrief,
  systemReadiness,
  type AcceptedSnapshot,
  type AnySystemElement,
  type SystemCollection,
  type SystemOperation,
  type SystemPayloadV1,
  type SystemReference,
} from '../src';

const brainstormSnapshot = (): AcceptedSnapshot => ({
  id: 'snapshot-brainstorm-001',
  projectId: 'p1',
  arena: 'Brainstorm',
  version: 1,
  sourceWorkingRevision: 4,
  acceptedAt: '2026-08-03T00:00:00.000Z',
  origin: 'user-manual',
  dependencySnapshotIds: [],
  payload: {
    decisions: [
      {
        id: 'problem',
        label: 'Problem',
        value: 'Product decisions lose their authority between discovery and delivery.',
        status: 'Confirmed',
        lineage: [],
      },
      {
        id: 'primary-user',
        label: 'Primary user',
        value: 'Small product teams',
        status: 'Confirmed',
        lineage: [],
      },
    ],
    directions: [],
    unresolvedItems: ['Commercial packaging'],
    contradictions: [],
  },
});

const authorityOnlyPayload = (): SystemPayloadV1 => {
  const result = createSystemPayloadFromBrainstorm('p1', brainstormSnapshot());
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

const ref = (kind: SystemReference['kind'], id: string): SystemReference => ({
  projectId: 'p1',
  arena: 'System',
  kind,
  id,
});

/**
 * A small but complete architecture owned by these tests.
 *
 * Accepting a Brainstorm Snapshot transfers authority and nothing else, so the
 * operation/integrity tests below need an architecture of their own to act on.
 * Keeping it here rather than leaning on the derivation means these tests
 * assert element behaviour instead of re-asserting whatever shape some
 * production seed happens to emit.
 */
const populatedPayload = (): SystemPayloadV1 => {
  const trace = ['problem', 'primary-user'];
  return {
    ...authorityOnlyPayload(),
    actors: [
      { id: 'actor-001', name: 'Operator', summary: 'Runs the service.', brainstormRefs: trace },
    ],
    responsibilities: [
      {
        id: 'responsibility-001',
        name: 'Service ownership',
        description: 'Owns day-to-day operation.',
        owner: ref('actor', 'actor-001'),
        capabilityRefs: [ref('capability', 'capability-001')],
        brainstormRefs: trace,
      },
    ],
    capabilities: [
      {
        id: 'capability-001',
        name: 'Record keeping',
        outcome: 'Records stay accurate and findable.',
        componentRefs: [ref('component', 'component-001')],
        brainstormRefs: trace,
      },
    ],
    components: [
      {
        id: 'component-001',
        name: 'Records service',
        boundary: 'Owns record storage and retrieval.',
        capabilityRefs: [ref('capability', 'capability-001')],
        brainstormRefs: trace,
        kind: 'Service',
        technology: 'TypeScript',
        x: 50,
        y: 50,
        endpoints: ['records.list'],
      },
      {
        id: 'component-002',
        name: 'Records database',
        boundary: 'Persists records.',
        capabilityRefs: [ref('capability', 'capability-001')],
        brainstormRefs: trace,
        kind: 'Database',
        technology: 'Postgres',
        x: 300,
        y: 50,
        endpoints: [],
      },
    ],
    relationships: [
      {
        id: 'relationship-001',
        name: 'Operator owns the service',
        relationshipType: 'ownership',
        from: ref('actor', 'actor-001'),
        to: ref('component', 'component-001'),
        description: 'The operator is accountable for the service.',
        brainstormRefs: trace,
      },
      {
        id: 'relationship-002',
        name: 'Service reads records',
        relationshipType: 'data',
        from: ref('component', 'component-001'),
        to: ref('component', 'component-002'),
        description: 'The service is the only writer.',
        brainstormRefs: trace,
      },
    ],
    flows: [
      {
        id: 'flow-001',
        name: 'Record lookup',
        flowType: 'information',
        steps: [
          {
            id: 'flow-001-step-001',
            from: ref('component', 'component-001'),
            to: ref('component', 'component-002'),
            description: 'Query records by filter.',
          },
        ],
        brainstormRefs: trace,
      },
    ],
    rules: [
      {
        id: 'rule-001',
        name: 'Single writer',
        condition: 'A record changes',
        effect: 'Only the records service may write it.',
        appliesTo: [ref('component', 'component-002')],
        brainstormRefs: trace,
      },
    ],
    stateModels: [
      {
        id: 'state-model-001',
        name: 'Record lifecycle',
        subject: ref('component', 'component-002'),
        states: [
          { id: 'state-active', name: 'Active', description: 'In use.' },
          { id: 'state-archived', name: 'Archived', description: 'Retained, not in use.' },
        ],
        initialStateId: 'state-active',
        transitions: [
          {
            id: 'transition-001',
            fromStateId: 'state-active',
            toStateId: 'state-archived',
            trigger: 'Operator archives the record',
            ruleRefs: [ref('rule', 'rule-001')],
          },
        ],
        brainstormRefs: trace,
      },
    ],
    constraints: [
      {
        id: 'constraint-001',
        name: 'Retention',
        description: 'Records are retained for seven years.',
        appliesTo: [ref('component', 'component-002')],
        brainstormRefs: trace,
      },
    ],
    failureModes: [
      {
        id: 'failure-mode-001',
        name: 'Database unavailable',
        description: 'Records cannot be read or written.',
        affectedComponentRefs: [ref('component', 'component-002')],
        mitigations: ['Read-only cache'],
        detection: 'Health check failure',
        brainstormRefs: trace,
      },
    ],
  };
};

const payload = populatedPayload;

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const createdElement = (collection: SystemCollection, source: SystemPayloadV1): AnySystemElement =>
  ({
    ...clone(source[collection][0]!),
    id: deterministicSystemId(collection, source),
    name: `Additional ${collection}`,
  }) as AnySystemElement;

const apply = (source: SystemPayloadV1, operation: SystemOperation) =>
  applySystemOperation(source, operation, {
    projectId: 'p1',
    changeId: 'change-001',
    revision: 2,
    origin: 'user-manual',
    at: '2026-08-03T00:00:01.000Z',
  });

describe('S07 canonical System schemas and operations', () => {
  it('parses the exact complete System payload and transferred Brainstorm authority', () => {
    const result = parseSystemPayload(payload(), 'p1');
    expect(result).toMatchObject({
      ok: true,
      value: {
        schemaVersion: 1,
        brainstormAuthority: {
          snapshotId: 'snapshot-brainstorm-001',
          carriedUnresolvedItems: ['Commercial packaging'],
        },
      },
    });
    expect(SYSTEM_COLLECTIONS).toEqual([
      'actors',
      'responsibilities',
      'capabilities',
      'components',
      'relationships',
      'flows',
      'rules',
      'stateModels',
      'constraints',
      'failureModes',
    ]);
  });

  it('transfers Brainstorm authority without inventing an architecture', () => {
    const initial = authorityOnlyPayload();
    expect(initial.brainstormAuthority).toMatchObject({
      snapshotId: 'snapshot-brainstorm-001',
      sourceWorkingRevision: 4,
      carriedUnresolvedItems: ['Commercial packaging'],
    });
    expect(initial.brainstormAuthority.acceptedDecisions.map((entry) => entry.id)).toEqual([
      'problem',
      'primary-user',
    ]);
    for (const collection of SYSTEM_COLLECTIONS) expect(initial[collection]).toEqual([]);
    expect(initial.unresolvedItems).toMatchObject([
      { summary: 'Commercial packaging', source: 'brainstorm', carryForward: true },
    ]);
  });

  it('carries a long confirmed decision from a legacy brief', () => {
    const snapshot = brainstormSnapshot();
    const decision = {
      id: 'problem',
      title: 'Problem',
      status: 'confirmed',
      value: 'Complete product requirements. '.repeat(30).trim(),
    };
    const result = createSystemPayloadFromBrainstorm(snapshot.projectId, {
      ...snapshot,
      payload: { decisions: [decision] },
    });
    expect(result).toMatchObject({
      ok: true,
      value: {
        brainstormAuthority: {
          acceptedDecisions: [
            { id: 'problem', label: 'Problem', value: decision.value, status: 'Confirmed' },
          ],
        },
      },
    });
  });

  it('refreshes accepted brief authority while retaining an existing architecture', () => {
    const previous = populatedPayload();
    const old = brainstormSnapshot();
    const accepted = {
      ...old,
      id: 'snapshot-brainstorm-002',
      sourceWorkingRevision: old.sourceWorkingRevision + 1,
      payload: {
        ...(old.payload as object),
        unresolvedItems: ['Additional product question'],
      },
    };
    const initial = createProject(old.projectId, old.acceptedAt);
    const project = {
      ...initial,
      arenas: {
        ...initial.arenas,
        Brainstorm: {
          ...initial.arenas.Brainstorm,
          currentAcceptedSnapshotId: accepted.id,
          acceptedSnapshots: [accepted],
        },
        System: {
          ...initial.arenas.System,
          workingState: {
            revision: 1,
            updatedAt: old.acceptedAt,
            payload: systemPayloadAsJson(previous),
            origin: 'user-manual' as const,
          },
        },
      },
    };
    const result = systemPayloadForAcceptedBrief(project);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.brainstormAuthority.snapshotId).toBe(accepted.id);
    expect(result.value.brainstormAuthority.carriedUnresolvedItems).toEqual([
      'Additional product question',
    ]);
    for (const collection of SYSTEM_COLLECTIONS)
      expect(result.value[collection]).toEqual(previous[collection]);
    expect(result.value.unresolvedItems).toEqual(
      expect.arrayContaining([
        ...previous.unresolvedItems,
        expect.objectContaining({ summary: 'Additional product question', carryForward: true }),
      ]),
    );
  });

  it('refuses to accept a System that only carries authority', () => {
    const result = systemReadiness(authorityOnlyPayload(), 'p1', 'snapshot-brainstorm-001');
    expect(result).toMatchObject({ ok: false, error: { code: 'SYSTEM_NOT_READY' } });
  });

  it.each(SYSTEM_COLLECTIONS)(
    'creates a valid %s element with deterministic lineage',
    (collection) => {
      const source = payload();
      const operation: SystemOperation =
        collection === 'relationships'
          ? {
              type: 'relate-system-elements',
              relationship: createdElement(collection, source) as never,
            }
          : {
              type: 'create-system-element',
              collection,
              element: createdElement(collection, source),
            };
      const result = apply(source, operation);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value[collection]).toHaveLength(source[collection].length + 1);
      expect(result.value.lineage.at(-1)).toMatchObject({
        revision: 2,
        origin: 'user-manual',
        operationType: operation.type,
      });
    },
  );

  it('generates the lowest available deterministic identifier', () => {
    expect(deterministicSystemId('actors', payload())).toBe('actor-002');
  });

  it('updates an element immutably and preserves all reference integrity', () => {
    const source = payload();
    const result = apply(source, {
      type: 'update-system-element',
      collection: 'components',
      elementId: 'component-001',
      element: { ...source.components[0]!, name: 'Canonical authority workspace' },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.components[0]?.name).toBe('Canonical authority workspace');
    expect(source.components[0]?.name).toBe('Records service');
  });

  it('rejects invalid and duplicate identifiers', () => {
    const source = payload();
    expect(
      apply(source, {
        type: 'create-system-element',
        collection: 'actors',
        element: { ...source.actors[0]!, id: 'Invalid ID' },
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_SYSTEM_OPERATION' } });
    expect(
      apply(source, {
        type: 'create-system-element',
        collection: 'actors',
        element: source.actors[0]!,
      }),
    ).toMatchObject({ ok: false, error: { code: 'DUPLICATE_SYSTEM_IDENTIFIER' } });
  });

  it('fails closed for dangling relationship endpoints and flow references', () => {
    const baseRelationship = clone(payload());
    const relationship = {
      ...baseRelationship,
      relationships: [
        {
          ...baseRelationship.relationships[0]!,
          to: { ...baseRelationship.relationships[0]!.to, id: 'missing-component' },
        },
      ],
    };
    expect(parseSystemPayload(relationship, 'p1')).toMatchObject({
      ok: false,
      error: { code: 'DANGLING_SYSTEM_REFERENCE' },
    });
    const baseFlow = clone(payload());
    const flow = {
      ...baseFlow,
      flows: [
        {
          ...baseFlow.flows[0]!,
          steps: [
            {
              ...baseFlow.flows[0]!.steps[0]!,
              from: { ...baseFlow.flows[0]!.steps[0]!.from, id: 'missing-actor' },
            },
          ],
        },
      ],
    };
    expect(parseSystemPayload(flow, 'p1')).toMatchObject({
      ok: false,
      error: { code: 'DANGLING_SYSTEM_REFERENCE' },
    });
  });

  it('rejects cross-project, cross-arena, and kind-mismatched references', () => {
    const crossProjectBase = clone(payload());
    const crossProject = {
      ...crossProjectBase,
      relationships: [
        {
          ...crossProjectBase.relationships[0]!,
          from: { ...crossProjectBase.relationships[0]!.from, projectId: 'p2' },
        },
      ],
    };
    expect(parseSystemPayload(crossProject, 'p1')).toMatchObject({
      ok: false,
      error: { code: 'CROSS_PROJECT_REFERENCE' },
    });
    const crossArena = clone(payload()) as unknown as {
      relationships: [{ from: { arena: string } }];
    };
    crossArena.relationships[0].from.arena = 'Design';
    expect(parseSystemPayload(crossArena, 'p1')).toMatchObject({
      ok: false,
      error: { code: 'CROSS_ARENA_REFERENCE' },
    });
    const wrongKindBase = clone(payload());
    const wrongKind = {
      ...wrongKindBase,
      relationships: [
        {
          ...wrongKindBase.relationships[0]!,
          from: { ...wrongKindBase.relationships[0]!.from, kind: 'component' as const },
        },
      ],
    };
    expect(parseSystemPayload(wrongKind, 'p1')).toMatchObject({
      ok: false,
      error: { code: 'REFERENCE_KIND_MISMATCH' },
    });
  });

  it('prevents removal of referenced elements', () => {
    expect(
      apply(payload(), {
        type: 'remove-system-element',
        collection: 'components',
        elementId: 'component-001',
      }),
    ).toMatchObject({ ok: false, error: { code: 'SYSTEM_ELEMENT_REFERENCED' } });
  });

  it('enforces readiness, carried unresolved authority, and blocking contradictions', () => {
    expect(systemReadiness(payload(), 'p1', 'snapshot-brainstorm-001').ok).toBe(true);
    const missingConcept = { ...clone(payload()), failureModes: [] };
    expect(systemReadiness(missingConcept, 'p1', 'snapshot-brainstorm-001')).toMatchObject({
      ok: false,
      error: { code: 'SYSTEM_NOT_READY' },
    });
    const obsolete = payload();
    expect(systemReadiness(obsolete, 'p1', 'another-snapshot')).toMatchObject({
      ok: false,
      error: { code: 'BRAINSTORM_AUTHORITY_MISMATCH' },
    });
    const blocked = {
      ...clone(payload()),
      contradictions: [
        {
          id: 'blocking-001',
          summary: 'Accepted product scope and System boundary conflict.',
          severity: 'blocking',
          acknowledged: false,
          brainstormRefs: ['problem'],
        },
      ],
    };
    expect(systemReadiness(blocked, 'p1', 'snapshot-brainstorm-001')).toMatchObject({
      ok: false,
      error: { code: 'SYSTEM_NOT_READY' },
    });
  });

  it('rejects unknown keys so renderer-shaped objects cannot become canonical', () => {
    expect(parseSystemPayload({ ...payload(), transcript: [] }, 'p1')).toMatchObject({
      ok: false,
      error: { code: 'INVALID_SYSTEM_PAYLOAD' },
    });
  });
});
