import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  bindEveSession,
  eveBindingFor,
  openWebProject,
  projectAuthorityService,
  prototypeApplicationServiceForRequest,
  resetEveBindings,
  resetWebDevelopmentState,
} from '../src/server/services';
import { executeBoundTool } from '../src/server/eve-tools';

const projectId = 'running-app-tools';
const sessionId = 'eve-running-app';
const originalEnvironment = { ...process.env };

const call = async (toolName: string, input: unknown, callId: string = toolName) => {
  const response = await executeBoundTool(
    new NextRequest('http://localhost/api/eve/tools', {
      method: 'POST',
      headers: {
        authorization: 'Bearer callback-test-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ eveSessionId: sessionId, callId, toolName, input }),
    }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

beforeEach(async () => {
  Reflect.set(process.env, 'NODE_ENV', 'test');
  process.env.VPP_TOOL_CALLBACK_TOKEN = 'callback-test-token';
  resetWebDevelopmentState();
  resetEveBindings();
  await openWebProject(projectId);
  // The person is not on Preview: the turn belongs to another step.
  await bindEveSession(sessionId, {
    projectId,
    principalSubject: 'gate3-local',
    arena: 'Brainstorm',
    expectedWorkingRevision: 1,
    messageId: 'message-1',
    boundAt: '2026-12-23T00:00:00.000Z',
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...originalEnvironment };
});

describe('Product Pal and a running app', () => {
  it('stops it from any step, and stays on that step', async () => {
    const stop = vi
      .spyOn(prototypeApplicationServiceForRequest(), 'stopRunningApps')
      .mockResolvedValue({ success: true, data: { status: 'stopped', stopped: 1 } });
    const { status, body } = await call('prototype_preview', { action: 'stop' });
    expect(status).toBe(200);
    expect(body).toMatchObject({ ok: true, arena: 'Brainstorm', data: { stopped: 1 } });
    expect(stop).toHaveBeenCalledWith(projectId);
    expect((await eveBindingFor(sessionId))?.arena).toBe('Brainstorm');
  });

  it('does not let a viewer stop it', async () => {
    vi.spyOn(projectAuthorityService, 'roleFor').mockResolvedValue('viewer');
    const { status } = await call('prototype_preview', { action: 'stop' });
    expect(status).toBe(403);
  });
});
