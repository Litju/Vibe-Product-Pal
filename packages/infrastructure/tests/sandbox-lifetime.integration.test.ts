import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ContainerExecutionSandboxPort, DockerCliRuntime, type ContainerRuntime } from '../src';

/**
 * What is left of an app when the program that started it closes or dies, with real Docker.
 * Skipped unless VPP_CONTAINER_TESTS=1. Only resources of the programs started here are touched.
 */
const enabled = process.env.VPP_CONTAINER_TESTS === '1';
const docker = new DockerCliRuntime();
const list = async (handle: string, all = true): Promise<readonly string[]> => {
  const filter = ['--filter', `label=com.vibeproductpal.handle=${handle}`];
  const names = async (args: readonly string[]) =>
    (await docker.invoke(args, { timeoutMs: 30_000 })).stdout.split(/\s+/u).filter(Boolean);
  const containers = await names(['ps', ...(all ? ['-a'] : []), '-q', ...filter]);
  if (!all) return containers;
  return [
    ...containers,
    ...(await names(['network', 'ls', '-q', ...filter])),
    ...(await names(['volume', 'ls', '-q', ...filter])),
  ];
};
/** Reaping looks at every sandbox of this computer. Here it is shown only this one. */
const onlyOf = (handle: string): ContainerRuntime => ({
  invoke: (args, options) =>
    docker.invoke(
      args.includes('--filter')
        ? [...args, '--filter', `label=com.vibeproductpal.handle=${handle}`]
        : args,
      options,
    ),
});
const until = async (condition: () => Promise<boolean>, ms: number): Promise<boolean> => {
  for (const deadline = Date.now() + ms; Date.now() < deadline; ) {
    if (await condition()) return true;
    await new Promise((done) => setTimeout(done, 500));
  }
  return condition();
};

describe.runIf(enabled)('an app and the program that started it', { timeout: 180_000 }, () => {
  let folder = '';
  const children: ChildProcess[] = [];
  const handles: string[] = [];
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'vpp-owner-'));
    await build({
      configFile: false,
      logLevel: 'error',
      build: {
        ssr: resolve(__dirname, 'support/sandbox-owner.ts'),
        outDir: folder,
        minify: false,
        target: 'node24',
        rollupOptions: { output: { entryFileNames: 'owner.mjs' } },
      },
      ssr: { noExternal: true },
    });
  }, 60_000);
  afterAll(async () => {
    for (const child of children) child.kill('SIGKILL');
    for (const handle of handles) {
      const filter = ['--filter', `label=com.vibeproductpal.handle=${handle}`];
      for (const [listing, removal] of [
        [
          ['ps', '-aq'],
          ['rm', '-f'],
        ],
        [
          ['network', 'ls', '-q'],
          ['network', 'rm'],
        ],
        [
          ['volume', 'ls', '-q'],
          ['volume', 'rm', '-f'],
        ],
      ] as const) {
        const found = await docker.invoke([...listing, ...filter]);
        for (const id of found.stdout.split(/\s+/u).filter(Boolean))
          await docker.invoke([...removal, id]);
      }
    }
    await rm(folder, { recursive: true, force: true });
  }, 60_000);

  const launch = async (lifetimeMs: number) => {
    const child = spawn(process.execPath, [join(folder, 'owner.mjs'), String(lifetimeMs)], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    children.push(child);
    const said = await new Promise<string>((done, failed) => {
      child.stdout.once('data', (chunk: Buffer) => done(chunk.toString()));
      child.once('exit', () => failed(new Error('The program ended before its app ran.')));
    });
    const app = JSON.parse(said) as { readonly handle: string; readonly url: string };
    handles.push(app.handle);
    expect((await fetch(app.url)).status).toBe(200);
    return { child, ...app };
  };
  const ended = (child: ChildProcess) => new Promise((done) => child.once('exit', done));

  it('leaves nothing when the program closes, also in the middle of a check', async () => {
    const { child, handle, url } = await launch(30 * 60_000);
    const started = Date.now();
    const exit = ended(child);
    child.stdin!.write('close\n');
    await exit;
    // Three of these seconds are the check before it closes. The desktop allows fifteen.
    expect(Date.now() - started).toBeLessThan(18_000);
    expect(await list(handle)).toEqual([]);
    await expect(fetch(url)).rejects.toThrow();
  });

  it('ends by itself when the program died, and the next program removes the rest', async () => {
    // It may run for 10 seconds, and its containers for 20.
    const { child, handle, url } = await launch(10_000);
    const exit = ended(child);
    child.kill('SIGKILL');
    await exit;
    expect((await list(handle, false)).length).toBeGreaterThan(0);
    expect(await until(async () => (await list(handle, false)).length === 0, 60_000)).toBe(true);
    await expect(fetch(url)).rejects.toThrow();
    expect((await list(handle)).length).toBeGreaterThan(0);

    await new ContainerExecutionSandboxPort(onlyOf(handle)).reapAbandonedResources();
    expect(await list(handle)).toEqual([]);
  });

  it('is left alone by another program while its own one lives', async () => {
    const { child, handle, url } = await launch(30 * 60_000);
    const before = await list(handle);
    await new ContainerExecutionSandboxPort(onlyOf(handle)).reapAbandonedResources();
    expect(await list(handle)).toEqual(before);
    expect((await fetch(url)).status).toBe(200);
    child.stdin!.write('close\n');
    await ended(child);
    expect(await list(handle)).toEqual([]);
  });
});
