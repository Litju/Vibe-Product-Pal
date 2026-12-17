import { afterEach, describe, expect, it, vi } from 'vitest';
import { executeSemanticTool } from './vpp-tool-client.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const context = {
  session: { id: 'eve-session-1', auth: { current: null } },
  callId: 'call-1',
  abortSignal: new AbortController().signal,
};

const userContext = {
  session: {
    id: 'eve-session-1',
    auth: { current: { principalType: 'user' as const, principalId: 'user-1' } },
  },
  callId: 'call-1',
  abortSignal: new AbortController().signal,
};

describe('VPP semantic tool gateway', () => {
  it('does not report a successful mock mutation in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VPP_EVE_MOCK_TOOLS', '1');
    vi.stubEnv('VPP_TOOL_CALLBACK_URL', '');
    vi.stubEnv('VPP_TOOL_CALLBACK_TOKEN', '');

    await expect(
      executeSemanticTool('brainstorm_update', {}, context as never),
    ).resolves.toMatchObject({
      ok: false,
      code: 'RUNTIME_UNAVAILABLE',
    });
  });

  it('allows the authenticated desktop runtime to use the local callback', async () => {
    vi.stubEnv('VPP_DESKTOP_RUNTIME', '1');
    vi.stubEnv('VPP_TOOL_CALLBACK_URL', 'http://127.0.0.1:43123/v1/semantic-tool');
    vi.stubEnv('VPP_TOOL_CALLBACK_TOKEN', 'callback-token');
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, arena: 'Brainstorm', revision: 2, changed: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      executeSemanticTool('brainstorm_update', {}, {
        ...context,
        session: {
          id: 'eve-session-1',
          auth: {
            current: {
              principalType: 'runtime' as const,
              principalId: 'vibeproductpal-desktop',
            },
          },
        },
      } as never),
    ).resolves.toMatchObject({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:43123/v1/semantic-tool',
      expect.objectContaining({
        headers: expect.objectContaining({
          authorization: 'Bearer callback-token',
        }),
      }),
    );
  });

  it('attaches the Vercel automation bypass to protected callback requests', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VPP_TOOL_CALLBACK_URL', 'https://vibe-product-pal.example/api/eve/tools');
    vi.stubEnv('VPP_TOOL_CALLBACK_TOKEN', 'callback-token');
    vi.stubEnv('VERCEL_AUTOMATION_BYPASS_SECRET', 'automation-bypass-secret');
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, arena: 'Brainstorm', revision: 2, changed: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      executeSemanticTool('brainstorm_update', {}, userContext as never),
    ).resolves.toMatchObject({ ok: true });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://vibe-product-pal.example/api/eve/tools',
      expect.objectContaining({
        headers: expect.objectContaining({
          authorization: 'Bearer callback-token',
          'x-vercel-protection-bypass': 'automation-bypass-secret',
        }),
      }),
    );
  });

  it('routes configured Vercel deployments to their own tool gateway before promotion', async () => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('VERCEL_URL', 'atelier-candidate.vercel.app');
    vi.stubEnv('VPP_TOOL_CALLBACK_USE_DEPLOYMENT_URL', '1');
    vi.stubEnv('VPP_TOOL_CALLBACK_URL', 'https://vibe-product-pal.example/api/eve/tools');
    vi.stubEnv('VPP_TOOL_CALLBACK_TOKEN', 'callback-token');
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);

    await executeSemanticTool('brainstorm_update', {}, userContext as never);

    expect(fetchMock).toHaveBeenCalledWith(
      'https://atelier-candidate.vercel.app/api/eve/tools',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('preserves nested deployment-protection errors instead of hiding them as generic gateway failures', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VPP_TOOL_CALLBACK_URL', 'https://vibe-product-pal.example/api/eve/tools');
    vi.stubEnv('VPP_TOOL_CALLBACK_TOKEN', 'callback-token');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { code: 'deployment_protection', message: 'Automation bypass required.' },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );

    await expect(
      executeSemanticTool('brainstorm_update', {}, userContext as never),
    ).resolves.toMatchObject({
      ok: false,
      code: 'deployment_protection',
      message: 'Automation bypass required.',
      recoverable: false,
    });
  });
});
