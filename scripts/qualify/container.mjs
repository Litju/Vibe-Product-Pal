/**
 * Where the qualifier runs code it did not write. Install, scripts and the server run in
 * containers with no host path, no credential, no capability and no way out except, during
 * install, the npm registry. The evaluator stays outside and reaches the app through one
 * loopback port. When no Linux container engine is available nothing runs at all: there is
 * no fallback to processes on this computer.
 *
 * The image and the two small network helpers are the product's own, because they are fixed
 * scripts with nothing of the judged repository in them. The rest is written separately.
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EGRESS_GATE_ALIAS,
  EGRESS_GATE_PORT,
  EGRESS_GATE_SCRIPT,
  PREVIEW_FORWARDER_PORT,
  PREVIEW_FORWARDER_SCRIPT,
  RUNTIME_DOCKERFILE,
  RUNTIME_IMAGE_TAG,
  SANDBOX_BASE_IMAGE,
} from '../../packages/infrastructure/src/container-assets.ts';
import { Trouble } from './outcome.mjs';
import { sleep } from './process.mjs';

export const POSTGRES_IMAGE = 'postgres:18.7-alpine';
const LABEL = 'com.vibeproductpal.qualify';
/** The process a run belongs to, so what a killed run left can be told from a run in progress. */
const OWNER = 'com.vibeproductpal.qualify.pid';
/** Process ids mean something only on the computer they are from; an engine can be shared. */
const HOST = createHash('sha256')
  .update(`${hostname()}:${process.platform}`)
  .digest('hex')
  .slice(0, 12);
const USER = '1000:1000';
const OUTPUT_LIMIT = 256 * 1024;

export class IsolationUnavailable extends Error {}
/** The container engine did not do what it was asked. The judged app has no part in that. */
class EngineTrouble extends Trouble {}

/** Only what the Docker client itself needs. Nothing here is ever passed to a container. */
const clientEnv = () =>
  Object.fromEntries(
    [
      'PATH',
      'PATHEXT',
      'SystemRoot',
      'SYSTEMROOT',
      'USERPROFILE',
      'HOME',
      'ProgramData',
      'LOCALAPPDATA',
      'APPDATA',
      'XDG_RUNTIME_DIR',
      'DOCKER_HOST',
      'DOCKER_CONFIG',
      'DOCKER_CONTEXT',
      'DOCKER_TLS_VERIFY',
      'DOCKER_CERT_PATH',
    ]
      .filter((key) => process.env[key] !== undefined)
      .map((key) => [key, process.env[key]]),
  );

/** One Docker client call: an argument list, never a shell. */
export const docker = (args, { stdin, timeoutMs = 180_000 } = {}) =>
  new Promise((resolve) => {
    const child = spawn('docker', args, { env: clientEnv(), windowsHide: true });
    const kept = { stdout: '', stderr: '' };
    let timedOut = false;
    // The end of long output is what explains a failure, so that is the part that is kept.
    for (const name of ['stdout', 'stderr'])
      child[name].on('data', (chunk) => {
        kept[name] = (kept[name] + chunk.toString('utf8')).slice(-OUTPUT_LIMIT);
      });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    const finish = (exitCode, extra = '') => {
      clearTimeout(timer);
      resolve({ exitCode, timedOut, ...kept, output: `${kept.stdout}${kept.stderr}${extra}` });
    };
    child.on('error', (error) => finish(-1, error.message));
    child.on('close', (code) => finish(code ?? -1));
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
  });

const must = async (args, options) => {
  const result = await docker(args, options);
  if (result.exitCode !== 0 || result.timedOut)
    throw new EngineTrouble(
      `docker ${args.slice(0, 2).join(' ')} ${result.timedOut ? 'did not answer in time' : 'failed'}: ${result.output.slice(-400)}`,
    );
  return result.stdout.trim();
};

/**
 * What the engine itself says about a container. An app can print any text and exit with any
 * code, so neither tells whether the engine gave way; only this does.
 */
const stateOf = async (name) => {
  const text = await must(['inspect', '--type', 'container', '--format', '{{json .State}}', name], {
    timeoutMs: 30_000,
  });
  try {
    const state = JSON.parse(text);
    if (typeof state.Running === 'boolean' && Number.isInteger(state.ExitCode)) return state;
  } catch {
    // Reported below.
  }
  throw new EngineTrouble(`docker inspect gave no state: ${text.slice(-200)}`);
};

/* A tar archive owned by the container's user, so no host folder is ever mounted. */
const tarHeader = (name, size, directory) => {
  const header = Buffer.alloc(512);
  let [base, prefix] = [name, ''];
  if (Buffer.byteLength(name) > 100) {
    const cut = [...name.matchAll(/\//g)]
      .map(({ index }) => index)
      .find((index) => Buffer.byteLength(name.slice(index + 1)) <= 100);
    if (cut === undefined || cut > 155) throw new Error(`path is too long to copy: ${name}`);
    [base, prefix] = [name.slice(cut + 1), name.slice(0, cut)];
  }
  const octal = (value, at, length) =>
    header.write(`${value.toString(8).padStart(length - 1, '0')}\0`, at, 'ascii');
  header.write(base, 0, 'utf8');
  octal(directory ? 0o755 : 0o644, 100, 8);
  octal(1000, 108, 8);
  octal(1000, 116, 8);
  octal(size, 124, 12);
  octal(0, 136, 12);
  header.fill(' ', 148, 156);
  header.write(directory ? '5' : '0', 156, 'ascii');
  header.write('ustar\x0000', 257, 'ascii');
  header.write(prefix, 345, 'utf8');
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return header;
};
/** Whether the archive format has room for this path. */
export const canArchive = (path) => {
  try {
    return tarHeader(path, 0, false) !== null;
  } catch {
    return false;
  }
};
export const tarOf = (files) => {
  const blocks = [];
  const directories = new Set();
  for (const [path] of files)
    for (let at = path.indexOf('/'); at > 0; at = path.indexOf('/', at + 1))
      directories.add(path.slice(0, at + 1));
  for (const directory of [...directories].sort()) blocks.push(tarHeader(directory, 0, true));
  for (const [path, bytes] of files)
    blocks.push(
      tarHeader(path, bytes.length, false),
      bytes,
      Buffer.alloc((512 - (bytes.length % 512)) % 512),
    );
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
};

/** Reports what the kernel really allows, from inside a container started like the app's. */
const PROBE = `
const fs = require('node:fs'), net = require('node:net'), dns = require('node:dns');
const reach = (host, port) => new Promise((done) => {
  const socket = net.connect({ host, port });
  const end = (ok) => { socket.destroy(); done(ok); };
  socket.setTimeout(4000, () => end(false));
  socket.once('connect', () => end(true));
  socket.once('error', (error) => end(error.code === 'ECONNREFUSED'));
});
const readable = (path) => { try { return fs.readFileSync(path, 'utf8'); } catch { return null; } };
const writable = (path) => { try { fs.writeFileSync(path, 'x'); return true; } catch { return false; } };
(async () => {
  const status = readable('/proc/self/status') ?? '';
  const field = (name) => new RegExp('^' + name + ':\\\\s*(\\\\S+)', 'm').exec(status)?.[1];
  const gateway = (readable('/proc/net/route') ?? '').split('\\n').slice(1).map((l) => l.split('\\t'))
    .filter((c) => c[1] === '00000000').length;
  const token = process.argv[1], paths = JSON.parse(process.argv[2]);
  const resolved = await new Promise((done) => dns.lookup('registry.npmjs.org', (error) => done(!error)));
  console.log(JSON.stringify({
    uid: process.getuid(), capabilities: field('CapEff'), noNewPrivileges: field('NoNewPrivs'),
    rootWritable: writable('/canary') || writable('/usr/canary'),
    internet: await reach('1.1.1.1', 443), names: resolved, defaultRoutes: gateway,
    host: await reach('host.docker.internal', 445) || await reach('host.docker.internal', 80),
    engineSocket: fs.existsSync('/var/run/docker.sock') || fs.existsSync('/run/docker.sock'),
    canary: paths.some((path) => (readable(path) ?? '').includes(token))
      || JSON.stringify(process.env).includes(token),
    environment: Object.keys(process.env).sort(),
    mounts: (readable('/proc/self/mountinfo') ?? '').split('\\n').filter(Boolean)
      .map((line) => line.split(' ')[4]).filter((path) => !/^\\/(proc|sys|dev)(\\/|$)/.test(path)),
  }));
})();`;

/**
 * Hashes the files the evaluator put in the workspace, read-only and outside the app's reach. A
 * script of the app may have left files here that cannot be read, or very many: that is a change
 * to report, so nothing it left may stop the report.
 */
const HASHES = `
const fs = require('node:fs'), crypto = require('node:crypto'), path = require('node:path');
const out = {};
let room = 200000;
const note = (name, value) => { room -= name.length * 3 + 80; if (room > 0) out[name] = value; else out['(more files)'] = 'not listed'; };
const visit = (dir) => {
  let entries;
  try { entries = fs.readdirSync(path.join('/workspace', dir), { withFileTypes: true }); }
  catch { return note(dir + '/', 'unreadable'); }
  for (const entry of entries) {
    if (room <= 0) return;
    const name = dir === '' ? entry.name : dir + '/' + entry.name;
    const full = path.join('/workspace', name);
    if (dir === '' && ['node_modules', 'dist', 'data'].includes(name)) continue;
    if (entry.isDirectory()) { visit(name); continue; }
    let value = 'not a file';
    try {
      if (entry.isFile()) value = fs.statSync(full).size > 33554432 ? 'too large'
        : crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    } catch { value = 'unreadable'; }
    note(name, value);
  }
};
visit(''); process.stdout.write(JSON.stringify(out));`;

/** Asks the registry for a sign of life, through the same gate the install uses. */
const REGISTRY_PROBE = `
const net = require('node:net'), tls = require('node:tls');
const gate = new URL(process.env.HTTPS_PROXY), host = 'registry.npmjs.org';
const ask = () => new Promise((done) => {
  const socket = net.connect(Number(gate.port), gate.hostname);
  const end = (ok) => { socket.destroy(); done(ok); };
  socket.setTimeout(15000, () => end(false));
  socket.on('error', () => end(false));
  socket.on('close', () => done(false));
  socket.once('connect', () => socket.write('CONNECT ' + host + ':443 HTTP/1.1\\r\\nHost: ' + host + ':443\\r\\n\\r\\n'));
  socket.once('data', (answer) => {
    if (!/^HTTP\\/1\\.[01] 200/.test(answer.toString('latin1'))) return end(false);
    const secure = tls.connect({ socket, servername: host });
    secure.on('error', () => end(false));
    secure.once('secureConnect', () => secure.write('GET /pnpm/latest HTTP/1.1\\r\\nHost: ' + host + '\\r\\nConnection: close\\r\\n\\r\\n'));
    secure.once('data', (reply) => end(/^HTTP\\/1\\.[01] 200/.test(reply.toString('latin1'))));
  });
});
ask().then((ok) => process.exit(ok ? 0 : 1));`;

/** Fails a script when the kernel killed any of its processes for memory, even if it exits 0. */
const SCRIPT = [
  'pnpm run "$1"; code=$?',
  'if grep -hs "^oom_kill " /sys/fs/cgroup/memory.events | grep -qv " 0$"; then',
  'echo "Part of the script was stopped for using too much memory." >&2; code=137; fi',
  'exit "$code"',
].join('\n');

const APP_ENV = { HOME: '/tmp', TMPDIR: '/tmp', XDG_CACHE_HOME: '/tmp', CI: '1', NO_COLOR: '1' };

export class QualifierSandbox {
  constructor() {
    this.id = randomBytes(6).toString('hex');
    this.prefix = `vpp-qualify-${this.id}`;
    this.network = `${this.prefix}-net`;
    this.server = null;
    this.postgres = null;
    this.serial = 0;
    this.interrupted = () => {
      void this.close().finally(() => process.exit(130));
    };
  }

  /** Checks for an engine and the pinned image, building the image if needed. Never falls back. */
  static async open() {
    const engine = await docker(['version', '--format', '{{.Server.Os}}'], { timeoutMs: 20_000 });
    if (engine.exitCode !== 0 || engine.stdout.trim() !== 'linux')
      throw new IsolationUnavailable(
        'No Linux container engine answered. The repository was not run: this check never runs generated code directly on the computer.',
      );
    const image = await docker(['image', 'inspect', '--format', '{{.Id}}', RUNTIME_IMAGE_TAG]);
    if (image.exitCode !== 0) {
      await must(['pull', SANDBOX_BASE_IMAGE], { timeoutMs: 600_000 });
      const context = await mkdtemp(join(tmpdir(), 'vpp-qualify-image-'));
      try {
        await writeFile(join(context, 'Dockerfile'), RUNTIME_DOCKERFILE);
        await must(['build', '--tag', RUNTIME_IMAGE_TAG, context], { timeoutMs: 900_000 });
      } finally {
        await rm(context, { recursive: true, force: true });
      }
    }
    await QualifierSandbox.removeAbandoned();
    const sandbox = new QualifierSandbox();
    process.once('SIGINT', sandbox.interrupted);
    process.once('SIGTERM', sandbox.interrupted);
    try {
      for (const name of ['work', 'claims', 'data', 'cache'])
        await must(['volume', 'create', ...sandbox.label(), sandbox.volume(name)]);
      // `isolated` leaves the bridge without an address, so there is no gateway to the engine's host.
      await must([
        'network',
        'create',
        '--internal',
        '--opt',
        'com.docker.network.bridge.gateway_mode_ipv4=isolated',
        ...sandbox.label(),
        sandbox.network,
      ]);
      sandbox.image = await must(['image', 'inspect', '--format', '{{.Id}}', RUNTIME_IMAGE_TAG]);
    } catch (error) {
      await sandbox.close().catch(() => {});
      throw error;
    }
    return sandbox;
  }

  /** Removes what earlier runs left when they were killed. A run whose process lives is kept. */
  static async removeAbandoned() {
    const gone = (owner) => {
      const pid = owner.startsWith(`${HOST}-`) ? owner.slice(HOST.length + 1) : '';
      if (!/^[1-9][0-9]*$/.test(pid)) return false;
      try {
        process.kill(Number(pid), 0);
        return false;
      } catch (error) {
        return error.code === 'ESRCH';
      }
    };
    const format = ['--filter', `label=${OWNER}`, '--format', `{{.Label "${OWNER}"}} {{.`];
    for (const [list, field, remove] of [
      [['ps', '-a'], 'ID}}', ['rm', '-f', '-v']],
      [['network', 'ls'], 'ID}}', ['network', 'rm']],
      [['volume', 'ls'], 'Name}}', ['volume', 'rm', '-f']],
    ]) {
      const found = await docker([...list, ...format.slice(0, -1), format.at(-1) + field]);
      const left = found.stdout
        .split(/\r?\n/)
        .map((line) => line.trim().split(' '))
        .filter(([pid, name]) => name && gone(pid))
        .map(([, name]) => name);
      if (left.length > 0) await docker([...remove, ...left]);
    }
  }

  label() {
    return ['--label', `${LABEL}=${this.id}`, '--label', `${OWNER}=${HOST}-${process.pid}`];
  }
  volume(name) {
    return `${this.prefix}-${name}`;
  }

  /** The containment contract. Every container that runs the repository's code uses it. */
  flags({ name, network, volumes = [], env = {}, memory = '2g', cpus = '2', pids = 256, tmp }) {
    return [
      '--name',
      name,
      ...this.label(),
      '--init',
      '--read-only',
      '--user',
      USER,
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--pids-limit',
      String(pids),
      '--memory',
      memory,
      '--memory-swap',
      memory,
      '--cpus',
      cpus,
      '--log-opt',
      'max-size=5m',
      '--log-opt',
      'max-file=2',
      '--tmpfs',
      `/tmp:rw,noexec,nosuid,nodev,size=${tmp ?? '512m'}`,
      '--network',
      network,
      '--workdir',
      '/workspace',
      ...volumes.flatMap((volume) => ['-v', volume]),
      ...Object.entries(env).flatMap(([key, value]) => ['-e', `${key}=${value}`]),
    ];
  }

  name(role) {
    this.serial += 1;
    return `${this.prefix}-${role}-${this.serial}`;
  }

  /**
   * Runs one container to its end. The result counts only when the engine confirms that the
   * container ran and ended as its client says; anything else is trouble, not the command's failure.
   */
  async run(role, spec, command, timeoutMs) {
    const name = this.name(role);
    const result = await docker(
      ['run', ...this.flags({ ...spec, name }), RUNTIME_IMAGE_TAG, ...command],
      { timeoutMs },
    );
    try {
      const state = await stateOf(name).catch((error) => {
        throw new EngineTrouble(`${error.message}; docker run said: ${result.output.slice(-300)}`);
      });
      if (result.timedOut && state.Running)
        return {
          ...result,
          exitCode: -1,
          output: `${result.output}\nstopped after ${timeoutMs} ms`,
        };
      if (result.timedOut || state.Status !== 'exited' || state.ExitCode !== result.exitCode)
        throw new EngineTrouble(
          `docker run ended with ${result.exitCode}, but the container is ${state.Status} with ${state.ExitCode}: ${result.output.slice(-300)}`,
        );
      return result;
    } finally {
      await docker(['rm', '-f', '-v', name]);
    }
  }

  /** Runs a command of the evaluator's own. The app has no part in it, so it has to work. */
  async runOwn(role, spec, command, timeoutMs) {
    const result = await this.run(role, spec, command, timeoutMs);
    if (result.exitCode !== 0)
      throw new EngineTrouble(
        `the ${role} container ended with ${result.exitCode}: ${result.output.slice(-300)}`,
      );
    return result;
  }

  /** Copies the inventory into the workspace. Contents travel through the engine, not a mount. */
  async load(files) {
    this.expected = new Map(
      files.map(([path, bytes]) => [path, createHash('sha256').update(bytes).digest('hex')]),
    );
    const archive = tarOf(files);
    for (const target of ['work', 'claims']) {
      const name = this.name('load');
      await must([
        'create',
        '--name',
        name,
        ...this.label(),
        '--network',
        'none',
        '-v',
        `${this.volume(target)}:/workspace`,
        RUNTIME_IMAGE_TAG,
        'true',
      ]);
      await must(['cp', '-', `${name}:/workspace`], { stdin: archive, timeoutMs: 120_000 });
      await must(['rm', '-f', name]);
    }
  }

  /**
   * Proves the boundary before any generated code runs, with a planted secret on this computer
   * and in this process. The same probe is first run without isolation, because a probe that
   * cannot see an open network proves nothing by reporting a closed one.
   */
  async checkIsolation() {
    const token = randomBytes(16).toString('hex');
    const folder = await mkdtemp(join(tmpdir(), 'vpp-canary-'));
    const file = join(folder, 'canary.txt');
    const planted = `VPP_CANARY_${this.id}`;
    await writeFile(file, token);
    process.env[planted] = token;
    const unix = file.replaceAll('\\', '/');
    const drive = /^([A-Za-z]):(.*)$/.exec(unix);
    const paths = [
      unix,
      ...(drive === null
        ? []
        : ['/mnt', '/host_mnt', '/run/desktop/mnt/host'].map(
            (root) => `${root}/${drive[1].toLowerCase()}${drive[2]}`,
          )),
    ];
    const probe = ['node', '-e', PROBE, token, JSON.stringify(paths)];
    const parse = ({ stdout, output }) => {
      try {
        return JSON.parse(stdout.trim().split('\n').at(-1));
      } catch {
        throw new EngineTrouble(`the isolation probe gave no report: ${output.slice(-300)}`);
      }
    };
    try {
      const open = parse(
        await docker(
          [
            'run',
            '--rm',
            '--name',
            this.name('control'),
            ...this.label(),
            '--user',
            '0',
            '-e',
            `VPP_CONTROL=${token}`,
            RUNTIME_IMAGE_TAG,
            ...probe,
          ],
          { timeoutMs: 60_000 },
        ),
      );
      const problems = [];
      if (!open.internet || !open.names || !open.rootWritable || !open.canary)
        problems.push('the probe did not see an open container as open, so it proves nothing');
      const spec = this.appSpec({});
      const report = parse(await this.runOwn('probe', spec, probe, 60_000));
      const allowed = new Set([...Object.keys(spec.env), ...IMAGE_ENV]);
      const mounts = new Set(['/', '/tmp', '/workspace', '/data', ...ENGINE_MOUNTS]);
      if (report.uid === 0) problems.push('it runs as root');
      if (!/^0+$/.test(report.capabilities ?? 'x')) problems.push('it keeps capabilities');
      if (report.noNewPrivileges !== '1') problems.push('it can gain privileges');
      if (report.rootWritable) problems.push('its root file system can be written');
      if (report.internet || report.names || report.defaultRoutes > 0)
        problems.push('it reaches the internet');
      if (report.host) problems.push('it reaches this computer');
      if (report.engineSocket) problems.push('it reaches the container engine');
      if (report.canary) problems.push('it read a planted secret');
      const strayEnv = report.environment.filter((key) => !allowed.has(key));
      if (strayEnv.length > 0) problems.push(`unexpected environment: ${strayEnv.join(', ')}`);
      const strayMounts = report.mounts.filter((path) => !mounts.has(path));
      if (strayMounts.length > 0) problems.push(`unexpected mounts: ${strayMounts.join(', ')}`);
      return { problems, report };
    } finally {
      delete process.env[planted];
      await rm(folder, { recursive: true, force: true });
    }
  }

  /** Installs from the lock file. The gate is the only way out and allows only the registry. */
  async install() {
    const network = `${this.prefix}-egress`;
    const gate = this.name('gate');
    await must(['network', 'create', '--internal', ...this.label(), network]);
    try {
      await must([
        'run',
        '-d',
        ...this.flags({ name: gate, network: 'bridge', memory: '128m', cpus: '0.5', pids: 64 }),
        RUNTIME_IMAGE_TAG,
        'node',
        '-e',
        EGRESS_GATE_SCRIPT,
      ]);
      await must(['network', 'connect', '--alias', EGRESS_GATE_ALIAS, network, gate]);
      const spec = {
        network,
        pids: 512,
        env: {
          ...APP_ENV,
          HOME: '/cache/home',
          HTTPS_PROXY: `http://${EGRESS_GATE_ALIAS}:${EGRESS_GATE_PORT}`,
          npm_config_store_dir: '/cache/store',
          npm_config_update_notifier: 'false',
        },
      };
      const installIn = (target) =>
        this.run(
          'install',
          {
            ...spec,
            volumes: [`${this.volume(target)}:/workspace`, `${this.volume('cache')}:/cache`],
          },
          [
            'pnpm',
            'install',
            '--frozen-lockfile',
            '--ignore-scripts',
            '--ignore-pnpmfile',
            '--store-dir=/cache/store',
          ],
          600_000,
        );
      let last;
      for (const target of ['work', 'claims']) {
        last = await installIn(target);
        if (last.exitCode === 0) continue;
        // The repository can make an install look like an outage, for example with an .npmrc.
        // So the evaluator asks the registry itself, and an outage that ended gets a second try.
        const alive = await this.run('registry', spec, ['node', '-e', REGISTRY_PROBE], 60_000);
        if (alive.exitCode !== 0)
          throw new EngineTrouble(`the npm registry cannot be reached: ${last.output.slice(-300)}`);
        last = await installIn(target);
        if (last.exitCode !== 0) return last;
      }
      return last;
    } finally {
      await docker(['rm', '-f', gate]);
      await docker(['network', 'rm', network]);
    }
  }

  /**
   * Runs one package script. Scripts that only make a claim (`typecheck`, `test`) get their own
   * copy of the workspace, so nothing they do can change the app that is then judged.
   */
  script(script, { claim = false, env = {}, network = 'none', timeoutMs = 600_000 } = {}) {
    return this.run(
      script.replace(/[^a-z0-9]/gi, '-'),
      {
        network,
        volumes: [
          `${this.volume(claim ? 'claims' : 'work')}:/workspace`,
          ...(claim ? [] : [`${this.volume('data')}:/data`]),
        ],
        env: {
          ...APP_ENV,
          NODE_ENV: script === 'test' ? 'test' : 'production',
          ...(claim ? {} : { DATA_DIR: '/data' }),
          ...env,
        },
      },
      ['sh', '-c', SCRIPT, 'sh', script],
      timeoutMs,
    );
  }

  /**
   * The compiler from the locked install, run by the evaluator and not through a script. It runs
   * before any script of the repository, which could replace it, and cannot change the copy.
   */
  typecheck() {
    return this.run(
      'types',
      { network: 'none', volumes: [`${this.volume('claims')}:/workspace:ro`], env: APP_ENV },
      ['node', 'node_modules/typescript/bin/tsc', '--noEmit', '-p', '.'],
      600_000,
    );
  }

  /** The served app: its source is read-only, so it cannot rewrite what is being judged. */
  appSpec(env) {
    return {
      network: this.network,
      volumes: [`${this.volume('work')}:/workspace:ro`, `${this.volume('data')}:/data`],
      env: {
        ...APP_ENV,
        NODE_ENV: 'production',
        PORT: '3000',
        HOST: '0.0.0.0',
        DATA_DIR: '/data',
        ...env,
      },
    };
  }

  async start(env = {}) {
    if (this.server !== null) await this.stop();
    const app = this.name('app');
    const forwarder = this.name('forwarder');
    await must([
      'run',
      '-d',
      ...this.flags({ ...this.appSpec(env), name: app }),
      '--network-alias',
      'app',
      RUNTIME_IMAGE_TAG,
      'pnpm',
      'run',
      'start',
    ]);
    await must([
      'run',
      '-d',
      ...this.flags({
        name: forwarder,
        network: 'bridge',
        env: { VPP_TARGET: 'app:3000' },
        memory: '128m',
        cpus: '1',
        pids: 64,
      }),
      '-p',
      `127.0.0.1::${PREVIEW_FORWARDER_PORT}`,
      RUNTIME_IMAGE_TAG,
      'node',
      '-e',
      PREVIEW_FORWARDER_SCRIPT,
    ]);
    await must(['network', 'connect', this.network, forwarder]);
    const mapping = await must(['port', forwarder, `${PREVIEW_FORWARDER_PORT}/tcp`]);
    const port = Number(/127\.0\.0\.1:(\d+)/.exec(mapping)?.[1]);
    if (!Number.isInteger(port))
      throw new EngineTrouble('the app port was not published on loopback');
    this.server = { app, forwarder, port, base: `http://127.0.0.1:${port}` };
    return this.server;
  }

  async logs(name) {
    return (await docker(['logs', '--tail', '40', name])).output.slice(-1500);
  }

  async isRunning(name) {
    return (await stateOf(name)).Running;
  }

  /**
   * Throws when what stands between the evaluator and the app is gone: the engine, the forwarder
   * or the database. The app reaches none of these, so its own failures are left as they are.
   */
  async checkEngine() {
    if (this.server === null) return;
    await stateOf(this.server.app);
    for (const name of [this.server.forwarder, this.postgres])
      if (name !== null && !(await stateOf(name)).Running)
        throw new EngineTrouble(`the evaluator's own container ${name} ended`);
  }

  /** Asks the server to stop, as a person or a platform would, and proves that it did. */
  async stop() {
    const { app, forwarder } = this.server;
    this.server = null;
    const started = Date.now();
    await must(['stop', '--time', '15', app], { timeoutMs: 40_000 });
    const state = await stateOf(app);
    if (state.Running) throw new EngineTrouble('docker stop left the app running');
    // The loopback port belongs to the forwarder, and another container may take it at once, so
    // it says nothing about the app. A server that had to be killed did not stop when asked.
    const result = {
      stopped: state.ExitCode !== 137,
      exitCode: state.ExitCode,
      outOfMemory: state.OOMKilled === true,
      durationMs: Date.now() - started,
    };
    const removed = await docker(['rm', '-f', forwarder, app]);
    // A leftover would answer to the name of the next app.
    if (removed.exitCode !== 0 && result.stopped && !result.outOfMemory)
      throw new EngineTrouble(`docker rm failed: ${removed.output.slice(-300)}`);
    return result;
  }

  /** A PostgreSQL server only the app's own network can reach, with a throwaway password. */
  async startPostgres() {
    const name = this.name('postgres');
    const password = randomBytes(18).toString('hex');
    await must(
      [
        'run',
        '-d',
        '--name',
        name,
        ...this.label(),
        '--network',
        this.network,
        '--network-alias',
        'db',
        '--memory',
        '1g',
        '--pids-limit',
        '256',
        '--security-opt',
        'no-new-privileges',
        '-e',
        `POSTGRES_PASSWORD=${password}`,
        POSTGRES_IMAGE,
      ],
      { timeoutMs: 300_000 },
    );
    const deadline = Date.now() + 120_000;
    // The image starts a temporary server first; only the final one listens for other hosts.
    while (Date.now() < deadline) {
      const ready = await docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']);
      if (ready.exitCode === 0) {
        this.postgres = name;
        return { name, password, url: `postgres://postgres:${password}@db:5432/postgres` };
      }
      await sleep(1000);
    }
    throw new EngineTrouble(`PostgreSQL did not become ready: ${await this.logs(name)}`);
  }

  /** Whether the judged workspace still holds exactly the files that were put there. */
  async changedSource() {
    const result = await this.runOwn(
      'hashes',
      { network: 'none', volumes: [`${this.volume('work')}:/workspace:ro`], memory: '512m' },
      ['node', '-e', HASHES],
      120_000,
    );
    let now;
    try {
      now = new Map(Object.entries(JSON.parse(result.stdout)));
    } catch {
      throw new EngineTrouble(`the source could not be read back: ${result.output.slice(-300)}`);
    }
    return [
      ...[...this.expected].filter(([path, hash]) => now.get(path) !== hash).map(([path]) => path),
      ...[...now.keys()].filter((path) => !this.expected.has(path)),
    ];
  }

  /** Removes everything this run made, by its own label, and lists whatever is left. */
  async close() {
    process.removeListener('SIGINT', this.interrupted);
    process.removeListener('SIGTERM', this.interrupted);
    this.server = null;
    const filter = ['--filter', `label=${LABEL}=${this.id}`];
    const kinds = [
      [
        ['ps', '-aq'],
        ['rm', '-f', '-v'],
      ],
      [
        ['network', 'ls', '-q'],
        ['network', 'rm'],
      ],
      [
        ['volume', 'ls', '-q'],
        ['volume', 'rm', '-f'],
      ],
    ];
    const left = [];
    for (const [list, remove] of kinds) {
      const found = async () => (await must([...list, ...filter])).split(/\s+/).filter(Boolean);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const items = await found();
        if (items.length === 0) break;
        await docker([...remove, ...items]);
        if (attempt > 0) await sleep(1000);
      }
      left.push(...(await found()).map((item) => `${list[0]} ${item}`));
    }
    return left;
  }
}

/** Set by the pinned Node image itself or by the shell that starts the command. */
const IMAGE_ENV = ['PATH', 'HOSTNAME', 'NODE_VERSION', 'YARN_VERSION', 'PWD', 'SHLVL', '_'];
/** Files the engine itself writes for every container: names and init, nothing of the host. */
const ENGINE_MOUNTS = [
  '/etc/resolv.conf',
  '/etc/hostname',
  '/etc/hosts',
  '/usr/sbin/docker-init',
  '/sbin/docker-init',
];
