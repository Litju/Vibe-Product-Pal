import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { WORKSPACE_LIMITS } from '@vibeproductpal/domain';
import { workspaceFingerprintFor, type CanonicalSourceFile } from '@vibeproductpal/application';
import {
  ContainerExecutionSandboxPort,
  createWorkspaceTar,
  previewPlanFor,
  redactSandboxOutput,
  selectLocalExecutionSandbox,
  SelectedLocalExecutionSandboxPort,
  type ContainerRuntime,
  type ContainerRuntimeOptions,
  type ContainerRuntimeResult,
} from '../src';
import {
  holdOwnerLock,
  isLocalDocker,
  machineLabel,
  ownerHost,
  ownerHostIsGone,
} from '../src/owner-lock';
import { readinessProbeScript, waitForHttpReady } from '../src/preview-profile';

/**
 * Unit tests: no Docker is started. A fake runtime records every Docker CLI argument
 * vector so the containment contract can be asserted exactly. The real-engine canaries
 * live in container-sandbox.integration.test.ts behind VPP_CONTAINER_TESTS=1.
 */
class FakeRuntime implements ContainerRuntime {
  public readonly calls: string[][] = [];
  public readonly stdins: Buffer[] = [];
  public constructor(
    private readonly answer: (
      args: readonly string[],
    ) => Partial<ContainerRuntimeResult> | undefined = () => undefined,
  ) {}
  public async invoke(
    args: readonly string[],
    options: ContainerRuntimeOptions = {},
  ): Promise<ContainerRuntimeResult> {
    this.calls.push([...args]);
    if (options.stdin !== undefined) this.stdins.push(options.stdin);
    return { exitCode: 0, stdout: '', stderr: '', timedOut: false, ...this.answer(args) };
  }
}

const engineAnswers = (args: readonly string[]): Partial<ContainerRuntimeResult> | undefined => {
  if (args[0] === 'version') return { stdout: 'linux 29.1.0\n' };
  if (args[0] === 'image') return { stdout: 'sha256:abc\n' };
  if (args[0] === 'run' && args.some((arg) => /^vpp-sbx-\w+-network-/u.test(arg)))
    return { stdout: '{"egressBlocked":true,"hostBlocked":true}\n' };
  if (args.some((arg) => arg.includes('-containment-')))
    return { stdout: '{"uid":1000,"rootReadonly":true,"egressBlocked":true}\n' };
  if (args.includes('--read-only') && args.some((arg) => arg.endsWith(':/workspace:ro')))
    return { stdout: '{"files":[],"problems":[]}' };
  return undefined;
};

const packageFiles = (): CanonicalSourceFile[] => [
  {
    path: 'package.json',
    content: JSON.stringify({
      name: 'unit',
      scripts: { typecheck: 'tsc --noEmit', test: 'vitest run' },
    }),
  },
  { path: 'src/value.ts', content: 'export const value = 1;\n' },
];

const hostCanary = 'VPP_UNIT_HOST_CANARY_7f3a';
const previous = process.env.VPP_UNIT_HOST_CANARY;
afterEach(() => {
  if (previous === undefined) delete process.env.VPP_UNIT_HOST_CANARY;
  else process.env.VPP_UNIT_HOST_CANARY = previous;
});

describe('image preparation', () => {
  const prepared = async (here: readonly string[]) => {
    const runtime = new FakeRuntime((args) =>
      args[0] === 'image'
        ? { exitCode: here.some((name) => args[2]!.startsWith(name)) ? 0 : 1 }
        : undefined,
    );
    await ContainerExecutionSandboxPort.prepareImage(runtime);
    return runtime.calls.map(([command]) => command).filter((command) => command !== 'image');
  };

  it('downloads and builds only what is not here yet, so it works offline once set up', async () => {
    expect(await prepared([])).toEqual(['pull', 'build']);
    expect(await prepared(['node:24-slim@sha256:'])).toEqual(['build']);
    expect(await prepared(['vpp-sandbox-runtime:'])).toEqual([]);
  });
});

const syncedPort = async (
  runtime: FakeRuntime,
  manifest?: { readonly scripts: Readonly<Record<string, string>> },
) => {
  const port = new ContainerExecutionSandboxPort(runtime);
  const files =
    manifest === undefined
      ? packageFiles()
      : [{ path: 'package.json', content: JSON.stringify(manifest) }];
  const fingerprint = workspaceFingerprintFor(files);
  const sandbox = await port.ensurePrototypeSession({
    projectId: 'unit-project',
    sessionId: 'unit-session',
  });
  await port.syncCanonicalWorkspace({
    sandbox,
    projectId: 'unit-project',
    canonicalRevision: 1,
    workspaceFingerprint: fingerprint,
    files,
  });
  return { port, sandbox, revision: { canonicalRevision: 1, workspaceFingerprint: fingerprint } };
};

describe('container sandbox containment contract (fake runtime)', () => {
  it('starts every task with the hardened flags, no host paths and an explicit environment', async () => {
    process.env.VPP_UNIT_HOST_CANARY = hostCanary;
    const runtime = new FakeRuntime(engineAnswers);
    const { port, sandbox, revision } = await syncedPort(runtime);
    const result = await port.executeTask({ sandbox, ...revision, task: { task: 'typecheck' } });
    expect(result.ok).toBe(true);

    const run = runtime.calls.find(
      (args) => args[0] === 'run' && args.includes('--network') && args.at(-1) === 'typecheck',
    );
    expect(run).toBeDefined();
    const argv = run!;
    const pairs = (flag: string) =>
      argv.flatMap((value, index) => (value === flag ? [argv[index + 1]] : []));
    expect(argv).toContain('--read-only');
    expect(argv).toContain('--init');
    expect(pairs('--cap-drop')).toEqual(['ALL']);
    expect(pairs('--security-opt')).toEqual(['no-new-privileges']);
    expect(pairs('--user')).toEqual(['1000:1000']);
    expect(pairs('--network')).toEqual(['none']);
    expect(pairs('--pids-limit')).toEqual(['256']);
    expect(pairs('--memory')).toEqual(['2g']);
    expect(pairs('--memory-swap')).toEqual(['2g']);
    expect(pairs('--cpus')).toEqual(['2']);
    expect(pairs('--tmpfs')[0]).toMatch(/^\/tmp:rw,noexec,nosuid,nodev/u);

    // Named volumes only: no bind mount, no Docker socket, no privileged mode, no host network.
    for (const volume of pairs('-v'))
      expect(volume).toMatch(/^vpp-sbx-[a-f0-9]{8}-[a-f0-9]{12}-work-\d+:\/workspace$/u);
    expect(argv.join(' ')).not.toMatch(
      /docker\.sock|--privileged|--network host|--mount|type=bind/u,
    );
    expect(argv.join(' ')).not.toContain(hostCanary);

    // Only the allow-listed environment keys, and no inherited host variable.
    const allowed = new Set([
      'HOME',
      'TMPDIR',
      'XDG_CACHE_HOME',
      'CI',
      'NO_COLOR',
      'NODE_ENV',
      'npm_config_update_notifier',
    ]);
    for (const pair of pairs('-e'))
      expect(allowed.has((pair ?? '').split('=')[0] ?? '')).toBe(true);
    expect(argv).not.toContain(`VPP_UNIT_HOST_CANARY=${hostCanary}`);
  });

  it('starts a crashed preview again instead of calling the dead one running', async () => {
    let alive = true;
    const server = createServer((_request, response) => response.end('<html></html>'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const hostPort = typeof address === 'object' && address !== null ? address.port : 0;
    const runtime = new FakeRuntime((args) => {
      if (args[0] === 'port') return { stdout: `127.0.0.1:${hostPort}\n` };
      if (args[0] === 'inspect')
        return { stdout: `${alive}${args[2]?.includes('ExitCode') ? ' 0' : ''}` };
      return engineAnswers(args);
    });
    try {
      const { port, sandbox, revision } = await syncedPort(runtime, {
        scripts: { dev: 'vite' },
      });
      const start = () => port.preview({ sandbox, ...revision, action: 'start' });
      const apps = () =>
        runtime.calls.filter(
          (args) => args[0] === 'run' && args.some((arg) => arg.includes('-app-')),
        ).length;
      await start();
      expect(apps()).toBe(1);
      await start();
      expect(apps()).toBe(1);
      alive = false;
      await start();
      expect(apps()).toBe(2);
      await port.destroy(sandbox);
    } finally {
      server.close();
    }
  });

  it('copies source in with docker cp from a tar on stdin, never a bind mount', async () => {
    const runtime = new FakeRuntime(engineAnswers);
    await syncedPort(runtime);
    const copy = runtime.calls.find((args) => args[0] === 'cp');
    expect(copy).toEqual(['cp', '-', expect.stringMatching(/^vpp-sbx-.*-loader-[a-f0-9]{8}:\/$/u)]);
    const archive = runtime.stdins.find((buffer) => buffer.includes('workspace/package.json'));
    expect(archive).toBeDefined();
  });

  it('keeps the edit and diff caps at twice the operation limit and the workspace file limit', async () => {
    const runtime = new FakeRuntime(engineAnswers);
    const { port, sandbox, revision } = await syncedPort(runtime);
    const tooMany = Array.from({ length: WORKSPACE_LIMITS.maxOperations * 2 + 1 }, (_, index) => ({
      path: `src/file-${index}.ts`,
      expectedSha256: null,
      content: 'x',
    }));
    await expect(port.editWorkingTree({ sandbox, ...revision, edits: tooMany })).rejects.toThrow(
      'not bounded',
    );
  });

  it('refuses stale revisions and path escapes before touching the engine', async () => {
    const runtime = new FakeRuntime(engineAnswers);
    const { port, sandbox, revision } = await syncedPort(runtime);
    const before = runtime.calls.length;
    await expect(
      port.executeTask({
        sandbox,
        canonicalRevision: 2,
        workspaceFingerprint: revision.workspaceFingerprint,
        task: { task: 'test' },
      }),
    ).rejects.toThrow('stale');
    await expect(
      port.editWorkingTree({
        sandbox,
        ...revision,
        edits: [{ path: '../escape.ts', expectedSha256: null, content: 'x' }],
      }),
    ).rejects.toThrow();
    expect(runtime.calls.length).toBe(before);
  });
});

describe('containment self-check (probe)', () => {
  it('reports container isolation only when the kernel-enforced checks pass', async () => {
    const probe = await new ContainerExecutionSandboxPort(new FakeRuntime(engineAnswers)).probe();
    expect(probe.ok).toBe(true);
    expect(probe.backend).toBe('container-docker-cli');
    // The detail states the limits; it never claims more than was measured.
    expect(probe.detail).toMatch(/Limits: containers share the Docker Desktop Linux VM kernel/u);
  });

  it('fails when root is writable, the uid is 0, or egress is reachable', async () => {
    for (const report of [
      '{"uid":1000,"rootReadonly":false,"egressBlocked":true}',
      '{"uid":0,"rootReadonly":true,"egressBlocked":true}',
      '{"uid":1000,"rootReadonly":true,"egressBlocked":false}',
    ]) {
      const probe = await new ContainerExecutionSandboxPort(
        new FakeRuntime((args) =>
          args.some((arg) => arg.includes('-containment-'))
            ? { stdout: `${report}\n` }
            : engineAnswers(args),
        ),
      ).probe();
      expect(probe.ok, report).toBe(false);
      expect(probe.detail).toContain('containment-self-check-failed');
    }
  });

  it('measures the network an app gets, and fails when this computer answers on it', async () => {
    const probeWith = async (
      answer: Partial<ContainerRuntimeResult>,
      on: (args: readonly string[]) => boolean,
    ) => {
      const runtime = new FakeRuntime((args) => (on(args) ? answer : engineAnswers(args)));
      return { runtime, probe: await new ContainerExecutionSandboxPort(runtime).probe() };
    };
    const joined = (args: readonly string[]) =>
      args[0] === 'run' && args.some((arg) => /^vpp-sbx-\w+-network-/u.test(arg));
    const open = await probeWith(
      { stdout: '{"egressBlocked":true,"hostBlocked":false}\n' },
      joined,
    );
    expect(open.probe).toMatchObject({ ok: false });
    expect(open.probe.detail).toMatch(/hostBlocked=false/u);
    const created = open.runtime.calls.find(
      ([command, action]) => command === 'network' && action === 'create',
    )!;
    expect(created).toContain('--internal');
    expect(created).toContain('com.docker.network.bridge.gateway_mode_ipv4=isolated');
    expect(open.runtime.calls).toContainEqual(['network', 'rm', created.at(-1)]);

    const old = await probeWith(
      { exitCode: 1, stderr: 'unknown gateway mode' },
      ([command, action]) => command === 'network' && action === 'create',
    );
    expect(old.probe).toMatchObject({ ok: false });
    expect(old.probe.detail).toMatch(/isolated network/u);
  });

  it.each(['26.1.4', '27.5.1', '5.2.0', ''])(
    'refuses Docker "%s" before it creates anything',
    async (version) => {
      const runtime = new FakeRuntime((args) =>
        args[0] === 'version' ? { stdout: `linux ${version}\n` } : engineAnswers(args),
      );
      const port = new SelectedLocalExecutionSandboxPort({}, () => runtime);
      const refused = port.ensurePrototypeSession({ projectId: 'p', sessionId: 's' });
      await expect(refused).rejects.toThrow(/too old for that.*Update Docker Desktop/u);
      await expect(refused).rejects.not.toThrow(/Install or start/u);
      expect(runtime.calls.some(([command]) => command === 'run' || command === 'create')).toBe(
        false,
      );
      expect(runtime.calls.some((args) => args[0] === 'network' && args[1] === 'create')).toBe(
        false,
      );
    },
  );

  it('says what to do when the engine is down or the image was never prepared', async () => {
    const down = await new ContainerExecutionSandboxPort(
      new FakeRuntime(() => ({ exitCode: 1, stderr: 'cannot connect' })),
    ).probe();
    expect(down).toMatchObject({ ok: false });
    expect(down.detail).toContain('docker-engine-unavailable');
    const noImage = await new ContainerExecutionSandboxPort(
      new FakeRuntime((args) => (args[0] === 'image' ? { exitCode: 1 } : engineAnswers(args))),
    ).probe();
    expect(noImage.detail).toContain('runtime-image-missing');
  });
});

describe('local execution selection policy', () => {
  it('uses the container port when the engine is ready', async () => {
    const selection = await selectLocalExecutionSandbox({}, new FakeRuntime(engineAnswers));
    expect(selection.isolation).toBe('container');
  });

  it('fails closed with an actionable message when no container runtime is ready', async () => {
    const selection = await selectLocalExecutionSandbox(
      {},
      new FakeRuntime(() => ({ exitCode: 1, stderr: 'down' })),
    );
    expect(selection.isolation).toBe('unavailable');
    await expect(
      selection.port.ensurePrototypeSession({ projectId: 'p', sessionId: 's' }),
    ).rejects.toThrow(`${'VPP_TRUSTED_LOCAL_EXECUTION'}=1`);
  });

  it('does not remember that Docker was not ready, and sets the image up only when asked', async () => {
    let engine = false;
    let image = false;
    const runtime = new FakeRuntime((args) => {
      if (!engine) return { exitCode: 1, stderr: 'down' };
      if (args[0] === 'build') image = true;
      if (args[0] === 'image' && !image) return { exitCode: 1 };
      return engineAnswers(args);
    });
    const port = new SelectedLocalExecutionSandboxPort({}, () => runtime);
    const open = () => port.ensurePrototypeSession({ projectId: 'p', sessionId: 's' });
    await expect(open()).rejects.toThrow('start Docker Desktop');
    engine = true;
    await expect(open()).rejects.toThrow('Set up this computer');
    expect(runtime.calls.some(([command]) => command === 'pull')).toBe(false);
    await expect(port.prepare()).resolves.toMatchObject({ ok: true });
    await expect(open()).resolves.toMatchObject({ projectId: 'p' });
  });

  it('uses the unisolated runner only when the trusted flag is set exactly to 1', async () => {
    const down = new FakeRuntime(() => ({ exitCode: 1, stderr: 'down' }));
    const trusted = await selectLocalExecutionSandbox({ VPP_TRUSTED_LOCAL_EXECUTION: '1' }, down);
    expect(trusted.isolation).toBe('trusted-unisolated');
    expect(trusted.probe.detail).toMatch(/^not-production-isolation/u);
    const notTrusted = await selectLocalExecutionSandbox(
      { VPP_TRUSTED_LOCAL_EXECUTION: 'true' },
      down,
    );
    expect(notTrusted.isolation).toBe('unavailable');
  });
});

describe('orphan reaping', () => {
  it('removes labelled leftovers only when their owning process is gone', async () => {
    const dead = 2147483000;
    const label = (pid: number, instance: string) =>
      `com.vibeproductpal.owner=vpp-sandbox,com.vibeproductpal.instance=${instance},com.vibeproductpal.ownerpid=${pid},com.vibeproductpal.handle=h,com.vibeproductpal.role=run`;
    const runtime = new FakeRuntime((args) => {
      if (args[0] === 'ps')
        return {
          stdout: `deadc1|${label(dead, 'aaaaaaaa')}\nlivec1|${label(process.pid, 'bbbbbbbb')}\n`,
        };
      if (args[0] === 'network' && args[1] === 'ls') return { stdout: '' };
      if (args[0] === 'volume' && args[1] === 'ls')
        return { stdout: `vpp-sbx-aaaaaaaa-x-work-1|${label(dead, 'aaaaaaaa')}\n` };
      return undefined;
    });
    const reaped = await new ContainerExecutionSandboxPort(runtime).reapAbandonedResources();
    expect(reaped).toBe(2);
    expect(runtime.calls).toContainEqual(['rm', '-f', 'deadc1']);
    expect(runtime.calls).toContainEqual(['volume', 'rm', '-f', 'vpp-sbx-aaaaaaaa-x-work-1']);
    expect(runtime.calls.some((args) => args.includes('livec1'))).toBe(false);
  });

  it('is not fooled by a process number that another program has now', async () => {
    const here = await ownerHost();
    const label = (instance: string, host: string) =>
      `com.vibeproductpal.owner=vpp-sandbox,com.vibeproductpal.instance=${instance},com.vibeproductpal.ownerpid=${process.pid},com.vibeproductpal.ownerhost=${host},com.vibeproductpal.ownerlock=held`;
    const unique = `t${process.pid}`;
    expect(await holdOwnerLock(`${unique}held`)).toBe(true);
    const runtime = new FakeRuntime((args) =>
      args[0] === 'ps'
        ? {
            stdout: [
              `held|${label(`${unique}held`, here)}`,
              `reused|${label(`${unique}gone`, here)}`,
              // Another dev container on the same Docker: its name cannot be seen from here.
              `elsewhere|${label(`${unique}other`, here.replace(/[^.]+$/u, 'othernetwork'))}`,
            ].join('\n'),
          }
        : undefined,
    );
    expect(await new ContainerExecutionSandboxPort(runtime).reapAbandonedResources()).toBe(1);
    expect(runtime.calls.filter(([command]) => command === 'rm')).toEqual([['rm', '-f', 'reused']]);
  });

  it('counts every other host as alive, except this machine before it was started again', () => {
    const here = 'linux.m1.b2.n1';
    const verdict = (owner: string, local = true) => ownerHostIsGone(owner, here, local);
    expect(verdict(here)).toBeNull();
    expect(verdict('linux.m1.b2.n2')).toBe(false);
    expect(verdict('linux.m2.b1.n1')).toBe(false);
    expect(verdict('win32.m1.any.any')).toBe(false);
    expect(verdict('linux')).toBe(false);
    expect(verdict('linux.m1.b1.n1')).toBe(true);
    // Machines made from one image share an id, and may share a Docker that is not theirs.
    expect(verdict('linux.m1.b1.n1', false)).toBe(false);
    expect(ownerHostIsGone('linux.none.b1.n1', 'linux.none.b2.n1', true)).toBe(false);
  });

  it('names a machine by its id, and by a name that can change only without one', () => {
    expect(machineLabel('an-id', 'mac.home')).toBe(machineLabel('an-id', 'mac.office'));
    expect(machineLabel('', 'one')).not.toBe(machineLabel('', 'two'));
    expect(machineLabel('one', '')).not.toBe(machineLabel('', 'one'));
  });

  it.each([
    ['unix:///var/run/docker.sock\n', 1],
    ['ssh://build.example\n', 0],
    ['tcp://127.0.0.1:2375\n', 0],
    ['', 0],
  ])(
    'asks Docker where it is before it calls an earlier start gone: %j',
    async (endpoint, reaped) => {
      const [system, machine, , network] = (await ownerHost()).split('.');
      const earlier = [system, machine, 'earlier', network].join('.');
      const runtime = new FakeRuntime((args) => {
        if (args[0] === 'context') return { stdout: endpoint, exitCode: endpoint === '' ? 1 : 0 };
        return args[0] === 'ps'
          ? {
              stdout: `old|com.vibeproductpal.instance=earlier,com.vibeproductpal.ownerpid=${process.pid},com.vibeproductpal.ownerhost=${earlier}`,
            }
          : undefined;
      });
      expect(isLocalDocker(endpoint)).toBe(reaped === 1);
      // A machine without an id proves nothing, wherever its Docker is.
      expect(await new ContainerExecutionSandboxPort(runtime).reapAbandonedResources()).toBe(
        machine === 'none' ? 0 : reaped,
      );
    },
  );

  it('labels what it creates with the lock it holds', async () => {
    const runtime = new FakeRuntime(engineAnswers);
    await syncedPort(runtime);
    const volume = runtime.calls.find(
      ([kind, action]) => kind === 'volume' && action === 'create',
    )!;
    expect(volume).toContain('com.vibeproductpal.ownerlock=held');
    expect(volume).toContain(`com.vibeproductpal.ownerhost=${await ownerHost()}`);
  });
});

describe('preview profile and output policy', () => {
  it('requires a build script and server entry for the fullstack profile', () => {
    const fullstack = (scripts: Record<string, string>, extra: CanonicalSourceFile[] = []) => [
      {
        path: 'package.json',
        content: JSON.stringify({ vpp: { profile: 'fullstack-hono-pglite.v1' }, scripts }),
      },
      ...extra,
    ];
    expect(() => previewPlanFor(fullstack({ start: 'node server/index.ts' }))).toThrow(
      'build script',
    );
    expect(() => previewPlanFor(fullstack({ build: 'node -e 0' }))).toThrow('server/index.ts');
    const plan = previewPlanFor(
      fullstack({ build: 'node -e 0' }, [{ path: 'server/index.ts', content: '' }]),
    );
    expect(plan).toMatchObject({
      kind: 'fullstack',
      buildScript: 'build',
      healthPath: '/api/health',
      requireStatus200: true,
    });
  });

  it('keeps the frontend profile on its dev script with any-answer readiness', () => {
    const plan = previewPlanFor([
      { path: 'package.json', content: JSON.stringify({ scripts: { dev: 'vite' } }) },
    ]);
    expect(plan).toMatchObject({
      kind: 'script',
      script: 'dev',
      buildScript: null,
      requireStatus200: false,
    });
  });

  // Host-side and in-sandbox readiness are separate code, so each case runs through both.
  it.each([
    ['the page and its assets are served', 200, 'text/html', 200, true],
    ['the page is missing', 404, 'text/plain', 200, false],
    ['the page is not HTML', 200, 'application/json', 200, false],
    ['a script the page names is gone', 200, 'text/html', 404, false],
  ])('full-stack readiness when %s', async (_name, page, type, asset, expected) => {
    const server = createServer((request, response) => {
      if (request.url === '/api/health') return void response.writeHead(200).end('{}');
      if (request.url === '/')
        return void response
          .writeHead(page, { 'content-type': type })
          .end('<link rel="stylesheet" href="/assets/a.css"><script src="/assets/a.js"></script>');
      if (request.url === '/assets/a.css') return void response.writeHead(200).end('');
      return void response.writeHead(asset).end('');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as { port: number };
    try {
      expect(
        await waitForHttpReady(`http://127.0.0.1:${port}/api/health`, {
          requireStatus200: true,
          timeoutMs: expected ? 10_000 : 700,
          intervalMs: 100,
        }),
      ).toBe(expected);
      const plan = previewPlanFor([
        {
          path: 'package.json',
          content: JSON.stringify({
            vpp: { profile: 'fullstack-hono-pglite.v1' },
            scripts: { build: 'x' },
          }),
        },
        { path: 'server/index.ts', content: '' },
      ]);
      const exit = await new Promise<number | null>((done) =>
        spawn(process.execPath, ['-e', readinessProbeScript(port, plan)]).once('exit', done),
      );
      expect(exit).toBe(expected ? 0 : 1);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it('redacts credential-shaped values from sandbox output', () => {
    const output = redactSandboxOutput(
      'token=abcdef123 sk-abcdefghijklmnop eyJaaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbb.cccccccccccccccc',
    );
    expect(output).not.toContain('abcdef123');
    expect(output).not.toContain('sk-abcdefghijklmnop');
    expect(output).not.toContain('eyJaaaaaaaaaaaaaaaa');
  });

  it('writes a valid ustar archive owned by the sandbox user', () => {
    const archive = createWorkspaceTar([{ path: 'src/a.ts', content: 'hi' }]);
    expect(archive.length % 512).toBe(0);
    const names: { name: string; type: string; size: number; uid: string }[] = [];
    for (let offset = 0; offset + 512 <= archive.length; offset += 512) {
      const header = archive.subarray(offset, offset + 512);
      if (header.every((byte) => byte === 0)) break;
      const stored = header.subarray(148, 156).toString('ascii').replace(/\0.*$/su, '').trim();
      let sum = 0;
      for (let index = 0; index < 512; index += 1)
        sum += index >= 148 && index < 156 ? 0x20 : (header[index] ?? 0);
      expect(Number.parseInt(stored, 8)).toBe(sum);
      names.push({
        name: header.subarray(0, 100).toString('utf8').replace(/\0.*$/su, ''),
        type: header.subarray(156, 157).toString('ascii'),
        size: Number.parseInt(header.subarray(124, 135).toString('ascii'), 8),
        uid: header.subarray(108, 115).toString('ascii').replace(/\0.*$/su, ''),
      });
      offset += Math.ceil(names.at(-1)!.size / 512) * 512;
    }
    expect(names.map(({ name, type }) => [name, type])).toEqual([
      ['workspace/', '5'],
      ['workspace/src/', '5'],
      ['workspace/src/a.ts', '0'],
    ]);
    // The header stores the uid in octal: decimal 1000 is 1750.
    expect(names.every(({ uid }) => Number.parseInt(uid, 8) === 1000)).toBe(true);
  });
});
