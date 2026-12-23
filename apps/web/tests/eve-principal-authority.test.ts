import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { PRODUCT_PAL_TURN_LEASE_MS } from '@vibeproductpal/application';
import {
  activeProductPalTurnForProject,
  bindEveSession,
  finishProductPalTurn,
  openWebProject,
  resetEveBindings,
  resetWebDevelopmentState,
} from '../src/server/services';
import { executeBoundTool } from '../src/server/eve-tools';

const originalEnvironment = { ...process.env };

beforeEach(() => {
  Reflect.set(process.env, 'NODE_ENV', 'test');
  process.env.VPP_TOOL_CALLBACK_TOKEN = 'callback-test-token';
  resetWebDevelopmentState();
  resetEveBindings();
});

afterEach(() => {
  process.env = { ...originalEnvironment };
  resetEveBindings();
});

const bindingFor = (
  projectId: string,
  principalSubject: string,
  messageId: string,
  expectedWorkingRevision: number,
) => ({
  projectId,
  principalSubject,
  arena: 'Brainstorm' as const,
  expectedWorkingRevision,
  messageId,
  boundAt: '2026-08-17T00:00:00.000Z',
});

const callback = (body: Readonly<Record<string, unknown>>, token = 'callback-test-token') =>
  executeBoundTool(
    new NextRequest('http://localhost/api/eve/tools', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

const brainstormRevision = async (projectId: string): Promise<number> =>
  (await openWebProject(projectId)).project.arenas.Brainstorm.workingRevision;

describe('Eve callback principal authority', () => {
  it('resolves the principal from the binding when the runtime asserts none', async () => {
    const projectId = 'project-principal-a';
    const revision = await brainstormRevision(projectId);
    await bindEveSession('session-a', bindingFor(projectId, 'gate3-local', 'message-a', revision));

    const response = await callback({
      eveSessionId: 'session-a',
      callId: 'call-a',
      toolName: 'brainstorm_update',
      input: { changes: { productDirection: 'A route tracker for climbing gyms.' } },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ ok: true, arena: 'Brainstorm' });
  });

  it('lets the bound user mutate their own project', async () => {
    const projectId = 'project-principal-owner';
    const revision = await brainstormRevision(projectId);
    await bindEveSession(
      'session-owner',
      bindingFor(projectId, 'gate3-local', 'message-owner', revision),
    );

    const response = await callback({
      eveSessionId: 'session-owner',
      callId: 'call-owner',
      toolName: 'brainstorm_update',
      principalType: 'user',
      principalId: 'gate3-local',
      input: { changes: { problem: 'Nobody knows which routes are stale.' } },
    });

    expect(response.status).toBe(200);
  });

  it('refuses a principal the binding does not name', async () => {
    const projectId = 'project-principal-b';
    const revision = await brainstormRevision(projectId);
    await bindEveSession('session-b', bindingFor(projectId, 'gate3-local', 'message-b', revision));

    const response = await callback({
      eveSessionId: 'session-b',
      callId: 'call-b',
      toolName: 'brainstorm_update',
      principalType: 'user',
      principalId: 'attacker',
      input: { changes: { problem: 'Injected.' } },
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ code: 'CALLBACK_PRINCIPAL_MISMATCH' });
  });

  it('cannot reach a project through an unbound session', async () => {
    const response = await callback({
      eveSessionId: 'session-never-bound',
      callId: 'call-unbound',
      toolName: 'brainstorm_update',
      input: { changes: { problem: 'Injected.' } },
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: 'SESSION_STALE' });
  });

  it('keeps one Eve session pinned to one project', async () => {
    const revision = await brainstormRevision('project-pin-a');
    await bindEveSession(
      'session-pinned',
      bindingFor('project-pin-a', 'gate3-local', 'message-pin', revision),
    );

    await expect(
      bindEveSession(
        'session-pinned',
        bindingFor('project-pin-b', 'gate3-local', 'message-pin', revision),
      ),
    ).rejects.toThrow('EVE_SESSION_PROJECT_CONFLICT');
  });

  it('keeps one Eve session pinned to one user', async () => {
    const projectId = 'project-pin-user';
    const revision = await brainstormRevision(projectId);
    await bindEveSession('session-user', bindingFor(projectId, 'user-a', 'message-user', revision));

    await expect(
      bindEveSession('session-user', bindingFor(projectId, 'user-b', 'message-user', revision)),
    ).rejects.toThrow('EVE_SESSION_PRINCIPAL_CONFLICT');
  });

  it('ignores a project id the caller tries to supply in the tool input', async () => {
    const projectId = 'project-input-scope';
    const revision = await brainstormRevision(projectId);
    await bindEveSession(
      'session-scope',
      bindingFor(projectId, 'gate3-local', 'message-scope', revision),
    );

    const response = await callback({
      eveSessionId: 'session-scope',
      callId: 'call-scope',
      toolName: 'brainstorm_update',
      input: {
        projectId: 'project-somebody-else',
        changes: { problem: 'Scoped to the binding, not the input.' },
      },
    });

    expect(response.status).toBe(200);
    const victim = await openWebProject('project-somebody-else');
    expect(victim.project.arenas.Brainstorm.workingRevision).toBe(1);
  });

  it('still requires the callback bearer token', async () => {
    const projectId = 'project-token';
    const revision = await brainstormRevision(projectId);
    await bindEveSession(
      'session-token',
      bindingFor(projectId, 'gate3-local', 'message-token', revision),
    );

    const response = await callback(
      {
        eveSessionId: 'session-token',
        callId: 'call-token',
        toolName: 'brainstorm_update',
        input: { changes: { problem: 'Injected.' } },
      },
      'wrong-token',
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ code: 'CALLBACK_UNAUTHORIZED' });
  });

  it('applies a replayed callback exactly once', async () => {
    const projectId = 'project-replay';
    const revision = await brainstormRevision(projectId);
    await bindEveSession(
      'session-replay',
      bindingFor(projectId, 'gate3-local', 'message-replay', revision),
    );
    const body = {
      eveSessionId: 'session-replay',
      callId: 'call-replay',
      toolName: 'brainstorm_update',
      input: { changes: { problem: 'Resets are invisible.' } },
    };

    const first = await callback(body);
    const after = await brainstormRevision(projectId);
    const replay = await callback(body);

    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(await brainstormRevision(projectId)).toBe(after);
  });
});

describe('Product Pal turn lease invariants', () => {
  it('supports an ordinary multi-turn conversation', async () => {
    const projectId = 'project-multiturn';
    for (const turn of ['t1', 't2', 't3', 't4']) {
      const revision = await brainstormRevision(projectId);
      await bindEveSession('session-multiturn', bindingFor(projectId, 'u1', turn, revision));
      await finishProductPalTurn(projectId, turn, 'completed');
    }

    await expect(activeProductPalTurnForProject(projectId)).resolves.toBeUndefined();
  });

  it('recovers an expired lease without reclaiming an active same-session turn', async () => {
    const projectId = 'project-stranded';
    const revision = await brainstormRevision(projectId);
    await bindEveSession('session-stranded', bindingFor(projectId, 'u1', 'turn-1', revision));
    await finishProductPalTurn(projectId, 'turn-mismatched', 'completed', 'u1');
    await finishProductPalTurn(projectId, 'turn-1', 'completed', 'another-user');
    expect((await activeProductPalTurnForProject(projectId))?.turnId).toBe('turn-1');
    await expect(
      bindEveSession('session-stranded', bindingFor(projectId, 'u1', 'turn-2', revision)),
    ).rejects.toThrow('PRODUCT_PAL_TURN_CONFLICT');

    const replacement = bindingFor(projectId, 'u1', 'turn-2', revision);
    await bindEveSession('session-fresh', {
      ...replacement,
      boundAt: new Date(
        Date.parse(replacement.boundAt) + PRODUCT_PAL_TURN_LEASE_MS + 1_000,
      ).toISOString(),
    });

    expect((await activeProductPalTurnForProject(projectId))?.turnId).toBe('turn-2');
  });

  it('never reclaims a lease held by a different Eve session', async () => {
    const projectId = 'project-two-writers';
    const revision = await brainstormRevision(projectId);
    await bindEveSession('session-first', bindingFor(projectId, 'u1', 'turn-first', revision));

    await expect(
      bindEveSession('session-second', bindingFor(projectId, 'u1', 'turn-second', revision)),
    ).rejects.toThrow('PRODUCT_PAL_TURN_CONFLICT');
    expect((await activeProductPalTurnForProject(projectId))?.turnId).toBe('turn-first');
  });

  it('never reclaims a lease held by a different principal on the same session', async () => {
    const projectId = 'project-cross-principal';
    const revision = await brainstormRevision(projectId);
    await bindEveSession('session-cross', bindingFor(projectId, 'user-a', 'turn-a', revision));

    await expect(
      bindEveSession('session-cross', bindingFor(projectId, 'user-b', 'turn-b', revision)),
    ).rejects.toThrow(/EVE_SESSION_PRINCIPAL_CONFLICT|PRODUCT_PAL_TURN_CONFLICT/u);
    expect((await activeProductPalTurnForProject(projectId))?.turnId).toBe('turn-a');
  });

  it('keeps one writer when the same turn is sent twice', async () => {
    const projectId = 'project-double-send';
    const revision = await brainstormRevision(projectId);
    const binding = bindingFor(projectId, 'u1', 'turn-double', revision);

    await bindEveSession('session-double', binding);
    await bindEveSession('session-double', binding);

    const active = await activeProductPalTurnForProject(projectId);
    expect(active?.turnId).toBe('turn-double');
    expect(active?.status).toBe('active');
  });
});
