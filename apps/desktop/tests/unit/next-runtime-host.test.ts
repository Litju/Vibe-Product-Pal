import { describe, expect, it } from 'vitest';
import { createServer } from 'node:net';
import { sep } from 'node:path';
import {
  DEVELOPMENT_ORIGIN,
  reserveLoopbackPort,
  standaloneServerEntry,
  waitUntilHealthy,
} from '../../src/main/next-runtime-host';

describe('canonical Next runtime host', () => {
  it('points development at the shared Next dev server', () =>
    expect(DEVELOPMENT_ORIGIN).toBe('http://localhost:3000'));

  it('resolves the packaged standalone server inside the desktop resources', () =>
    expect(standaloneServerEntry('C:/app/resources').split(sep).join('/')).toBe(
      'C:/app/resources/next-runtime/apps/web/server.js',
    ));

  it('reserves a bindable loopback port', async () => {
    const port = await reserveLoopbackPort();
    expect(port).toBeGreaterThan(0);
    // The reservation must be released, so the same port binds again.
    await new Promise<void>((resolve, reject) => {
      const server = createServer();
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => server.close(() => resolve()));
    });
  });

  it('waits until the server answers before the window loads it', async () => {
    let attempts = 0;
    const healthy = await waitUntilHealthy('http://127.0.0.1:1', {
      timeoutMs: 1_000,
      intervalMs: 0,
      probe: async () => {
        attempts += 1;
        if (attempts < 3) throw new Error('ECONNREFUSED');
        return true;
      },
      sleep: async () => undefined,
    });
    expect(healthy).toBe(true);
    expect(attempts).toBe(3);
  });

  it('gives up rather than loading a dead origin', async () => {
    let now = 0;
    const healthy = await waitUntilHealthy('http://127.0.0.1:1', {
      timeoutMs: 10,
      intervalMs: 0,
      now: () => {
        now += 20;
        return now;
      },
      probe: async () => {
        throw new Error('ECONNREFUSED');
      },
      sleep: async () => undefined,
    });
    expect(healthy).toBe(false);
  });
});
