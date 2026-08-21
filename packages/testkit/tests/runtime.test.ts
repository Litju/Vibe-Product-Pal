import type { RuntimeTurnInput } from '@vibeproductpal/contracts';
import { describe, expect, it } from 'vitest';

import {
  SequenceRuntimeIdGenerator,
  makeDeterministicRuntime,
  runtimeCompleted,
  runtimeFailed,
  runtimeTextDelta,
} from '../src';

describe('deterministic runtime testkit', () => {
  it('generates stable typed runtime identities', () => {
    const ids = new SequenceRuntimeIdGenerator();
    expect(ids.next('runtime-session')).toBe('runtime-session-1');
    expect(ids.next('runtime-turn')).toBe('runtime-turn-2');
    expect(ids.next('runtime-event')).toBe('runtime-event-3');
  });

  it('replays the same fixture sequence deterministically', async () => {
    const execute = async () => {
      const adapter = makeDeterministicRuntime();
      const session = await adapter.openOrResumeSession({
        projectId: 'project-1',
        requestId: 'open-1',
      });
      const input: RuntimeTurnInput = {
        idempotencyKey: 'turn-key-1',
        projectId: 'project-1',
        sessionId: session.sessionId,
        arena: 'Brainstorm',
        expectedWorkingRevision: 2,
        requestId: 'request-1',
        messageId: 'message-1',
        message: 'Start',
      };
      const turn = await adapter.startTurn(input);
      adapter.ingest(session.sessionId, runtimeTextDelta(turn, 'Deterministic'));
      adapter.ingest(session.sessionId, runtimeCompleted(turn));
      return adapter.eventsFor('project-1');
    };

    expect(await execute()).toEqual(await execute());
  });

  it('builds safe failure fixtures without provider detail', async () => {
    const adapter = makeDeterministicRuntime();
    const session = await adapter.openOrResumeSession({
      projectId: 'project-1',
      requestId: 'open-1',
    });
    const turn = await adapter.startTurn({
      idempotencyKey: 'turn-key-1',
      projectId: 'project-1',
      sessionId: session.sessionId,
      arena: 'Brainstorm',
      expectedWorkingRevision: 0,
      requestId: 'request-1',
      messageId: 'message-1',
      message: 'Start',
    });
    const emission = runtimeFailed(turn, {
      code: 'NETWORK_UNAVAILABLE',
      message: 'Network unavailable.',
      retryable: true,
      requestId: turn.requestId,
    });
    expect(Object.keys(emission.error).sort()).toEqual([
      'code',
      'message',
      'requestId',
      'retryable',
    ]);
    expect(adapter.ingest(session.sessionId, emission)).toMatchObject({
      type: 'turn.failed',
      error: { code: 'NETWORK_UNAVAILABLE' },
    });
  });
});
