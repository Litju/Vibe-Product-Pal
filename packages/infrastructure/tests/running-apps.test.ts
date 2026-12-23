import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  workspaceFingerprintFor,
  type CanonicalSourceFile,
  type ExecutionSandboxPort,
} from '@vibeproductpal/application';
import {
  BoundedLocalExecutionSandboxPort,
  ContainerExecutionSandboxPort,
  FailClosedExecutionSandboxPort,
  SelectedLocalExecutionSandboxPort,
  UnavailableLocalExecutionSandboxPort,
  type ContainerRuntime,
  type ContainerRuntimeResult,
} from '../src';

/**
 * A small Docker: it remembers which containers, networks and volumes exist, so a test can
 * ask at the end whether anything was left behind.
 */
class FakeEngine implements ContainerRuntime {
  public readonly calls: string[][] = [];
  public readonly containers = new Map<string, string>();
  public readonly networks = new Map<string, string>();
  public readonly volumes = new Map<string, string>();
  public imageReady = true;
  /** `docker inspect` runs into its time limit, as it does on a busy computer. */
  public silent = false;
  /** Containers `docker rm` cannot remove. */
  public stuck = false;
  public constructor(private readonly port: () => number) {}

  public async invoke(args: readonly string[]): Promise<ContainerRuntimeResult> {
    this.calls.push([...args]);
    await new Promise((resolve) => setImmediate(resolve));
    return { exitCode: 0, stdout: '', stderr: '', timedOut: false, ...this.answer(args) };
  }

  public leftovers(): number {
    return this.containers.size + this.networks.size + this.volumes.size;
  }

  private answer(args: readonly string[]): Partial<ContainerRuntimeResult> | undefined {
    const handle =
      args
        .find((arg) => arg.startsWith('com.vibeproductpal.handle='))
        ?.split('=')
        .at(-1) ?? '';
    const filtered = args.find((arg) => arg.startsWith('label='))?.split('=');
    const owned = (known: ReadonlyMap<string, string>) =>
      [...known]
        .filter(([, owner]) => filtered?.length !== 3 || owner === filtered[2])
        .map(([name]) => name)
        .join('\n');
    const name = args[args.indexOf('--name') + 1] ?? '';
    switch (args[0]) {
      case 'version':
        return { stdout: 'linux\n' };
      case 'image':
        return this.imageReady ? { stdout: 'sha256:abc\n' } : { exitCode: 1 };
      case 'build':
        this.imageReady = true;
        return undefined;
      case 'ps':
        return args[1] === '-aq' ? { stdout: owned(this.containers) } : { stdout: '' };
      case 'run':
        if (name.includes('-containment-'))
          return { stdout: '{"uid":1000,"rootReadonly":true,"egressBlocked":true}\n' };
        if (args.includes('-d')) this.containers.set(name, handle);
        return undefined;
      case 'create':
        this.containers.set(name, handle);
        return undefined;
      case 'rm':
        if (!this.stuck) this.containers.delete(args.at(-1) ?? '');
        return undefined;
      case 'inspect':
        if (this.silent) return { exitCode: 1, timedOut: true };
        return { stdout: this.containers.has(args.at(-1) ?? '') ? 'true' : '' };
      case 'port':
        return { stdout: `127.0.0.1:${this.port()}` };
      case 'network':
      case 'volume': {
        const known = args[0] === 'network' ? this.networks : this.volumes;
        if (args[1] === 'create') known.set(args.at(-1) ?? '', handle);
        if (args[1] === 'rm') known.delete(args.at(-1) ?? '');
        return args[1] === 'ls' && !args.some((arg) => arg.includes('.Labels'))
          ? { stdout: owned(known) }
          : undefined;
      }
      default:
        return undefined;
    }
  }
}

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});
const engineWithApp = async (): Promise<FakeEngine> => {
  const server = createServer((_request, response) => response.end('<html></html>'));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return new FakeEngine(() => (typeof address === 'object' && address !== null ? address.port : 0));
};

const files: readonly CanonicalSourceFile[] = [
  { path: 'package.json', content: JSON.stringify({ scripts: { dev: 'vite' } }) },
];
const start = async (port: ExecutionSandboxPort, projectId: string, sessionId: string) => {
  const sandbox = await port.ensurePrototypeSession({ projectId, sessionId });
  const revision = { canonicalRevision: 1, workspaceFingerprint: workspaceFingerprintFor(files) };
  await port.syncCanonicalWorkspace({ sandbox, projectId, ...revision, files });
  await port.preview({ sandbox, ...revision, action: 'start' });
  return { sandbox, revision };
};

describe('the apps a project is running', () => {
  it('lists and stops every container app of one project, and nothing of another', async () => {
    const engine = await engineWithApp();
    const port = new ContainerExecutionSandboxPort(engine);
    const first = await start(port, 'mine', 'person');
    await start(port, 'mine', 'agent');
    await start(port, 'theirs', 'person');

    const running = await port.runningApps('mine');
    expect(running.map(({ sessionId }) => sessionId)).toEqual(['person', 'agent']);
    expect(running[0]).toMatchObject({
      sandboxId: first.sandbox.id,
      url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/u),
      sourceFingerprint: first.revision.workspaceFingerprint,
    });
    expect(new Set(running.map(({ runId }) => runId)).size).toBe(2);

    expect(await port.stopApps('mine')).toBe(2);
    expect(await port.stopApps('mine')).toBe(0);
    expect(await port.runningApps('mine')).toEqual([]);
    expect(await port.runningApps('theirs')).toHaveLength(1);
    // The sandbox itself, with any change prepared in it, is still there.
    await expect(
      port.readDiagnostics({ sandbox: first.sandbox, limit: 10 }),
    ).resolves.toMatchObject({ previewState: 'stopped' });
  });

  it('gives a restart a new identity and the source it was started from', async () => {
    const engine = await engineWithApp();
    const port = new ContainerExecutionSandboxPort(engine);
    const { sandbox, revision } = await start(port, 'mine', 'person');
    const [before] = await port.runningApps('mine');
    await port.preview({ sandbox, ...revision, action: 'restart' });
    const [after] = await port.runningApps('mine');
    expect(after!.runId).not.toBe(before!.runId);
  });

  it('does not call a container stopped while it still runs, and can be asked again', async () => {
    const engine = await engineWithApp();
    const port = new ContainerExecutionSandboxPort(engine);
    await start(port, 'mine', 'person');
    engine.stuck = true;
    await expect(port.stopApps('mine')).rejects.toThrow(/still running/u);
    expect(await port.runningApps('mine')).toHaveLength(1);
    engine.stuck = false;
    expect(await port.stopApps('mine')).toBe(1);
  });

  it('does not take a silent Docker for a stopped app', async () => {
    const engine = await engineWithApp();
    const port = new ContainerExecutionSandboxPort(engine);
    await start(port, 'mine', 'person');
    engine.silent = true;
    await expect(port.runningApps('mine')).rejects.toThrow(/did not say/u);
    await expect(port.stopApps('mine')).rejects.toThrow(/did not say/u);
    engine.silent = false;
    expect(await port.stopApps('mine')).toBe(1);
  });

  it('answers without starting anything where no app can run', async () => {
    const engine = await engineWithApp();
    for (const port of [
      new FailClosedExecutionSandboxPort(),
      new UnavailableLocalExecutionSandboxPort({ ok: false, backend: 'x', detail: 'y' }),
      new BoundedLocalExecutionSandboxPort(),
      new SelectedLocalExecutionSandboxPort({}, () => engine),
    ]) {
      expect(await port.runningApps('mine')).toEqual([]);
      expect(await port.stopApps('mine')).toBe(0);
    }
    // Asking a host that never ran an app does not even look for Docker.
    expect(engine.calls).toEqual([]);
  });
});

describe('preparing this computer while something runs', () => {
  it('keeps the sandbox that owns the running app', async () => {
    const engine = await engineWithApp();
    const port = new SelectedLocalExecutionSandboxPort({}, () => engine);
    const { sandbox } = await start(port, 'mine', 'person');
    const appsBefore = await port.runningApps('mine');
    expect(appsBefore).toHaveLength(1);

    expect((await port.prepare()).ok).toBe(true);

    expect(await port.runningApps('mine')).toEqual(appsBefore);
    await expect(port.readDiagnostics({ sandbox, limit: 10 })).resolves.toMatchObject({
      status: 'running',
    });
    expect((await port.ensurePrototypeSession({ projectId: 'mine', sessionId: 'person' })).id).toBe(
      sandbox.id,
    );
    await port.stopPrototypeSession('mine');
    expect(engine.leftovers()).toBe(0);
  });

  it('leaves nothing without an owner when a check was still under way', async () => {
    const engine = await engineWithApp();
    const port = new SelectedLocalExecutionSandboxPort({}, () => engine);
    // The first use and the setup overlap, so two selections could both win.
    const [, first] = await Promise.all([port.prepare(), start(port, 'mine', 'person')]);
    await start(port, 'mine', 'agent');
    await expect(
      port.readDiagnostics({ sandbox: first.sandbox, limit: 10 }),
    ).resolves.toMatchObject({ status: 'running' });
    await port.stopPrototypeSession('mine');
    expect(engine.leftovers()).toBe(0);
  });

  it('ends what the unisolated runner held when a container takes over from it', async () => {
    const engine = await engineWithApp();
    engine.imageReady = false;
    const port = new SelectedLocalExecutionSandboxPort(
      { VPP_TRUSTED_LOCAL_EXECUTION: '1' },
      () => engine,
    );
    const old = await port.ensurePrototypeSession({ projectId: 'mine', sessionId: 'person' });
    expect((await port.selected()).isolation).toBe('trusted-unisolated');
    await port.prepare();
    expect((await port.selected()).isolation).toBe('container');
    const next = await port.ensurePrototypeSession({ projectId: 'mine', sessionId: 'person' });
    expect(next.id).not.toBe(old.id);
    await expect(port.readDiagnostics({ sandbox: old, limit: 10 })).rejects.toThrow(/identity/u);
  });
});

describe('ending a session while it is busy', () => {
  it('waits for the start, so no container outlives its session', async () => {
    const engine = await engineWithApp();
    const port = new ContainerExecutionSandboxPort(engine);
    const sandbox = await port.ensurePrototypeSession({ projectId: 'mine', sessionId: 'person' });
    const revision = { canonicalRevision: 1, workspaceFingerprint: workspaceFingerprintFor(files) };
    await port.syncCanonicalWorkspace({ sandbox, projectId: 'mine', ...revision, files });
    const starting = port.preview({ sandbox, ...revision, action: 'start' });
    const installing = () => engine.calls.some((args) => args.includes('--ignore-scripts'));
    while (!installing()) await new Promise((resolve) => setImmediate(resolve));
    await Promise.allSettled([starting, port.destroy(sandbox)]);
    expect(engine.leftovers()).toBe(0);
  });
});
