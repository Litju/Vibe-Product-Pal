import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildLifecycleApp, lifecycleApp } from './support/lifecycle-app';

/**
 * The generated server/dev.ts with the Vite of this repository. Its API and database are stand-ins,
 * because their packages are not installed here. Vite reads the files, and that is what counts.
 */
const packages = resolve(dirname(fileURLToPath(import.meta.url)), '../../../node_modules');
const { source } = buildLifecycleApp(lifecycleApp('claimwell'));
const SECRET = 'a-stored-password-hash';
let folder = '';
let port = 0;
let server: ChildProcess;

const freePort = (): Promise<number> =>
  new Promise((done) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => done(typeof address === 'object' && address !== null ? address.port : 0));
    });
  });

/** One request as it is written, because fetch would tidy up the address first. */
const get = (path: string): Promise<{ readonly status: number; readonly text: string }> =>
  new Promise((done, fail) => {
    const socket = connect(port, '127.0.0.1');
    let text = '';
    socket.on('data', (part) => (text += part.toString('latin1')));
    socket.on('error', fail);
    socket.on('close', () => done({ status: Number(text.split(' ')[1]), text }));
    socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
  });

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'vpp-dev-'));
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  };
  for (const { path, content } of source.files) if (path !== 'vite.config.ts') write(path, content);
  write('server/app.ts', "export const createApp = (_db: unknown) => ({ fetch: 'api' });");
  write(
    'server/db.ts',
    'export const openDatabase = async () => ({ db: 0, close: async () => {} });',
  );
  write('server/migrate.ts', 'export const runMigrations = async (_opened: unknown) => {};');
  write('node_modules/@hono/node-server/package.json', '{"type":"module","main":"index.js"}');
  write(
    'node_modules/@hono/node-server/index.js',
    "export const getRequestListener = () => (_, response) => response.end('api');",
  );
  symlinkSync(join(packages, 'vite'), join(folder, 'node_modules/vite'), 'dir');
  for (const place of ['data', 'src/data']) write(`${place}/PG_VERSION`, SECRET);
  write('.env', SECRET);
  write('public/logo.svg', '<svg/>');
  port = await freePort();
  server = spawn(process.execPath, ['server/dev.ts'], {
    cwd: folder,
    env: { ...process.env, PORT: String(port), DATA_DIR: './src/data' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise<void>((done, fail) => {
    let output = '';
    const more = (part: Buffer) => {
      output += part.toString();
      if (output.includes('Development server on')) done();
    };
    server.stdout!.on('data', more);
    server.stderr!.on('data', more);
    server.once('exit', () => fail(new Error(output)));
  });
}, 60_000);

afterAll(async () => {
  const ended = new Promise((done) => server.once('exit', done));
  server.kill('SIGKILL');
  await ended;
  rmSync(folder, { recursive: true, force: true });
});

describe('pnpm dev of a generated app', () => {
  it('serves the page, its modules, its screens and the API', async () => {
    for (const path of ['/', '/index.html', '/claims', '/claims?status=sent', '/auth/sign-in'])
      expect((await get(path)).text, path).toContain('<div id="root">');
    expect((await get('/src/styles.css?direct')).status).toBe(200);
    expect((await get('/src/api.ts')).text).toContain('sourceMappingURL');
    expect((await get('/@vite/client')).status).toBe(200);
    expect((await get('/logo.svg')).text).toContain('<svg/>');
    expect((await get('/api/health')).text).toContain('api');
  });

  it('refuses the database, the server and every other file, however they are asked for', async () => {
    const files = [
      '/data/PG_VERSION',
      '/src/data/PG_VERSION',
      '/server/index.ts',
      '/drizzle/0000_init.sql',
      '/package.json',
      '/.env',
      '/tests/api.test.ts',
    ];
    const spellings = files.flatMap((path) => [
      path,
      `${path}?raw`,
      `${path}?import&raw`,
      `${path}?url&inline`,
      `${path}?.svg?.wasm?init`,
      `${path}#x`,
      `/${path}`,
      `/src/..${path}`,
      `/src/%2e%2e${path}?raw`,
      `/@vite/..${path}`,
      path.replace(/[a-z]/u, (letter) => `%${letter.charCodeAt(0).toString(16)}`),
      path.replace(/[a-z]/u, (letter) => `%25${letter.charCodeAt(0).toString(16)}`),
      `/@fs${folder}${path}`,
      `/@fs${folder}${path}?raw??`,
      `/@id/${folder}${path}?raw`,
      `/@id${path}?raw`,
      `http://x${path}`,
    ]);
    const open: string[] = [];
    for (const path of [...spellings, '/@fs/etc/hosts', '/@fs/etc/hosts?raw']) {
      const { status } = await get(path);
      if (status !== 404 && status !== 400) open.push(`${status} ${path}`);
    }
    expect(open).toEqual([]);
  });

  it('does not read files for whoever opens the reload socket', async () => {
    const client = (await get('/@vite/client')).text;
    const token = /wsToken = "([^"]+)"/u.exec(client)?.[1] ?? '';
    const socket = connect(port, '127.0.0.1');
    let answer = '';
    socket.on('data', (part) => (answer += part.toString('latin1')));
    const until = async (text: string) => {
      for (let wait = 0; wait < 100 && !answer.includes(text); wait += 1)
        await new Promise((done) => setTimeout(done, 50));
      expect(answer).toContain(text);
    };
    socket.write(
      [
        `GET /?token=${token} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}`,
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Protocol: vite-hmr',
        '\r\n',
      ].join('\r\n'),
    );
    await until('connected');
    const args = [`file://${folder}/.env?raw`, null, {}];
    const data = { name: 'fetchModule', id: 'send:1', data: args };
    const payload = Buffer.from(JSON.stringify({ type: 'custom', event: 'vite:invoke', data }));
    // A zero mask leaves the text as it is.
    const head = Buffer.from([0x81, 0xfe, payload.length >> 8, payload.length & 255, 0, 0, 0, 0]);
    socket.write(Buffer.concat([head, payload]));
    await until('response:1');
    socket.destroy();
    expect(answer).toContain('Not available.');
    expect(answer).not.toContain(SECRET);
  });
});
