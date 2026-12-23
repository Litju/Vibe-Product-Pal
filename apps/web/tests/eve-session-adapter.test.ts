import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserEveProductPalSessionAdapter } from '../src/client/eve-product-pal-session';

afterEach(() => vi.unstubAllGlobals());

const turnEvents = (turnId: string) => ({
  [Symbol.asyncIterator]: async function* () {
    yield {
      type: 'turn.started',
      data: { turnId },
      meta: { id: `${turnId}-started` },
    };
    yield {
      type: 'turn.completed',
      data: { turnId },
      meta: { id: `${turnId}-completed` },
    };
  },
});

describe('browser Eve session adapter', () => {
  it('keeps a logical VPP session handle before Eve creates the durable session', async () => {
    const adapter = new BrowserEveProductPalSessionAdapter({
      health: async () => ({ ok: true }),
      sessions: {
        create: async () => {
          throw new Error('create should not run while opening a handle');
        },
        attach: () => {
          throw new Error('attach should not run without a persisted session');
        },
      },
    } as never);

    const status = await adapter.getStatus('eve-test-project');
    const handle = await adapter.openOrResumeSession({
      projectId: 'eve-test-project',
      requestId: 'eve-test-request',
    });

    expect(status.state).toBe('available');
    expect(handle.projectId).toBe('eve-test-project');
    expect(handle.resumed).toBe(false);
    expect(handle.sessionId.startsWith('web-pending-')).toBe(true);
  });

  it('falls back to a fresh logical session when resuming a saved run times out', async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    try {
      const snapshot = vi.fn(
        ({ signal }: { signal: AbortSignal }) =>
          new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
      );
      const adapter = new BrowserEveProductPalSessionAdapter({
        sessions: { attach: () => ({ snapshot }) },
      } as never);

      const opening = adapter.openOrResumeSession({
        projectId: 'eve-retry-project',
        requestId: 'eve-retry-request',
        sessionId: 'wrun-expired',
      });
      controller.abort();
      const handle = await opening;

      expect(timeout).toHaveBeenCalledWith(4_000);
      expect(snapshot).toHaveBeenCalledWith({ signal: controller.signal });
      expect(handle.resumed).toBe(false);
      expect(handle.sessionId).toMatch(/^web-pending-/);
    } finally {
      timeout.mockRestore();
    }
  });

  it('keeps the logical handle usable after Eve creates the durable session', async () => {
    const order: string[] = [];
    const fetchMock = vi.fn(async () => {
      order.push('bind');
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    let sendCount = 0;
    const send = vi.fn(async () => {
      sendCount += 1;
      order.push('send');
      return turnEvents(sendCount === 1 ? 'turn-1' : 'turn-2');
    });
    const client = {
      health: async () => ({ ok: true }),
      sessions: {
        create: vi.fn(async () => ({
          response: turnEvents('bootstrap'),
          session: {
            state: { sessionId: 'wrun-test' },
            send,
          },
        })),
        attach: vi.fn(() => ({ state: { sessionId: 'wrun-test' }, send })),
      },
    };
    const adapter = new BrowserEveProductPalSessionAdapter(client as never);
    const opened = await adapter.openOrResumeSession({
      projectId: 'eve-test-project',
      requestId: 'eve-test-request',
    });
    const events: string[] = [];
    adapter.subscribe({ projectId: 'eve-test-project', sessionId: opened.sessionId }, (event) =>
      events.push(event.type),
    );

    const input = {
      projectId: 'eve-test-project',
      sessionId: opened.sessionId,
      arena: 'Brainstorm' as const,
      expectedWorkingRevision: 1,
      message: 'First turn',
      idempotencyKey: 'turn-1-key',
      requestId: 'turn-1-request',
      messageId: 'turn-1-message',
    };
    await adapter.startTurn(input);
    await vi.waitFor(() => expect(events).toContain('turn.completed'));

    await expect(
      adapter.startTurn({
        ...input,
        message: 'Second turn',
        idempotencyKey: 'turn-2-key',
        requestId: 'turn-2-request',
        messageId: 'turn-2-message',
      }),
    ).resolves.toMatchObject({ turnId: 'turn-2' });
    expect(send).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(order).toEqual(['bind', 'send', 'bind', 'send']);
  });

  it('says when the token allowance is used up, and starts fresh on the next message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) =>
        String(url).endsWith('/product-pal/turns')
          ? Response.json({
              conversation: [
                { actor: 'user', content: 'Add a count of tools per category' },
                { actor: 'product-pal', content: 'I stopped at the length limit.' },
              ],
            })
          : new Response('{}', { status: 200 }),
      ),
    );
    const sent: unknown[] = [];
    const limited = {
      [Symbol.asyncIterator]: async function* () {
        yield { type: 'turn.started', data: { turnId: 'turn-1' }, meta: { id: 'a' } };
        yield {
          type: 'input.requested',
          data: { turnId: 'turn-1', requests: [{ kind: 'session-limit', requestId: 'r' }] },
          meta: { id: 'b' },
        };
        yield { type: 'session.waiting', data: {}, meta: { id: 'c' } };
      },
    };
    let created = 0;
    const create = vi.fn(async () => {
      created += 1;
      const session = created;
      return {
        response: turnEvents('bootstrap'),
        session: {
          state: { sessionId: `wrun-${session}` },
          send: async (_message: string, options: unknown) => {
            sent.push(options);
            return session === 1 ? limited : turnEvents('turn-2');
          },
        },
      };
    });
    const adapter = new BrowserEveProductPalSessionAdapter({
      health: async () => ({ ok: true }),
      sessions: { create, attach: vi.fn() },
    } as never);
    const opened = await adapter.openOrResumeSession({ projectId: 'p-1', requestId: 'open' });
    let text = '';
    const types: string[] = [];
    adapter.subscribe({ projectId: 'p-1', sessionId: opened.sessionId }, (event) => {
      types.push(event.type);
      if (event.type === 'text.delta') text += event.delta;
    });
    const input = {
      projectId: 'p-1',
      sessionId: opened.sessionId,
      arena: 'Product' as const,
      expectedWorkingRevision: 1,
      message: 'Add a count',
      idempotencyKey: 'one',
      requestId: 'one',
      messageId: 'one',
    };
    await adapter.startTurn(input);
    await vi.waitFor(() => expect(types).toContain('turn.completed'));
    expect(text).toContain('length limit');
    await expect(
      adapter.startTurn({ ...input, idempotencyKey: 'two', requestId: 'two', messageId: 'two' }),
    ).resolves.toMatchObject({ turnId: 'turn-2' });
    expect(create).toHaveBeenCalledTimes(2);
    // The fresh session is told what was asked, so "try again" means something to it.
    expect(sent[1]).toMatchObject({
      clientContext: {
        vpp: {
          earlierConversation: [
            { who: 'person', said: 'Add a count of tools per category' },
            { who: 'product-pal', said: 'I stopped at the length limit.' },
          ],
        },
      },
    });
  });

  it('does not send the user turn at the initial bootstrap waiting snapshot', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 200 })),
    );
    let bootstrapFinished = false;
    const send = vi.fn(async () => {
      expect(bootstrapFinished).toBe(true);
      return turnEvents('user-turn');
    });
    const adapter = new BrowserEveProductPalSessionAdapter({
      health: async () => ({ ok: true }),
      sessions: {
        create: vi.fn(async () => ({
          response: {
            [Symbol.asyncIterator]: async function* () {
              yield {
                type: 'session.waiting',
                data: { wait: 'initial-snapshot' },
                meta: { id: 'initial-waiting' },
              };
            },
          },
          session: {
            state: { sessionId: 'wrun-bootstrap-order' },
            send,
            stream: () => ({
              [Symbol.asyncIterator]: async function* () {
                yield {
                  type: 'turn.started',
                  data: { turnId: 'bootstrap' },
                  meta: { id: 'bootstrap-started' },
                };
                bootstrapFinished = true;
                yield {
                  type: 'session.waiting',
                  data: { wait: 'next-user-message' },
                  meta: { id: 'bootstrap-waiting' },
                };
              },
            }),
          },
        })),
        attach: vi.fn(),
      },
    } as never);
    const opened = await adapter.openOrResumeSession({
      projectId: 'bootstrap-order-project',
      requestId: 'bootstrap-order-open',
    });

    await adapter.startTurn({
      projectId: 'bootstrap-order-project',
      sessionId: opened.sessionId,
      arena: 'Brainstorm',
      expectedWorkingRevision: 1,
      message: 'Start the real turn.',
      idempotencyKey: 'bootstrap-order-turn',
      requestId: 'bootstrap-order-request',
      messageId: 'bootstrap-order-message',
    });

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('replaces a stale resumed Eve session before sending the user turn', async () => {
    const bindFailure = new Response(
      JSON.stringify({
        success: false,
        error: {
          code: 'SESSION_BIND_FAILED',
          message: 'EVE_SESSION_PROJECT_CONFLICT: The session is bound to another project.',
        },
      }),
      { status: 409, headers: { 'content-type': 'application/json' } },
    );
    const bindSuccess = new Response('{}', { status: 200 });
    const fetchMock = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(bindFailure)
      .mockResolvedValueOnce(bindSuccess);
    vi.stubGlobal('fetch', fetchMock);
    const staleSend = vi.fn(async () => turnEvents('stale-turn'));
    const freshSend = vi.fn(async () => turnEvents('fresh-turn'));
    const attach = vi.fn((sessionId: string, options?: { readonly streamIndex?: number }) => {
      if (options === undefined)
        return {
          state: { sessionId },
          snapshot: async () => ({ events: [], session: { sessionId, streamIndex: 4 } }),
        };
      return { state: { sessionId, streamIndex: options.streamIndex }, send: staleSend };
    });
    const create = vi.fn(async () => ({
      response: turnEvents('bootstrap'),
      session: { state: { sessionId: 'wrun-fresh' }, send: freshSend },
    }));
    const adapter = new BrowserEveProductPalSessionAdapter({
      health: async () => ({ ok: true }),
      sessions: { create, attach },
    } as never);

    const opened = await adapter.openOrResumeSession({
      projectId: 'stale-session-project',
      sessionId: 'wrun-stale',
      requestId: 'stale-session-request',
    });
    const handle = await adapter.startTurn({
      projectId: 'stale-session-project',
      sessionId: opened.sessionId,
      arena: 'Brainstorm',
      expectedWorkingRevision: 1,
      message: 'Use the fresh session.',
      idempotencyKey: 'stale-session-turn',
      requestId: 'stale-session-turn-request',
      messageId: 'stale-session-turn-message',
    });

    expect(handle.sessionId).toBe('wrun-fresh');
    expect(create).toHaveBeenCalledTimes(1);
    expect(staleSend).not.toHaveBeenCalled();
    expect(freshSend).toHaveBeenCalledTimes(1);
    // Two binds, then one read of what was said in the session this one replaces.
    const urls = (fetchMock.mock.calls as unknown as [unknown][]).map(([url]) => String(url));
    expect(urls.map((url) => url.split('/').at(-1))).toEqual(['bind', 'bind', 'turns']);
  });

  it('does not reuse a fresh Eve session whose initial bind failed', async () => {
    const bindFailure = new Response(
      JSON.stringify({
        success: false,
        error: {
          code: 'SESSION_BIND_FAILED',
          message: 'PRODUCT_PAL_TURN_CONFLICT: Another Product Pal turn is already active.',
        },
      }),
      { status: 409, headers: { 'content-type': 'application/json' } },
    );
    const bindSuccess = new Response('{}', { status: 200 });
    const fetchMock = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(bindFailure)
      .mockResolvedValueOnce(bindSuccess);
    vi.stubGlobal('fetch', fetchMock);
    const failedCancel = vi.fn(async () => undefined);
    const failedSend = vi.fn(async () => turnEvents('failed-session-turn'));
    const freshSend = vi.fn(async () => turnEvents('fresh-session-turn'));
    const create = vi
      .fn()
      .mockResolvedValueOnce({
        response: turnEvents('failed-session-bootstrap'),
        session: {
          state: { sessionId: 'wrun-failed-bind' },
          send: failedSend,
          cancel: failedCancel,
        },
      })
      .mockResolvedValueOnce({
        response: turnEvents('fresh-session-bootstrap'),
        session: {
          state: { sessionId: 'wrun-fresh-bind' },
          send: freshSend,
          cancel: vi.fn(async () => undefined),
        },
      });
    const adapter = new BrowserEveProductPalSessionAdapter({
      health: async () => ({ ok: true }),
      sessions: {
        create,
        attach: vi.fn(),
      },
    } as never);
    const opened = await adapter.openOrResumeSession({
      projectId: 'fresh-bind-project',
      requestId: 'fresh-bind-open-request',
    });
    const events: string[] = [];
    adapter.subscribe({ projectId: 'fresh-bind-project', sessionId: opened.sessionId }, (event) =>
      events.push(event.type),
    );
    const input = {
      projectId: 'fresh-bind-project',
      sessionId: opened.sessionId,
      arena: 'Brainstorm' as const,
      expectedWorkingRevision: 1,
      message: 'Retry after the bind conflict.',
      idempotencyKey: 'fresh-bind-turn-1',
      requestId: 'fresh-bind-turn-request-1',
      messageId: 'fresh-bind-turn-message-1',
    };

    await expect(adapter.startTurn(input)).rejects.toThrow('PRODUCT_PAL_TURN_CONFLICT');
    await expect(
      adapter.startTurn({
        ...input,
        idempotencyKey: 'fresh-bind-turn-2',
        requestId: 'fresh-bind-turn-request-2',
        messageId: 'fresh-bind-turn-message-2',
      }),
    ).resolves.toMatchObject({ sessionId: 'wrun-fresh-bind', turnId: 'fresh-session-turn' });

    await vi.waitFor(() => expect(events).toContain('turn.completed'));
    expect(create).toHaveBeenCalledTimes(2);
    expect(failedCancel).toHaveBeenCalledTimes(1);
    expect(failedSend).not.toHaveBeenCalled();
    expect(freshSend).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('finalizes an active server turn before closing the browser session', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    let firstEvent = true;
    const pending = new Promise<never>(() => undefined);
    const send = vi.fn(async () => ({
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          if (firstEvent) {
            firstEvent = false;
            return {
              done: false as const,
              value: {
                type: 'turn.started',
                data: { turnId: 'turn-close' },
                meta: { id: 'turn-close-started' },
              },
            };
          }
          return pending;
        },
        return: async () => ({ done: true as const, value: undefined }),
      }),
    }));
    const cancel = vi.fn(async () => undefined);
    const adapter = new BrowserEveProductPalSessionAdapter({
      health: async () => ({ ok: true }),
      sessions: {
        create: vi.fn(async () => ({
          response: turnEvents('close-bootstrap'),
          session: { state: { sessionId: 'wrun-close' }, send, cancel },
        })),
        attach: vi.fn(),
      },
    } as never);
    const opened = await adapter.openOrResumeSession({
      projectId: 'close-project',
      requestId: 'close-request',
    });

    await adapter.startTurn({
      projectId: 'close-project',
      sessionId: opened.sessionId,
      arena: 'Brainstorm',
      expectedWorkingRevision: 1,
      message: 'Long response',
      idempotencyKey: 'close-turn-key',
      requestId: 'close-turn-request',
      messageId: 'close-turn-message',
    });
    await adapter.closeProjectSession('close-project');

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit | undefined]>;
    expect(calls[1]?.[0]).toBe('/api/projects/close-project/product-pal/turns');
    expect(JSON.parse(String(calls[1]?.[1]?.body))).toMatchObject({
      turnId: 'pal-close-turn-message',
      projectId: 'close-project',
      arena: 'Brainstorm',
      actor: 'product-pal',
      status: 'interrupted',
      replyToTurnId: 'close-turn-message',
    });
  });

  it('keeps the tool-free bootstrap response out of Product Pal events', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 200 })),
    );
    const bootstrap = {
      [Symbol.asyncIterator]: async function* () {
        yield {
          type: 'turn.started',
          data: { turnId: 'bootstrap' },
          meta: { id: 'bootstrap-started' },
        };
        yield {
          type: 'message.appended',
          data: { turnId: 'bootstrap', messageDelta: 'hidden bootstrap response' },
          meta: { id: 'bootstrap-message' },
        };
        yield {
          type: 'turn.completed',
          data: { turnId: 'bootstrap' },
          meta: { id: 'bootstrap-completed' },
        };
        yield {
          type: 'session.waiting',
          data: { wait: 'next-user-message' },
          meta: { id: 'bootstrap-waiting' },
        };
      },
    };
    const actual = {
      [Symbol.asyncIterator]: async function* () {
        yield {
          type: 'turn.started',
          data: { turnId: 'actual' },
          meta: { id: 'actual-started' },
        };
        yield {
          type: 'message.appended',
          data: { turnId: 'actual', messageDelta: 'actual response' },
          meta: { id: 'actual-message' },
        };
        yield {
          type: 'turn.completed',
          data: { turnId: 'actual' },
          meta: { id: 'actual-completed' },
        };
      },
    };
    const textDeltas: string[] = [];
    const adapter = new BrowserEveProductPalSessionAdapter({
      health: async () => ({ ok: true }),
      sessions: {
        create: async () => ({
          response: bootstrap,
          session: { state: { sessionId: 'wrun-bootstrap-hidden' }, send: async () => actual },
        }),
        attach: vi.fn(),
      },
    } as never);
    const opened = await adapter.openOrResumeSession({
      projectId: 'bootstrap-hidden-project',
      requestId: 'bootstrap-hidden-request',
    });
    adapter.subscribe(
      { projectId: 'bootstrap-hidden-project', sessionId: opened.sessionId },
      (event) => {
        if (event.type === 'text.delta') textDeltas.push(event.delta);
      },
    );

    await adapter.startTurn({
      projectId: 'bootstrap-hidden-project',
      sessionId: opened.sessionId,
      arena: 'Brainstorm',
      expectedWorkingRevision: 1,
      message: 'Actual prompt',
      idempotencyKey: 'bootstrap-hidden-turn',
      requestId: 'bootstrap-hidden-turn-request',
      messageId: 'bootstrap-hidden-turn-message',
    });

    await vi.waitFor(() => expect(textDeltas).toEqual(['actual response']));
  });

  it('closes each Eve response stream before starting the next turn', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    let streamCursor = 0;
    const responseFor = (turnId: string, text: string, nextCursor: number) => ({
      [Symbol.asyncIterator]: () => {
        const events = [
          {
            type: 'turn.started',
            data: { turnId },
            meta: { id: `${turnId}-started` },
          },
          {
            type: 'message.appended',
            data: { turnId, messageDelta: text },
            meta: { id: `${turnId}-message` },
          },
          {
            type: 'turn.completed',
            data: { turnId },
            meta: { id: `${turnId}-completed` },
          },
        ];
        let index = 0;
        return {
          next: async () => {
            const value = events[index];
            if (value === undefined) return { done: true as const, value: undefined };
            index += 1;
            return { done: false as const, value };
          },
          return: async () => {
            streamCursor = nextCursor;
            return { done: true as const, value: undefined };
          },
        };
      },
    });

    let sendCount = 0;
    const send = vi.fn(async () => {
      sendCount += 1;
      return sendCount === 1
        ? responseFor('turn-1', 'first answer', 2)
        : responseFor('turn-2', 'second answer', 3);
    });
    const client = {
      health: async () => ({ ok: true }),
      sessions: {
        create: vi.fn(async () => ({
          response: responseFor('bootstrap', 'bootstrap', 1),
          session: {
            state: { sessionId: 'wrun-stream-cursor' },
            send,
          },
        })),
        attach: vi.fn(() => ({ state: { sessionId: 'wrun-stream-cursor' }, send })),
      },
    };
    const adapter = new BrowserEveProductPalSessionAdapter(client as never);
    const opened = await adapter.openOrResumeSession({
      projectId: 'eve-stream-cursor-project',
      requestId: 'eve-stream-cursor-request',
    });
    const turnIds: string[] = [];
    const textDeltas: string[] = [];
    adapter.subscribe(
      { projectId: 'eve-stream-cursor-project', sessionId: opened.sessionId },
      (event) => {
        if (event.type === 'turn.started' || event.type === 'turn.completed')
          turnIds.push(event.turnId);
        if (event.type === 'text.delta') textDeltas.push(event.delta);
      },
    );

    const firstInput = {
      projectId: 'eve-stream-cursor-project',
      sessionId: opened.sessionId,
      arena: 'Brainstorm' as const,
      expectedWorkingRevision: 1,
      message: 'First turn',
      idempotencyKey: 'stream-cursor-turn-1',
      requestId: 'stream-cursor-request-1',
      messageId: 'stream-cursor-message-1',
    };
    await adapter.startTurn(firstInput);
    await vi.waitFor(() => expect(turnIds).toEqual(['turn-1', 'turn-1']));
    await vi.waitFor(() => expect(streamCursor).toBe(2));

    const second = await adapter.startTurn({
      ...firstInput,
      message: 'Second turn',
      idempotencyKey: 'stream-cursor-turn-2',
      requestId: 'stream-cursor-request-2',
      messageId: 'stream-cursor-message-2',
    });

    await vi.waitFor(() => expect(turnIds).toEqual(['turn-1', 'turn-1', 'turn-2', 'turn-2']));
    expect(second.turnId).toBe('turn-2');
    expect(textDeltas).toEqual(['first answer', 'second answer']);
    expect(streamCursor).toBe(3);
  });

  it('reattaches after a serverless stream disconnects between a tool result and its turn boundary', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 200 })),
    );
    const response = {
      [Symbol.asyncIterator]: async function* () {
        yield {
          type: 'turn.started',
          data: { turnId: 'turn-tool' },
          meta: { id: 'turn-tool-started' },
        };
        yield {
          type: 'actions.requested',
          data: {
            turnId: 'turn-tool',
            actions: [
              {
                kind: 'tool-call',
                callId: 'call-tool',
                toolName: 'brainstorm_update',
                input: {},
              },
            ],
          },
          meta: { id: 'turn-tool-actions' },
        };
        yield {
          type: 'action.result',
          data: {
            turnId: 'turn-tool',
            status: 'completed',
            result: { callId: 'call-tool', output: { success: true } },
          },
          meta: { id: 'turn-tool-result' },
        };
      },
    };
    const stream = vi.fn(() => ({
      [Symbol.asyncIterator]: async function* () {
        yield {
          type: 'message.appended',
          data: { turnId: 'turn-tool', messageDelta: 'The brief is saved.' },
          meta: { id: 'turn-tool-message' },
        };
        yield {
          type: 'turn.completed',
          data: { turnId: 'turn-tool' },
          meta: { id: 'turn-tool-completed' },
        };
      },
    }));
    const session = {
      state: { sessionId: 'wrun-tool-resume' },
      send: vi.fn(async () => response),
      stream,
    };
    const adapter = new BrowserEveProductPalSessionAdapter({
      health: async () => ({ ok: true }),
      sessions: {
        create: vi.fn(async () => ({ response: turnEvents('bootstrap'), session })),
        attach: vi.fn(() => session),
      },
    } as never);
    const opened = await adapter.openOrResumeSession({
      projectId: 'tool-resume-project',
      requestId: 'tool-resume-open',
    });
    const events: string[] = [];
    const text: string[] = [];
    adapter.subscribe(
      { projectId: 'tool-resume-project', sessionId: opened.sessionId },
      (event) => {
        events.push(event.type);
        if (event.type === 'text.delta') text.push(event.delta);
      },
    );

    await adapter.startTurn({
      projectId: 'tool-resume-project',
      sessionId: opened.sessionId,
      arena: 'Brainstorm',
      expectedWorkingRevision: 1,
      message: 'Update the brief.',
      idempotencyKey: 'tool-resume-turn',
      requestId: 'tool-resume-request',
      messageId: 'tool-resume-message',
    });

    await vi.waitFor(() => expect(events).toContain('turn.completed'));
    expect(events).not.toContain('turn.failed');
    expect(text).toEqual(['The brief is saved.']);
    expect(stream).toHaveBeenCalledTimes(1);
  });

  it('completes a turn whose tool result never returns on the event stream', async () => {
    // VPP tool results come back through the trusted callback, so Eve can end a
    // run with an action still outstanding on the stream. The session boundary
    // is authoritative: the turn must finish, or every later turn is rejected
    // by startTurn before it can bind.
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const responseFor = (turnId: string, withOrphanAction: boolean) => ({
      [Symbol.asyncIterator]: () => {
        const events: unknown[] = [
          { type: 'turn.started', data: { turnId }, meta: { id: `${turnId}-started` } },
        ];
        if (withOrphanAction)
          events.push({
            type: 'actions.requested',
            data: {
              turnId,
              actions: [
                {
                  kind: 'tool-call',
                  callId: `${turnId}-call`,
                  toolName: 'brainstorm_update',
                  input: {},
                },
              ],
            },
            meta: { id: `${turnId}-actions` },
          });
        // No action.result: the callback delivered it out of band.
        events.push({
          type: 'session.completed',
          data: { turnId },
          meta: { id: `${turnId}-session-completed` },
        });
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

    let sendCount = 0;
    const send = vi.fn(async () => {
      sendCount += 1;
      return responseFor(`turn-${sendCount}`, sendCount === 1);
    });
    const client = {
      health: async () => ({ ok: true }),
      sessions: {
        create: vi.fn(async () => ({
          response: responseFor('bootstrap', false),
          session: { state: { sessionId: 'wrun-orphan-action' }, send },
        })),
        attach: vi.fn(() => ({ state: { sessionId: 'wrun-orphan-action' }, send })),
      },
    };
    const adapter = new BrowserEveProductPalSessionAdapter(client as never);
    const opened = await adapter.openOrResumeSession({
      projectId: 'eve-orphan-action-project',
      requestId: 'eve-orphan-action-request',
    });
    const completed: string[] = [];
    adapter.subscribe(
      { projectId: 'eve-orphan-action-project', sessionId: opened.sessionId },
      (event) => {
        if (event.type === 'turn.completed') completed.push(event.turnId);
      },
    );

    const base = {
      projectId: 'eve-orphan-action-project',
      sessionId: opened.sessionId,
      arena: 'Brainstorm' as const,
      expectedWorkingRevision: 1,
      message: 'First turn',
      idempotencyKey: 'orphan-turn-1',
      requestId: 'orphan-request-1',
      messageId: 'orphan-message-1',
    };
    await adapter.startTurn(base);
    await vi.waitFor(() => expect(completed).toEqual(['turn-1']));

    // The next turn must be accepted rather than rejected as already active.
    const second = await adapter.startTurn({
      ...base,
      message: 'Second turn',
      idempotencyKey: 'orphan-turn-2',
      requestId: 'orphan-request-2',
      messageId: 'orphan-message-2',
    });
    expect(second.turnId).toBe('turn-2');
    await vi.waitFor(() => expect(completed).toEqual(['turn-1', 'turn-2']));
  });

  it('drains Eve session boundaries after a failed turn before accepting the next prompt', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    let streamCursor = 0;
    const sessionWaiting = (id: string) => ({
      type: 'session.waiting',
      data: { continuationToken: 'wrun-boundary', wait: 'next-user-message' },
      meta: { id },
    });
    const responseFor = (events: readonly Record<string, unknown>[], startCursor: number) => ({
      [Symbol.asyncIterator]: () => {
        let index = 0;
        return {
          next: async () => {
            const value = events[index];
            if (value === undefined) return { done: true as const, value: undefined };
            index += 1;
            return { done: false as const, value };
          },
          return: async () => {
            streamCursor = startCursor + index;
            return { done: true as const, value: undefined };
          },
        };
      },
    });
    const turn = (
      turnId: string,
      text: string,
      terminal: 'completed' | 'failed',
      startCursor: number,
    ) =>
      responseFor(
        [
          {
            type: 'turn.started',
            data: { turnId },
            meta: { id: `${turnId}-started` },
          },
          {
            type: 'message.appended',
            data: { turnId, messageDelta: text },
            meta: { id: `${turnId}-message` },
          },
          {
            type: terminal === 'failed' ? 'turn.failed' : 'turn.completed',
            data:
              terminal === 'failed'
                ? { turnId, code: 'MODEL_ERROR', message: 'fixture failure' }
                : { turnId },
            meta: { id: `${turnId}-${terminal}` },
          },
          sessionWaiting(`${turnId}-waiting`),
        ],
        startCursor,
      );

    let sendCount = 0;
    const send = vi.fn(async () => {
      sendCount += 1;
      if (sendCount === 1) return turn('turn-1', 'first answer', 'completed', streamCursor);
      if (sendCount === 2) return turn('turn-2', 'second answer', 'failed', streamCursor);
      return turn('turn-3', 'third answer', 'completed', streamCursor);
    });
    const client = {
      health: async () => ({ ok: true }),
      sessions: {
        create: vi.fn(async () => ({
          response: turn('bootstrap', 'bootstrap', 'completed', streamCursor),
          session: {
            state: { sessionId: 'wrun-boundary' },
            send,
          },
        })),
        attach: vi.fn(() => ({ state: { sessionId: 'wrun-boundary' }, send })),
      },
    };
    const adapter = new BrowserEveProductPalSessionAdapter(client as never);
    const opened = await adapter.openOrResumeSession({
      projectId: 'eve-boundary-project',
      requestId: 'eve-boundary-request',
    });
    const textDeltas: string[] = [];
    const failures: string[] = [];
    adapter.subscribe(
      { projectId: 'eve-boundary-project', sessionId: opened.sessionId },
      (event) => {
        if (event.type === 'text.delta') textDeltas.push(event.delta);
        if (event.type === 'turn.failed') failures.push(event.turnId);
      },
    );

    const input = {
      projectId: 'eve-boundary-project',
      sessionId: opened.sessionId,
      arena: 'Brainstorm' as const,
      expectedWorkingRevision: 1,
      message: 'First prompt',
      idempotencyKey: 'boundary-turn-1',
      requestId: 'boundary-request-1',
      messageId: 'boundary-message-1',
    };
    await adapter.startTurn(input);
    await vi.waitFor(() => expect(streamCursor).toBe(8));

    await adapter.startTurn({
      ...input,
      message: 'Second prompt',
      idempotencyKey: 'boundary-turn-2',
      requestId: 'boundary-request-2',
      messageId: 'boundary-message-2',
    });
    await vi.waitFor(() => expect(failures).toEqual(['turn-2']));
    await vi.waitFor(() => expect(streamCursor).toBe(12));

    const third = await adapter.startTurn({
      ...input,
      message: 'Third prompt',
      idempotencyKey: 'boundary-turn-3',
      requestId: 'boundary-request-3',
      messageId: 'boundary-message-3',
    });

    await vi.waitFor(() => expect(streamCursor).toBe(16));
    expect(third.turnId).toBe('turn-3');
    expect(textDeltas).toEqual(['first answer', 'second answer', 'third answer']);
  });

  it('does not attach a stale Eve event from another turn to the active response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 200 })),
    );
    const events = [
      {
        type: 'turn.started',
        data: { turnId: 'turn-current' },
        meta: { id: 'turn-current-started' },
      },
      {
        type: 'message.appended',
        data: { turnId: 'turn-stale', messageDelta: 'stale answer' },
        meta: { id: 'turn-stale-message' },
      },
      {
        type: 'message.appended',
        data: { turnId: 'turn-current', messageDelta: 'current answer' },
        meta: { id: 'turn-current-message' },
      },
      {
        type: 'turn.completed',
        data: { turnId: 'turn-current' },
        meta: { id: 'turn-current-completed' },
      },
      {
        type: 'session.waiting',
        data: { continuationToken: 'wrun-stale-event', wait: 'next-user-message' },
        meta: { id: 'turn-current-waiting' },
      },
    ];
    const response = {
      [Symbol.asyncIterator]: async function* () {
        yield* events;
      },
    };
    const client = {
      health: async () => ({ ok: true }),
      sessions: {
        create: vi.fn(async () => ({
          response: turnEvents('bootstrap'),
          session: {
            state: { sessionId: 'wrun-stale-event' },
            send: vi.fn(async () => response),
          },
        })),
        attach: vi.fn(),
      },
    };
    const adapter = new BrowserEveProductPalSessionAdapter(client as never);
    const opened = await adapter.openOrResumeSession({
      projectId: 'eve-stale-event-project',
      requestId: 'eve-stale-event-request',
    });
    const textDeltas: string[] = [];
    adapter.subscribe(
      { projectId: 'eve-stale-event-project', sessionId: opened.sessionId },
      (event) => {
        if (event.type === 'text.delta') textDeltas.push(event.delta);
      },
    );

    await adapter.startTurn({
      projectId: 'eve-stale-event-project',
      sessionId: opened.sessionId,
      arena: 'Brainstorm',
      expectedWorkingRevision: 1,
      message: 'Current prompt',
      idempotencyKey: 'stale-event-turn',
      requestId: 'stale-event-request',
      messageId: 'stale-event-message',
    });

    await vi.waitFor(() => expect(textDeltas).toEqual(['current answer']));
  });

  it('attaches a resumed Eve session at its durable tail cursor', async () => {
    const snapshot = vi.fn(async () => ({
      events: [
        { type: 'turn.started', data: { turnId: 'turn-0' }, meta: { id: 'turn-0-started' } },
        { type: 'turn.completed', data: { turnId: 'turn-0' }, meta: { id: 'turn-0-completed' } },
      ],
      session: { sessionId: 'wrun-resume', streamIndex: 7 },
    }));
    const send = vi.fn(async () => turnEvents('turn-1'));
    const firstCursor = 7;
    let followupCursor = firstCursor;
    send.mockImplementation(async () => {
      followupCursor += 1;
      return turnEvents('turn-1');
    });
    const attach = vi.fn((sessionId: string, options?: { readonly streamIndex?: number }) => ({
      state: { sessionId, streamIndex: options?.streamIndex ?? 0 },
      snapshot,
      send,
    }));
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const adapter = new BrowserEveProductPalSessionAdapter({
      health: async () => ({ ok: true }),
      sessions: {
        create: vi.fn(),
        attach,
      },
    } as never);

    const opened = await adapter.openOrResumeSession({
      projectId: 'eve-resumed-project',
      sessionId: 'wrun-resume',
      requestId: 'eve-resume-request',
    });

    expect(opened.resumed).toBe(true);
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(attach).toHaveBeenNthCalledWith(1, 'wrun-resume');
    expect(attach).toHaveBeenNthCalledWith(2, 'wrun-resume', { streamIndex: 7 });

    const streamedTurnIds: string[] = [];
    adapter.subscribe(
      { projectId: 'eve-resumed-project', sessionId: opened.sessionId },
      (event) => {
        if (event.type === 'turn.started' || event.type === 'turn.completed')
          streamedTurnIds.push(event.turnId);
      },
    );
    const handle = await adapter.startTurn({
      projectId: 'eve-resumed-project',
      sessionId: opened.sessionId,
      arena: 'Brainstorm',
      expectedWorkingRevision: 1,
      message: 'Follow-up turn',
      idempotencyKey: 'turn-1-key',
      requestId: 'turn-1-request',
      messageId: 'turn-1-message',
    });

    await vi.waitFor(() => expect(streamedTurnIds).toEqual(['turn-1', 'turn-1']));
    expect(handle.turnId).toBe('turn-1');
    expect(send).toHaveBeenCalledTimes(1);
    expect(followupCursor).toBeGreaterThan(firstCursor);
    expect(streamedTurnIds).not.toContain('turn-0');
  });
});
