/**
 * Packaged desktop lifecycle proof.
 *
 * Launch, work, quit, relaunch: the project must still be there, and the local
 * application server must be gone once the app is.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer-core';
import { startDesktopHost, sleep } from './twin-parity.mjs';

const checks = [];
const failures = [];
const ok = (line) => {
  checks.push(line);
  process.stdout.write(`  ${line}\n`);
};
const bad = (line) => {
  failures.push(line);
  process.stdout.write(`  FAIL ${line}\n`);
};

const dataDirectory = join(tmpdir(), `vpp-lifecycle-${Date.now().toString(36)}`);
mkdirSync(dataDirectory, { recursive: true });

const attach = async (host) => {
  const browser = await puppeteer.connect({
    browserURL: `http://127.0.0.1:${String(host.debugPort)}`,
    defaultViewport: null,
  });
  let page;
  for (let i = 0; i < 240 && page === undefined; i += 1) {
    page = (await browser.pages()).find((p) => p.url().startsWith('http://127.0.0.1'));
    if (page === undefined) await sleep(500);
  }
  if (page === undefined) throw new Error('WINDOW_NEVER_LOADED');
  // The app opens on Projects, and only shows a workspace once one is open.
  // Waiting for the workspace alone waits for something that has not been
  // asked for yet.
  await page.waitForSelector('.projects-workspace, .vpp-web-shell', { timeout: 180_000 });
  const origin = new URL(page.url()).origin;
  const token = await page.evaluate('window.vppHost?.hostToken ?? ""');
  return { browser, page, origin, token };
};

/** Opens one project in the window, the way choosing it from Projects does. */
const openProject = async (page, projectId) => {
  await page.evaluate((id) => {
    window.sessionStorage.setItem('vpp-open-project-id', id);
  }, projectId);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.vpp-web-shell', { timeout: 180_000 });
};

const serverAnswers = async (origin) => {
  try {
    const response = await fetch(`${origin}/`, { redirect: 'manual' });
    return response.status > 0;
  } catch {
    return false;
  }
};

const PROJECT = `lifecycle-${Date.now().toString(36)}`;

try {
  process.stdout.write('\nFIRST LAUNCH\n');
  let host = await startDesktopHost(dataDirectory);
  let session = await attach(host);
  ok(`Electron started its own server and loaded VPP at ${session.origin}`);
  if (/^http:\/\/127\.0\.0\.1:/u.test(session.origin)) ok('server is loopback-only');
  else bad(`server is not loopback-bound: ${session.origin}`);

  const headers = {
    'content-type': 'application/json',
    'x-vpp-desktop-host-token': session.token,
  };
  const created = await fetch(`${session.origin}/api/projects`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ projectId: PROJECT }),
  });
  if (created.status === 201) ok(`project ${PROJECT} created through the packaged host`);
  else bad(`project creation returned ${String(created.status)}`);

  const mutated = await fetch(`${session.origin}/api/projects/${PROJECT}/commands/brainstorm`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      field: 'product-direction',
      value: 'A shared route log for climbing partners.',
      expectedWorkingRevision: 1,
    }),
  });
  if (mutated.status === 200) ok('a canonical command advanced the project');
  else bad(`canonical command returned ${String(mutated.status)}`);

  await openProject(session.page, PROJECT);
  ok('the created project opened in the packaged window');

  const palPresent = await session.page.evaluate(
    () => document.querySelector('.product-pal') !== null,
  );
  if (palPresent) ok('Product Pal is present in the packaged window');
  else bad('Product Pal missing from the packaged window');

  const firstOrigin = session.origin;
  session.browser.disconnect();

  process.stdout.write('\nQUIT\n');
  await host.stop();
  // Electron owns the server; when the app goes, the server must go with it.
  let stopped = false;
  for (let i = 0; i < 60 && !stopped; i += 1) {
    await sleep(1000);
    stopped = !(await serverAnswers(firstOrigin));
  }
  if (stopped) ok('quitting Electron stopped the local application server');
  else bad(`local server still answering on ${firstOrigin} after quit`);

  process.stdout.write('\nRESTART\n');
  host = await startDesktopHost(dataDirectory);
  session = await attach(host);
  ok(`relaunched and loaded VPP at ${session.origin}`);
  const restartHeaders = {
    'content-type': 'application/json',
    'x-vpp-desktop-host-token': session.token,
  };
  const reread = await fetch(`${session.origin}/api/projects/${PROJECT}/workspace/Brainstorm`, {
    headers: restartHeaders,
  });
  const body = await reread.json().catch(() => ({}));
  const value = body?.project?.arenas?.Brainstorm?.workingState?.payload?.decisions?.find(
    (d) => d.id === 'product-direction',
  )?.value;
  if (reread.status === 200 && value === 'A shared route log for climbing partners.')
    ok('restart restored the project exactly as it was left');
  else
    bad(
      `restart did not restore the project (status ${String(reread.status)}, value ${String(value)})`,
    );

  session.browser.disconnect();
  await host.stop();
} catch (error) {
  bad(error instanceof Error ? error.message : String(error));
}

process.stdout.write('\nLIFECYCLE RECEIPT\n');
process.stdout.write(`  checks   : ${String(checks.length)}\n`);
process.stdout.write(`  failures : ${String(failures.length)}\n`);
process.exit(failures.length === 0 ? 0 : 1);
