import { describe, expect, it } from 'vitest';
import { ProductPalGovernedToolServiceV1, ProductPalMemoryServiceV1 } from '../src';

const now = () => '2026-08-09T00:00:00.000Z';
const targetRef = {
  kind: 'artifact' as const,
  id: 'brainstorm-project-1',
  arena: 'brainstorm' as const,
};

describe('Product Pal V1 memory and governed tools', () => {
  it('persists turns idempotently and redacts secrets', () => {
    const memory = new ProductPalMemoryServiceV1({ now });
    const initial = memory.create('project-1');
    const first = memory.appendTurn(initial, {
      turnId: 'message-1',
      projectId: 'project-1',
      arena: 'brainstorm',
      actor: 'user',
      content: 'token=do-not-persist',
      status: 'completed',
    });
    const replay = memory.appendTurn(first.persistence, {
      turnId: 'message-1',
      projectId: 'project-1',
      arena: 'brainstorm',
      actor: 'user',
      content: 'token=do-not-persist',
      status: 'completed',
    });
    expect(first.turn.content).toContain('[REDACTED]');
    expect(replay.replayed).toBe(true);
    expect(replay.persistence.conversation).toHaveLength(1);
  });

  it('creates proposals and impact records without exposing apply tools', () => {
    const tools = new ProductPalGovernedToolServiceV1({ now });
    expect(
      tools.execute({
        toolName: 'apply_patch',
        projectId: 'project-1',
        arena: 'brainstorm',
        expectedWorkingRevision: 0,
        sourceTurnId: 'message-1',
        summary: 'apply now',
        targetRef,
      }),
    ).toMatchObject({ ok: false, code: 'FORBIDDEN_TOOL' });
    expect(
      tools.execute({
        toolName: 'propose_brainstorm_change',
        projectId: 'project-1',
        arena: 'brainstorm',
        expectedWorkingRevision: 2,
        sourceTurnId: 'message-1',
        summary: 'Make the user outcome explicit.',
        targetRef,
      }),
    ).toMatchObject({ ok: true, kind: 'proposal-created' });
    const impact = tools.execute({
      toolName: 'analyze_cross_arena_impact',
      projectId: 'project-1',
      arena: 'brainstorm',
      expectedWorkingRevision: 2,
      sourceTurnId: 'message-1',
      summary: 'Review downstream effects.',
      targetRef,
    });
    expect(impact).toMatchObject({ ok: true, kind: 'impact-analysis' });
    if (impact.ok && impact.kind === 'impact-analysis') expect(impact.impacts).toHaveLength(4);
  });
});
