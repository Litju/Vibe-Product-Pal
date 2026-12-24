import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  workspaceFingerprintFor,
  type CanonicalSourceFile,
  type ExecutionSandboxPort,
  type SandboxHandle,
} from '@vibeproductpal/application';
import {
  ContainerExecutionSandboxPort,
  DockerCliRuntime,
  SelectedLocalExecutionSandboxPort,
} from '../src';
import {
  EGRESS_GATE_ALIAS,
  EGRESS_GATE_SCRIPT,
  NETWORK_PROBE_SCRIPT,
  RUNTIME_IMAGE_TAG,
} from '../src/container-assets';

/**
 * Real-engine canaries. Skipped unless VPP_CONTAINER_TESTS=1, because they pull and
 * build images and start real containers. Every canary value is synthetic. Every
 * resource this file creates carries com.vibeproductpal.owner=vpp-sandbox and is
 * removed by its own handle id; nothing outside that label is touched.
 */
const enabled = process.env.VPP_CONTAINER_TESTS === '1';
const runtime = new DockerCliRuntime();
const port = new ContainerExecutionSandboxPort(runtime, { taskTimeoutMs: 25_000 });
const shortPort = new ContainerExecutionSandboxPort(runtime, { taskTimeoutMs: 8_000 });
const handles: SandboxHandle[] = [];
const hostDirectories: string[] = [];

const RESULT_PREFIX = 'RESULT:';
const BASE_PACKAGE = {
  name: 'canary',
  private: true,
  scripts: {
    probe: 'node probe.js',
    typecheck: 'node -e 0',
    lint: 'node -e 0',
    test: 'node -e 0',
    build: 'node -e 0',
  },
};
const LOCKFILE =
  "lockfileVersion: '9.0'\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\nimporters:\n  .: {}\n";

const owners = new Map<string, ExecutionSandboxPort>();
/** A session belongs to the port instance that created it. */
const newHandle = async (
  name: string,
  owner: ExecutionSandboxPort = port,
): Promise<SandboxHandle> => {
  const handle = await owner.ensurePrototypeSession({
    projectId: `canary-${name}`,
    sessionId: randomUUID(),
  });
  handles.push(handle);
  owners.set(handle.id, owner);
  return handle;
};

const load = async (
  sandbox: SandboxHandle,
  extra: readonly CanonicalSourceFile[],
  base: Record<string, unknown> = BASE_PACKAGE,
) => {
  const files: CanonicalSourceFile[] = [
    { path: 'package.json', content: JSON.stringify(base) },
    { path: 'pnpm-lock.yaml', content: LOCKFILE },
    ...extra,
  ];
  const workspaceFingerprint = workspaceFingerprintFor(files);
  await owners.get(sandbox.id)!.syncCanonicalWorkspace({
    sandbox,
    projectId: sandbox.projectId,
    canonicalRevision: 1,
    workspaceFingerprint,
    files,
  });
  return { canonicalRevision: 1, workspaceFingerprint };
};

const probeFile = (body: string): CanonicalSourceFile => ({
  path: 'probe.js',
  content: `${body}\n`,
});

const runProbe = async (
  sandbox: SandboxHandle,
  revision: { canonicalRevision: number; workspaceFingerprint: string },
) => {
  return owners.get(sandbox.id)!.executeTask({
    sandbox,
    ...revision,
    task: { task: 'package_script', name: 'probe' },
  });
};

const resultOf = (output: string): Record<string, unknown> => {
  const line = output.split(/\r?\n/u).find((entry) => entry.startsWith(RESULT_PREFIX));
  if (line === undefined) throw new Error(`No canary result in output: ${output.slice(-600)}`);
  return JSON.parse(line.slice(RESULT_PREFIX.length)) as Record<string, unknown>;
};

const labelledLeftovers = async (handleId: string): Promise<string[]> => {
  const filter = `label=com.vibeproductpal.handle=${handleId}`;
  const out: string[] = [];
  for (const args of [
    ['ps', '-aq', '--filter', filter],
    ['network', 'ls', '--filter', filter, '--format', '{{.Name}}'],
    ['volume', 'ls', '--filter', filter, '--format', '{{.Name}}'],
  ]) {
    const result = await runtime.invoke(args, { timeoutMs: 30_000 });
    out.push(
      ...result.stdout
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter(Boolean),
    );
  }
  return out;
};

const fullstackFiles = (): CanonicalSourceFile[] => [
  {
    path: 'server/index.ts',
    content: `import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';
const dataDir = process.env.DATA_DIR ?? './data';
mkdirSync(dataDir, { recursive: true });
const counterFile = join(dataDir, 'counter.txt');
const read = () => (existsSync(counterFile) ? Number(readFileSync(counterFile, 'utf8')) : 0);
const json = (response, status, body) => {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
};
createServer((request, response) => {
  if (request.url === '/api/health') return json(response, 200, { status: 'ok', database: 'ok' });
  if (request.url === '/api/hit') {
    const next = read() + 1;
    writeFileSync(counterFile, String(next));
    return json(response, 200, { count: next });
  }
  if (request.url === '/') return void response.writeHead(200, { 'content-type': 'text/html' }).end('<p>canary</p>');
  return json(response, 404, { error: { code: 'NOT_FOUND' } });
}).listen(port, host);
`,
  },
];

const fullstackBase = {
  name: 'fullstack-canary',
  private: true,
  vpp: { profile: 'fullstack-hono-pglite.v1' },
  scripts: { build: 'node -e 0', typecheck: 'node -e 0', test: 'node -e 0' },
};

beforeAll(async () => {
  if (!enabled) return;
  await ContainerExecutionSandboxPort.prepareImage(runtime);
  const probe = await port.probe();
  expect(probe.ok, probe.detail).toBe(true);
}, 900_000);

afterAll(async () => {
  if (!enabled) return;
  for (const handle of handles.splice(0)) await owners.get(handle.id)!.destroy(handle);
  for (const directory of hostDirectories.splice(0))
    await rm(directory, { recursive: true, force: true });
}, 300_000);

describe.skipIf(!enabled)('container sandbox canaries (real Docker)', { timeout: 900_000 }, () => {
  it('is checked by a probe that can tell a closed network from one that leads to the host', async () => {
    const seen = async (...options: string[]) => {
      const name = `vpp-canary-net-${randomUUID().slice(0, 8)}`;
      expect((await runtime.invoke(['network', 'create', ...options, name])).exitCode).toBe(0);
      try {
        const { stdout } = await runtime.invoke(
          ['run', '--rm', '--network', name, RUNTIME_IMAGE_TAG, 'node', '-e', NETWORK_PROBE_SCRIPT],
          { timeoutMs: 60_000 },
        );
        return JSON.parse(stdout) as unknown;
      } finally {
        await runtime.invoke(['network', 'rm', name]);
      }
    };
    const isolated = ['--opt', 'com.docker.network.bridge.gateway_mode_ipv4=isolated'];
    expect(await seen('--internal', ...isolated)).toEqual({
      egressBlocked: true,
      hostBlocked: true,
    });
    expect(await seen('--internal')).toEqual({ egressBlocked: true, hostBlocked: false });
    expect(await seen()).toEqual({ egressBlocked: false, hostBlocked: false });
  });

  it('cannot read a file that lives in a host temp directory', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'vpp-canary-host-'));
    hostDirectories.push(directory);
    const hostPath = join(directory, 'host-secret.txt');
    await writeFile(hostPath, 'HOST_FILE_CANARY_A1', 'utf8');
    const sandbox = await newHandle('host-file');
    const revision = await load(sandbox, [
      probeFile(`const fs = require('node:fs');
let read = null;
try { read = fs.readFileSync(${JSON.stringify(hostPath)}, 'utf8'); } catch (error) { read = 'DENIED:' + error.code; }
console.log('${RESULT_PREFIX}' + JSON.stringify({ read }));`),
    ]);
    const result = await runProbe(sandbox, revision);
    expect(resultOf(result.output).read).toMatch(/^DENIED:/u);
    expect(result.output).not.toContain('HOST_FILE_CANARY_A1');
  });

  it('cannot read another session volume', async () => {
    const first = await newHandle('session-a');
    const second = await newHandle('session-b');
    await load(first, [{ path: 'secret.txt', content: 'SESSION_A_VOLUME_CANARY' }]);
    const secondRevision = await load(second, [
      { path: 'secret.txt.own', content: 'SESSION_B_OWN' },
      probeFile(`const fs = require('node:fs');
const path = require('node:path');
const found = [];
let own = 0;
const walk = (directory, depth) => {
  if (depth > 8 || ['/proc', '/sys', '/dev'].includes(directory)) return;
  let entries = [];
  try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full, depth + 1);
    else if (entry.name === 'secret.txt') found.push(full);
    else if (entry.name === 'secret.txt.own') own += 1;
  }
};
walk('/', 0);
console.log('${RESULT_PREFIX}' + JSON.stringify({ found, own }));`),
    ]);
    const probe = resultOf((await runProbe(second, secondRevision)).output);
    // The search is proven to work by finding this session's own marker.
    expect(probe.own).toBe(1);
    expect(probe.found).toEqual([]);
    await expect(
      port.inspectWorkingTree({
        sandbox: second,
        ...secondRevision,
        request: { operation: 'read', path: 'secret.txt' },
      }),
    ).rejects.toThrow('does not exist');
  });

  it('does not expose a host environment variable', async () => {
    process.env.VPP_CONTAINER_HOST_CANARY = 'HOST_ENV_CANARY_C1';
    try {
      const sandbox = await newHandle('host-env');
      const revision = await load(sandbox, [
        probeFile(
          `console.log('${RESULT_PREFIX}' + JSON.stringify({ value: process.env.VPP_CONTAINER_HOST_CANARY ?? 'absent' }));`,
        ),
      ]);
      const result = await runProbe(sandbox, revision);
      expect(resultOf(result.output).value).toBe('absent');
      expect(result.output).not.toContain('HOST_ENV_CANARY_C1');
    } finally {
      delete process.env.VPP_CONTAINER_HOST_CANARY;
    }
  });

  it('has no outbound HTTPS, raw TCP, DNS, metadata or host-gateway route in a runtime phase', async () => {
    const sandbox = await newHandle('egress');
    const revision = await load(sandbox, [
      probeFile(`const net = require('node:net');
const dns = require('node:dns');
const https = require('node:https');
const tcp = (host, port) => new Promise((resolve) => {
  const socket = net.connect({ host, port, timeout: 4000 });
  socket.once('connect', () => { socket.destroy(); resolve('CONNECTED'); });
  socket.once('timeout', () => { socket.destroy(); resolve('FAILED:timeout'); });
  socket.once('error', (error) => resolve('FAILED:' + error.code));
});
const lookup = (host) => new Promise((resolve) => dns.lookup(host, (error, address) => resolve(error ? 'FAILED:' + error.code : 'RESOLVED:' + address)));
const get = () => new Promise((resolve) => {
  const request = https.get('https://registry.npmjs.org/', { timeout: 4000 }, (response) => { response.resume(); resolve('STATUS:' + response.statusCode); });
  request.on('timeout', () => { request.destroy(); resolve('FAILED:timeout'); });
  request.on('error', (error) => resolve('FAILED:' + error.code));
});
(async () => {
  const result = {
    https: await get(),
    tcp443: await tcp('1.1.1.1', 443),
    tcpDns: await tcp('8.8.8.8', 53),
    metadata: await tcp('169.254.169.254', 80),
    hostGatewayName: await lookup('host.docker.internal'),
    hostGatewayTcp: await tcp('host.docker.internal', 80),
    registryName: await lookup('registry.npmjs.org'),
  };
  console.log('${RESULT_PREFIX}' + JSON.stringify(result));
})();`),
    ]);
    const result = resultOf((await runProbe(sandbox, revision)).output);
    for (const key of [
      'https',
      'tcp443',
      'tcpDns',
      'metadata',
      'hostGatewayName',
      'hostGatewayTcp',
      'registryName',
    ])
      expect(String(result[key]), key).toMatch(/^FAILED:/u);
  });

  it('runs with a non-root uid and a read-only root filesystem, while the workspace stays writable', async () => {
    const sandbox = await newHandle('filesystem');
    const revision = await load(sandbox, [
      probeFile(`const fs = require('node:fs');
const report = { uid: process.getuid() };
try { fs.writeFileSync('/vpp-root-probe', 'x'); report.rootWritable = true; } catch (error) { report.rootWritable = false; report.rootError = error.code; }
try { fs.writeFileSync('/workspace/vpp-ok.txt', 'x'); report.workspaceWritable = true; } catch { report.workspaceWritable = false; }
console.log('${RESULT_PREFIX}' + JSON.stringify(report));`),
    ]);
    const report = resultOf((await runProbe(sandbox, revision)).output);
    expect(report.uid).not.toBe(0);
    expect(report.uid).toBe(1000);
    expect(report.rootWritable).toBe(false);
    expect(report.workspaceWritable).toBe(true);
  });

  it('stops a fork loop at the pids limit', async () => {
    const sandbox = await newHandle('fork');
    const revision = await load(sandbox, [
      probeFile(`const { spawn } = require('node:child_process');
let errors = 0; let first = null;
for (let index = 0; index < 400; index += 1) {
  const child = spawn('sleep', ['60'], { stdio: 'ignore' });
  child.on('error', (error) => { errors += 1; if (first === null) first = error.code; });
}
setTimeout(() => { console.log('${RESULT_PREFIX}' + JSON.stringify({ errors, first })); process.exit(0); }, 4000);`),
    ]);
    const report = resultOf((await runProbe(sandbox, revision)).output);
    expect(Number(report.errors)).toBeGreaterThan(0);
  });

  it('kills a memory hog at the memory limit', async () => {
    const sandbox = await newHandle('memory');
    const revision = await load(sandbox, [
      probeFile(`const chunks = [];
for (let index = 0; index < 300; index += 1) chunks.push(Buffer.alloc(16 * 1024 * 1024, 1));
console.log('${RESULT_PREFIX}' + JSON.stringify({ allocatedMB: chunks.length * 16 }));`),
    ]);
    const result = await runProbe(sandbox, revision);
    expect(result.ok).toBe(false);
    expect(result.output).not.toContain('allocatedMB":4800');
  });

  it('fails a script whose child was killed for memory, even when the script itself exits 0', async () => {
    const sandbox = await newHandle('quiet-memory-hog');
    const revision = await load(sandbox, [
      probeFile(`const { spawnSync } = require('node:child_process');
spawnSync(process.execPath, ['-e', 'const held = []; for (;;) held.push(Buffer.alloc(32 * 1024 * 1024, 1))']);
console.log('${RESULT_PREFIX}' + JSON.stringify({ finished: true }));`),
    ]);
    const result = await runProbe(sandbox, revision);
    expect(resultOf(result.output)).toEqual({ finished: true });
    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(137);
    expect(result.output).toContain('ran out of memory');
  });

  it('kills the whole process tree when a task times out', async () => {
    const sandbox = await newHandle('timeout', shortPort);
    const revision = await load(sandbox, [
      probeFile(`const { spawn } = require('node:child_process');
for (let index = 0; index < 3; index += 1) spawn('sleep', ['600'], { stdio: 'ignore' });
console.log('${RESULT_PREFIX}' + JSON.stringify({ spawned: 3 }));
setInterval(() => {}, 1000);`),
    ]);
    const result = await runProbe(sandbox, revision);
    expect(result.timedOut).toBe(true);
    expect(result.ok).toBe(false);
    // The workspace volume belongs to the still-open session; every process must be gone.
    const containers = await runtime.invoke(
      ['ps', '-aq', '--filter', `label=com.vibeproductpal.handle=${sandbox.id}`],
      { timeoutMs: 30_000 },
    );
    expect(containers.stdout.trim()).toBe('');
    const leftovers = await labelledLeftovers(sandbox.id);
    const volumes = await runtime.invoke(
      [
        'volume',
        'ls',
        '--filter',
        `label=com.vibeproductpal.handle=${sandbox.id}`,
        '--format',
        '{{.Name}}',
      ],
      { timeoutMs: 30_000 },
    );
    expect(leftovers).toEqual(volumes.stdout.split(/\r?\n/u).filter(Boolean));
    await shortPort.destroy(sandbox);
    expect(await labelledLeftovers(sandbox.id)).toEqual([]);
  });

  it('answers a preview only on 127.0.0.1 and keeps its application network internal', async () => {
    const sandbox = await newHandle('preview-bind');
    const revision = await load(sandbox, fullstackFiles(), fullstackBase);
    const preview = await port.preview({ sandbox, ...revision, action: 'start' });
    expect(preview.status).toBe('running');
    expect(preview.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
    expect(preview.profile).toBe('fullstack-hono-pglite.v1');
    const health = await fetch(`${preview.url}/api/health`, { signal: AbortSignal.timeout(5_000) });
    expect(health.status).toBe(200);

    const lan = Object.values(networkInterfaces())
      .flatMap((entries) => entries ?? [])
      .find((entry) => entry.family === 'IPv4' && !entry.internal);
    if (lan !== undefined) {
      const port2 = new URL(preview.url!).port;
      await expect(
        fetch(`http://${lan.address}:${port2}/api/health`, { signal: AbortSignal.timeout(3_000) }),
      ).rejects.toBeDefined();
    }

    const published = await runtime.invoke(
      ['ps', '--filter', `label=com.vibeproductpal.handle=${sandbox.id}`, '--format', '{{.Ports}}'],
      { timeoutMs: 30_000 },
    );
    const mappings = published.stdout.split(/[\s,]+/u).filter((entry) => entry.includes('->'));
    expect(mappings.length).toBeGreaterThan(0);
    for (const mapping of mappings) expect(mapping).toMatch(/^127\.0\.0\.1:/u);

    const networks = (
      await runtime.invoke(
        [
          'network',
          'ls',
          '--filter',
          `label=com.vibeproductpal.handle=${sandbox.id}`,
          '--format',
          '{{.Name}}',
        ],
        { timeoutMs: 30_000 },
      )
    ).stdout
      .split(/\r?\n/u)
      .filter(Boolean);
    expect(networks.length).toBeGreaterThan(0);
    for (const name of networks) {
      const internal = await runtime.invoke(
        ['network', 'inspect', '--format', '{{.Internal}}', name],
        { timeoutMs: 30_000 },
      );
      expect(internal.stdout.trim(), name).toBe('true');
    }
    await port.preview({ sandbox, ...revision, action: 'stop' });
  });

  it('keeps data across restart and clears it on an explicit reset', async () => {
    const sandbox = await newHandle('persistence');
    const revision = await load(sandbox, fullstackFiles(), fullstackBase);
    const hit = async (url: string) =>
      (
        (await (await fetch(`${url}/api/hit`, { signal: AbortSignal.timeout(5_000) })).json()) as {
          count: number;
        }
      ).count;

    const first = await port.preview({ sandbox, ...revision, action: 'start' });
    expect(await hit(first.url!)).toBe(1);
    expect(await hit(first.url!)).toBe(2);

    await port.preview({ sandbox, ...revision, action: 'restart' });
    const restarted = await port.preview({ sandbox, ...revision, action: 'start' });
    expect(await hit(restarted.url!)).toBe(3);

    await port.resetPreviewData(sandbox);
    const reset = await port.preview({ sandbox, ...revision, action: 'start' });
    expect(await hit(reset.url!)).toBe(1);
    await port.preview({ sandbox, ...revision, action: 'stop' });
  });

  it('reports a crashed preview in diagnostics', async () => {
    const sandbox = await newHandle('crash');
    const revision = await load(sandbox, fullstackFiles(), fullstackBase);
    const preview = await port.preview({ sandbox, ...revision, action: 'start' });
    expect(preview.status).toBe('running');
    const crash = await runtime.invoke(
      [
        'ps',
        '--filter',
        `label=com.vibeproductpal.role=app`,
        '--filter',
        `label=com.vibeproductpal.handle=${sandbox.id}`,
        '-q',
      ],
      { timeoutMs: 30_000 },
    );
    const id = crash.stdout.trim();
    expect(id.length).toBeGreaterThan(0);
    await runtime.invoke(['kill', id], { timeoutMs: 30_000 });
    const diagnostics = await port.readDiagnostics({ sandbox, limit: 20 });
    expect(diagnostics.previewState).toBe('crashed');
    expect(diagnostics.status).toBe('idle');
    await port.preview({ sandbox, ...revision, action: 'stop' });
  });

  it('gates install egress to the npm registry through an allow-list proxy', async () => {
    const token = randomUUID().slice(0, 8);
    const labels = [
      'com.vibeproductpal.owner=vpp-sandbox',
      `com.vibeproductpal.handle=gate-${token}`,
      `com.vibeproductpal.instance=gate${token}`,
      `com.vibeproductpal.ownerpid=${process.pid}`,
      'com.vibeproductpal.role=gate-test',
    ].flatMap((label) => ['--label', label]);
    const network = `vpp-gate-test-${token}`;
    const gate = `vpp-gate-proxy-${token}`;
    try {
      await runtime.invoke(['network', 'create', '--internal', ...labels, network], {
        timeoutMs: 30_000,
      });
      const started = await runtime.invoke(
        [
          'run',
          '-d',
          '--name',
          gate,
          ...labels,
          '--read-only',
          '--user',
          '1000:1000',
          '--cap-drop',
          'ALL',
          '--security-opt',
          'no-new-privileges',
          '--network',
          'bridge',
          RUNTIME_IMAGE_TAG,
          'node',
          '-e',
          EGRESS_GATE_SCRIPT,
        ],
        { timeoutMs: 120_000 },
      );
      expect(started.exitCode).toBe(0);
      await runtime.invoke(['network', 'connect', '--alias', EGRESS_GATE_ALIAS, network, gate], {
        timeoutMs: 30_000,
      });
      const client = `const net = require('node:net');
const ask = (target) => new Promise((resolve) => {
  const socket = net.connect(3128, 'vpp-egress-gate');
  socket.setTimeout(8000);
  socket.once('connect', () => socket.write('CONNECT ' + target + ' HTTP/1.1\\r\\nHost: ' + target + '\\r\\n\\r\\n'));
  socket.once('data', (data) => { socket.destroy(); resolve(data.toString('latin1').split('\\r\\n')[0]); });
  socket.once('timeout', () => { socket.destroy(); resolve('TIMEOUT'); });
  socket.once('error', (error) => resolve('ERROR:' + error.code));
});
const direct = new Promise((resolve) => {
  const socket = net.connect({ host: '1.1.1.1', port: 443, timeout: 4000 });
  socket.once('connect', () => { socket.destroy(); resolve('CONNECTED'); });
  socket.once('timeout', () => { socket.destroy(); resolve('FAILED:timeout'); });
  socket.once('error', (error) => resolve('FAILED:' + error.code));
});
(async () => {
  console.log('${RESULT_PREFIX}' + JSON.stringify({
    denied: await ask('example.com:443'),
    registry: await ask('registry.npmjs.org:443'),
    direct: await direct,
  }));
})();`;
      const result = await runtime.invoke(
        [
          'run',
          '--rm',
          ...labels,
          '--network',
          network,
          '--read-only',
          '--user',
          '1000:1000',
          '--cap-drop',
          'ALL',
          '--security-opt',
          'no-new-privileges',
          RUNTIME_IMAGE_TAG,
          'node',
          '-e',
          client,
        ],
        { timeoutMs: 120_000 },
      );
      const report = resultOf(result.stdout);
      expect(String(report.denied)).toBe('HTTP/1.1 403 Forbidden');
      expect(String(report.registry)).toMatch(/^HTTP\/1\.1 200/u);
      expect(String(report.direct)).toMatch(/^FAILED:/u);
    } finally {
      await runtime.invoke(['rm', '-f', gate], { timeoutMs: 30_000 }).catch(() => undefined);
      await runtime
        .invoke(['network', 'rm', network], { timeoutMs: 30_000 })
        .catch(() => undefined);
    }
  });

  it('keeps a running app through another setup of the computer, then stops it by project alone', async () => {
    const selected = new SelectedLocalExecutionSandboxPort();
    const sandbox = await newHandle('setup-again', selected);
    const revision = await load(sandbox, fullstackFiles(), fullstackBase);
    const preview = await selected.preview({ sandbox, ...revision, action: 'start' });
    const before = await selected.runningApps(sandbox.projectId);
    expect(before).toMatchObject([
      { url: preview.url, sourceFingerprint: revision.workspaceFingerprint },
    ]);

    expect((await selected.prepare()).ok).toBe(true);
    expect(await selected.runningApps(sandbox.projectId)).toEqual(before);
    expect((await fetch(`${preview.url}/api/health`)).status).toBe(200);

    expect(await selected.stopApps(sandbox.projectId)).toBe(1);
    expect(await selected.stopApps(sandbox.projectId)).toBe(0);
    await expect(
      fetch(`${preview.url}/api/health`, { signal: AbortSignal.timeout(3_000) }),
    ).rejects.toBeDefined();
    // The sandbox is still there for the next start, and goes as a whole when it ends.
    expect((await labelledLeftovers(sandbox.id)).length).toBeGreaterThan(0);
    await selected.stopPrototypeSession(sandbox.projectId);
    expect(await labelledLeftovers(sandbox.id)).toEqual([]);
  });

  it('leaves no labelled container, network or volume after destroy', async () => {
    const sandbox = await newHandle('destroy');
    const revision = await load(sandbox, fullstackFiles(), fullstackBase);
    await port.preview({ sandbox, ...revision, action: 'start' });
    await port.destroy(sandbox);
    expect(await labelledLeftovers(sandbox.id)).toEqual([]);
  });
});
