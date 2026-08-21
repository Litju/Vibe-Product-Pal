import { describe, expect, it } from 'vitest';
import type {
  AgentOperationProposalRecord,
  OperationResult,
  SourceUserInstruction,
} from '@vibeproductpal/contracts';
import type { ProductProject, SystemOperation } from '@vibeproductpal/domain';
import {
  ActiveProjectApplicationService,
  ProductPalOperationService,
  SystemArenaApplicationService,
  type IdempotencyRecord,
  type OperationIdempotencyRecord,
} from '../src';

const setup = () => {
  let active: ProductProject | undefined;
  let sequence = 0;
  let tick = 0;
  const projectId = 'p1';
  const instructions = new Map<string, SourceUserInstruction>();
  const proposals = new Map<string, AgentOperationProposalRecord>();
  const projectIdempotency = new Map<string, IdempotencyRecord>();
  const operationIdempotency = new Map<string, OperationIdempotencyRecord>();
  const ports = {
    clock: { now: () => `2026-08-03T00:00:${String(tick++).padStart(2, '0')}.000Z` },
    ids: {
      next: (kind: 'project' | 'snapshot' | 'change' | 'proposal' | 'suggestion') =>
        `${kind}-${++sequence}`,
    },
    projects: {
      getActive: () => active,
      putActive: (project: ProductProject) => {
        active = project;
      },
    },
  };
  const projects = new ActiveProjectApplicationService({
    ...ports,
    idempotency: {
      get: (key) => projectIdempotency.get(key),
      put: (key, record) => projectIdempotency.set(key, record),
    },
  });
  const operations = new ProductPalOperationService({
    ...ports,
    instructions: { get: (id) => instructions.get(id) },
    proposals: {
      get: (id) => proposals.get(id),
      put: (proposal) => proposals.set(proposal.id, proposal),
    },
    idempotency: {
      get: (key) => operationIdempotency.get(key),
      put: (key, record) => operationIdempotency.set(key, record),
    },
  });
  const system = new SystemArenaApplicationService(
    {
      ...ports,
      recordInstruction: (instruction) => instructions.set(instruction.id, instruction),
    },
    projects,
    operations,
  );
  const run = (command: unknown) => {
    const result = projects.execute(command);
    if (!result.ok) throw new Error(result.error.message);
    return result;
  };
  run({ type: 'create-project', commandId: 'create', idempotencyKey: 'create', projectId });
  run({
    type: 'edit-arena-working',
    commandId: 'brainstorm-edit',
    idempotencyKey: 'brainstorm-edit',
    projectId,
    arena: 'Brainstorm',
    expectedWorkingRevision: 0,
    payload: {
      decisions: [
        {
          id: 'problem',
          label: 'Problem',
          value: 'Product decisions lose authority.',
          status: 'Confirmed',
          lineage: [],
        },
      ],
      directions: [],
      unresolvedItems: ['Commercial packaging'],
      contradictions: [],
    },
  });
  const accepted = run({
    type: 'accept-arena-snapshot',
    commandId: 'brainstorm-accept',
    idempotencyKey: 'brainstorm-accept',
    projectId,
    arena: 'Brainstorm',
    expectedWorkingRevision: 1,
  });
  const snapshotId = accepted.data.snapshot?.id;
  if (snapshotId === undefined) throw new Error('Missing Brainstorm snapshot.');
  run({
    type: 'advance-arena',
    commandId: 'to-system',
    idempotencyKey: 'to-system',
    projectId,
    from: 'Brainstorm',
    to: 'System',
    predecessorSnapshotId: snapshotId,
  });
  const initialized = system.initialize(projectId, 'system-initialize');
  if (!initialized.ok) throw new Error(initialized.error.message);
  // Initialization transfers Brainstorm authority only, so these tests compose
  // an architecture through the governed operation before acting on elements.
  const composed = system.applyManual({
    type: 'apply-manual-system-operation',
    commandId: 'system-compose',
    idempotencyKey: 'system-compose',
    projectId,
    arena: 'System',
    expectedWorkingRevision: active!.arenas.System.workingRevision,
    operation: {
      type: 'compose-system-architecture',
      draft: testArchitectureDraft(
        (
          active!.arenas.System.workingState?.payload as {
            brainstormAuthority: { acceptedDecisions: readonly { id: string }[] };
          }
        ).brainstormAuthority.acceptedDecisions.map((decision) => decision.id),
      ),
    },
  });
  if (!composed.ok) throw new Error(composed.error.message);
  return {
    projectId,
    system,
    active: () => active!,
    operations,
    proposals,
  };
};

/**
 * A complete architecture these tests compose for themselves, in place of the
 * architecture the derivation used to fabricate.
 */
const testArchitectureDraft = (traceIds: readonly string[]) => ({
  actors: [{ name: 'Operator', summary: 'Runs the service.', traceIds }],
  capabilities: [
    {
      name: 'Record keeping',
      outcome: 'Records stay accurate.',
      components: ['Records service'],
      traceIds,
    },
  ],
  components: [
    {
      name: 'Records service',
      boundary: 'Owns records.',
      kind: 'Service',
      capabilities: ['Record keeping'],
      traceIds,
    },
    {
      name: 'Records store',
      boundary: 'Persists records.',
      kind: 'Database',
      traceIds,
    },
  ],
  responsibilities: [
    {
      name: 'Record ownership',
      description: 'Owns record accuracy.',
      owner: 'Operator',
      capabilities: ['Record keeping'],
      traceIds,
    },
  ],
  relationships: [
    {
      name: 'Operator owns the service',
      relationshipType: 'ownership',
      from: { kind: 'actor' as const, name: 'Operator' },
      to: { kind: 'component' as const, name: 'Records service' },
      description: 'Accountability.',
    },
  ],
  flows: [
    {
      name: 'Record lookup',
      flowType: 'information',
      steps: [
        {
          from: { kind: 'component' as const, name: 'Records service' },
          to: { kind: 'component' as const, name: 'Records store' },
          description: 'Query records.',
        },
      ],
    },
  ],
  rules: [
    {
      name: 'Single writer',
      condition: 'A record changes',
      effect: 'Only the service writes it.',
      appliesTo: [{ kind: 'component' as const, name: 'Records store' }],
    },
  ],
  stateModels: [
    {
      name: 'Record lifecycle',
      subject: { kind: 'component' as const, name: 'Records store' },
      states: [
        { name: 'Active', description: 'In use.' },
        { name: 'Archived', description: 'Retained.' },
      ],
      initialState: 'Active',
      transitions: [
        { from: 'Active', to: 'Archived', trigger: 'Archived', rules: ['Single writer'] },
      ],
    },
  ],
  constraints: [
    {
      name: 'Retention',
      description: 'Records are retained.',
      appliesTo: [{ kind: 'component' as const, name: 'Records store' }],
    },
  ],
  failureModes: [
    {
      name: 'Store unavailable',
      description: 'Records cannot be read.',
      affectedComponents: ['Records store'],
      mitigations: ['Read-only cache'],
      detection: 'Health check failure',
    },
  ],
});

const updateComponent = (name: string): SystemOperation => {
  const context = setup();
  const payload = context.active().arenas.System.workingState?.payload as {
    components: readonly [Record<string, unknown>];
  };
  return {
    type: 'update-system-element',
    collection: 'components',
    elementId: 'component-001',
    element: { ...payload.components[0], name } as never,
  };
};

describe('S07 System application authority', () => {
  it('consumes the accepted Brainstorm Snapshot rather than conversation state', () => {
    const context = setup();
    expect(context.active().arenas.System.workingState?.payload).toMatchObject({
      schemaVersion: 1,
      brainstormAuthority: {
        acceptedDecisions: [{ id: 'problem', value: 'Product decisions lose authority.' }],
        carriedUnresolvedItems: ['Commercial packaging'],
      },
    });
    expect(JSON.stringify(context.active().arenas.System.workingState?.payload)).not.toContain(
      'transcript',
    );
  });

  it('applies user-directed and manual typed operations with canonical lineage', () => {
    const context = setup();
    const revision = context.active().arenas.System.workingRevision;
    const directed = context.system.executeProductPal({
      type: 'system-product-pal-tool',
      commandId: 'directed',
      idempotencyKey: 'directed',
      toolCallId: 'directed-tool',
      projectId: context.projectId,
      arena: 'System',
      expectedWorkingRevision: revision,
      toolName: 'system.update-element',
      authority: { classification: 'user-directed', sourceUserInstructionId: 'instruction-1' },
      payload: updateComponent('User-directed System component'),
    });
    expect(directed).toMatchObject({
      ok: true,
      data: { lineage: { origin: 'user-directed-agent' } },
    });
    const payload = context.active().arenas.System.workingState?.payload as {
      actors: readonly Record<string, unknown>[];
    };
    const manual = context.system.applyManual({
      type: 'apply-manual-system-operation',
      commandId: 'manual',
      idempotencyKey: 'manual',
      projectId: context.projectId,
      arena: 'System',
      expectedWorkingRevision: context.active().arenas.System.workingRevision,
      operation: {
        type: 'create-system-element',
        collection: 'actors',
        element: {
          ...payload.actors[0],
          id: 'actor-002',
          name: 'Manual reviewer',
        },
      },
    });
    expect(manual).toMatchObject({ ok: true, data: { lineage: { origin: 'user-manual' } } });
  });

  it('stages an agent-initiated S04 proposal without mutating canonical state', () => {
    const context = setup();
    const before = context.active();
    const result = context.system.executeProductPal({
      type: 'system-product-pal-tool',
      commandId: 'agent',
      idempotencyKey: 'agent',
      toolCallId: 'agent-tool',
      projectId: context.projectId,
      arena: 'System',
      expectedWorkingRevision: before.arenas.System.workingRevision,
      toolName: 'system.update-element',
      authority: { classification: 'agent-initiated' },
      payload: updateComponent('Proposed component'),
    });
    expect(result).toMatchObject({ ok: true, data: { kind: 'agent-operation-proposed' } });
    expect(context.active()).toBe(before);
    expect(context.proposals.size).toBe(1);
  });

  it('fails visibly for stale revisions and missing instruction authority', () => {
    const context = setup();
    const operation = updateComponent('Rejected component');
    expect(
      context.system.applyManual({
        type: 'apply-manual-system-operation',
        commandId: 'stale',
        idempotencyKey: 'stale',
        projectId: context.projectId,
        arena: 'System',
        expectedWorkingRevision: 0,
        operation,
      }),
    ).toMatchObject({ ok: false, error: { code: 'STALE_WORKING_REVISION' } });
    expect(
      context.system.executeProductPal({
        type: 'system-product-pal-tool',
        commandId: 'unauthorized',
        idempotencyKey: 'unauthorized',
        toolCallId: 'unauthorized-tool',
        projectId: context.projectId,
        arena: 'System',
        expectedWorkingRevision: context.active().arenas.System.workingRevision,
        toolName: 'system.update-element',
        authority: { classification: 'user-directed' },
        payload: operation,
      }),
    ).toMatchObject({ ok: false, error: { code: 'MISSING_SOURCE_USER_INSTRUCTION' } });
  });

  it('explains without mutation and accepts only the validated exact System payload', () => {
    const context = setup();
    const before = context.active();
    const explained = context.system.executeProductPal({
      type: 'system-product-pal-tool',
      commandId: 'explain',
      idempotencyKey: 'explain',
      toolCallId: 'explain-tool',
      projectId: context.projectId,
      arena: 'System',
      expectedWorkingRevision: before.arenas.System.workingRevision,
      toolName: 'system.explain-element',
      authority: { classification: 'user-directed', sourceUserInstructionId: 'instruction-x' },
      payload: {
        type: 'explain-system-element',
        collection: 'components',
        elementId: 'component-001',
      },
    });
    expect(explained).toMatchObject({ ok: true, data: { element: { id: 'component-001' } } });
    expect(context.active()).toBe(before);
    const accepted = context.system.acceptSnapshot({
      type: 'accept-system-snapshot',
      commandId: 'accept-system',
      idempotencyKey: 'accept-system',
      projectId: context.projectId,
      arena: 'System',
      expectedWorkingRevision: before.arenas.System.workingRevision,
    });
    expect(accepted).toMatchObject({
      ok: true,
      data: {
        snapshot: {
          arena: 'System',
          dependencySnapshotIds: [expect.stringContaining('snapshot')],
          payload: { schemaVersion: 1 },
        },
      },
    });
  });
});
