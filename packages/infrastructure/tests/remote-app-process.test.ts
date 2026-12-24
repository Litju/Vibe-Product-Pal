import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appStateScript, stopAppScript } from '../src/remote-app-process';

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() =>
        resolve(typeof address === 'object' && address !== null ? address.port : 0),
      );
    });
  });
const SERVER = `
const { createServer } = require('node:http');
if (process.env.STUBBORN) process.on('SIGTERM', () => undefined);
if (process.env.MOVE) process.chdir('/');
createServer((request, response) => response.end('<html></html>'))
  .listen(Number(process.env.LISTEN), '127.0.0.1', () => console.log('ready'));
`;

/** The scripts that run inside a sandbox, on real processes. They read /proc, so Linux only. */
describe.runIf(process.platform === 'linux')('the processes of an app', { timeout: 30_000 }, () => {
  let root = '';
  let port = 0;
  let children: ChildProcess[] = [];
  beforeEach(async () => {
    root = join(realpathSync(mkdtempSync(join(tmpdir(), 'vpp-process-'))), 'workspace');
    port = await freePort();
    children = [];
  });
  afterEach(() => {
    for (const child of children) child.kill('SIGKILL');
    rmSync(join(root, '..'), { recursive: true, force: true });
  });
  const ports = () => ({ app: [port], copy: 1 });
  const launch = async (env: Readonly<Record<string, string>>, args: readonly string[] = []) => {
    mkdirSync(join(root, 'server'), { recursive: true });
    writeFileSync(join(root, 'server/index.ts'), SERVER);
    const child = spawn(process.execPath, ['server/index.ts', ...args], {
      cwd: root,
      env: { LISTEN: String(port), ...env },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    children.push(child);
    await new Promise((resolve) => child.stdout.once('data', resolve));
    return child;
  };
  const run = (script: string) =>
    new Promise<number | null>((resolve) =>
      spawn(process.execPath, ['-e', script], { stdio: 'inherit' }).once('exit', resolve),
    );
  const stop = (options = {}) => run(stopAppScript(root, ports(), options));
  const state = (id: string | null) =>
    run(
      appStateScript(
        root,
        ports(),
        id === null ? null : { id, port, plan: { healthPath: '/', requireStatus200: false } },
      ),
    );
  /** This process hears of the end a moment after the script has seen it. */
  const gone = (child: ChildProcess) =>
    child.exitCode !== null || child.signalCode !== null
      ? Promise.resolve(true)
      : Promise.race([
          new Promise<true>((resolve) => child.once('exit', () => resolve(true))),
          new Promise<false>((resolve) => setTimeout(() => resolve(false), 1_000)),
        ]);

  it('finds and ends an app whose folder was replaced under it', async () => {
    // Without the variable, as an app that an older version of this product started.
    const child = await launch({ LISTEN: String(await freePort()) });
    rmSync(root, { recursive: true });
    mkdirSync(root);
    expect(await stop()).toBe(0);
    expect(await gone(child)).toBe(true);
    expect(await stop()).toBe(3);
  });

  it('ends one that ignores the first request, and one that moved away', async () => {
    const stubborn = await launch({ STUBBORN: '1', VPP_APP_RUN: 'one' });
    expect(await stop()).toBe(0);
    expect(await gone(stubborn)).toBe(true);
    const moved = await launch({ MOVE: '1' });
    expect(await stop()).toBe(0);
    expect(await gone(moved)).toBe(true);
  });

  it('leaves the evaluator’s copy and a build alone, unless everything is to end', async () => {
    const elsewhere = String(await freePort());
    const copy = await launch({ LISTEN: elsewhere, PORT: '1' });
    expect(await stop()).toBe(3);
    expect(await gone(copy)).toBe(false);
    expect(await stop({ everything: true })).toBe(0);
    expect(await gone(copy)).toBe(true);
  });

  it('knows which run answers', async () => {
    expect(await state('one')).toBe(3);
    const child = await launch({ VPP_APP_RUN: 'one' });
    expect(await state('one')).toBe(0);
    expect(await state('two')).toBe(4);
    expect(await state(null)).toBe(4);
    child.kill('SIGSTOP');
    expect(await state('one')).toBe(4);
  });
});
