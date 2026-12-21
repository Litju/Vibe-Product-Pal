import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as postBrainstorm } from '../app/api/projects/[projectId]/commands/brainstorm/route';
import { POST as postCheckpoint } from '../app/api/projects/[projectId]/checkpoints/route';
import { POST as postProductPalTurn } from '../app/api/projects/[projectId]/product-pal/turns/route';
import { BrowserEveProductPalSessionAdapter } from '../src/client/eve-product-pal-session';
import { WebArenaSessionFacade, WebWorkspaceController } from '../src/client/web-sessions';
import {
  activeProductPalTurnForProject,
  bindEveSession,
  eveBindingFor,
  finishProductPalTurn,
  openWebProject,
  canonicalProjectService,
  resetEveBindings,
  resetWebDevelopmentState,
} from '../src/server/services';
import { executeBoundTool } from '../src/server/eve-tools';

const projectId = 'live-reliability-web-project';
const headers = { 'x-vpp-dev-identity': 'gate3-local' };
const params = () => ({ params: Promise.resolve({ projectId }) });
const requestFor = (url: string, body: Readonly<Record<string, unknown>>): NextRequest =>
  new NextRequest(`http://localhost${url}`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
/**
 * The bootstrap a real session creation streams before the first user turn.
 *
 * It has to end, because the adapter treats a bootstrap that never completes
 * as a session that failed to initialize.
 */
const bootstrapStream = () => ({
  [Symbol.asyncIterator]: async function* () {
    yield {
      type: 'turn.started',
      data: { turnId: 'bootstrap' },
      meta: { id: 'bootstrap-started' },
    };
    yield {
      type: 'session.completed',
      data: { turnId: 'bootstrap' },
      meta: { id: 'bootstrap-completed' },
    };
  },
});
const completedTurn = (turnId: string) => ({
  [Symbol.asyncIterator]: async function* () {
    yield { type: 'turn.started', data: { turnId }, meta: { id: `${turnId}-started` } };
    yield { type: 'turn.completed', data: { turnId }, meta: { id: `${turnId}-completed` } };
  },
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetWebDevelopmentState();
  resetEveBindings();
});

describe('live web reliability protocol reproducers', () => {
  beforeEach(() => resetWebDevelopmentState());

  it('fails closed when a supplied expected revision is malformed', async () => {
    const bootstrap = await postBrainstorm(
      requestFor(`/api/projects/${projectId}/commands/brainstorm`, {
        field: 'problem',
        value: 'Strict revision parsing',
      }),
      params(),
    );
    expect(bootstrap.status).toBe(200);

    const response = await postCheckpoint(
      requestFor(`/api/projects/${projectId}/checkpoints`, {
        arena: 'Brainstorm',
        expectedWorkingRevision: 'not-a-revision',
      }),
      params(),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: 'INVALID_EXPECTED_WORKING_REVISION' },
    });
  });

  it('invalidates a dead persisted Eve session instead of leaving a resume loop', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
    });
    const attach = vi.fn(() => ({
      state: { sessionId: 'dead-eve-session' },
      snapshot: async () => {
        throw new Error('Eve session no longer exists.');
      },
    }));
    const adapter = new BrowserEveProductPalSessionAdapter({
      health: async () => ({ ok: true }),
      sessions: {
        create: vi.fn(),
        attach,
      },
    } as never);
    storage.set('vpp.web.eve.session.dead-session-project', 'dead-eve-session');

    const handle = await adapter.openOrResumeSession({
      projectId: 'dead-session-project',
      sessionId: 'dead-eve-session',
      requestId: 'dead-session-request',
    });

    expect(handle.resumed).toBe(false);
    expect(handle.sessionId.startsWith('web-pending-')).toBe(true);
    expect(storage.has('vpp.web.eve.session.dead-session-project')).toBe(false);
    expect(attach).toHaveBeenCalledTimes(1);
  });

  it('does not send a stale turn with a silently updated revision', async () => {
    const fetchMock = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: false,
            error: { code: 'STALE_WORKING_REVISION', message: 'reload required' },
          }),
          { status: 409, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ workingRevision: 2 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const send = vi.fn(async () => completedTurn('revision-rebound-turn'));
    const adapter = new BrowserEveProductPalSessionAdapter({
      health: async () => ({ ok: true }),
      sessions: {
        create: vi.fn(async () => ({
          response: bootstrapStream(),
          session: {
            state: { sessionId: 'revision-rebound-eve' },
            send,
            // A real ClientSession can be cancelled, and the adapter cancels
            // one whose bind failed rather than caching it for a retry.
            cancel: vi.fn(async () => ({ cancelled: true })),
          },
        })),
        attach: vi.fn(),
      },
    } as never);

    const opened = await adapter.openOrResumeSession({
      projectId: 'revision-rebound-project',
      requestId: 'revision-rebound-request',
    });
    await expect(
      adapter.startTurn({
        projectId: 'revision-rebound-project',
        sessionId: opened.sessionId,
        arena: 'Brainstorm',
        expectedWorkingRevision: 1,
        message: 'Rebind against the canonical revision.',
        idempotencyKey: 'revision-rebound-key',
        requestId: 'revision-rebound-turn-request',
        messageId: 'revision-rebound-message',
      }),
    ).rejects.toThrow('reload required');

    expect(send).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns the prior durable receipt for a duplicate callback without a second effect', async () => {
    process.env.VPP_TOOL_CALLBACK_TOKEN = 'live-reliability-callback-token';
    const record = await openWebProject(projectId);
    const sessionId = 'live-reliability-eve-session';
    await bindEveSession(sessionId, {
      projectId,
      principalSubject: 'gate3-local',
      arena: 'Brainstorm',
      expectedWorkingRevision: record.project.arenas.Brainstorm.workingRevision,
      messageId: 'live-reliability-turn',
      boundAt: '2026-08-14T00:00:00.000Z',
    });
    await expect(eveBindingFor(sessionId)).resolves.toMatchObject({
      messageId: 'live-reliability-turn',
    });
    const callback = (value = 'Exactly once callback') =>
      executeBoundTool(
        new NextRequest('http://localhost/api/eve/tools', {
          method: 'POST',
          headers: {
            authorization: 'Bearer live-reliability-callback-token',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            eveSessionId: sessionId,
            callId: 'live-reliability-call',
            toolName: 'brainstorm_update',
            principalType: 'user',
            principalId: 'gate3-local',
            input: { changes: { field: 'problem', value } },
          }),
        }),
      );

    const first = await callback();
    const firstBody = await first.json();
    const second = await callback();
    const secondBody = await second.json();
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(secondBody).toEqual(firstBody);
    const conflicting = await callback('Conflicting callback payload');
    expect(conflicting.status).toBe(409);
    await expect(conflicting.json()).resolves.toMatchObject({ code: 'CONFLICT' });
    await expect(openWebProject(projectId)).resolves.toMatchObject({ project: { revision: 1 } });
    await expect(
      finishProductPalTurn(projectId, 'live-reliability-turn', 'completed'),
    ).resolves.toBeDefined();
    await expect(
      finishProductPalTurn(projectId, 'live-reliability-turn', 'completed'),
    ).resolves.toBeDefined();
    await expect(
      finishProductPalTurn(projectId, 'live-reliability-turn', 'failed'),
    ).rejects.toThrow('PRODUCT_PAL_TURN_CONFLICT');
    const late = await callback();
    expect(late.status).toBe(409);
    await expect(late.json()).resolves.toMatchObject({ code: 'SESSION_STALE' });
  });

  it('rejects an empty callback identity before any authority lookup', async () => {
    process.env.VPP_TOOL_CALLBACK_TOKEN = 'live-reliability-callback-token';
    const response = await executeBoundTool(
      new NextRequest('http://localhost/api/eve/tools', {
        method: 'POST',
        headers: {
          authorization: 'Bearer live-reliability-callback-token',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          eveSessionId: 'live-reliability-eve-session',
          callId: ' ',
          toolName: 'inspect_workspace',
          principalType: 'user',
          principalId: 'gate3-local',
          input: {},
        }),
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: 'MALFORMED_CALLBACK' });
  });

  it('records a delayed response without ending a newer turn lease', async () => {
    await openWebProject(projectId);
    const url = `/api/projects/${projectId}/product-pal/turns`;
    await postProductPalTurn(
      requestFor(url, {
        turnId: 'old-turn',
        arena: 'Brainstorm',
        actor: 'user',
        content: 'Earlier request',
        status: 'completed',
      }),
      params(),
    );
    await bindEveSession('newer-session', {
      projectId,
      principalSubject: 'gate3-local',
      arena: 'Brainstorm',
      expectedWorkingRevision: 1,
      messageId: 'newer-turn',
      boundAt: '2026-08-14T00:00:00.000Z',
    });
    const response = await postProductPalTurn(
      requestFor(url, {
        turnId: 'late-reply',
        replyToTurnId: 'old-turn',
        arena: 'Brainstorm',
        actor: 'product-pal',
        content: 'Delayed reply',
        status: 'completed',
      }),
      params(),
    );
    expect(response.status).toBe(200);
    await expect(activeProductPalTurnForProject(projectId)).resolves.toMatchObject({
      turnId: 'newer-turn',
      status: 'active',
    });
  });

  it('allows only one durable Product Pal writer for a project', async () => {
    const record = await openWebProject(projectId);
    const base = {
      projectId,
      principalSubject: 'gate3-local',
      arena: 'Brainstorm' as const,
      expectedWorkingRevision: record.project.arenas.Brainstorm.workingRevision,
      boundAt: '2026-08-14T00:00:00.000Z',
    };
    await bindEveSession('writer-one', { ...base, messageId: 'writer-turn-one' });
    await expect(
      bindEveSession('writer-two', { ...base, messageId: 'writer-turn-two' }),
    ).rejects.toThrow('PRODUCT_PAL_TURN_CONFLICT');
  });

  it('rejects same-turn identity drift instead of overwriting the active lease', async () => {
    const record = await openWebProject(projectId);
    await bindEveSession('identity-drift-session', {
      projectId,
      principalSubject: 'gate3-local',
      arena: 'Brainstorm',
      expectedWorkingRevision: record.project.arenas.Brainstorm.workingRevision,
      messageId: 'identity-drift-turn',
      boundAt: '2026-08-14T00:00:00.000Z',
    });

    await expect(
      bindEveSession('identity-drift-session', {
        projectId,
        principalSubject: 'gate3-local',
        arena: 'System',
        expectedWorkingRevision: record.project.arenas.System.workingRevision,
        messageId: 'identity-drift-turn',
        boundAt: '2026-08-14T00:00:01.000Z',
      }),
    ).rejects.toThrow('PRODUCT_PAL_TURN_CONFLICT');
    await expect(eveBindingFor('identity-drift-session')).resolves.toMatchObject({
      arena: 'Brainstorm',
      messageId: 'identity-drift-turn',
    });
  });

  it('rejects oversized user messages before writing Product Pal memory', async () => {
    const response = await postProductPalTurn(
      requestFor(`/api/projects/${projectId}/product-pal/turns`, {
        turnId: 'oversized-message-turn',
        arena: 'Brainstorm',
        actor: 'user',
        content: 'x'.repeat(32_001),
        status: 'completed',
      }),
      params(),
    );
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: 'MESSAGE_TOO_LARGE' },
    });
  });
  it('maps a canonical storage outage to service-unavailable instead of conflict', async () => {
    const update = vi.spyOn(canonicalProjectService, 'updateProductPal').mockResolvedValue({
      ok: false,
      error: {
        stage: 'persistence',
        code: 'REPOSITORY_FAILURE',
        message: 'database is unavailable',
      },
    } as never);
    try {
      const response = await postProductPalTurn(
        requestFor(`/api/projects/${projectId}/product-pal/turns`, {
          turnId: 'storage-outage-turn',
          arena: 'Brainstorm',
          actor: 'user',
          content: 'This must not become a conflict.',
          status: 'completed',
        }),
        params(),
      );
      expect(response.status).toBe(503);
    } finally {
      update.mockRestore();
    }
  });

  it('shows a pending canonical state while a web mutation is still awaiting its response', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    const controller = new WebWorkspaceController('pending-ui-project');
    const facade = new WebArenaSessionFacade('Brainstorm', controller);
    expect(facade.applyBrainstorm('problem', 'Pending until ACK')).toMatchObject({ ok: true });
    expect(facade.getSnapshot().lastOutcome).toContain('Saving the plan');
  });

  it('keeps the shared System workspace reopen hook web-safe and canonical', () => {
    const controller = new WebWorkspaceController('reopen-ui-project');
    const facade = new WebArenaSessionFacade('System', controller);

    expect(facade.reopenBrainstorm()).toEqual({ ok: true });
    expect(facade.getSnapshot().lastOutcome).toContain('Reopening the plan');
  });
});
