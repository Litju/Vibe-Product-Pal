import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import type { ExecutionSandboxPort } from '@vibeproductpal/application';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST as closeHost } from '../app/api/host/close/route';
import { register } from '../instrumentation';
import { resetServerPlatform, serverPlatform } from '../src/server/platform';

const directory = mkdtempSync(join(tmpdir(), 'vpp-host-'));
const asDesktop = () => {
  vi.stubEnv('VPP_SERVER_PLATFORM', 'desktop');
  vi.stubEnv('VPP_DESKTOP_DATA_DIR', directory);
  vi.stubEnv('VPP_DESKTOP_HOST_TOKEN', 'launch-token');
  resetServerPlatform();
  return serverPlatform().executionSandbox!() as Required<ExecutionSandboxPort>;
};
const close = (headers: Record<string, string> = {}) =>
  closeHost(new NextRequest('http://127.0.0.1/api/host/close', { method: 'POST', headers }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetServerPlatform();
  rmSync(directory, { recursive: true, force: true });
});

describe('the server of the desktop program', () => {
  it('stops what it started when its own program asks, and only then', async () => {
    const sandbox = asDesktop();
    const closed = vi.spyOn(sandbox, 'close').mockResolvedValue();
    expect((await close()).status).toBe(401);
    expect((await close({ 'x-vpp-desktop-host-token': 'guess' })).status).toBe(401);
    expect(closed).not.toHaveBeenCalled();
    expect((await close({ 'x-vpp-desktop-host-token': 'launch-token' })).status).toBe(200);
    expect(closed).toHaveBeenCalledOnce();
    closed.mockRejectedValue(new Error('An app did not stop.'));
    expect((await close({ 'x-vpp-desktop-host-token': 'launch-token' })).status).toBe(503);
  });

  it('does not exist on the web', async () => {
    resetServerPlatform();
    expect((await close({ 'x-vpp-dev-identity': 'gate3-local' })).status).toBe(404);
  });

  it('looks for abandoned containers when it starts, and starts without Docker', async () => {
    const reap = vi.spyOn(asDesktop(), 'reapAbandoned').mockRejectedValue(new Error('no Docker'));
    await register();
    expect(reap).not.toHaveBeenCalled();
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    await expect(register()).resolves.toBeUndefined();
    expect(reap).toHaveBeenCalledOnce();
  });
});
