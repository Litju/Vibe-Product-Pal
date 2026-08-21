import { describe, expect, it } from 'vitest';
import {
  FixedClock,
  InMemoryActiveProjectStore,
  InMemoryIdempotencyStore,
  InMemoryAgentOperationProposalStore,
  InMemoryOperationIdempotencyStore,
  InMemoryProductPalSuggestionStore,
  InMemorySuggestionIdempotencyStore,
  InMemorySourceUserInstructionStore,
  SequenceIdGenerator,
  makePorts,
  sampleWorkingPayload,
} from '../src';
import { createProductPalSuggestion, createProject } from '@vibeproductpal/domain';

describe('deterministic S01 testkit', () => {
  it('controls time deterministically', () => {
    const clock = new FixedClock();
    expect(clock.now()).toBe('2026-01-01T00:00:00.000Z');
    clock.advance('2026-01-01T00:00:01.000Z');
    expect(clock.now()).toBe('2026-01-01T00:00:01.000Z');
  });

  it('returns sequential typed IDs', () => {
    const ids = new SequenceIdGenerator();
    expect(ids.next('project')).toBe('project-1');
    expect(ids.next('snapshot')).toBe('snapshot-2');
  });

  it('stores one immutable active project and counts writes', () => {
    const store = new InMemoryActiveProjectStore();
    const project = createProject('p1', '2026-01-01T00:00:00.000Z');
    store.putActive(project);
    expect(store.getActive()).toBe(project);
    expect(Object.isFrozen(store.getActive())).toBe(true);
    expect(store.writes).toBe(1);
  });

  it('stores idempotency records and counts writes', () => {
    const store = new InMemoryIdempotencyStore();
    const project = createProject('p1', '2026-01-01T00:00:00.000Z');
    const record = {
      fingerprint: 'f1',
      result: {
        ok: true as const,
        data: { kind: 'project-created' as const, project, replayed: false },
      },
    };
    store.put('k1', record);
    expect(store.get('k1')).toBe(record);
    expect(store.writes).toBe(1);
  });

  it('exposes the exact port set and generic arena fixtures', () => {
    expect(Object.keys(makePorts()).sort()).toEqual(['clock', 'idempotency', 'ids', 'projects']);
    expect(sampleWorkingPayload('Export')).toMatchObject({ arena: 'Export' });
  });

  it('provides deterministic S04 instruction, proposal, and operation replay stores', () => {
    const instructions = new InMemorySourceUserInstructionStore();
    const proposals = new InMemoryAgentOperationProposalStore();
    const replay = new InMemoryOperationIdempotencyStore();
    const operation = {
      type: 'set-working-field' as const,
      target: { type: 'working-field' as const, field: 'summary' },
      value: 'Value',
    };
    instructions.seed({
      id: 'user-1',
      projectId: 'p1',
      arena: 'Brainstorm',
      expectedWorkingRevision: 0,
      text: 'Set summary to Value.',
      grounding: 'explicit',
      authorizedOperation: operation,
    });
    const proposal = {
      id: 'proposal-1',
      projectId: 'p1',
      arena: 'Brainstorm' as const,
      expectedWorkingRevision: 0,
      operation,
      diff: {
        projectId: 'p1',
        arena: 'Brainstorm' as const,
        fromRevision: 0,
        toRevision: 1,
        target: operation.target,
        before: { exists: false },
        after: { exists: true, value: 'Value' },
      },
      state: 'approval-required' as const,
      createdAt: '2026-08-02T00:00:00.000Z',
    };
    proposals.put(proposal);
    const result = {
      ok: true as const,
      data: {
        kind: 'agent-operation-proposed' as const,
        replayed: false,
        projectRevision: 0,
        workingRevision: 0,
        diff: proposal.diff,
        proposal,
      },
    };
    replay.put('tool:1', { fingerprint: 'f1', result });
    expect(instructions.get('user-1')?.authorizedOperation).toEqual(operation);
    expect(proposals.values).toEqual([proposal]);
    expect(replay.get('tool:1')?.result).toBe(result);
  });

  it('provides deterministic canonical S05 suggestion and replay stores', () => {
    const suggestions = new InMemoryProductPalSuggestionStore();
    const replay = new InMemorySuggestionIdempotencyStore();
    const suggestion = createProductPalSuggestion(
      {
        id: 'suggestion-1',
        projectId: 'p1',
        arena: 'Brainstorm',
        expectedWorkingRevision: 0,
        kind: 'snapshot-readiness',
        target: { type: 'arena' },
        title: 'Review readiness',
        summary: 'Review the current arena.',
        rationale: 'The working state may be ready.',
        evidence: [],
        proposedOperations: [],
        expiresOnRevisionChange: true,
      },
      '2026-08-03T00:00:00.000Z',
    );
    suggestions.put(suggestion);
    const result = {
      ok: true as const,
      data: {
        kind: 'suggestion-staged' as const,
        replayed: false,
        suggestion,
      },
    };
    replay.put('stage-1', { fingerprint: 'fingerprint-1', result });
    expect(suggestions.get('suggestion-1')).toBe(suggestion);
    expect(replay.get('stage-1')?.result).toBe(result);
    expect(suggestions.writes).toBe(1);
    expect(replay.writes).toBe(1);
  });
});
