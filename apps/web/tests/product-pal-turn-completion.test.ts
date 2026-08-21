import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserEveProductPalSessionAdapter } from '../src/client/eve-product-pal-session';
import { isFatalToolError, turnFailureMessage } from '../src/product/components/ProductPalRail';

afterEach(() => vi.unstubAllGlobals());

type Event = Record<string, unknown>;

const streamOf = (events: readonly Event[]) => ({
  [Symbol.asyncIterator]: () => {
    let index = 0;
    return {
      next: async () => {
        const value = events[index];
        if (value === undefined) return { done: true as const, value: undefined };
        index += 1;
        return { done: false as const, value };
      },
      return: async () => ({ done: true as const, value: undefined }),
    };
  },
});

const toolCall = (turnId: string, callId: string, toolName: string): Event => ({
  type: 'actions.requested',
  data: { turnId, actions: [{ kind: 'tool-call', callId, toolName, input: {} }] },
  meta: { id: `${turnId}-${callId}-requested` },
});

const toolResult = (turnId: string, callId: string, status: string, output: unknown): Event => ({
  type: 'action.result',
  data: { turnId, status, result: { callId, output } },
  meta: { id: `${turnId}-${callId}-result` },
});

const driveTurn = async (events: readonly Event[]) => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 200 })),
  );
  const send = vi.fn(async () => streamOf(events));
  // A real ClientSession can be cancelled; the adapter cancels a session whose
  // bind failed so its bootstrap cursor is never replayed as a user turn.
  const cancel = vi.fn(async () => ({ cancelled: true }));
  const client = {
    health: async () => ({ ok: true }),
    sessions: {
      create: vi.fn(async () => ({
        // A real session creation streams its bootstrap turn to completion.
        // An empty stream is not a faithful stand-in: the adapter would fall
        // through to session.stream looking for the ending it never saw.
        response: streamOf([
          { type: 'turn.started', data: { turnId: 'wrun-bootstrap' } },
          { type: 'session.completed', data: { turnId: 'wrun-bootstrap' } },
        ]),
        session: { state: { sessionId: 'wrun-completion' }, send, cancel },
      })),
      attach: vi.fn(() => ({ state: { sessionId: 'wrun-completion' }, send, cancel })),
    },
  };
  const adapter = new BrowserEveProductPalSessionAdapter(client as never);
  const opened = await adapter.openOrResumeSession({
    projectId: 'turn-completion-project',
    requestId: 'turn-completion-request',
  });
  const seen: { readonly type: string }[] = [];
  adapter.subscribe(
    { projectId: 'turn-completion-project', sessionId: opened.sessionId },
    (event) => seen.push(event as unknown as { type: string }),
  );
  await adapter.startTurn({
    projectId: 'turn-completion-project',
    sessionId: opened.sessionId,
    arena: 'Design',
    expectedWorkingRevision: 1,
    message: 'Lay out the climbing-gym screens.',
    idempotencyKey: 'turn-completion-1',
    requestId: 'turn-completion-request-1',
    messageId: 'turn-completion-message-1',
  });
  return seen;
};

const settled = async (seen: { readonly type: string }[]) => {
  await vi.waitFor(() =>
    expect(seen.some(({ type }) => type === 'turn.completed' || type === 'turn.failed')).toBe(true),
  );
  return seen;
};

/**
 * A Design turn routinely gets one tool call wrong and then fixes it. That must
 * not be reported to the person as a turn that did nothing.
 */
describe('Product Pal turn completion', () => {
  const turnId = 'turn-1';

  it('completes when a recoverable tool error is followed by a successful call', async () => {
    const seen = await settled(
      await driveTurn([
        { type: 'turn.started', data: { turnId }, meta: { id: `${turnId}-started` } },
        toolCall(turnId, 'call-a', 'design_create'),
        toolResult(turnId, 'call-a', 'error', {
          ok: false,
          code: 'INVALID_OPERATION',
          message: 'The Design parent node does not exist.',
          recoverable: true,
        }),
        toolCall(turnId, 'call-b', 'design_create'),
        toolResult(turnId, 'call-b', 'ok', { ok: true, arena: 'Design', revision: 4, changed: [] }),
        { type: 'turn.completed', data: { turnId }, meta: { id: `${turnId}-completed` } },
      ]),
    );
    expect(seen.filter(({ type }) => type === 'turn.completed')).toHaveLength(1);
    expect(seen.some(({ type }) => type === 'turn.failed')).toBe(false);
  });

  it('completes when the successful work comes first and a later call errors recoverably', async () => {
    const seen = await settled(
      await driveTurn([
        { type: 'turn.started', data: { turnId }, meta: { id: `${turnId}-started` } },
        toolCall(turnId, 'call-a', 'design_screen_create'),
        toolResult(turnId, 'call-a', 'ok', { ok: true, arena: 'Design', revision: 3, changed: [] }),
        toolCall(turnId, 'call-b', 'design_create'),
        toolResult(turnId, 'call-b', 'error', {
          ok: false,
          code: 'INVALID_OPERATION',
          message: 'That parent does not exist.',
          recoverable: true,
        }),
        { type: 'turn.completed', data: { turnId }, meta: { id: `${turnId}-completed` } },
      ]),
    );
    expect(seen.some(({ type }) => type === 'turn.completed')).toBe(true);
    expect(seen.some(({ type }) => type === 'turn.failed')).toBe(false);
  });

  it('fails a turn whose stream ends with no terminal event at all', async () => {
    const seen = await settled(
      await driveTurn([
        { type: 'turn.started', data: { turnId }, meta: { id: `${turnId}-started` } },
        toolCall(turnId, 'call-a', 'design_create'),
        toolResult(turnId, 'call-a', 'ok', { ok: true, arena: 'Design', revision: 3, changed: [] }),
      ]),
    );
    expect(seen.some(({ type }) => type === 'turn.failed')).toBe(true);
  });
});

/**
 * The message shown when a turn ends badly has to match what actually
 * happened to the person's work.
 */
describe('what a failed turn tells the person', () => {
  it('says nothing changed only when nothing was committed', () => {
    expect(turnFailureMessage(undefined)).toContain('Nothing was changed');
  });

  it('never claims nothing changed after a canonical commit landed', () => {
    const message = turnFailureMessage(7);
    expect(message).not.toContain('Nothing was changed');
    expect(message).not.toContain('Nothing changed');
  });

  it('reports a partial outcome truthfully, naming the saved revision', () => {
    const message = turnFailureMessage(7);
    expect(message).toContain('did not finish');
    expect(message).toContain('saved');
    expect(message).toContain('7');
  });
});

/**
 * One wrong tool call must not take the rest of the turn down with it, or Eve
 * is told that work which actually landed had failed.
 */
describe('classifying a failed tool result', () => {
  it('treats a wrong argument as recoverable', () => {
    expect(isFatalToolError({ ok: false, code: 'INVALID_OPERATION', message: 'no parent' })).toBe(
      false,
    );
    expect(isFatalToolError({ ok: false, code: 'TARGET_NOT_FOUND', message: 'gone' })).toBe(false);
    expect(isFatalToolError({ ok: false, code: 'STALE_REVISION', message: 'stale' })).toBe(false);
  });

  it('honours an explicit recoverable flag', () => {
    expect(isFatalToolError({ ok: false, code: 'GATEWAY_FAILED', recoverable: true })).toBe(false);
  });

  it('treats storage failure as fatal', () => {
    expect(isFatalToolError({ ok: false, code: 'REPOSITORY_FAILURE', message: 'disk' })).toBe(true);
    expect(isFatalToolError({ ok: false, code: 'PERSISTENCE_FAILED', message: 'db' })).toBe(true);
  });

  it('treats an unreadable result as fatal rather than guessing', () => {
    expect(isFatalToolError(null)).toBe(true);
    expect(isFatalToolError({ ok: false })).toBe(true);
  });
});
