// @vitest-environment node

import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from 'eve/client';

const port = 18_988;
const host = `http://127.0.0.1:${port}`;
const contractToken = 'eve-multimodal-contract-token';
const runtimeRoot = resolve(process.cwd(), 'product-pal-agent-runtime');
const runtimeHost = resolve(runtimeRoot, 'runtime-host.mjs');
const onePixelPng =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

let child: ChildProcess | undefined;

const waitForHealth = async (client: Client): Promise<void> => {
  let lastError: unknown;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child?.exitCode !== null && child?.exitCode !== undefined)
      throw new Error(`Eve runtime exited before health: ${child.exitCode}`);
    try {
      await client.health();
      return;
    } catch (caught) {
      lastError = caught;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Eve runtime health timeout.');
};

describe('Eve multimodal runtime contract', () => {
  afterEach(() => {
    child?.kill();
    child = undefined;
  });

  it('accepts a file attachment through the packaged runtime', async () => {
    child = spawn(process.execPath, [runtimeHost], {
      cwd: runtimeRoot,
      env: {
        ...process.env,
        EVE_LOG_LEVEL: 'error',
        NITRO_HOST: '127.0.0.1',
        NITRO_PORT: String(port),
        VPP_DESKTOP_RUNTIME: '1',
        VPP_EVE_API_KEY: contractToken,
        VPP_EVE_MOCK_MODEL: '1',
        VPP_EVE_MODEL: 'gpt-5.6-luna',
        VPP_EVE_PROVIDER: 'opencode-go',
      },
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    const client = new Client({ auth: { bearer: contractToken }, host, redirect: 'error' });
    await waitForHealth(client);

    const bootstrap = await client.sessions.create({ message: 'bootstrap' });
    for await (const _event of bootstrap.response) undefined;

    const response = await bootstrap.session.send([
      { type: 'text', text: 'Inspect this screen.' },
      { type: 'file', data: onePixelPng, mediaType: 'image/png' },
    ]);
    const events = [];
    for await (const event of response) events.push(event);

    const received = events.find((event) => event.type === 'message.received');
    expect(received?.data.parts).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'file', mediaType: 'image/png' })]),
    );
    expect(events.map((event) => event.type)).not.toContain('session.failed');
    expect(events.map((event) => event.type)).toContain('turn.completed');
  }, 60_000);
});
