import { afterEach, describe, expect, it, vi } from 'vitest';

const getAuthenticatedPrincipal = vi.hoisted(() => vi.fn());
const poolQuery = vi.hoisted(() => vi.fn());

vi.mock('@vibeproductpal/auth', () => ({ getAuthenticatedPrincipal }));
vi.mock('@neondatabase/serverless', () => ({
  neonConfig: {},
  Pool: vi.fn(() => ({ query: poolQuery })),
}));

import { betterAuthSession, desktopHostToken } from '../../product-pal-agent/agent/channels/eve';

const originalEnvironment = { ...process.env };

afterEach(() => {
  process.env = { ...originalEnvironment };
  poolQuery.mockReset();
});

describe('Product Pal Eve channel auth', () => {
  it('projects the Better Auth user into the Eve session principal', async () => {
    getAuthenticatedPrincipal.mockResolvedValue({
      subject: 'user-demo',
      email: 'demo@vibeproductpal.test',
      name: 'Demo User',
    });

    await expect(
      betterAuthSession(
        new Request('https://vibe-product-pal.example/eve/v1/session', {
          headers: { cookie: 'better-auth.session_token=redacted' },
        }),
      ),
    ).resolves.toEqual({
      authenticator: 'better-auth',
      principalId: 'user-demo',
      principalType: 'user',
      attributes: {},
      subject: 'user-demo',
    });
  });

  it('does not authenticate a request without a Better Auth session', async () => {
    getAuthenticatedPrincipal.mockResolvedValue(null);

    await expect(
      betterAuthSession(new Request('https://vibe-product-pal.example/eve/v1/session')),
    ).resolves.toBeNull();
  });

  it('fails closed for an existing Eve session without durable ownership authority', async () => {
    delete process.env.DATABASE_URL;
    getAuthenticatedPrincipal.mockResolvedValue({ subject: 'user-demo' });

    await expect(
      betterAuthSession(
        new Request('https://vibe-product-pal.example/eve/v1/session/wrun-existing'),
      ),
    ).resolves.toBeNull();
  });

  it('accepts an existing Eve session only when the durable binding matches the user', async () => {
    process.env.DATABASE_URL = 'neon-test-database-url';
    poolQuery.mockResolvedValue({ rows: [{ principal_subject: 'user-demo' }] });
    getAuthenticatedPrincipal.mockResolvedValue({ subject: 'user-demo' });

    await expect(
      betterAuthSession(
        new Request('https://vibe-product-pal.example/eve/v1/session/wrun-existing'),
      ),
    ).resolves.toMatchObject({ principalId: 'user-demo', principalType: 'user' });
    expect(poolQuery).toHaveBeenCalledTimes(1);
    expect(String(poolQuery.mock.calls[0]?.[0])).toContain('vpp_project_members');
  });

  it('lets the packaged desktop owner reach an existing session with no binding table', async () => {
    // The packaged host has one owner and no account database. Requiring a
    // durable binding there refuses every session-scoped request, which is
    // what made the desktop session stream answer 401 after the session was
    // created and bound successfully.
    delete process.env.DATABASE_URL;
    process.env.VPP_DESKTOP_HOST_TOKEN = 'launch-token-for-this-run';

    await expect(
      desktopHostToken(
        new Request('http://127.0.0.1:4274/eve/v1/session/wrun-existing/stream', {
          headers: { 'x-vpp-desktop-host-token': 'launch-token-for-this-run' },
        }),
      ),
    ).resolves.toMatchObject({
      principalId: 'vpp-desktop-local-owner',
      authenticator: 'vpp-desktop-host-token',
    });
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it('refuses a desktop request that presents the wrong launch token', async () => {
    delete process.env.DATABASE_URL;
    process.env.VPP_DESKTOP_HOST_TOKEN = 'launch-token-for-this-run';

    await expect(
      desktopHostToken(
        new Request('http://127.0.0.1:4274/eve/v1/session/wrun-existing/stream', {
          headers: { 'x-vpp-desktop-host-token': 'some-other-token-value1' },
        }),
      ),
    ).resolves.toBeNull();
  });

  it('still enforces the binding table for a desktop principal where one exists', async () => {
    process.env.DATABASE_URL = 'neon-test-database-url';
    process.env.VPP_DESKTOP_HOST_TOKEN = 'launch-token-for-this-run';
    poolQuery.mockResolvedValue({ rows: [] });

    await expect(
      desktopHostToken(
        new Request('http://127.0.0.1:4274/eve/v1/session/wrun-existing/stream', {
          headers: { 'x-vpp-desktop-host-token': 'launch-token-for-this-run' },
        }),
      ),
    ).resolves.toBeNull();
  });

  it('rejects a bound Eve session after the user loses project membership', async () => {
    process.env.DATABASE_URL = 'neon-test-database-url';
    poolQuery.mockResolvedValue({ rows: [] });
    getAuthenticatedPrincipal.mockResolvedValue({ subject: 'user-demo' });

    await expect(
      betterAuthSession(
        new Request('https://vibe-product-pal.example/eve/v1/session/wrun-existing'),
      ),
    ).resolves.toBeNull();
  });
});
