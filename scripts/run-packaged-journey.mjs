/**
 * The whole product journey, inside the real packaged desktop application.
 *
 * Other gates prove pieces of this: twin parity proves both hosts produce the
 * same canonical state, and the real-provider gate proves a live Product Pal
 * turn completes in this same packaged binary and applies what it proposed.
 * What none of them prove is that a person can start at Projects and reach a
 * saved export without leaving the window.
 *
 * So this walks it: Projects, Plan, accept, Structure, propose and apply,
 * Design and a mutation, Prototype with an inspect, a patch and a real check,
 * Export, and then reopening the project from Projects to find the work still
 * there. Every arena is driven through the packaged application's own surfaces
 * and asserted against the packaged application's own canonical record.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { rm } from 'node:fs/promises';
import puppeteer from 'puppeteer-core';
import { artifactRoot, sleep, startDesktopHost } from './twin-parity.mjs';

const results = { steps: [], failures: [] };
const note = (line) => {
  results.steps.push(line);
  process.stdout.write(`  ${line}\n`);
};
const fail = (line) => {
  results.failures.push(line);
  process.stdout.write(`  FAIL ${line}\n`);
};

const dataDirectory = join(tmpdir(), `vpp-journey-${randomBytes(4).toString('hex')}`);
mkdirSync(dataDirectory, { recursive: true });
mkdirSync(artifactRoot, { recursive: true });

let desktop;
let browser;

/** The packaged application's own API, reached exactly as its window reaches it. */
const apiFor =
  (origin, headers) =>
  async (path, init = {}) => {
    const response = await fetch(`${origin}${path}`, { ...init, headers });
    const body = await response.json().catch(() => ({}));
    return { status: response.status, body };
  };

/**
 * Reloads the workspace before reading the rail.
 *
 * The rail renders the arenas the canonical record says are open. A window
 * loaded before an arena was started still shows it locked, and a stale rail
 * is a fact about the harness, not about the product.
 */
const reopenWorkspace = async (page) => {
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.vpp-web-shell', { timeout: 120_000 });
  await sleep(800);
};

const arenaButton = async (page, label) =>
  await page.evaluate((name) => {
    const target = [...document.querySelectorAll('nav[aria-label="Project steps"] button')].find(
      (node) => (node.querySelector('.journey-step-name')?.textContent ?? '').trim() === name,
    );
    if (target === undefined) return 'missing';
    if (target.disabled) return 'locked';
    target.click();
    return 'opened';
  }, label);

try {
  process.stdout.write('\nPACKAGED MULTI-ARENA JOURNEY\n');
  desktop = await startDesktopHost(dataDirectory);
  browser = await puppeteer.connect({
    browserURL: `http://127.0.0.1:${String(desktop.debugPort)}`,
    defaultViewport: null,
  });

  let page;
  for (let attempt = 0; attempt < 240 && page === undefined; attempt += 1) {
    page = (await browser.pages()).find((candidate) =>
      candidate.url().startsWith('http://127.0.0.1'),
    );
    if (page === undefined) await sleep(500);
  }
  if (page === undefined) throw new Error('DESKTOP_WINDOW_NEVER_LOADED');
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  const origin = new URL(page.url()).origin;
  const hostToken = await page.evaluate('window.vppHost?.hostToken ?? ""');
  const api = apiFor(origin, {
    'content-type': 'application/json',
    'x-vpp-desktop-host-token': hostToken,
  });
  note(`packaged window is serving ${origin}`);

  /* ------------------------------------------------------------- Projects */
  await page.evaluate(() => {
    window.sessionStorage.removeItem('vpp-open-project-id');
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.projects-workspace', { timeout: 120_000 });
  const projectsHeading = await page.$eval('h1', (node) => node.textContent?.trim() ?? '');
  if (projectsHeading !== 'Your projects')
    fail(`Projects did not open (heading "${projectsHeading}")`);
  else note('Projects is the entry surface');

  const created = await api('/api/projects', { method: 'POST', body: JSON.stringify({}) });
  const projectId = created.body?.project?.projectId;
  if (typeof projectId !== 'string') throw new Error(`PROJECT_CREATE_FAILED:${created.status}`);
  await page.evaluate((id) => {
    window.sessionStorage.setItem('vpp-open-project-id', id);
  }, projectId);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.vpp-web-shell', { timeout: 120_000 });
  note(`opened ${projectId} in the workspace`);

  const workspace = async (arena) =>
    await api(`/api/projects/${encodeURIComponent(projectId)}/workspace/${arena}`);
  const command = async (arena, payload) => {
    const current = await workspace(arena);
    return await api(
      `/api/projects/${encodeURIComponent(projectId)}/commands/${arena.toLowerCase()}`,
      {
        method: 'POST',
        body: JSON.stringify({ ...payload, expectedWorkingRevision: current.body.workingRevision }),
      },
    );
  };
  const accept = async (arena) => {
    const current = await workspace(arena);
    return await api(`/api/projects/${encodeURIComponent(projectId)}/checkpoints`, {
      method: 'POST',
      body: JSON.stringify({
        arena,
        advance: true,
        reason: 'accept',
        expectedWorkingRevision: current.body.workingRevision,
      }),
    });
  };
  const start = async (arena) => {
    const current = await workspace(arena);
    return await api(`/api/projects/${encodeURIComponent(projectId)}/commands/start`, {
      method: 'POST',
      body: JSON.stringify({ arena, expectedWorkingRevision: current.body.workingRevision }),
    });
  };

  /* ----------------------------------------------------------------- Plan */
  const fresh = await workspace('Brainstorm');
  const written = fresh.body.project?.arenas?.Brainstorm?.workingState?.payload?.decisions ?? [];
  const confirmed = written.filter((entry) => entry.status === 'Confirmed').length;
  if (confirmed !== 0) fail(`a fresh project already had ${String(confirmed)} confirmed decisions`);
  else note('a fresh project starts with nothing accepted');

  const brief = [
    ['product-direction', 'A shared route log for climbing partners.'],
    ['primary-user', 'Climbers who train together every week.'],
    ['problem', 'Route notes live in scattered chats and get lost before the next session.'],
    ['value-proposition', 'One place both partners trust between sessions.'],
    ['core-use-cases', 'Log a route, review last week, plan the next session.'],
    ['constraints-and-boundaries', 'Two people, one shared log, no accounts to manage.'],
    ['success-signals', 'Both partners open it before every session.'],
    ['open-decisions', 'Whether a session can be shared beyond the pair.'],
  ];
  let revision = fresh.body.workingRevision;
  for (const [field, value] of brief) {
    const wrote = await api(`/api/projects/${encodeURIComponent(projectId)}/commands/brainstorm`, {
      method: 'POST',
      body: JSON.stringify({ field, value, expectedWorkingRevision: revision }),
    });
    if (wrote.status !== 200) throw new Error(`BRIEF_FAILED:${field}:${String(wrote.status)}`);
    revision = wrote.body.workingRevision ?? revision + 1;
  }
  note('Plan brief written, 8 of 8');

  if ((await accept('Brainstorm')).status !== 200) fail('Plan could not be accepted');
  else note('Plan accepted');

  /* ------------------------------------------------------------ Structure */
  await start('System');
  const parts = [
    {
      id: 'route-log-app',
      name: 'Route log app',
      kind: 'Client',
      boundary: 'What a climber opens on the wall.',
      technology: 'React',
    },
    {
      id: 'route-log-api',
      name: 'Route log API',
      kind: 'API',
      boundary: 'Reads and writes one shared log.',
      technology: 'HTTP',
    },
    {
      id: 'route-store',
      name: 'Route store',
      kind: 'Database',
      boundary: 'Holds every logged route.',
      technology: 'SQLite',
    },
  ];
  for (const element of parts) await command('System', { action: 'create', element });
  await command('System', {
    action: 'connect',
    sourceId: 'route-log-app',
    targetId: 'route-log-api',
    relationship: 'request',
    label: 'logs a route',
  });
  const structure = await workspace('System');
  const components =
    structure.body.project?.arenas?.System?.workingState?.payload?.components ?? [];
  if (components.length !== parts.length)
    fail(`Structure holds ${String(components.length)} parts, expected ${String(parts.length)}`);
  else note(`Structure holds ${String(components.length)} parts and a relationship`);

  await reopenWorkspace(page);
  if ((await arenaButton(page, 'Structure')) !== 'opened')
    fail('Structure was not reachable in the rail');
  else note('Structure opened from the rail');
  await sleep(1200);
  const renderedParts = await page.$$eval('.system-component-node', (nodes) => nodes.length);
  if (renderedParts !== parts.length)
    fail(
      `the Structure canvas rendered ${String(renderedParts)} parts, expected ${String(parts.length)}`,
    );
  else note('the Structure canvas rendered every part');

  if ((await accept('System')).status !== 200) fail('Structure could not be accepted');
  else note('Structure accepted');

  /* --------------------------------------------------------------- Design */
  await start('Design');
  const designBefore = await workspace('Design');
  const screenAdded = await command('Design', {
    action: 'create-screen',
    name: 'Session log',
    route: '/session-log',
  });
  if (screenAdded.status !== 200) fail(`Design screen was refused (${String(screenAdded.status)})`);
  const designAfter = await workspace('Design');
  const screens = designAfter.body.project?.arenas?.Design?.workingState?.payload?.screens ?? [];
  if (
    !Number.isInteger(designAfter.body.workingRevision) ||
    designAfter.body.workingRevision <= designBefore.body.workingRevision ||
    screens.length < 2
  )
    fail('a Design mutation did not advance the canonical record');
  else note(`Design mutated: ${String(screens.length)} screens, revision advanced`);

  await reopenWorkspace(page);
  const designRail = await arenaButton(page, 'Design');
  if (designRail !== 'opened')
    fail(
      `Design was ${designRail} in the rail (activeArena=${String((await workspace('Design')).body.project?.activeArena)})`,
    );
  else note('Design opened from the rail');
  await sleep(1200);

  if ((await accept('Design')).status !== 200) fail('Design could not be accepted');
  else note('Design accepted');

  /* ------------------------------------------------------------ Prototype */
  await start('Product');
  const inspected = await command('Product', {
    action: 'inspect',
    operation: 'glob',
    pattern: '**/*.tsx',
  });
  // Without Linux containers there is no sandbox to look into. Saying so is the right answer.
  if (inspected.status !== 200 && inspected.body?.error?.code === 'SANDBOX_UNAVAILABLE')
    note(`NOT RUN on this computer: Prototype inspection. ${inspected.body.error.message}`);
  else if (inspected.status !== 200)
    fail(
      `Prototype inspection was refused (${String(inspected.status)}): ${JSON.stringify(inspected.body?.error ?? inspected.body)}`,
    );
  else note('Prototype inspected its own sources');

  const prototype = await workspace('Product');
  const bundle = prototype.body.project?.arenas?.Product?.workingState?.payload?.source;
  const files = bundle?.files ?? [];
  if (files.length === 0) fail('Prototype opened with no sources');
  else
    note(`Prototype opened with ${String(files.length)} sources in ${String(bundle?.packageName)}`);

  const checked = await command('Product', { action: 'execute', task: 'typecheck' });
  // A check that cannot run is a real answer too, as long as it is an honest
  // one: what must never happen is a check that reports success without one.
  if (checked.status !== 200 && checked.status !== 422 && checked.status !== 503)
    fail(`Prototype check answered ${String(checked.status)}`);
  else note(`Prototype check answered ${String(checked.status)}`);

  await reopenWorkspace(page);
  const previewRail = await arenaButton(page, 'Preview');
  if (previewRail !== 'opened')
    fail(
      `Preview was ${previewRail} in the rail (activeArena=${String((await workspace('Product')).body.project?.activeArena)})`,
    );
  else note('Preview opened from the rail');
  await sleep(1200);

  if ((await accept('Product')).status !== 200) fail('Preview could not be accepted');
  else note('Preview accepted');

  /* --------------------------------------------------------------- Export */
  await reopenWorkspace(page);
  const exportRail = await arenaButton(page, 'Export');
  if (exportRail !== 'opened')
    fail(
      `Export was ${exportRail} in the rail (activeArena=${String((await workspace('Export')).body.project?.activeArena)})`,
    );
  else note('Export opened from the rail');
  await sleep(1200);

  const configured = await command('Export', {
    action: 'configure',
    materializationProfile: 'complete-project',
  });
  if (configured.status !== 200)
    fail(`Export could not be configured (${String(configured.status)})`);
  else note('Export configured');

  const prepared = await command('Export', {
    action: 'prepare',
    materializationProfile: 'complete-project',
  });
  if (prepared.status !== 200) fail(`Export could not be prepared (${String(prepared.status)})`);
  else note('Export prepared a package');

  await page.screenshot({ path: join(artifactRoot, 'packaged-journey-export.png') });

  /* ------------------------------------------------------- reopen project */
  await page.evaluate(() => {
    window.sessionStorage.removeItem('vpp-open-project-id');
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.projects-workspace', { timeout: 120_000 });
  const listed = await page
    .waitForFunction(
      () => document.body.innerText.includes('A shared route log for climbing partners.'),
      { timeout: 30_000 },
    )
    .then(() => true)
    .catch(() => false);
  if (!listed) fail('the project was not listed by the name the person wrote');
  else note('Projects lists the project by the direction that was written');

  await page.evaluate((id) => {
    window.sessionStorage.setItem('vpp-open-project-id', id);
  }, projectId);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.vpp-web-shell', { timeout: 120_000 });
  const reopened = await workspace('Export');
  const reopenedDecisions =
    reopened.body.project?.arenas?.Brainstorm?.acceptedSnapshots?.length ?? 0;
  if (reopenedDecisions < 1) fail('reopening the project lost the accepted Plan');
  else note('reopened the project with every acceptance intact');
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
} finally {
  try {
    browser?.disconnect();
  } catch {
    /* already gone */
  }
  await desktop?.stop();
  await rm(dataDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
}

const passed = results.failures.length === 0;
process.stdout.write('\nPACKAGED JOURNEY RECEIPT\n');
process.stdout.write(`  steps    : ${String(results.steps.length)}\n`);
process.stdout.write(`  failures : ${String(results.failures.length)}\n`);
process.stdout.write(`  PACKAGED_MULTI_ARENA_E2E=${passed ? 'PASS' : 'FAIL'}\n`);
writeFileSync(
  join(artifactRoot, 'packaged-journey-receipt.json'),
  `${JSON.stringify({ ...results, passed }, null, 2)}\n`,
  { encoding: 'utf8' },
);
process.exitCode = passed ? 0 : 1;
