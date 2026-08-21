import { describe, expect, it } from 'vitest';
import {
  ProductPalOperationService,
  type ArtifactPatchOperationInput,
  type ArtifactPatchOperationAdapterPort,
  type ProductPalOperationPorts,
} from '../src';
import type {
  AgentOperationProposalRecord,
  OperationResult,
  SourceUserInstruction,
} from '@vibeproductpal/contracts';
import { createProject, type ProductProject } from '@vibeproductpal/domain';

const operation = (value = 'Clear scope') => ({
  type: 'set-working-field' as const,
  target: { type: 'working-field' as const, field: 'summary' },
  value,
});

const tool = (overrides: Record<string, unknown> = {}) => ({
  toolCallId: 'tool-1',
  projectId: 'p1',
  arena: 'Brainstorm' as const,
  expectedWorkingRevision: 0,
  toolName: 'apply-working-operation',
  payload: operation(),
  authority: { classification: 'user-directed', sourceUserInstructionId: 'user-1' },
  ...overrides,
});

const manual = (overrides: Record<string, unknown> = {}) => ({
  type: 'apply-manual-working-operation',
  commandId: 'manual-1',
  idempotencyKey: 'manual-key-1',
  projectId: 'p1',
  arena: 'Brainstorm' as const,
  expectedWorkingRevision: 0,
  operation: operation(),
  ...overrides,
});

const explicitInstruction = (
  overrides: Partial<SourceUserInstruction> = {},
): SourceUserInstruction => ({
  id: 'user-1',
  projectId: 'p1',
  arena: 'Brainstorm',
  expectedWorkingRevision: 0,
  text: 'Set the summary to Clear scope.',
  grounding: 'explicit',
  authorizedOperation: operation(),
  ...overrides,
});

const setup = (
  instruction: SourceUserInstruction | undefined = explicitInstruction(),
  artifactPatch?: ArtifactPatchOperationAdapterPort,
) => {
  let active: ProductProject | undefined = createProject('p1', '2026-08-02T00:00:00.000Z');
  let sequence = 0;
  const instructions = new Map<string, SourceUserInstruction>();
  if (instruction !== undefined) instructions.set(instruction.id, instruction);
  const proposals: AgentOperationProposalRecord[] = [];
  const idempotency = new Map<string, { fingerprint: string; result: OperationResult }>();
  const state = { projectWrites: 0, proposalWrites: 0, idempotencyWrites: 0 };
  const ports: ProductPalOperationPorts = {
    clock: { now: () => '2026-08-02T12:00:00.000Z' },
    ids: { next: (kind) => `${kind}-${++sequence}` },
    projects: {
      getActive: () => active,
      putActive: (project) => {
        active = project;
        state.projectWrites += 1;
      },
    },
    instructions: { get: (id) => instructions.get(id) },
    proposals: {
      get: (id) => proposals.find((proposal) => proposal.id === id),
      put: (proposal) => {
        proposals.push(proposal);
        state.proposalWrites += 1;
      },
    },
    idempotency: {
      get: (key) => idempotency.get(key),
      put: (key, record) => {
        idempotency.set(key, record);
        state.idempotencyWrites += 1;
      },
    },
    ...(artifactPatch === undefined ? {} : { artifactPatch }),
  };
  return {
    service: new ProductPalOperationService(ports),
    ports,
    state,
    proposals,
    active: () => active,
  };
};

const canonicalAdapter = (
  calls: ArtifactPatchOperationInput[],
): ArtifactPatchOperationAdapterPort => ({
  apply: async (input) => {
    calls.push(input);
    return {
      ok: true,
      data: {
        kind: 'artifact-patch-applied',
        replayed: false,
        patchId: 's04-test',
        fingerprint: 'a'.repeat(64),
        value: { workingRevision: 1 } as never,
        lineage: { changeId: 'change-1' } as never,
      },
    };
  },
});

describe('S04 Product Pal operation authority split', () => {
  it('executes a valid grounded user-directed agent operation with deterministic diff and lineage', () => {
    const context = setup();
    const result = context.service.executeToolRequest(tool());
    expect(result).toMatchObject({
      ok: true,
      data: {
        kind: 'working-change-applied',
        replayed: false,
        projectRevision: 1,
        workingRevision: 1,
        diff: {
          fromRevision: 0,
          toRevision: 1,
          target: { type: 'working-field', field: 'summary' },
          before: { exists: false },
          after: { exists: true, value: 'Clear scope' },
        },
        lineage: {
          origin: 'user-directed-agent',
          instructionReference: 'user-1',
          operation: { type: 'set-working-field' },
        },
      },
    });
    expect(context.active()?.arenas.Brainstorm.workingState?.payload).toEqual({
      summary: 'Clear scope',
    });
  });

  it('rejects a claimed user-directed request with a missing source instruction reference', () => {
    const context = setup();
    expect(
      context.service.executeToolRequest(tool({ authority: { classification: 'user-directed' } })),
    ).toMatchObject({ ok: false, error: { code: 'MISSING_SOURCE_USER_INSTRUCTION' } });
    expect(context.state.projectWrites).toBe(0);
  });

  it('rejects an unknown source user instruction', () => {
    const context = setup(explicitInstruction({ id: 'different-user-instruction' }));
    expect(context.service.executeToolRequest(tool())).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_SOURCE_USER_INSTRUCTION' },
    });
  });

  it('rejects an operation that exceeds the exact source user instruction', () => {
    const context = setup();
    expect(
      context.service.executeToolRequest(tool({ payload: operation('Broader') })),
    ).toMatchObject({
      ok: false,
      error: { code: 'OPERATION_EXCEEDS_USER_INSTRUCTION' },
    });
  });

  it('rejects an ambiguous source instruction', () => {
    const context = setup(explicitInstruction({ grounding: 'ambiguous' }));
    expect(context.service.executeToolRequest(tool())).toMatchObject({
      ok: false,
      error: { code: 'AMBIGUOUS_USER_INSTRUCTION' },
    });
  });

  it('executes a valid manual user operation with user-manual lineage', () => {
    const context = setup();
    expect(context.service.applyManualOperation(manual())).toMatchObject({
      ok: true,
      data: { kind: 'working-change-applied', lineage: { origin: 'user-manual' } },
    });
    expect(context.state.projectWrites).toBe(1);
  });

  it('routes canonical manual and user-directed operations through the artifact adapter', async () => {
    const calls: ArtifactPatchOperationInput[] = [];
    const context = setup(explicitInstruction(), canonicalAdapter(calls));
    const manualResult = await context.service.applyManualOperationWithArtifactPatch(manual());
    const userResult = await context.service.executeToolRequestWithArtifactPatch(tool());
    expect(manualResult).toMatchObject({
      ok: true,
      data: { kind: 'working-change-applied', projectRevision: 0, workingRevision: 1 },
    });
    expect(userResult).toMatchObject({ ok: true, data: { kind: 'working-change-applied' } });
    expect(calls).toMatchObject([
      { origin: { kind: 'manual' }, operation: { type: 'set-working-field' } },
      {
        origin: { kind: 'user-directed-agent', sourceUserInstructionId: 'user-1' },
        operation: { type: 'set-working-field' },
      },
    ]);
    expect(context.state.projectWrites).toBe(0);
  });

  it('revalidates source instruction authority before canonical user-directed mutation', async () => {
    const calls: ArtifactPatchOperationInput[] = [];
    const context = setup(explicitInstruction({ id: 'other-user-1' }), canonicalAdapter(calls));
    const result = await context.service.executeToolRequestWithArtifactPatch(tool());
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_SOURCE_USER_INSTRUCTION' },
    });
    expect(calls).toHaveLength(0);
    expect(context.state.projectWrites).toBe(0);
  });

  it.each([
    ['ambiguous', explicitInstruction({ grounding: 'ambiguous' })],
    ['stale', explicitInstruction({ expectedWorkingRevision: 1 })],
  ] as const)('rejects %s canonical user-directed source authority', async (_name, instruction) => {
    const calls: ArtifactPatchOperationInput[] = [];
    const context = setup(instruction, canonicalAdapter(calls));
    const result = await context.service.executeToolRequestWithArtifactPatch(tool());
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: _name === 'ambiguous' ? 'AMBIGUOUS_USER_INSTRUCTION' : 'STALE_WORKING_REVISION',
      },
    });
    expect(calls).toHaveLength(0);
    expect(context.state.projectWrites).toBe(0);
  });

  it('keeps agent proposals non-mutating while approved operations use canonical authority', async () => {
    const calls: ArtifactPatchOperationInput[] = [];
    const context = setup(explicitInstruction(), canonicalAdapter(calls));
    const proposal = await context.service.executeToolRequestWithArtifactPatch(
      tool({ authority: { classification: 'agent-initiated' } }),
    );
    const approved = await context.service.applyApprovedAgentOperationWithArtifactPatch({
      type: 'apply-approved-agent-operation',
      commandId: 'approved-1',
      idempotencyKey: 'approved-key-1',
      projectId: 'p1',
      arena: 'Brainstorm',
      expectedWorkingRevision: 0,
      suggestionId: 'suggestion-1',
      operation: operation(),
    });
    expect(proposal).toMatchObject({ ok: true, data: { kind: 'agent-operation-proposed' } });
    expect(approved).toMatchObject({
      ok: true,
      data: { kind: 'working-change-applied', lineage: { origin: 'agent-initiated-approved' } },
    });
    expect(calls).toHaveLength(1);
    expect(context.state.projectWrites).toBe(0);
    expect(context.state.proposalWrites).toBe(1);
  });

  it('rejects an invalid destructive manual operation without mutation', () => {
    const context = setup();
    expect(
      context.service.applyManualOperation(
        manual({ operation: { type: 'remove-working-field', target: operation().target } }),
      ),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_WORKING_OPERATION' } });
    expect(context.state.projectWrites).toBe(0);
  });

  it('converts a valid agent-initiated operation into one approval-gated proposal', () => {
    const context = setup();
    const result = context.service.executeToolRequest(
      tool({ authority: { classification: 'agent-initiated' } }),
    );
    expect(result).toMatchObject({
      ok: true,
      data: {
        kind: 'agent-operation-proposed',
        projectRevision: 0,
        workingRevision: 0,
        proposal: { state: 'approval-required', expectedWorkingRevision: 0 },
      },
    });
    expect(context.state).toMatchObject({ projectWrites: 0, proposalWrites: 1 });
    expect(context.active()?.arenas.Brainstorm.workingState).toBeNull();
  });

  it('never treats an agent-initiated operation as direct mutation authority', () => {
    const context = setup();
    context.service.executeToolRequest(tool({ authority: { classification: 'agent-initiated' } }));
    expect(context.active()?.revision).toBe(0);
    expect(context.proposals).toHaveLength(1);
  });

  it.each([
    ['project mismatch', { projectId: 'p2' }, 'PROJECT_MISMATCH'],
    ['arena mismatch', { arena: 'System' }, 'ARENA_MISMATCH'],
    ['stale revision', { expectedWorkingRevision: 1 }, 'STALE_WORKING_REVISION'],
  ])('rejects %s before any working mutation', (_name, overrides, code) => {
    const context = setup();
    expect(context.service.executeToolRequest(tool(overrides))).toMatchObject({
      ok: false,
      error: { code },
    });
    expect(context.state.projectWrites).toBe(0);
  });

  it('rejects unsupported Product Pal operations', () => {
    const context = setup();
    expect(context.service.executeToolRequest(tool({ toolName: 'delete-project' }))).toMatchObject({
      ok: false,
      error: { code: 'UNSUPPORTED_OPERATION' },
    });
  });

  it('replays an identical operation without another canonical write', () => {
    const context = setup();
    const request = tool();
    const first = context.service.executeToolRequest(request);
    const second = context.service.executeToolRequest(request);
    expect(first).toMatchObject({ ok: true, data: { replayed: false } });
    expect(second).toMatchObject({ ok: true, data: { replayed: true } });
    expect(context.state).toMatchObject({ projectWrites: 1, idempotencyWrites: 1 });
  });

  it('rejects conflicting tool-call key reuse', () => {
    const context = setup();
    context.service.executeToolRequest(tool());
    expect(
      context.service.executeToolRequest(tool({ payload: operation('Different') })),
    ).toMatchObject({
      ok: false,
      error: { code: 'IDEMPOTENCY_CONFLICT' },
    });
    expect(context.state.projectWrites).toBe(1);
  });

  it('rejects Product Pal snapshot acceptance for both initiative classes', () => {
    for (const classification of ['user-directed', 'agent-initiated'] as const) {
      const context = setup();
      expect(
        context.service.executeToolRequest(
          tool({
            toolCallId: `snapshot-${classification}`,
            toolName: 'accept-arena-snapshot',
            authority: { classification, sourceUserInstructionId: 'user-1' },
          }),
        ),
      ).toMatchObject({ ok: false, error: { code: 'OPERATION_NOT_AUTHORIZED' } });
      expect(context.state.projectWrites).toBe(0);
    }
  });

  it('rejects Product Pal arena transition authority', () => {
    const context = setup();
    expect(context.service.executeToolRequest(tool({ toolName: 'advance-arena' }))).toMatchObject({
      ok: false,
      error: { code: 'OPERATION_NOT_AUTHORIZED' },
    });
  });

  it('does not accept renderer authority flags or require Eve, providers, or credentials', () => {
    const context = setup();
    expect(
      context.service.executeToolRequest({ ...tool(), rendererAuthorized: true }),
    ).toMatchObject({ ok: false, error: { code: 'MALFORMED_OPERATION_REQUEST' } });
    expect(Object.keys(context.ports).sort()).toEqual([
      'clock',
      'idempotency',
      'ids',
      'instructions',
      'projects',
      'proposals',
    ]);
  });
});
