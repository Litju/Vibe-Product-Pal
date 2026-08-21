import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import type { NormalizedRuntimeEvent } from '@vibeproductpal/contracts';
import {
  EveProductPalSessionAdapterV1,
  ProductPalRuntimeError,
  type EveSessionTransport,
  type RuntimeIdGenerator,
  type RuntimeIdKind,
} from '../src';

class TestRuntimeIds implements RuntimeIdGenerator {
  private sequence = 0;

  public next = (kind: RuntimeIdKind): string => `${kind}-${++this.sequence}`;
}

const ids = () => new TestRuntimeIds();

const turn = (sessionId: string, requestId = 'request-1') => ({
  idempotencyKey: `key-${requestId}`,
  projectId: 'project-1',
  sessionId,
  arena: 'Brainstorm' as const,
  expectedWorkingRevision: 1,
  requestId,
  messageId: `message-${requestId}`,
  message: 'Keep the user outcome explicit.',
});

const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('Eve Product Pal session adapter', () => {
  it('preserves project-scoped sessions and forwards safe streamed text', async () => {
    const requests: string[] = [];
    const transport: EveSessionTransport = {
      request: async (input) => {
        requests.push(input.message);
        input.onTextDelta?.('Bearer super-secret should be redacted.');
        return { text: '' };
      },
    };
    const adapter = new EveProductPalSessionAdapterV1(ids(), transport);
    const session = await adapter.openOrResumeSession({
      projectId: 'project-1',
      requestId: 'open-1',
    });
    const resumed = await adapter.openOrResumeSession({
      projectId: 'project-1',
      requestId: 'open-2',
    });
    const events: NormalizedRuntimeEvent[] = [];
    const unsubscribe = adapter.subscribe(
      { projectId: 'project-1', sessionId: session.sessionId },
      (event) => events.push(event),
    );

    await adapter.startTurn(turn(session.sessionId));
    await settle();
    await adapter.startTurn(turn(session.sessionId, 'request-2'));
    await settle();
    unsubscribe();

    expect(resumed).toMatchObject({ sessionId: session.sessionId, resumed: true });
    expect(requests).toEqual([
      'Keep the user outcome explicit.',
      'Keep the user outcome explicit.',
    ]);
    expect(events.map((event) => event.type)).toEqual([
      'turn.started',
      'text.delta',
      'turn.completed',
      'turn.started',
      'text.delta',
      'turn.completed',
    ]);
    expect(JSON.stringify(events)).not.toContain('super-secret');
    expect(JSON.stringify(events)).toContain('[REDACTED]');
  });

  it('fails closed when unconfigured or when Eve returns no assistant text', async () => {
    const unconfigured = new EveProductPalSessionAdapterV1(ids());
    await expect(
      unconfigured.openOrResumeSession({ projectId: 'project-1', requestId: 'open-1' }),
    ).rejects.toMatchObject({ detail: { code: 'NOT_CONFIGURED' } });

    const adapter = new EveProductPalSessionAdapterV1(ids(), {
      request: async () => ({ text: '' }),
    });
    const session = await adapter.openOrResumeSession({
      projectId: 'project-1',
      requestId: 'open-2',
    });
    const events: NormalizedRuntimeEvent[] = [];
    adapter.subscribe({ projectId: 'project-1', sessionId: session.sessionId }, (event) =>
      events.push(event),
    );
    await adapter.startTurn(turn(session.sessionId, 'empty-response'));
    await settle();

    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'turn.failed',
        error: expect.objectContaining({ code: 'MALFORMED_RESPONSE' }),
      }),
    );
  });

  it('does not leak Eve/provider failure details and keeps cancellation terminal', async () => {
    const failing = new EveProductPalSessionAdapterV1(ids(), {
      request: async () => {
        throw new ProductPalRuntimeError({
          code: 'INTERNAL',
          message: 'Bearer super-secret provider detail',
          retryable: true,
          requestId: 'failed-turn',
        });
      },
    });
    const failedSession = await failing.openOrResumeSession({
      projectId: 'project-1',
      requestId: 'open-failed',
    });
    const failedEvents: NormalizedRuntimeEvent[] = [];
    failing.subscribe({ projectId: 'project-1', sessionId: failedSession.sessionId }, (event) =>
      failedEvents.push(event),
    );
    await failing.startTurn(turn(failedSession.sessionId, 'failed-turn'));
    await settle();
    const failure = failedEvents.find((event) => event.type === 'turn.failed');
    expect(failure).toMatchObject({
      error: {
        code: 'RUNTIME_UNAVAILABLE',
        message: 'The Eve session failed.',
      },
    });
    expect(JSON.stringify(failure)).not.toContain('super-secret');

    const pending = new EveProductPalSessionAdapterV1(ids(), {
      request: async () => new Promise(() => undefined),
    });
    const pendingSession = await pending.openOrResumeSession({
      projectId: 'project-1',
      requestId: 'open-pending',
    });
    const events: NormalizedRuntimeEvent[] = [];
    pending.subscribe({ projectId: 'project-1', sessionId: pendingSession.sessionId }, (event) =>
      events.push(event),
    );
    const active = await pending.startTurn(turn(pendingSession.sessionId, 'cancel-me'));
    await pending.cancelTurn({
      projectId: 'project-1',
      sessionId: pendingSession.sessionId,
      turnId: active.turnId,
      requestId: 'cancel-now',
    });
    await settle();

    expect(events.filter((event) => event.type === 'turn.canceled')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'turn.failed')).toHaveLength(0);
  });

  it('does not retain generic model/provider/tool-loop ownership', () => {
    const source = readFileSync(join(process.cwd(), 'src', 'eve-runtime-adapter.ts'), 'utf8');
    for (const forbidden of [
      'ProductPalProvider',
      'normalizeProviderOutput',
      'toolRequests',
      'suggestions.completed',
      'setTimeout',
      '@ai-sdk',
      'OpenCode',
      'continuationToken',
    ])
      expect(source).not.toContain(forbidden);
    expect(source).toContain('ProductPalSessionPort');
  });

  it('keeps typed runtime errors bounded', () => {
    const error = new ProductPalRuntimeError({
      code: 'RUNTIME_UNAVAILABLE',
      message: 'The Eve session failed.',
      retryable: true,
      requestId: 'request-1',
    });
    expect(Object.keys(error.detail).sort()).toEqual(['code', 'message', 'requestId', 'retryable']);
  });
});
