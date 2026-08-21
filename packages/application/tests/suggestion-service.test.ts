import { describe, expect, it } from 'vitest';
import {
  ProductPalOperationService,
  ProductPalSuggestionService,
  type ProductPalOperationPorts,
  type ProductPalSuggestionPorts,
} from '../src';
import type {
  AgentOperationProposalRecord,
  OperationResult,
  SuggestionResult,
} from '@vibeproductpal/contracts';
import {
  acceptArenaSnapshot,
  createProject,
  editArenaWorking,
  type JsonValue,
  type ProductPalSuggestion,
  type ProductProject,
  type SuggestionState,
} from '@vibeproductpal/domain';

const now = '2026-08-03T12:00:00.000Z';
const operation = (value: JsonValue = 'Improved') => ({
  type: 'set-working-field' as const,
  target: { type: 'working-field' as const, field: 'summary' },
  value,
});

interface SetupOptions {
  readonly active?: boolean;
  readonly payload?: JsonValue;
  readonly acceptedSnapshot?: boolean;
}

const setup = (options: SetupOptions = {}) => {
  let sequence = 0;
  let active: ProductProject | undefined =
    options.active === false ? undefined : createProject('p1', now);
  if (active !== undefined && options.payload !== undefined) {
    const edited = editArenaWorking(
      active,
      'p1',
      'Brainstorm',
      options.payload,
      0,
      'user-manual',
      now,
    );
    if (!edited.ok) throw new Error(edited.error.message);
    active = edited.value.project;
  }
  if (active !== undefined && options.acceptedSnapshot) {
    const accepted = acceptArenaSnapshot(
      active,
      'p1',
      'Brainstorm',
      active.arenas.Brainstorm.workingRevision,
      'snapshot-accepted',
      now,
    );
    if (!accepted.ok) throw new Error(accepted.error.message);
    active = accepted.value.project;
  }
  const proposals = new Map<string, AgentOperationProposalRecord>();
  const suggestions = new Map<string, ProductPalSuggestion>();
  const operationReplay = new Map<string, { fingerprint: string; result: OperationResult }>();
  const suggestionReplay = new Map<string, { fingerprint: string; result: SuggestionResult }>();
  const state = {
    projectWrites: 0,
    proposalWrites: 0,
    suggestionWrites: 0,
    operationReplayWrites: 0,
    suggestionReplayWrites: 0,
  };
  const projectStore = {
    getActive: () => active,
    putActive: (project: ProductProject) => {
      active = project;
      state.projectWrites += 1;
    },
  };
  const proposalStore = {
    get: (id: string) => proposals.get(id),
    put: (proposal: AgentOperationProposalRecord) => {
      proposals.set(proposal.id, proposal);
      state.proposalWrites += 1;
    },
  };
  const ids = {
    next: (kind: 'project' | 'snapshot' | 'change' | 'proposal' | 'suggestion') =>
      `${kind}-${++sequence}`,
  };
  const operationPorts: ProductPalOperationPorts = {
    clock: { now: () => now },
    ids,
    projects: projectStore,
    instructions: { get: () => undefined },
    proposals: proposalStore,
    idempotency: {
      get: (key) => operationReplay.get(key),
      put: (key, record) => {
        operationReplay.set(key, record);
        state.operationReplayWrites += 1;
      },
    },
  };
  const operations = new ProductPalOperationService(operationPorts);
  let proposal: AgentOperationProposalRecord | undefined;
  if (active !== undefined) {
    const proposed = operations.executeToolRequest({
      toolCallId: 'agent-tool-1',
      projectId: 'p1',
      arena: 'Brainstorm',
      expectedWorkingRevision: active.arenas.Brainstorm.workingRevision,
      toolName: 'apply-working-operation',
      payload: operation(),
      authority: { classification: 'agent-initiated' },
    });
    if (!proposed.ok || proposed.data.proposal === undefined)
      throw new Error('Expected S04 agent proposal.');
    proposal = proposed.data.proposal;
  }
  const suggestionPorts: ProductPalSuggestionPorts = {
    clock: { now: () => now },
    ids,
    projects: projectStore,
    agentProposals: proposalStore,
    suggestions: {
      get: (id) => suggestions.get(id),
      put: (suggestion) => {
        suggestions.set(suggestion.id, suggestion);
        state.suggestionWrites += 1;
      },
    },
    idempotency: {
      get: (key) => suggestionReplay.get(key),
      put: (key, record) => {
        suggestionReplay.set(key, record);
        state.suggestionReplayWrites += 1;
      },
    },
  };
  return {
    operations,
    service: new ProductPalSuggestionService(suggestionPorts, operations),
    ports: suggestionPorts,
    state,
    proposals,
    suggestions,
    proposal,
    active: () => active,
  };
};

type Context = ReturnType<typeof setup>;

const candidate = (context: Context, overrides: Record<string, unknown> = {}) => ({
  projectId: 'p1',
  arena: 'Brainstorm' as const,
  expectedWorkingRevision: context.active()?.arenas.Brainstorm.workingRevision ?? 0,
  sourceAgentProposalId: context.proposal?.id ?? 'missing-proposal',
  kind: 'artifact-change' as const,
  target: { type: 'arena' as const },
  title: 'Improve summary',
  summary: 'Set a concise summary.',
  rationale: 'The current working state needs clarity.',
  evidence: [{ type: 'working-state' as const, referenceId: 'working', summary: 'Current state.' }],
  proposedOperations: [operation()],
  expiresOnRevisionChange: true,
  ...overrides,
});

const stage = (
  context: Context,
  overrides: Record<string, unknown> = {},
  identity = 'stage-1',
): ProductPalSuggestion => {
  const result = context.service.execute({
    type: 'stage-agent-suggestion',
    commandId: identity,
    idempotencyKey: `${identity}-key`,
    completion: 'complete',
    candidate: candidate(context, overrides),
  });
  if (!result.ok || result.data.suggestion === undefined)
    throw new Error(result.ok ? 'Suggestion missing.' : result.error.message);
  return result.data.suggestion;
};

const existingCommand = (
  type: string,
  suggestion: ProductPalSuggestion,
  identity: string,
  extra: Record<string, unknown> = {},
) => ({
  type,
  commandId: identity,
  idempotencyKey: `${identity}-key`,
  projectId: suggestion.projectId,
  arena: suggestion.arena,
  suggestionId: suggestion.id,
  expectedWorkingRevision: suggestion.expectedWorkingRevision,
  ...extra,
});

const expectState = (result: SuggestionResult, state: SuggestionState): ProductPalSuggestion => {
  expect(result).toMatchObject({ ok: true, data: { suggestion: { state } } });
  if (!result.ok || result.data.suggestion === undefined) throw new Error('Suggestion missing.');
  return result.data.suggestion;
};

const preview = (context: Context, suggestion: ProductPalSuggestion, identity: string) =>
  expectState(
    context.service.execute(existingCommand('preview-suggestion', suggestion, identity)),
    'previewed',
  );

describe('S05 target-bound suggestion application authority', () => {
  it('creates a canonical proposal from the exact S04 agent-initiated operation without mutation', () => {
    const context = setup();
    const suggestion = stage(context);
    expect(suggestion).toMatchObject({
      projectId: 'p1',
      arena: 'Brainstorm',
      expectedWorkingRevision: 0,
      target: { type: 'arena' },
      kind: 'artifact-change',
      rationale: 'The current working state needs clarity.',
      evidence: [{ type: 'working-state' }],
      proposedOperations: [{ type: 'set-working-field' }],
      state: 'proposed',
      stateHistory: [{ state: 'detected' }, { state: 'proposed' }],
      timestamps: { createdAt: now, updatedAt: now },
    });
    expect(context.state.projectWrites).toBe(0);
    expect(context.active()?.arenas.Brainstorm.workingState).toBeNull();
  });

  it('rejects malformed proposal input and runtime/model state escalation', () => {
    const context = setup();
    for (const state of ['confirmed', 'applied']) {
      expect(
        context.service.execute({
          type: 'stage-agent-suggestion',
          commandId: `runtime-${state}`,
          idempotencyKey: `runtime-${state}-key`,
          completion: 'complete',
          candidate: { ...candidate(context), state },
        }),
      ).toMatchObject({ ok: false, error: { code: 'MALFORMED_SUGGESTION' } });
    }
    expect(context.suggestions.size).toBe(0);
  });

  it('suppresses a partial streamed suggestion without creating actionable state', () => {
    const context = setup();
    expect(
      context.service.execute({
        type: 'stage-agent-suggestion',
        commandId: 'partial-1',
        idempotencyKey: 'partial-key-1',
        completion: 'partial',
        candidate: { fragment: '{"target":' },
      }),
    ).toMatchObject({ ok: true, data: { kind: 'suggestion-suppressed' } });
    expect(context.suggestions.size).toBe(0);
    expect(context.state.projectWrites).toBe(0);
  });

  it('rejects an unknown project', () => {
    const context = setup({ active: false });
    expect(
      context.service.execute({
        type: 'stage-agent-suggestion',
        commandId: 'stage-unknown',
        idempotencyKey: 'stage-unknown-key',
        completion: 'complete',
        candidate: candidate(context),
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNKNOWN_PROJECT' } });
  });

  it.each([
    ['project mismatch', { projectId: 'p2' }, 'PROJECT_MISMATCH'],
    ['arena mismatch', { arena: 'System' }, 'ARENA_MISMATCH'],
    ['stale revision', { expectedWorkingRevision: 99 }, 'STALE_WORKING_REVISION'],
  ])('rejects %s during creation', (_name, overrides, code) => {
    const context = setup();
    expect(
      context.service.execute({
        type: 'stage-agent-suggestion',
        commandId: `stage-${code}`,
        idempotencyKey: `stage-${code}-key`,
        completion: 'complete',
        candidate: candidate(context, overrides),
      }),
    ).toMatchObject({ ok: false, error: { code } });
    expect(context.state.projectWrites).toBe(0);
  });

  it('rejects an unknown generic target', () => {
    const context = setup({ payload: { decisions: [] } });
    expect(
      context.service.execute({
        type: 'stage-agent-suggestion',
        commandId: 'stage-unknown-target',
        idempotencyKey: 'stage-unknown-target-key',
        completion: 'complete',
        candidate: candidate(context, {
          target: { type: 'decision', decisionId: 'missing' },
        }),
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNKNOWN_TARGET' } });
  });

  it('previews deterministically without working-state mutation', () => {
    const context = setup();
    const suggestion = stage(context);
    const result = context.service.execute(
      existingCommand('preview-suggestion', suggestion, 'preview-1'),
    );
    expect(result).toMatchObject({
      ok: true,
      data: {
        suggestion: {
          state: 'previewed',
          preview: {
            fromRevision: 0,
            toRevision: 1,
            before: { exists: false },
            after: { exists: true, value: 'Improved' },
            consequenceSummary:
              'Set working field "summary" in Brainstorm; working revision advances from 0 to 1.',
          },
        },
      },
    });
    expect(context.state.projectWrites).toBe(0);
  });

  it('preserves preview and edit compatibility through the async canonical entry point', async () => {
    const context = setup();
    const suggestion = stage(context);
    const previewed = await context.service.executeWithArtifactPatch(
      existingCommand('preview-suggestion', suggestion, 'async-preview-1'),
    );
    expect(previewed).toMatchObject({ ok: true, data: { suggestion: { state: 'previewed' } } });
    const edited = await context.service.executeWithArtifactPatch(
      existingCommand('edit-suggestion', suggestion, 'async-edit-1', {
        proposedOperations: [operation('Async edited')],
      }),
    );
    expect(edited).toMatchObject({ ok: true, data: { suggestion: { state: 'edited' } } });
    expect(context.state.projectWrites).toBe(0);
  });

  it('edits only the proposed operation without mutation', () => {
    const context = setup();
    const suggestion = stage(context);
    const result = context.service.execute(
      existingCommand('edit-suggestion', suggestion, 'edit-1', {
        proposedOperations: [operation('Edited')],
      }),
    );
    expect(result).toMatchObject({
      ok: true,
      data: { suggestion: { state: 'edited', proposedOperations: [{ value: 'Edited' }] } },
    });
    expect(context.state.projectWrites).toBe(0);
  });

  it('requires a current preview before user confirmation', () => {
    const context = setup();
    const suggestion = stage(context);
    expect(
      context.service.execute(
        existingCommand('confirm-suggestion', suggestion, 'confirm-unpreviewed'),
      ),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_SUGGESTION_TRANSITION' } });
    expect(context.state.projectWrites).toBe(0);
  });

  it('confirms through S04 exactly once with agent-initiated-approved lineage', () => {
    const context = setup();
    const suggestion = preview(context, stage(context), 'preview-confirm-1');
    const command = existingCommand('confirm-suggestion', suggestion, 'confirm-1');
    const first = context.service.execute(command);
    const second = context.service.execute(command);
    expect(first).toMatchObject({
      ok: true,
      data: {
        kind: 'suggestion-applied',
        replayed: false,
        suggestion: {
          state: 'applied',
        },
        operationResult: {
          ok: true,
          data: {
            lineage: {
              origin: 'agent-initiated-approved',
              proposalId: suggestion.id,
            },
          },
        },
      },
    });
    if (!first.ok || first.data.suggestion === undefined)
      throw new Error('Applied suggestion missing.');
    expect(first.data.suggestion.stateHistory.map(({ state }) => state)).toEqual([
      'detected',
      'proposed',
      'previewed',
      'confirmed',
      'applied',
    ]);
    expect(second).toMatchObject({ ok: true, data: { replayed: true } });
    expect(context.state.projectWrites).toBe(1);
    expect(context.active()?.arenas.Brainstorm.workingState?.payload).toEqual({
      summary: 'Improved',
    });
  });

  it('rejects conflicting confirmation-key reuse', () => {
    const context = setup();
    const suggestion = preview(context, stage(context), 'preview-confirm-conflict');
    const command = existingCommand('confirm-suggestion', suggestion, 'confirm-conflict');
    context.service.execute(command);
    expect(
      context.service.execute({ ...command, commandId: 'different-confirm-command' }),
    ).toMatchObject({
      ok: false,
      error: { code: 'IDEMPOTENCY_CONFLICT' },
    });
    expect(context.state.projectWrites).toBe(1);
  });

  it('keeps rejection and dismissal semantically distinct', () => {
    const rejectedContext = setup();
    const rejected = stage(rejectedContext);
    expectState(
      rejectedContext.service.execute(
        existingCommand('reject-suggestion', rejected, 'reject-1', { reason: 'Wrong direction.' }),
      ),
      'rejected',
    );
    const dismissedContext = setup();
    const dismissed = stage(dismissedContext);
    const dismissedState = expectState(
      dismissedContext.service.execute(
        existingCommand('dismiss-suggestion', dismissed, 'dismiss-1'),
      ),
      'dismissed',
    );
    expect(dismissedState.stateHistory.at(-1)?.reason).toBe(
      'Dismissed without rejecting the idea.',
    );
  });

  it('supersedes only with a compatible live replacement', () => {
    const context = setup();
    const original = stage(context, {}, 'stage-original');
    const replacement = stage(context, {}, 'stage-replacement');
    const superseded = expectState(
      context.service.execute(
        existingCommand('supersede-suggestion', original, 'supersede-1', {
          replacementSuggestionId: replacement.id,
        }),
      ),
      'superseded',
    );
    expect(superseded.supersededBySuggestionId).toBe(replacement.id);
    expect(context.state.projectWrites).toBe(0);
  });

  it('expires after a working revision change without applying the suggestion', () => {
    const context = setup();
    const suggestion = stage(context);
    context.operations.applyManualOperation({
      type: 'apply-manual-working-operation',
      commandId: 'manual-change',
      idempotencyKey: 'manual-change-key',
      projectId: 'p1',
      arena: 'Brainstorm',
      expectedWorkingRevision: 0,
      operation: operation('Manual'),
    });
    expectState(
      context.service.execute(existingCommand('reconcile-suggestion', suggestion, 'expire-1')),
      'expired',
    );
    expect(context.active()?.arenas.Brainstorm.workingState?.payload).toEqual({
      summary: 'Manual',
    });
  });

  it('marks a removed non-expiring target conflicted', () => {
    const context = setup({
      payload: { decisions: [{ id: 'decision-1', title: 'Direction' }] },
    });
    const suggestion = stage(context, {
      target: { type: 'decision', decisionId: 'decision-1' },
      expiresOnRevisionChange: false,
    });
    context.operations.applyManualOperation({
      type: 'apply-manual-working-operation',
      commandId: 'remove-target',
      idempotencyKey: 'remove-target-key',
      projectId: 'p1',
      arena: 'Brainstorm',
      expectedWorkingRevision: 1,
      operation: {
        type: 'set-working-field',
        target: { type: 'working-field', field: 'decisions' },
        value: [],
      },
    });
    expectState(
      context.service.execute(existingCommand('reconcile-suggestion', suggestion, 'conflict-1')),
      'conflicted',
    );
  });

  it('cancels without mutation', () => {
    const context = setup();
    const suggestion = stage(context);
    expectState(
      context.service.execute(existingCommand('cancel-suggestion', suggestion, 'cancel-1')),
      'canceled',
    );
    expect(context.state.projectWrites).toBe(0);
  });

  it('rejects late confirmation after every terminal state', () => {
    const terminalSuggestions: Array<{ context: Context; suggestion: ProductPalSuggestion }> = [];

    const appliedContext = setup();
    const appliedBase = preview(appliedContext, stage(appliedContext), 'terminal-preview-apply');
    const applied = expectState(
      appliedContext.service.execute(
        existingCommand('confirm-suggestion', appliedBase, 'terminal-apply'),
      ),
      'applied',
    );
    terminalSuggestions.push({ context: appliedContext, suggestion: applied });

    for (const [type, state] of [
      ['reject-suggestion', 'rejected'],
      ['dismiss-suggestion', 'dismissed'],
      ['cancel-suggestion', 'canceled'],
    ] as const) {
      const context = setup();
      const base = stage(context);
      terminalSuggestions.push({
        context,
        suggestion: expectState(
          context.service.execute(existingCommand(type, base, `terminal-${state}`)),
          state,
        ),
      });
    }

    const supersededContext = setup();
    const supersededBase = stage(supersededContext, {}, 'terminal-original');
    const replacement = stage(supersededContext, {}, 'terminal-replacement');
    terminalSuggestions.push({
      context: supersededContext,
      suggestion: expectState(
        supersededContext.service.execute(
          existingCommand('supersede-suggestion', supersededBase, 'terminal-superseded', {
            replacementSuggestionId: replacement.id,
          }),
        ),
        'superseded',
      ),
    });

    const expiredContext = setup();
    const expiredBase = stage(expiredContext);
    expiredContext.operations.applyManualOperation({
      type: 'apply-manual-working-operation',
      commandId: 'terminal-expire-manual',
      idempotencyKey: 'terminal-expire-manual-key',
      projectId: 'p1',
      arena: 'Brainstorm',
      expectedWorkingRevision: 0,
      operation: operation('Manual'),
    });
    terminalSuggestions.push({
      context: expiredContext,
      suggestion: expectState(
        expiredContext.service.execute(
          existingCommand('reconcile-suggestion', expiredBase, 'terminal-expired'),
        ),
        'expired',
      ),
    });

    const conflictedContext = setup({ payload: { decisions: [{ id: 'decision-1' }] } });
    const conflictedBase = stage(conflictedContext, {
      target: { type: 'decision', decisionId: 'decision-1' },
      expiresOnRevisionChange: false,
    });
    conflictedContext.operations.applyManualOperation({
      type: 'apply-manual-working-operation',
      commandId: 'terminal-conflict-manual',
      idempotencyKey: 'terminal-conflict-manual-key',
      projectId: 'p1',
      arena: 'Brainstorm',
      expectedWorkingRevision: 1,
      operation: {
        type: 'set-working-field',
        target: { type: 'working-field', field: 'decisions' },
        value: [],
      },
    });
    terminalSuggestions.push({
      context: conflictedContext,
      suggestion: expectState(
        conflictedContext.service.execute(
          existingCommand('reconcile-suggestion', conflictedBase, 'terminal-conflicted'),
        ),
        'conflicted',
      ),
    });

    for (const { context, suggestion } of terminalSuggestions)
      expect(
        context.service.execute(
          existingCommand('confirm-suggestion', suggestion, `late-${suggestion.state}`),
        ),
      ).toMatchObject({ ok: false, error: { code: 'LATE_CONFIRMATION' } });
  });

  it('rejects snapshot acceptance and transition execution recommendations', () => {
    for (const recommendation of [
      {
        kind: 'snapshot-readiness',
        target: { type: 'arena' },
        title: 'Review snapshot readiness',
      },
      {
        kind: 'arena-transition',
        target: { type: 'transition', from: 'Brainstorm', to: 'System' },
        title: 'Recommend System transition',
      },
    ]) {
      const context = setup();
      const { sourceAgentProposalId: _proposal, ...recommendationCandidate } = candidate(context, {
        ...recommendation,
        proposedOperations: [],
      });
      const result = context.service.execute({
        type: 'stage-agent-suggestion',
        commandId: `stage-${recommendation.kind}`,
        idempotencyKey: `stage-${recommendation.kind}-key`,
        completion: 'complete',
        candidate: recommendationCandidate,
      });
      if (!result.ok || result.data.suggestion === undefined) throw new Error('Stage failed.');
      const acceptedBefore = context.active()?.arenas.Brainstorm.acceptedSnapshots;
      expect(
        context.service.execute(
          existingCommand(
            'confirm-suggestion',
            result.data.suggestion,
            `confirm-${recommendation.kind}`,
          ),
        ),
      ).toMatchObject({ ok: false, error: { code: 'OPERATION_NOT_AUTHORIZED' } });
      expect(context.active()?.activeArena).toBe('Brainstorm');
      expect(context.active()?.arenas.Brainstorm.acceptedSnapshots).toBe(acceptedBefore);
    }
  });

  it('preserves accepted snapshots when applying a confirmed suggestion', () => {
    const context = setup({ payload: { summary: 'Accepted' }, acceptedSnapshot: true });
    const accepted = context.active()?.arenas.Brainstorm.acceptedSnapshots[0];
    const suggestion = preview(context, stage(context), 'preview-snapshot-confirm');
    expectState(
      context.service.execute(
        existingCommand('confirm-suggestion', suggestion, 'confirm-snapshot'),
      ),
      'applied',
    );
    expect(context.active()?.arenas.Brainstorm.acceptedSnapshots[0]).toBe(accepted);
    expect(accepted?.payload).toEqual({ summary: 'Accepted' });
  });

  it('has no Eve/provider/credential dependency and rejects renderer authority escalation', () => {
    const context = setup();
    expect(Object.keys(context.ports).sort()).toEqual([
      'agentProposals',
      'clock',
      'idempotency',
      'ids',
      'projects',
      'suggestions',
    ]);
    expect(
      context.service.execute({
        type: 'stage-agent-suggestion',
        commandId: 'renderer-stage',
        idempotencyKey: 'renderer-stage-key',
        completion: 'complete',
        candidate: candidate(context),
        rendererAuthorized: true,
      }),
    ).toMatchObject({ ok: false, error: { code: 'MALFORMED_SUGGESTION' } });
  });
});
