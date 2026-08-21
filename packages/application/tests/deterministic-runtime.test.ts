import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import type { ProductPalErrorCode, RuntimeTurnInput } from '@vibeproductpal/contracts';

import {
  DeterministicProductPalRuntimeAdapter,
  ProductPalRuntimeError,
  type RuntimeIdGenerator,
  type RuntimeIdKind,
} from '../src';

class TestRuntimeIds implements RuntimeIdGenerator {
  private counter = 0;
  public next = (kind: RuntimeIdKind): string => `${kind}-${++this.counter}`;
}

const makeAdapter = () => new DeterministicProductPalRuntimeAdapter(new TestRuntimeIds());

const open = (adapter: DeterministicProductPalRuntimeAdapter, projectId = 'project-1') =>
  adapter.openOrResumeSession({ projectId, requestId: `open-${projectId}` });

const turnInput = (
  sessionId: string,
  overrides: Partial<RuntimeTurnInput> = {},
): RuntimeTurnInput => ({
  idempotencyKey: 'turn-key-1',
  projectId: 'project-1',
  sessionId,
  arena: 'Brainstorm',
  expectedWorkingRevision: 3,
  requestId: 'request-1',
  messageId: 'message-1',
  message: 'Help me clarify the product.',
  ...overrides,
});

const expectRuntimeError = async (
  action: () => unknown | Promise<unknown>,
  code: ProductPalErrorCode,
) => {
  try {
    await action();
    throw new Error(`Expected ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(ProductPalRuntimeError);
    expect((error as ProductPalRuntimeError).detail).toMatchObject({ code });
    expect(Object.keys((error as ProductPalRuntimeError).detail).sort()).toEqual([
      'code',
      'message',
      'requestId',
      'retryable',
    ]);
  }
};

describe('DeterministicProductPalRuntimeAdapter sessions', () => {
  it('creates and resumes one logical project session', async () => {
    const adapter = makeAdapter();
    const created = await open(adapter);
    const resumed = await open(adapter);
    const explicit = await adapter.openOrResumeSession({
      projectId: 'project-1',
      requestId: 'open-explicit',
      sessionId: created.sessionId,
    });

    expect(created).toMatchObject({ projectId: 'project-1', resumed: false });
    expect(resumed).toEqual({ ...created, requestId: 'open-project-1', resumed: true });
    expect(explicit).toMatchObject({ sessionId: created.sessionId, resumed: true });
    expect(await adapter.getStatus('project-1')).toEqual({
      projectId: 'project-1',
      state: 'available',
      sessionId: created.sessionId,
    });
  });

  it('rejects foreign and stale session identities', async () => {
    const adapter = makeAdapter();
    const first = await open(adapter);
    await expectRuntimeError(
      () =>
        adapter.openOrResumeSession({
          projectId: 'project-2',
          requestId: 'foreign',
          sessionId: first.sessionId,
        }),
      'PROJECT_MISMATCH',
    );
    await expectRuntimeError(
      () =>
        adapter.openOrResumeSession({
          projectId: 'project-1',
          requestId: 'stale',
          sessionId: 'missing-session',
        }),
      'SESSION_STALE',
    );
  });

  it('maps unavailable and unconfigured status to safe typed failures', async () => {
    const adapter = makeAdapter();
    adapter.setStatus('project-1', 'not-configured');
    await expectRuntimeError(() => open(adapter), 'NOT_CONFIGURED');

    adapter.setStatus('project-1', 'available');
    const session = await open(adapter);
    adapter.setStatus('project-1', 'reconnecting');
    await expectRuntimeError(
      () => adapter.startTurn(turnInput(session.sessionId)),
      'RUNTIME_UNAVAILABLE',
    );
  });
});

describe('DeterministicProductPalRuntimeAdapter turns', () => {
  it('propagates identities and replays an identical idempotent start once', async () => {
    const adapter = makeAdapter();
    const session = await open(adapter);
    const input = turnInput(session.sessionId);
    const first = await adapter.startTurn(input);
    const replay = await adapter.startTurn(input);
    const reorderedReplay = await adapter.startTurn({
      message: input.message,
      messageId: input.messageId,
      requestId: input.requestId,
      expectedWorkingRevision: input.expectedWorkingRevision,
      arena: input.arena,
      sessionId: input.sessionId,
      projectId: input.projectId,
      idempotencyKey: input.idempotencyKey,
    });

    expect(replay).toEqual(first);
    expect(reorderedReplay).toEqual(first);
    expect(first).toMatchObject({
      projectId: input.projectId,
      sessionId: input.sessionId,
      arena: input.arena,
      expectedWorkingRevision: input.expectedWorkingRevision,
      requestId: input.requestId,
      messageId: input.messageId,
      idempotencyKey: input.idempotencyKey,
    });
    expect(adapter.eventsFor('project-1')).toHaveLength(1);
    expect(adapter.eventsFor('project-1')[0]).toMatchObject({
      type: 'turn.started',
      sequence: 0,
      projectId: 'project-1',
      requestId: 'request-1',
    });
  });

  it('rejects conflicting idempotency keys and a second active turn', async () => {
    const adapter = makeAdapter();
    const session = await open(adapter);
    await adapter.startTurn(turnInput(session.sessionId));
    await expectRuntimeError(
      () => adapter.startTurn(turnInput(session.sessionId, { message: 'different' })),
      'IDEMPOTENCY_CONFLICT',
    );
    await expectRuntimeError(
      () =>
        adapter.startTurn(
          turnInput(session.sessionId, {
            idempotencyKey: 'turn-key-2',
            requestId: 'request-2',
            messageId: 'message-2',
          }),
        ),
      'TURN_ALREADY_ACTIVE',
    );
  });

  it('cancels once, ignores unknown cancellation, and suppresses late events', async () => {
    const adapter = makeAdapter();
    const session = await open(adapter);
    const turn = await adapter.startTurn(turnInput(session.sessionId));
    await adapter.cancelTurn({
      projectId: 'project-1',
      sessionId: session.sessionId,
      turnId: 'unknown-turn',
      requestId: 'cancel-unknown',
    });
    await adapter.cancelTurn({
      projectId: 'project-1',
      sessionId: session.sessionId,
      turnId: turn.turnId,
      requestId: 'cancel-1',
    });
    await adapter.cancelTurn({
      projectId: 'project-1',
      sessionId: session.sessionId,
      turnId: turn.turnId,
      requestId: 'cancel-duplicate',
    });

    expect(
      adapter.ingest(session.sessionId, { type: 'text.delta', turnId: turn.turnId, delta: 'late' }),
    ).toBe(undefined);
    expect(adapter.eventsFor('project-1').map((event) => event.type)).toEqual([
      'turn.started',
      'turn.canceled',
    ]);
    await expect(
      adapter.startTurn(
        turnInput(session.sessionId, {
          idempotencyKey: 'turn-key-2',
          requestId: 'request-2',
          messageId: 'message-2',
        }),
      ),
    ).resolves.toMatchObject({ requestId: 'request-2' });
  });

  it('rejects cancellation through a foreign project identity', async () => {
    const adapter = makeAdapter();
    const session = await open(adapter);
    const turn = await adapter.startTurn(turnInput(session.sessionId));
    await expectRuntimeError(
      () =>
        adapter.cancelTurn({
          projectId: 'project-2',
          sessionId: session.sessionId,
          turnId: turn.turnId,
          requestId: 'foreign-cancel',
        }),
      'PROJECT_MISMATCH',
    );
  });
});

describe('DeterministicProductPalRuntimeAdapter event boundary', () => {
  it('normalizes the supported session, text, suggestion, tool, and completion events', async () => {
    const adapter = makeAdapter();
    const session = await open(adapter);
    const turn = await adapter.startTurn(turnInput(session.sessionId));
    adapter.ingest(session.sessionId, {
      type: 'session.reconnecting',
      requestId: 'reconnect-1',
    });
    expect(await adapter.getStatus('project-1')).toMatchObject({ state: 'reconnecting' });
    adapter.ingest(session.sessionId, { type: 'session.restored', requestId: 'restore-1' });
    expect(await adapter.getStatus('project-1')).toMatchObject({ state: 'available' });
    adapter.ingest(session.sessionId, { type: 'text.delta', turnId: turn.turnId, delta: 'Hello' });
    adapter.ingest(session.sessionId, {
      type: 'suggestions.completed',
      turnId: turn.turnId,
      suggestions: [{ id: 'candidate-1' }],
    });
    adapter.ingest(session.sessionId, {
      type: 'tool.requested',
      turnId: turn.turnId,
      request: {
        toolCallId: 'tool-call-1',
        projectId: 'project-1',
        arena: 'Brainstorm',
        expectedWorkingRevision: 3,
        toolName: 'apply-working-operation',
        payload: {
          type: 'set-working-field',
          target: { type: 'working-field', field: 'title' },
          value: 'Proposal',
        },
        authority: { classification: 'agent-initiated' },
      },
    });
    adapter.ingest(session.sessionId, {
      type: 'turn.completed',
      turnId: turn.turnId,
      usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 },
    });

    expect(adapter.eventsFor('project-1').map((event) => event.type)).toEqual([
      'turn.started',
      'session.reconnecting',
      'session.restored',
      'text.delta',
      'suggestions.completed',
      'tool.requested',
      'turn.completed',
    ]);
    expect(adapter.eventsFor('project-1').map((event) => event.sequence)).toEqual([
      0, 1, 2, 3, 4, 5, 6,
    ]);
  });

  it('normalizes ordered events and maps a safe typed terminal failure', async () => {
    const adapter = makeAdapter();
    const session = await open(adapter);
    const turn = await adapter.startTurn(turnInput(session.sessionId));
    adapter.ingest(session.sessionId, {
      type: 'text.delta',
      turnId: turn.turnId,
      delta: 'Hello',
      sequence: 1,
    });
    const failure = adapter.ingest(session.sessionId, {
      type: 'turn.failed',
      turnId: turn.turnId,
      error: { code: 'TIMEOUT', message: 'Timed out.', retryable: true, requestId: 'provider-id' },
      sequence: 2,
    });

    expect(
      adapter.eventsFor('project-1').map(({ type, sequence }) => ({ type, sequence })),
    ).toEqual([
      { type: 'turn.started', sequence: 0 },
      { type: 'text.delta', sequence: 1 },
      { type: 'turn.failed', sequence: 2 },
    ]);
    expect(failure).toMatchObject({
      type: 'turn.failed',
      requestId: 'request-1',
      error: { code: 'TIMEOUT', retryable: true, requestId: 'request-1' },
    });
  });

  it('normalizes validated tool requests without changing authority identities', async () => {
    const adapter = makeAdapter();
    const session = await open(adapter);
    const turn = await adapter.startTurn(turnInput(session.sessionId));
    const event = adapter.ingest(session.sessionId, {
      type: 'tool.requested',
      turnId: turn.turnId,
      request: {
        toolCallId: 'tool-call-1',
        projectId: 'project-1',
        arena: 'Brainstorm',
        expectedWorkingRevision: 3,
        toolName: 'apply-working-operation',
        payload: {
          type: 'set-working-field',
          target: { type: 'working-field', field: 'title' },
          value: 'Proposal',
        },
        authority: {
          classification: 'user-directed',
          sourceUserInstructionId: 'message-1',
        },
      },
    });
    expect(event).toMatchObject({
      type: 'tool.requested',
      projectId: 'project-1',
      arena: 'Brainstorm',
      request: {
        expectedWorkingRevision: 3,
        authority: {
          classification: 'user-directed',
          sourceUserInstructionId: 'message-1',
        },
      },
    });
  });

  it('rejects malformed tool authority and hidden, unsupported, or out-of-order events', async () => {
    const makeStarted = async () => {
      const adapter = makeAdapter();
      const session = await open(adapter);
      const turn = await adapter.startTurn(turnInput(session.sessionId));
      return { adapter, session, turn };
    };

    const malformed = await makeStarted();
    await expectRuntimeError(
      () =>
        malformed.adapter.ingest(malformed.session.sessionId, {
          type: 'tool.requested',
          turnId: malformed.turn.turnId,
          request: { projectId: 'project-1', arena: 'Brainstorm', expectedWorkingRevision: 3 },
        }),
      'MALFORMED_TOOL_REQUEST',
    );

    for (const type of ['reasoning.delta', 'provider.internal']) {
      const context = await makeStarted();
      await expectRuntimeError(
        () =>
          context.adapter.ingest(context.session.sessionId, { type, turnId: context.turn.turnId }),
        'MALFORMED_RESPONSE',
      );
      expect(context.adapter.eventsFor('project-1')).toHaveLength(1);
    }

    const unordered = await makeStarted();
    await expectRuntimeError(
      () =>
        unordered.adapter.ingest(unordered.session.sessionId, {
          type: 'text.delta',
          turnId: unordered.turn.turnId,
          delta: 'gap',
          sequence: 4,
        }),
      'MALFORMED_RESPONSE',
    );
  });

  it('deduplicates runtime event IDs and supports cursor replay plus unsubscribe', async () => {
    const adapter = makeAdapter();
    const session = await open(adapter);
    const turn = await adapter.startTurn(turnInput(session.sessionId));
    const live: string[] = [];
    const unsubscribe = adapter.subscribe(
      { projectId: 'project-1', sessionId: session.sessionId, afterSequence: 0 },
      (event) => live.push(event.type),
    );
    adapter.ingest(session.sessionId, {
      type: 'text.delta',
      turnId: turn.turnId,
      delta: 'one',
      eventId: 'provider-event-1',
    });
    adapter.ingest(session.sessionId, {
      type: 'text.delta',
      turnId: turn.turnId,
      delta: 'duplicate',
      eventId: 'provider-event-1',
    });
    unsubscribe();
    unsubscribe();
    adapter.ingest(session.sessionId, { type: 'text.delta', turnId: turn.turnId, delta: 'two' });

    const replay: string[] = [];
    const stopReplay = adapter.subscribe(
      { projectId: 'project-1', sessionId: session.sessionId, afterSequence: 0 },
      (event) => replay.push(`${event.sequence}:${event.type}`),
    );
    stopReplay();
    expect(live).toEqual(['text.delta']);
    expect(replay).toEqual(['1:text.delta', '2:text.delta']);
  });

  it('closes a project session and makes its handle stale', async () => {
    const adapter = makeAdapter();
    const session = await open(adapter);
    await adapter.startTurn(turnInput(session.sessionId));
    await adapter.closeProjectSession('project-1');
    expect(adapter.eventsFor('project-1')).toEqual([]);
    await expectRuntimeError(
      () => adapter.startTurn(turnInput(session.sessionId, { idempotencyKey: 'after-close' })),
      'SESSION_STALE',
    );
  });

  it('has no renderer, Electron, preload, IPC, Eve, or provider dependency leakage', () => {
    const source = readFileSync(
      new URL('../src/deterministic-runtime.ts', import.meta.url),
      'utf8',
    );
    const port = readFileSync(new URL('../src/runtime-port.ts', import.meta.url), 'utf8');
    for (const forbidden of [
      "from 'electron",
      '/renderer',
      '/preload',
      'ipcMain',
      'ipcRenderer',
      "from 'eve",
      '@eve',
      'OpenCode',
    ]) {
      expect(`${source}\n${port}`).not.toContain(forbidden);
    }
  });
});
