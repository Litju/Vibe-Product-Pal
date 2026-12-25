import { createServer, get } from 'node:http';
import { connect } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openOriginGate } from '../src/app-browser/origin-gate';

/** The gate runs in the server of this product, so no app and no browser may end it. */
const lost: string[] = [];
const note = (error: NodeJS.ErrnoException) => void lost.push(error.code ?? error.message);
beforeAll(() => void process.on('uncaughtException', note));
afterAll(() => void process.off('uncaughtException', note));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it('outlives an app that breaks off its answer and a browser that is gone', async () => {
  const app = createServer((_request, response) => {
    response.writeHead(200, { 'content-length': '1000' });
    response.write('half', () => response.destroy());
  });
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  const { port } = app.address() as { port: number };
  const origin = `http://127.0.0.1:${port}`;
  const gate = await openOriginGate(origin);
  try {
    for (let turn = 0; turn < 10; turn += 1) {
      await new Promise<void>((resolve) => {
        const request = get(
          { host: '127.0.0.1', port: gate.port, path: `${origin}/` },
          (answer) =>
            void answer
              .on('error', () => resolve())
              .on('close', resolve)
              .resume(),
        );
        request.on('error', () => resolve());
      });
      for (const line of [`GET ${origin}/ HTTP/1.1`, 'CONNECT update.example:443 HTTP/1.1'])
        await new Promise<void>((resolve) => {
          const socket = connect(gate.port, '127.0.0.1', () => {
            socket.write(`${line}\r\nHost: x\r\n\r\n`, () => {
              socket.resetAndDestroy();
              setTimeout(resolve, 5);
            });
          });
        });
    }
    await pause(100);
  } finally {
    gate.close();
    app.closeAllConnections();
    app.close();
  }
  expect(lost).toEqual([]);
});
