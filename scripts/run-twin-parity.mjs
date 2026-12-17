/**
 * Runs the twin parity harness and prints a receipt.
 *
 * Exits non-zero on any difference that is not an allowed host difference.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer-core';
import {
  VIEWPORTS,
  artifactRoot,
  captureHost,
  chromeExecutable,
  compareDigests,
  compareJourneys,
  openProjectInWindow,
  runCanonicalJourney,
  startDesktopHost,
  startWebHost,
  sleep,
} from './twin-parity.mjs';

const results = { semantic: [], state: [], visual: [], failures: [] };
const note = (bucket, line) => {
  results[bucket].push(line);
  process.stdout.write(`  ${line}\n`);
};
const fail = (line) => {
  results.failures.push(line);
  process.stdout.write(`  FAIL ${line}\n`);
};

const run = `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
const desktopDataDirectory = join(tmpdir(), `vpp-parity-desktop-${run}`);
const parityRepositoryRoot = join(tmpdir(), `vpp-parity-repo-${run}`);
// A random token per run: the parity platform accepts nothing else.
const parityHostToken = randomBytes(32).toString('hex');
mkdirSync(desktopDataDirectory, { recursive: true });
mkdirSync(parityRepositoryRoot, { recursive: true });
rmSync(artifactRoot, { recursive: true, force: true });
mkdirSync(artifactRoot, { recursive: true });

let web;
let desktop;
let chrome;
let electronBrowser;

const shutdown = async () => {
  try {
    await chrome?.close();
  } catch {
    /* already gone */
  }
  try {
    electronBrowser?.disconnect();
  } catch {
    /* already gone */
  }
  await desktop?.stop();
  await web?.stop();
};

try {
  process.stdout.write('\nSTARTING HOSTS\n');
  web = await startWebHost(parityRepositoryRoot, parityHostToken);
  note('semantic', `web host ready at ${web.origin}`);

  desktop = await startDesktopHost(desktopDataDirectory);
  note('semantic', `packaged desktop app ready (debugger :${String(desktop.debugPort)})`);

  // Attach to the window the packaged app opened for itself.
  electronBrowser = await puppeteer.connect({
    browserURL: `http://127.0.0.1:${String(desktop.debugPort)}`,
    defaultViewport: null,
  });
  const deadline = Date.now() + 120_000;
  let desktopPage;
  while (Date.now() < deadline) {
    const pages = await electronBrowser.pages();
    desktopPage = pages.find((page) => page.url().startsWith('http://127.0.0.1'));
    if (desktopPage !== undefined) break;
    await sleep(500);
  }
  if (desktopPage === undefined) throw new Error('DESKTOP_WINDOW_NEVER_LOADED_THE_APPLICATION');
  const desktopOrigin = new URL(desktopPage.url()).origin;
  note('semantic', `desktop window loaded ${desktopOrigin}`);

  // PACKAGED_DESKTOP: the local server must not be reachable off-host.
  if (!/^http:\/\/127\.0\.0\.1:/u.test(desktopOrigin))
    fail(`desktop server is not loopback-bound: ${desktopOrigin}`);
  else note('semantic', 'desktop application server is loopback-only');

  const desktopHostToken = await desktopPage.evaluate('window.vppHost?.hostToken ?? null');
  if (typeof desktopHostToken !== 'string' || desktopHostToken.length === 0)
    fail('desktop native capability bridge did not expose a launch token');
  else note('semantic', 'native capability bridge present in the window');

  const desktopApi = {
    origin: desktopOrigin,
    headers: {
      'content-type': 'application/json',
      'x-vpp-desktop-host-token': desktopHostToken,
    },
  };

  /* ---------------------------------------------------- canonical journey */
  process.stdout.write('\nCANONICAL JOURNEY\n');
  // A fresh project per run on each host: the desktop keeps its data between
  // launches (which is the point), so a fixed id would collide with itself.
  const nonce = Date.now().toString(36);
  const webProjectId = `parity-web-${nonce}`;
  const desktopProjectId = `parity-desktop-${nonce}`;
  const webSteps = await runCanonicalJourney(web, webProjectId);
  const desktopSteps = await runCanonicalJourney(desktopApi, desktopProjectId);
  const journeyDifferences = compareJourneys(
    webSteps,
    desktopSteps,
    webProjectId,
    desktopProjectId,
  );
  if (journeyDifferences.length === 0)
    note('state', `journey of ${String(webSteps.length)} steps produced identical canonical state`);
  else for (const difference of journeyDifferences) fail(`journey: ${difference}`);

  const webRevision = webSteps.at(-2)?.body?.project?.revision;
  const desktopRevision = desktopSteps.at(-2)?.body?.project?.revision;
  if (webRevision === desktopRevision)
    note('state', `canonical revision matched after the journey (${String(webRevision)})`);
  else fail(`canonical revision ${String(webRevision)} vs ${String(desktopRevision)}`);

  /* ---------------------------------------------------- rendered parity */
  process.stdout.write('\nRENDERED PARITY\n');
  chrome = await puppeteer.launch({
    executablePath: chromeExecutable(),
    headless: 'new',
    pipe: true,
    timeout: 90_000,
    // Do not hide scrollbars: the desktop window shows them, and hiding them
    // in the browser alone makes every narrow viewport differ by their width.
    args: ['--no-sandbox'],
  });
  const webPage = await chrome.newPage();
  // The harness plays the part the Electron preload plays on the desktop: it
  // supplies the host bridge the capability layer looks for. The application
  // is unchanged -- it simply sees a host that supplies its own account and
  // identifies itself with a launch token, exactly as the desktop does.
  await webPage.evaluateOnNewDocument((token) => {
    Object.defineProperty(window, 'vppHost', {
      value: Object.freeze({ hostToken: token }),
      configurable: false,
      writable: false,
    });
  }, parityHostToken);
  // A host that renders nothing is otherwise silent; keep what the page said.
  const pageDiagnostics = [];
  webPage.on('pageerror', (error) => pageDiagnostics.push(`pageerror: ${String(error)}`));
  webPage.on('console', (message) => {
    if (message.type() === 'error') pageDiagnostics.push(`console: ${message.text()}`);
  });
  webPage.on('requestfailed', (request) =>
    pageDiagnostics.push(`requestfailed: ${request.url()} ${request.failure()?.errorText ?? ''}`),
  );
  await webPage.goto(`${web.origin}/`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  // Projects is the product entry now. Select the journey project before
  // waiting for the arena shell; the old order waited on a shell that the
  // entry page intentionally does not render.
  const selectProjectBeforeShell = async (page, projectId) => {
    await page.evaluate((id) => {
      window.sessionStorage.setItem('vpp-open-project-id', id);
    }, projectId);
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 120_000 });
  };
  await selectProjectBeforeShell(webPage, webProjectId);
  await selectProjectBeforeShell(desktopPage, desktopProjectId);
  // A development host compiles routes on first use, so the opening handshake
  // can outlast the first paint. Reload once rather than give up on it.
  const awaitShell = async (page, label) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await page.waitForSelector('.vpp-web-shell', { timeout: 120_000 });
        note('semantic', `${label} host mounted the canonical shell`);
        return true;
      } catch {
        if (attempt === 0) {
          await page.reload({ waitUntil: 'domcontentloaded', timeout: 120_000 });
          continue;
        }
        const seen = await page
          .evaluate(() => document.body.innerText.slice(0, 160).replace(/\s+/g, ' '))
          .catch(() => '<unreadable>');
        fail(`${label} host never mounted the canonical shell; showing: ${seen}`);
        for (const line of pageDiagnostics.slice(0, 6)) fail(`${label} page said: ${line}`);
        return false;
      }
    }
    return false;
  };
  const webMounted = await awaitShell(webPage, 'web');
  const desktopMounted = await awaitShell(desktopPage, 'desktop');
  if (!webMounted || !desktopMounted) throw new Error('A HOST DID NOT MOUNT THE APPLICATION');

  // Both windows now open the project the journey just built, so the two hosts
  // are compared on the same canonical state rather than on whatever each
  // happened to create for itself at launch.
  await openProjectInWindow(webPage, webProjectId);
  await openProjectInWindow(desktopPage, desktopProjectId);
  note('semantic', 'both hosts opened the journey project');

  for (const viewport of VIEWPORTS) {
    const webCapture = await captureHost(webPage, 'web', viewport);
    const desktopCapture = await captureHost(desktopPage, 'desktop', viewport);
    const differences = compareDigests(webCapture.digest, desktopCapture.digest);
    if (differences.length === 0)
      note(
        'visual',
        `${viewport.name}: same arena, rail, controls and composition (${String(
          webCapture.digest.controls.length,
        )} controls)`,
      );
    else for (const difference of differences) fail(`${viewport.name}: ${difference}`);
  }

  writeFileSync(
    join(artifactRoot, 'receipt.json'),
    JSON.stringify({ ...results, generatedAt: new Date().toISOString() }, null, 2),
  );
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
} finally {
  await shutdown();
}

process.stdout.write('\nTWIN PARITY RECEIPT\n');
process.stdout.write(`  semantic checks : ${String(results.semantic.length)}\n`);
process.stdout.write(`  state checks    : ${String(results.state.length)}\n`);
process.stdout.write(`  visual checks   : ${String(results.visual.length)}\n`);
process.stdout.write(`  failures        : ${String(results.failures.length)}\n`);
process.stdout.write(`  screenshots     : ${artifactRoot}\n`);
process.exit(results.failures.length === 0 ? 0 : 1);
