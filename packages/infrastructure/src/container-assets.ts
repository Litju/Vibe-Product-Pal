import { createHash } from 'node:crypto';

/**
 * Everything the container sandbox runs from, kept in one place so a reviewer
 * can read the whole runtime surface. Nothing here is written to the host
 * filesystem except through the explicit image build in
 * `prepareContainerSandboxImage`.
 */

/** The official Node 24 slim image, pinned by the digest of its multi-arch index. */
export const SANDBOX_BASE_IMAGE_DIGEST =
  'sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202';
export const SANDBOX_BASE_IMAGE = `node:24-slim@${SANDBOX_BASE_IMAGE_DIGEST}`;
export const SANDBOX_PNPM_VERSION = '9.15.4';

/** The official image's unprivileged `node` user. */
export const SANDBOX_UID = 1000;
export const SANDBOX_GID = 1000;

export const SANDBOX_OWNER_LABEL = 'com.vibeproductpal.owner';
export const SANDBOX_OWNER_VALUE = 'vpp-sandbox';
export const SANDBOX_INSTANCE_LABEL = 'com.vibeproductpal.instance';
export const SANDBOX_OWNER_PID_LABEL = 'com.vibeproductpal.ownerpid';
/** Where the owner runs, and whether it holds a name that ends with it. See owner-lock.ts. */
export const SANDBOX_OWNER_HOST_LABEL = 'com.vibeproductpal.ownerhost';
export const SANDBOX_OWNER_LOCK_LABEL = 'com.vibeproductpal.ownerlock';
export const SANDBOX_HANDLE_LABEL = 'com.vibeproductpal.handle';
export const SANDBOX_ROLE_LABEL = 'com.vibeproductpal.role';

/**
 * Runtime image: the pinned base plus pnpm, so no phase needs the registry at
 * run time. Built once by `prepareContainerSandboxImage`; the tag carries the
 * hash of this file so a changed Dockerfile can never reuse an old image.
 */
export const RUNTIME_DOCKERFILE = [
  `FROM ${SANDBOX_BASE_IMAGE}`,
  `RUN npm install --global --no-audit --no-fund pnpm@${SANDBOX_PNPM_VERSION} \\`,
  '  && npm cache clean --force',
  `RUN mkdir -p /workspace /data /cache/home /cache/store /cache/lock \\`,
  `  && chown -R ${SANDBOX_UID}:${SANDBOX_GID} /workspace /data /cache`,
  `USER ${SANDBOX_UID}:${SANDBOX_GID}`,
  'WORKDIR /workspace',
  '',
].join('\n');

export const RUNTIME_IMAGE_TAG = `vpp-sandbox-runtime:${createHash('sha256')
  .update(RUNTIME_DOCKERFILE, 'utf8')
  .digest('hex')
  .slice(0, 16)}`;

/**
 * Install-phase egress gate. The install container can reach nothing but this
 * proxy, and the proxy forwards CONNECT only to the npm registry.
 */
export const EGRESS_GATE_PORT = 3128;
export const EGRESS_GATE_ALIAS = 'vpp-egress-gate';
export const EGRESS_GATE_ALLOWED_TARGETS = ['registry.npmjs.org:443'] as const;
export const EGRESS_GATE_SCRIPT = `
const net = require('node:net');
const allowed = new Set(${JSON.stringify(EGRESS_GATE_ALLOWED_TARGETS)});
net.createServer((client) => {
  client.on('error', () => client.destroy());
  client.once('data', (first) => {
    const line = first.toString('latin1').split('\\r\\n')[0];
    const match = /^CONNECT ([a-z0-9.-]+:[0-9]+) HTTP\\/1\\.[01]$/i.exec(line);
    if (match === null || !allowed.has(match[1].toLowerCase())) {
      client.end('HTTP/1.1 403 Forbidden\\r\\nConnection: close\\r\\n\\r\\n');
      return;
    }
    const [host, port] = match[1].split(':');
    const upstream = net.connect(Number(port), host, () => {
      client.write('HTTP/1.1 200 Connection Established\\r\\n\\r\\n');
      client.pipe(upstream);
      upstream.pipe(client);
    });
    upstream.on('error', () => client.destroy());
    upstream.on('close', () => client.destroy());
  });
}).listen(${EGRESS_GATE_PORT}, '0.0.0.0');
`;

/**
 * Preview forwarder. The app container is on an internal network with no
 * route out; this container is the only thing that publishes a host port, and
 * it forwards bytes to the app and nowhere else.
 */
export const PREVIEW_FORWARDER_PORT = 8080;
export const PREVIEW_FORWARDER_SCRIPT = `
const net = require('node:net');
const [host, port] = String(process.env.VPP_TARGET ?? '').split(':');
if (!host || !port) process.exit(2);
net.createServer((client) => {
  const upstream = net.connect(Number(port), host);
  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
  client.pipe(upstream);
  upstream.pipe(client);
}).listen(${PREVIEW_FORWARDER_PORT}, '0.0.0.0');
`;

/**
 * Containment self-check, run once by `probe()` in a network-less container. It
 * reports what the kernel actually enforced, not what the flags asked for.
 */
export const CONTAINMENT_PROBE_SCRIPT = `
const fs = require('node:fs');
const net = require('node:net');
const report = { uid: process.getuid(), rootReadonly: false, egressBlocked: false };
try { fs.writeFileSync('/vpp-containment-probe', 'x'); } catch { report.rootReadonly = true; }
const socket = net.connect({ host: '1.1.1.1', port: 443 });
const done = (blocked) => { report.egressBlocked = blocked; socket.destroy(); console.log(JSON.stringify(report)); };
socket.setTimeout(3000);
socket.once('connect', () => done(false));
socket.once('timeout', () => done(true));
socket.once('error', () => done(true));
`;

/**
 * The same question on the network an app gets. Docker gives an ordinary internal network an
 * address on the computer itself, and through it an app could reach that computer's services.
 * An answer of any kind, also a refusal, means that somebody is there.
 */
export const NETWORK_PROBE_SCRIPT = `
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const reach = (host, port) => new Promise((done) => {
  const socket = net.connect({ host, port });
  const end = (reached) => { socket.destroy(); done(reached); };
  socket.setTimeout(3000);
  socket.once('connect', () => end(true));
  socket.once('timeout', () => end(false));
  socket.once('error', (error) => end(error.code === 'ECONNREFUSED'));
});
const own = Object.values(os.networkInterfaces()).flat()
  .filter((entry) => entry.family === 'IPv4' && !entry.internal);
// Where the computer has no address, Docker gives the first one to a container: then nobody else has it.
const gateways = own
  .map((entry) => {
    const mask = entry.netmask.split('.').map(Number);
    const base = entry.address.split('.').map((part, index) => Number(part) & mask[index]);
    base[3] += 1;
    return base.join('.');
  })
  .filter((address) => !own.some((entry) => entry.address === address));
const routed = fs.readFileSync('/proc/net/route', 'utf8').split('\\n').slice(1)
  .some((line) => line.split('\\t')[1] === '00000000');
(async () => {
  const outside = await reach('1.1.1.1', 443);
  const host = (await Promise.all(gateways.map((address) => reach(address, 9)))).some(Boolean);
  console.log(JSON.stringify({ egressBlocked: !outside && !routed, hostBlocked: own.length > 0 && !host }));
})();
`;

/**
 * Walks /workspace and prints the source tree as JSON. Runs read-only inside the
 * runtime image. Symlinks are reported, never followed, and the cap mirrors
 * WORKSPACE_LIMITS on the host side.
 */
export const WORKSPACE_WALK_SCRIPT = `
const fs = require('node:fs');
const path = require('node:path');
const SKIP = new Set(['node_modules', 'dist', '.git']);
const MAX_FILES = 400;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
const files = [];
const problems = [];
let total = 0;
const walk = (relative) => {
  const directory = relative === '' ? '/workspace' : path.join('/workspace', relative);
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const next = relative === '' ? entry.name : relative + '/' + entry.name;
    if (SKIP.has(entry.name) || (relative === '' && entry.name === 'data')) continue;
    if (entry.isSymbolicLink()) { problems.push('symlink:' + next); continue; }
    if (entry.isDirectory()) { walk(next); continue; }
    if (!entry.isFile()) { problems.push('special:' + next); continue; }
    const absolute = path.join('/workspace', next);
    const size = fs.statSync(absolute).size;
    if (size > MAX_FILE_BYTES) { problems.push('too-large:' + next); continue; }
    total += size;
    if (total > MAX_TOTAL_BYTES || files.length >= MAX_FILES) throw new Error('bounded');
    files.push({ path: next, content: fs.readFileSync(absolute, 'utf8') });
  }
};
try { walk(''); process.stdout.write(JSON.stringify({ files, problems })); }
catch (error) { process.stdout.write(JSON.stringify({ error: 'bounded' })); process.exitCode = 3; }
`;
