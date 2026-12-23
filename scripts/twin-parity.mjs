/**
 * Twin parity harness.
 *
 * Runs one journey against both hosts and compares what came back:
 *
 *   A. the browser-hosted Next application
 *   B. the packaged Electron-hosted Next application
 *
 * Both hosts run the same Next build. The point of this harness is to prove
 * that claim rather than assert it: same canonical payloads, same rendered
 * structure, same accessible controls, same composition at every breakpoint.
 *
 * Screenshots for both hosts are captured through the same CDP path -- Chrome
 * for the browser, the packaged app's own debugger for Electron -- so a visual
 * difference can only come from the application, not from two capture stacks.
 */
import { randomBytes } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const here = resolve(fileURLToPath(import.meta.url), '..');
const repoRoot = resolve(here, '..');
const artifactRoot = join(repoRoot, 'artifacts', 'twin-parity');

export const VIEWPORTS = [
  { name: '1440x900', width: 1440, height: 900 },
  { name: '1280x800', width: 1280, height: 800 },
  { name: '1024x768', width: 1024, height: 768 },
  { name: '768x1024', width: 768, height: 1024 },
  { name: '390x844', width: 390, height: 844 },
];

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
];

/** VPP_PACKAGED_APP names another copy, such as one extracted from the release ZIP. */
const PACKAGED_APP =
  process.env.VPP_PACKAGED_APP ??
  (process.platform === 'win32'
    ? join(repoRoot, 'apps', 'desktop', 'out', 'VibeProductPal-win32-x64', 'VibeProductPal.exe')
    : join(repoRoot, 'apps', 'desktop', 'out', 'VibeProductPal-linux-x64', 'VibeProductPal'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const freePort = () =>
  new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.unref();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolvePort(port));
    });
  });

const waitForHttp = async (url, timeoutMs = 180_000) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const response = await fetch(url, { redirect: 'manual' });
      if (response.status > 0) return true;
    } catch {
      /* still starting */
    }
    if (Date.now() >= deadline) return false;
    await sleep(300);
  }
};

const waitForHealthyHttp = async (url, timeoutMs = 180_000) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const response = await fetch(url, { redirect: 'manual', cache: 'no-store' });
      if (response.status >= 200 && response.status < 400) return true;
    } catch {
      /* still starting */
    }
    if (Date.now() >= deadline) return false;
    await sleep(300);
  }
};

const stopChild = async (child) => {
  if (child === undefined || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolveExit) => {
    const timer = setTimeout(resolveExit, 10_000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolveExit();
    });
    try {
      child.kill();
    } catch {
      clearTimeout(timer);
      resolveExit();
    }
  });
};

const stopProcessTree = async (child) => {
  if (child === undefined || child.pid === undefined) return;
  if (process.platform === 'win32')
    await new Promise((resolveKill) =>
      execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () =>
        resolveKill(),
      ),
    );
  await stopChild(child);
};

/**
 * Builds the standalone Next tree against one Eve origin and stages it.
 *
 * `eve/next` resolves its `/eve/v1/*` rewrite destination while Next builds, so
 * the runtime port is baked into the routes manifest. A harness host therefore
 * cannot reuse the packaged tree and still reach a runtime of its own: it has
 * to compile one. Staging into a per-run directory keeps the packaged tree
 * untouched.
 *
 * Returns the path of the staged `server.js`.
 */
const runStandaloneBuild = async (eveOrigin, destination) => {
  const command = process.platform === 'win32' ? (process.env.ComSpec ?? 'cmd.exe') : 'pnpm';
  const environment = {
    ...process.env,
    NODE_ENV: 'production',
    VPP_EVE_ENDPOINT: eveOrigin,
    VPP_EVE_BASE_URL: eveOrigin,
  };
  delete environment.VERCEL;
  delete environment.EVE_NEXT_PRODUCTION_ORIGIN;
  environment.EVE_NEXT_PRODUCTION_PORT = new URL(eveOrigin).port;
  environment.VPP_NEXT_RUNTIME_DESTINATION = destination;
  await new Promise((resolveBuild, rejectBuild) =>
    execFile(
      command,
      process.platform === 'win32'
        ? ['/d', '/s', '/c', 'pnpm.cmd -C apps/web build']
        : ['-C', join(repoRoot, 'apps', 'web'), 'build'],
      { cwd: repoRoot, env: environment, windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
      (error) => (error === null ? resolveBuild() : rejectBuild(error)),
    ),
  );
  await new Promise((resolveStage, rejectStage) =>
    execFile(
      process.execPath,
      [join(repoRoot, 'apps', 'desktop', 'scripts', 'prepare-next-runtime.mjs')],
      { cwd: repoRoot, env: environment, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      (error) => (error === null ? resolveStage() : rejectStage(error)),
    ),
  );
  const server = join(destination, 'apps', 'web', 'server.js');
  if (!existsSync(server)) throw new Error('WEB_STANDALONE_STAGING_MISSING');
  return server;
};

const parseDotEnv = (text) => {
  const values = {};
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/u.exec(trimmed);
    if (match === null) continue;
    const value = match[2];
    values[match[1]] =
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
        ? value.slice(1, -1)
        : value;
  }
  return values;
};

const envFileValues = () => {
  try {
    return parseDotEnv(readFileSync(join(repoRoot, '.env.local'), 'utf8'));
  } catch {
    return {};
  }
};

/** Resolve the committed real-provider configuration without printing it. */
export const realProviderEnvironment = () => {
  const file = envFileValues();
  const environment = { ...process.env };
  for (const key of ['VPP_EVE_PROVIDER', 'VPP_EVE_MODEL', 'VPP_EVE_BASE_URL', 'OPENCODE_API_KEY'])
    if (environment[key] === undefined && file[key] !== undefined) environment[key] = file[key];
  if (environment.OPENCODE_API_KEY === undefined)
    throw new Error('REAL_PROVIDER_CONFIGURATION_MISSING');
  // Desktop's legacy provider loader uses VPP_PROVIDER_*; the packaged local
  // Eve runtime uses VPP_EVE_*. Keep both paths on the same configured values.
  if (environment.VPP_EVE_MODEL !== undefined)
    environment.VPP_PROVIDER_MODEL = environment.VPP_EVE_MODEL;
  if (environment.VPP_EVE_BASE_URL !== undefined)
    environment.VPP_PROVIDER_ENDPOINT = environment.VPP_EVE_BASE_URL;
  environment.VPP_PROVIDER_API_KEY = environment.OPENCODE_API_KEY;
  delete environment.VPP_EVE_MOCK_MODEL;
  delete environment.VPP_EVE_MOCK_TOOLS;
  delete environment.VERCEL;
  environment.VPP_LIVE_PROVIDER_E2E = '1';
  return environment;
};

const appendSanitized = (path, chunk, secrets = []) => {
  let text = chunk.toString();
  for (const secret of secrets)
    if (typeof secret === 'string' && secret.length > 0)
      text = text.split(secret).join('[redacted]');
  appendFileSync(path, text);
};

/* ------------------------------------------------------------------ hosts */

/**
 * The browser-hosted application.
 *
 * It runs the same standalone artifact the packaged desktop app runs -- the
 * same server.js, the same React tree, the same CSS, the same arenas, the same
 * application commands, compiled from the same sources by the same build. The
 * two differences are the platform adapter behind it, which is the one
 * difference the architecture allows, and the loopback port its Product Pal
 * runtime listens on, which two concurrent hosts cannot share.
 *
 * That adapter is the test-only parity platform. It refuses to start unless
 * every harness condition holds, so naming it here cannot quietly turn into a
 * way around the hosted product's real account authority.
 */
export const startWebHost = async (repositoryRoot, hostToken, options = {}) => {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const realProvider = options.realProvider === true;
  // The packaged host always carries a Product Pal runtime, because the runtime
  // ships inside the package. A web host without one is not the same product
  // under test: it renders the unavailable-runtime state and grows a recovery
  // control the packaged host never shows. So the harness gives the web host a
  // runtime too -- the real provider when this run is proving the provider, and
  // the fixture model otherwise, which needs no credentials.
  const providerEnvironment = realProvider
    ? realProviderEnvironment()
    : (() => {
        const environment = { ...process.env, VPP_EVE_MOCK_MODEL: '1' };
        delete environment.VERCEL;
        delete environment.OPENCODE_API_KEY;
        return environment;
      })();
  const callbackToken = randomBytes(32).toString('hex');
  const evePort = await freePort();
  const eveOrigin = `http://127.0.0.1:${evePort}`;
  const runTag = `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
  const eveStateRoot = join(tmpdir(), `vpp-web-eve-${runTag}`);
  const webRuntimeRoot = join(tmpdir(), `vpp-web-runtime-${runTag}`);
  const eveDiagnosticsPath = join(artifactRoot, `web-eve-provider-${runTag}.log`);
  mkdirSync(artifactRoot, { recursive: true });
  // Which tools Product Pal actually dispatched, recorded by the gateway.
  const toolDispatchLog = realProvider
    ? join(artifactRoot, `web-tool-dispatch-${Date.now().toString(36)}.log`)
    : undefined;
  if (toolDispatchLog !== undefined)
    writeFileSync(toolDispatchLog, '', { encoding: 'utf8', mode: 0o600 });
  let eveChild;
  {
    const runtimeHost = join(repoRoot, 'apps', 'product-pal-agent', 'runtime-host.mjs');
    if (!existsSync(runtimeHost)) throw new Error('WEB_EVE_RUNTIME_MISSING');
    mkdirSync(artifactRoot, { recursive: true });
    mkdirSync(eveStateRoot, { recursive: true });
    writeFileSync(eveDiagnosticsPath, '', { encoding: 'utf8', mode: 0o600 });
    eveChild = spawn(process.execPath, [runtimeHost], {
      // The compiled runtime resolves its local workflow world from cwd/.eve;
      // isolate that implicit path per run as well as the explicit data dir.
      cwd: eveStateRoot,
      env: {
        ...providerEnvironment,
        NODE_ENV: 'production',
        // Use the same local runtime principal as packaged Electron. Setting
        // VERCEL here would make Eve select the hosted sandbox backend.
        VPP_DESKTOP_RUNTIME: '1',
        EVE_DEV: '1',
        WORKFLOW_TARGET_WORLD: 'local',
        WORKFLOW_LOCAL_RECOVER_ACTIVE_RUNS: '0',
        NITRO_HOST: '127.0.0.1',
        PORT: String(evePort),
        NITRO_PORT: String(evePort),
        HOME: eveStateRoot,
        USERPROFILE: eveStateRoot,
        VPP_EVE_API_KEY: randomBytes(32).toString('base64url'),
        VPP_EVE_ENDPOINT: eveOrigin,
        VPP_TOOL_CALLBACK_URL: `${origin}/api/eve/tools`,
        VPP_TOOL_CALLBACK_TOKEN: callbackToken,
        VPP_EVE_DIAGNOSTICS_FILE: eveDiagnosticsPath,
        WORKFLOW_LOCAL_BASE_URL: eveOrigin,
        WORKFLOW_LOCAL_DATA_DIR: join(eveStateRoot, '.workflow-data'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const eveLog = join(artifactRoot, `web-eve-runtime-${runTag}.log`);
    eveChild.stdout?.on('data', (chunk) =>
      appendSanitized(eveLog, chunk, [providerEnvironment.OPENCODE_API_KEY]),
    );
    eveChild.stderr?.on('data', (chunk) =>
      appendSanitized(eveLog, chunk, [providerEnvironment.OPENCODE_API_KEY]),
    );
    if (!(await waitForHealthyHttp(`${eveOrigin}/eve/v1/health`))) {
      await stopProcessTree(eveChild);
      rmSync(eveStateRoot, { recursive: true, force: true });
      throw new Error('WEB_EVE_UNHEALTHY');
    }
  }
  const webServer = await runStandaloneBuild(eveOrigin, webRuntimeRoot);
  const webEnvironment = {
    ...process.env,
    NODE_ENV: 'production',
    VPP_SERVER_PLATFORM: 'parity',
    VPP_PARITY_E2E: '1',
    VPP_PARITY_REPOSITORY_ROOT: repositoryRoot,
    VPP_PARITY_HOST_TOKEN: hostToken,
    PORT: String(port),
    HOSTNAME: '127.0.0.1',
    VPP_TOOL_CALLBACK_URL: `${origin}/api/eve/tools`,
    VPP_TOOL_CALLBACK_TOKEN: callbackToken,
    VPP_EVE_ENDPOINT: eveOrigin,
    EVE_NEXT_PRODUCTION_PORT: String(evePort),
    ...(toolDispatchLog === undefined ? {} : { VPP_TOOL_DISPATCH_LOG: toolDispatchLog }),
  };
  delete webEnvironment.VERCEL;
  const child = spawn(process.execPath, [webServer], {
    env: webEnvironment,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  // A host that fails to start is otherwise invisible; keep its output.
  mkdirSync(artifactRoot, { recursive: true });
  const hostLog = join(artifactRoot, 'web-host.log');
  child.stdout?.on('data', (chunk) =>
    appendSanitized(hostLog, chunk, [providerEnvironment.OPENCODE_API_KEY]),
  );
  child.stderr?.on('data', (chunk) =>
    appendSanitized(hostLog, chunk, [providerEnvironment.OPENCODE_API_KEY]),
  );
  if (!(await waitForHttp(origin))) {
    await stopProcessTree(child);
    await stopProcessTree(eveChild);
    rmSync(eveStateRoot, { recursive: true, force: true });
    throw new Error('WEB_HOST_UNHEALTHY');
  }
  if (!(await waitForHealthyHttp(`${origin}/eve/v1/health`, 30_000))) {
    let detail = 'unreachable';
    try {
      const response = await fetch(`${origin}/eve/v1/health`, { cache: 'no-store' });
      detail = `${response.status}:${(await response.text()).slice(0, 160)}`;
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error);
    }
    await stopProcessTree(child);
    await stopProcessTree(eveChild);
    rmSync(eveStateRoot, { recursive: true, force: true });
    throw new Error(`WEB_EVE_PROXY_UNHEALTHY:${detail}`);
  }
  let stopped = false;
  return {
    id: 'web',
    origin,
    headers: { 'content-type': 'application/json', 'x-vpp-desktop-host-token': hostToken },
    ...(realProvider
      ? { realProvider: true, eveOrigin, eveDiagnosticsPath, toolDispatchLog }
      : { realProvider: false }),
    stop: async () => {
      if (stopped) return;
      stopped = true;
      await stopProcessTree(child);
      await stopProcessTree(eveChild);
      rmSync(eveStateRoot, { recursive: true, force: true });
      rmSync(webRuntimeRoot, { recursive: true, force: true });
    },
  };
};

/**
 * Launches the real packaged desktop application.
 *
 * Nothing here reaches inside it: Electron starts its own packaged Next server
 * on its own loopback port, and the harness attaches to the window it opened.
 */
export const startDesktopHost = async (dataDirectory, options = {}) => {
  const debugPort = await freePort();
  const environment = { ...process.env, ...(options.environment ?? {}) };
  if (options.realProvider === true) {
    delete environment.VPP_EVE_MOCK_MODEL;
    delete environment.VPP_EVE_MOCK_TOOLS;
    environment.VPP_DIAGNOSTICS_FILE = join(
      dataDirectory,
      'product-pal-eve',
      'product-pal-diagnostics.log',
    );
  }
  const child = spawn(
    PACKAGED_APP,
    [
      `--remote-debugging-port=${String(debugPort)}`,
      '--remote-allow-origins=*',
      // The app stores canonical projects under its own user data directory.
      // Pointing that at a fresh directory gives each run a clean desktop,
      // and lets a restart be pointed back at the same one deliberately.
      `--user-data-dir=${dataDirectory}`,
    ],
    { env: environment, stdio: 'ignore', windowsHide: true },
  );
  if (!(await waitForHttp(`http://127.0.0.1:${debugPort}/json/version`, 180_000))) {
    await stopProcessTree(child);
    throw new Error('DESKTOP_APP_DID_NOT_EXPOSE_DEBUGGER');
  }
  let stopped = false;
  return {
    id: 'desktop',
    debugPort,
    process: child,
    stop: async () => {
      if (stopped) return;
      stopped = true;
      await stopProcessTree(child);
    },
  };
};

/* ------------------------------------------------------- canonical journey */

/**
 * Reduces a canonical payload to what must be identical across hosts.
 *
 * Two independently created projects legitimately differ in identity and
 * timing: their ids, the ids minted from them, their timestamps, and the
 * fingerprints computed over all of that. Everything else -- structure,
 * revisions, arena state, decision values -- must match exactly.
 */
const scrub = (text, projectId) =>
  text
    .split(projectId)
    .join('<project>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu, '<uuid>')
    .replace(/[0-9a-f]{64}/giu, '<fingerprint>')
    .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/gu, '<time>')
    .replace(/\d{13,}/gu, '<epoch>');

const normalize = (value, projectId) => {
  if (Array.isArray(value)) return value.map((entry) => normalize(entry, projectId));
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([key]) =>
            // Per-request identities: minted fresh for every command on every
            // host by design, exactly like a timestamp.
            ![
              'createdAt',
              'updatedAt',
              'at',
              'projectId',
              'commandId',
              'historyReference',
              'instructionReference',
              'sourceUserInstructionId',
              'idempotencyKey',
              // A fingerprint hashes the project id and its timestamps, so two
              // distinct projects can never share one. Structure and revisions
              // below still have to match exactly.
              'workspaceFingerprint',
            ].includes(key),
        )
        .map(([key, inner]) => [key, normalize(inner, projectId)])
        .sort(([a], [b]) => a.localeCompare(b)),
    );
  if (typeof value === 'string') return scrub(value, projectId);
  return value;
};

const api = async (host, path, init = {}) => {
  const response = await fetch(`${host.origin}${path}`, {
    ...init,
    headers: { ...host.headers, ...(init.headers ?? {}) },
  });
  const body = await response.json().catch(() => ({}));
  return { status: response.status, body };
};

/** The journey both hosts must agree on, expressed once. */
export const runCanonicalJourney = async (host, projectId) => {
  const steps = [];
  const record = (name, result) => {
    steps.push({ name, status: result.status, body: result.body });
    return result;
  };

  record(
    'new project',
    await api(host, '/api/projects', { method: 'POST', body: JSON.stringify({ projectId }) }),
  );

  record(
    'brainstorm product direction',
    await api(host, `/api/projects/${projectId}/commands/brainstorm`, {
      method: 'POST',
      body: JSON.stringify({
        field: 'product-direction',
        value: 'A shared route log for climbing partners.',
        expectedWorkingRevision: 1,
      }),
    }),
  );

  record(
    'brainstorm primary user',
    await api(host, `/api/projects/${projectId}/commands/brainstorm`, {
      method: 'POST',
      body: JSON.stringify({
        field: 'primary-user',
        value: 'Climbers who train together every week.',
        expectedWorkingRevision: 2,
      }),
    }),
  );

  // Accept the plan and advance: the same checkpoint command on both hosts.
  record(
    'accept brainstorm and advance',
    await api(host, `/api/projects/${projectId}/checkpoints`, {
      method: 'POST',
      body: JSON.stringify({
        arena: 'Brainstorm',
        advance: true,
        reason: 'accept',
        expectedWorkingRevision: 3,
      }),
    }),
  );

  record('system after accept', await api(host, `/api/projects/${projectId}/workspace/System`));
  record('architecture proposal', await api(host, `/api/projects/${projectId}/system-proposal`));

  for (const arena of ['Brainstorm', 'System', 'Design', 'Product', 'Export'])
    record(`workspace ${arena}`, await api(host, `/api/projects/${projectId}/workspace/${arena}`));

  // Going back, then reloading, must not change what the project is.
  record('back to brainstorm', await api(host, `/api/projects/${projectId}/workspace/Brainstorm`));
  record('reload project', await api(host, `/api/projects/${projectId}`));

  const list = await api(host, '/api/projects');
  // Membership, not the whole list: each host opens a project of its own on
  // launch, which the other host has no equivalent of at this moment.
  steps.push({
    name: 'project switch list',
    status: list.status,
    body: {
      success: list.body.success,
      includesJourneyProject: Array.isArray(list.body.projects)
        ? list.body.projects.includes(projectId)
        : false,
    },
  });

  return steps;
};

export const compareJourneys = (webSteps, desktopSteps, webProjectId, desktopProjectId) => {
  const differences = [];
  if (webSteps.length !== desktopSteps.length)
    differences.push(`step count ${webSteps.length} vs ${desktopSteps.length}`);
  for (const [index, web] of webSteps.entries()) {
    const desktop = desktopSteps[index];
    if (desktop === undefined) continue;
    if (web.name !== desktop.name)
      differences.push(`step ${index} name ${web.name}/${desktop.name}`);
    if (web.status !== desktop.status)
      differences.push(`${web.name}: status ${web.status} vs ${desktop.status}`);
    const a = JSON.stringify(normalize(web.body, webProjectId), null, 1);
    const b = JSON.stringify(normalize(desktop.body, desktopProjectId), null, 1);
    if (a !== b) {
      const aLines = a.split(String.fromCharCode(10));
      const bLines = b.split(String.fromCharCode(10));
      const at = aLines.findIndex((line, index) => line !== bLines[index]);
      differences.push(
        `${web.name}: canonical payload differs at ${JSON.stringify(aLines[at] ?? '')} vs ${JSON.stringify(bLines[at] ?? '')}`,
      );
    }
  }
  return differences;
};

/* ------------------------------------------------------------- ui capture */

/** What the page looks like: structure, geometry and the styles that matter. */
export const APPLICATION_DIGEST = `(() => {
  const round = (value) => Math.round(value);
  const box = (element) => {
    if (element === null) return null;
    const rect = element.getBoundingClientRect();
    return { w: round(rect.width), h: round(rect.height), x: round(rect.x), y: round(rect.y) };
  };
  const styleOf = (element, properties) => {
    if (element === null) return null;
    const computed = getComputedStyle(element);
    return Object.fromEntries(properties.map((name) => [name, computed.getPropertyValue(name)]));
  };
  const shell = document.querySelector('.vpp-web-shell');
  const arena = document.querySelector('[data-arena].arena-workspace');
  const rail = document.querySelector('nav[aria-label="Project steps"]');
  const pal = document.querySelector('.product-pal');
  const header = document.querySelector('.app-header');
  const controls = [...document.querySelectorAll('button, [role="button"], select')]
    .map((el) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' '))
    .filter((name) => name.length > 0)
    .sort();
  const railSteps = rail === null ? [] : [...rail.querySelectorAll('button')].map((b) => ({
    name: (b.textContent ?? '').trim().replace(/\s+/g, ' '),
    disabled: b.disabled,
    current: b.getAttribute('aria-current'),
  }));
  const typography = ['font-family', 'font-size', 'line-height', 'color'];
  return {
    route: location.pathname,
    hasShell: shell !== null,
    arena: arena === null ? null : arena.getAttribute('data-arena'),
    arenaLabel: arena === null ? null : arena.getAttribute('aria-label'),
    railSteps,
    palPresent: pal !== null,
    palMode: pal === null ? null : pal.className.replace('product-pal', '').trim(),
    controls,
    headings: [...document.querySelectorAll('h1, h2, h3')]
      .map((el) => (el.textContent ?? '').trim().replace(/\s+/g, ' '))
      .filter((text) => text.length > 0),
    geometry: { shell: box(shell), arena: box(arena), rail: box(rail), pal: box(pal), header: box(header) },
    layoutViewport: {
      w: document.documentElement.clientWidth,
      h: document.documentElement.clientHeight,
      scrollbar: window.innerWidth - document.documentElement.clientWidth,
    },
    styles: {
      body: styleOf(document.body, ['background-color', ...typography]),
      arena: styleOf(arena, typography),
      pal: styleOf(pal, ['background-color', 'border-left-width', ...typography]),
    },
    layout: {
      shellWidth: shell === null ? 0 : round(shell.getBoundingClientRect().width),
      palCollapsed: document.querySelector('.product-pal-collapsed') !== null,
      railVisible: rail === null ? false : rail.getBoundingClientRect().width > 0,
    },
  };
})()`;

export const captureHost = async (page, label, viewport) => {
  // Same device pixel ratio on both hosts: otherwise Windows display scaling
  // alone reports different sub-pixel border widths and it looks like a defect.
  await page.setViewport({
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 1,
  });
  await sleep(900);
  const digest = await page.evaluate(APPLICATION_DIGEST);
  const directory = join(artifactRoot, viewport.name);
  mkdirSync(directory, { recursive: true });
  const file = join(directory, `${label}.png`);
  await page.screenshot({ path: file });
  return { digest, screenshot: file };
};

/**
 * Compares two rendered digests.
 *
 * Geometry is compared with a small tolerance: both hosts run the same
 * Chromium, but a window's viewport can settle a pixel differently. Anything
 * larger than that is a real layout difference and therefore a defect.
 */
/**
 * Geometry is compared against each host's own layout viewport rather than in
 * raw pixels. A desktop window reserves a scrollbar gutter that a headless
 * browser does not, which shifts every width by exactly that gutter -- window
 * chrome, not the product laying itself out differently. Normalising asks the
 * question that actually matters: does the layout fill the space it was given
 * in the same proportions on both hosts.
 */
const GEOMETRY_TOLERANCE_RATIO = 0.01;

/**
 * Puts a host's window on a named project.
 *
 * Both hosts must be looking at the same canonical state for a visual
 * comparison to mean anything; otherwise one is rendering Structure and the
 * other Plan, and every measurement differs for an uninteresting reason.
 */
export const openProjectInWindow = async (page, projectId) => {
  await page.evaluate((id) => {
    window.sessionStorage.setItem('vpp-open-project-id', id);
  }, projectId);
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 120_000 });
  await page.waitForSelector('.vpp-web-shell', { timeout: 180_000 });
  await page.waitForFunction(
    (id) =>
      document.body.innerText.length > 0 &&
      window.sessionStorage.getItem('vpp-open-project-id') === id,
    { timeout: 60_000 },
    projectId,
  );
};

export const compareDigests = (web, desktop) => {
  const differences = [];
  for (const key of ['route', 'hasShell', 'arena', 'arenaLabel', 'palPresent', 'palMode'])
    if (JSON.stringify(web[key]) !== JSON.stringify(desktop[key]))
      differences.push(`${key}: ${JSON.stringify(web[key])} vs ${JSON.stringify(desktop[key])}`);

  if (JSON.stringify(web.railSteps) !== JSON.stringify(desktop.railSteps))
    differences.push('journey rail steps differ');
  if (JSON.stringify(web.headings) !== JSON.stringify(desktop.headings))
    differences.push('visible headings differ');
  if (JSON.stringify(web.controls) !== JSON.stringify(desktop.controls))
    differences.push(
      `accessible controls differ: web-only ${JSON.stringify(
        web.controls.filter((c) => !desktop.controls.includes(c)),
      )} desktop-only ${JSON.stringify(desktop.controls.filter((c) => !web.controls.includes(c)))}`,
    );

  for (const [region, webBox] of Object.entries(web.geometry)) {
    const desktopBox = desktop.geometry[region];
    if (webBox === null || desktopBox === null) {
      if (webBox !== desktopBox) differences.push(`${region} present in one host only`);
      continue;
    }
    for (const side of ['w', 'h', 'x', 'y']) {
      const against = side === 'w' || side === 'x' ? 'w' : 'h';
      const webRatio = webBox[side] / Math.max(1, web.layoutViewport[against]);
      const desktopRatio = desktopBox[side] / Math.max(1, desktop.layoutViewport[against]);
      if (Math.abs(webRatio - desktopRatio) > GEOMETRY_TOLERANCE_RATIO)
        differences.push(
          `${region} ${side}: ${String(webBox[side])} of ${String(web.layoutViewport[against])} vs ${String(desktopBox[side])} of ${String(desktop.layoutViewport[against])}`,
        );
    }
  }

  for (const [region, webStyle] of Object.entries(web.styles)) {
    const desktopStyle = desktop.styles[region];
    if (webStyle === null || desktopStyle === null) {
      if (webStyle !== desktopStyle) differences.push(`${region} styles present in one host only`);
      continue;
    }
    for (const [property, value] of Object.entries(webStyle)) {
      const other = desktopStyle[property];
      if (value === other) continue;
      // A CSS length resolves against the display's device pixel ratio, so a
      // 1px border reads as 0.8px on a 125%-scaled screen. That is the OS
      // scaling the window, not the product drawing something different.
      const a = Number.parseFloat(value);
      const b = Number.parseFloat(other ?? '');
      if (
        property.endsWith('-width') &&
        Number.isFinite(a) &&
        Number.isFinite(b) &&
        Math.abs(a - b) <= 0.5
      )
        continue;
      differences.push(`${region} ${property}: ${value} vs ${other}`);
    }
  }

  if (web.layout.palCollapsed !== desktop.layout.palCollapsed)
    differences.push('responsive Product Pal composition differs');
  if (web.layout.railVisible !== desktop.layout.railVisible)
    differences.push('journey rail visibility differs');
  return differences;
};

export const chromeExecutable = () => {
  const executable = CHROME_CANDIDATES.find(
    (candidate) => candidate !== undefined && candidate !== '' && existsSync(candidate),
  );
  if (executable !== undefined) return executable;
  throw new Error('NO_CHROME');
};

export {
  artifactRoot,
  PACKAGED_APP,
  puppeteer,
  sleep,
  freePort,
  waitForHttp,
  rmSync,
  writeFileSync,
};
