/**
 * Shared helpers for the UI verification harness.
 *
 * Chromium is not bundled: set CHROME_PATH to any Chrome/Chromium binary.
 * The app must be running (`pnpm dev`, ideally with VPP_EVE_MOCK_MODEL=1).
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

export const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(here, '..', '..');
export const boardsDir = join(repoRoot, 'design', 'redesign', 'svg');
export const outDir = join(here, 'out');
export const origin = process.env.VPP_ORIGIN ?? 'http://localhost:3000';
export const headers = { 'content-type': 'application/json', 'x-vpp-dev-identity': 'gate3-local' };
export const sleep = (ms) => new Promise((settle) => setTimeout(settle, ms));

/*
 * Fault injection, for proving the checks classify failures correctly
 * (selftest.mjs). Both are inert unless set.
 *
 * SIMULATE_FETCH_FAILURE=<regex> — a harness request whose "METHOD url body"
 * matches fails exactly as an unreachable server does: TypeError "fetch
 * failed" with an ECONNRESET cause.
 */
if (process.env.SIMULATE_FETCH_FAILURE) {
  const pattern = new RegExp(process.env.SIMULATE_FETCH_FAILURE, 'u');
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (pattern.test(`${init.method ?? 'GET'} ${url} ${typeof init.body === 'string' ? init.body : ''}`))
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('read ECONNRESET (simulated)'), { code: 'ECONNRESET' }) });
    return realFetch(url, init);
  };
}

export const launch = async () => {
  const executablePath = process.env.CHROME_PATH;
  if (!executablePath) throw new Error('Set CHROME_PATH to a Chrome or Chromium binary.');
  return puppeteer.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  });
};

export const ensureDir = (path) => {
  mkdirSync(path, { recursive: true });
  return path;
};

/* ------------------------------------------------------------------ API */
/** The server could not be reached, or does not serve a route the harness needs. */
export class EnvironmentError extends Error {
  constructor(message) {
    super(message);
    this.name = 'EnvironmentError';
  }
}

export const api = async (path, init = {}) => {
  const method = init.method ?? 'GET';
  let response;
  try {
    response = await fetch(`${origin}${path}`, { ...init, headers });
  } catch (error) {
    // "fetch failed" alone hides why: name the request and the cause.
    throw new EnvironmentError(`${method} ${path} could not reach ${origin}: ${error.cause?.code ?? error.cause?.message ?? error.message}`);
  }
  const type = response.headers.get('content-type') ?? '';
  const text = await response.text();
  let body = {};
  if (/json/u.test(type)) body = JSON.parse(text);
  else if (text) body = { notJson: `${type || 'no content type'}: ${text.slice(0, 80)}` };
  return { status: response.status, body };
};

/**
 * Before any check: the app answers, and every API route the harness writes
 * through exists. A route that 404s (Next's dev server occasionally fails to
 * discover nested routes) would otherwise turn into dozens of misleading
 * failures. Exits with code 2 when the environment is not usable.
 */
export const preflight = async () => {
  const routes = ['commands/brainstorm', 'commands/system', 'commands/design', 'commands/prototype', 'commands/export', 'commands/start', 'checkpoints', 'product-pal/turns'];
  const problems = [];
  try {
    const listed = await api('/api/projects');
    if (listed.status !== 200 || !Array.isArray(listed.body.entries)) problems.push(`GET /api/projects answered ${listed.status} ${JSON.stringify(listed.body).slice(0, 120)}`);
    else {
      const created = await api('/api/projects', { method: 'POST', body: '{}' });
      const id = created.body?.project?.projectId;
      if (typeof id !== 'string') problems.push(`POST /api/projects answered ${created.status}`);
      else {
        for (const route of routes) {
          // An empty command is refused by validation (400 with a JSON error);
          // a 404 means the server does not serve the route at all.
          const answer = await api(`/api/projects/${id}/${route}`, { method: 'POST', body: '{}' });
          if (answer.status === 404 || answer.body.notJson !== undefined) problems.push(`POST .../${route} answered ${answer.status} ${answer.body.notJson ?? ''}`.trim());
        }
        await api(`/api/projects/${id}`, { method: 'DELETE' });
      }
    }
  } catch (error) {
    problems.push(error.message);
  }
  if (problems.length === 0) return;
  console.log(`ERROR  environment: the app at ${origin} is not usable for verification — nothing was checked.`);
  for (const problem of problems) console.log(`       ${problem}`);
  console.log('       Start it with `VPP_EVE_MOCK_MODEL=1 pnpm dev` (restart it if routes answer 404).');
  process.exit(2);
};

export const createProject = async () => {
  const created = await api('/api/projects', { method: 'POST', body: JSON.stringify({}) });
  const id = created.body?.project?.projectId;
  if (typeof id !== 'string') throw new Error(`PROJECT_CREATE_FAILED:${created.status}`);
  return id;
};

export const workspace = async (id, arena) => (await api(`/api/projects/${id}/workspace/${arena}`)).body;

/** Write one brief line as the person would, optionally with a status. */
export const writeBrief = async (id, field, value, status) => {
  const current = await workspace(id, 'Brainstorm');
  const response = await api(`/api/projects/${id}/commands/brainstorm`, {
    method: 'POST',
    body: JSON.stringify({ field, value, ...(status ? { status } : {}), expectedWorkingRevision: current.workingRevision }),
  });
  if (response.status !== 200) throw new Error(`BRIEF_FAILED:${field}:${response.status}:${JSON.stringify(response.body).slice(0, 200)}`);
  return response.body;
};

export const seedRouteLog = async () => {
  const { seedJourneyProject } = await import(join(repoRoot, 'scripts', 'seed-journey-project.mjs'));
  return seedJourneyProject(origin, headers);
};

/* -------------------------------------------------------------- browser */
export const newPage = async (browser, width = 1440, height = 900) => {
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  // INJECT_CSS lets a check be run against a deliberately broken page, to
  // prove the check can fail (e.g. INJECT_CSS='.arena-content{margin:0!important}').
  if (process.env.INJECT_CSS)
    await page.evaluateOnNewDocument((css) => {
      document.addEventListener('DOMContentLoaded', () => {
        const style = document.createElement('style');
        style.textContent = css;
        document.head.append(style);
      });
    }, process.env.INJECT_CSS);
  // CPU_THROTTLE=4 runs the page as if on a machine four times slower, to
  // flush out scenarios that only work because this machine is fast.
  if (Number(process.env.CPU_THROTTLE) > 1) {
    const session = await page.createCDPSession();
    await session.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.CPU_THROTTLE) });
  }
  // FAULT='{"match":"<regex on METHOD url body>","status":503,"body":{...},"times":1}'
  // answers matching requests from the page with that response instead of
  // letting them reach the server.
  if (process.env.FAULT) {
    const fault = JSON.parse(process.env.FAULT);
    const pattern = new RegExp(fault.match, 'u');
    let left = fault.times ?? Infinity;
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      if (request.isInterceptResolutionHandled()) return;
      if (left > 0 && pattern.test(`${request.method()} ${request.url()} ${request.postData() ?? ''}`)) {
        left -= 1;
        return request.respond({ status: fault.status ?? 503, contentType: 'application/json', body: JSON.stringify(fault.body ?? { success: false, error: { code: 'INJECTED', message: 'Injected fault' } }) });
      }
      return request.continue();
    });
  }
  page.errors = [];
  page.on('pageerror', (error) => page.errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') page.errors.push(message.text());
  });
  return page;
};

export const openHome = async (page) => {
  await page.goto(origin, { waitUntil: 'networkidle2' });
  await page.evaluate(() => sessionStorage.removeItem('vpp-open-project-id'));
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.projects-workspace', { timeout: 90_000 });
  await settle(page);
};

export const openProject = async (page, id) => {
  if (!page.url().startsWith(origin)) await page.goto(origin, { waitUntil: 'networkidle2' });
  await page.evaluate((projectId) => sessionStorage.setItem('vpp-open-project-id', projectId), id);
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.vpp-web-shell', { timeout: 90_000 });
  await settle(page);
};

/** The scenario could not reach the state it claims to show (not a product verdict). */
export class ScenarioError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ScenarioError';
  }
}

const ARENA_KEYS = { Plan: 'Brainstorm', Structure: 'System', Design: 'Design', Preview: 'Product', Export: 'Export' };

/**
 * Waits until `probe` (evaluated in the page) returns something truthy.
 * Throws ScenarioError naming what never happened.
 */
export const until = async (page, probe, label, { timeout = 60_000, args = [] } = {}) => {
  try {
    const handle = await page.waitForFunction(probe, { timeout, polling: 200 }, ...args);
    return await handle.jsonValue();
  } catch (error) {
    if (error?.name === 'TimeoutError') throw new ScenarioError(`${label} did not happen within ${Math.round(timeout / 1000)}s`);
    throw error;
  }
};

/**
 * Opens a step from the journey stepper and proves it opened: the shell, the
 * main region and the stepper's current step all name it. Throws otherwise.
 */
export const selectArena = async (page, label) => {
  const key = ARENA_KEYS[label];
  if (key === undefined) throw new ScenarioError(`"${label}" is not a step`);
  await until(
    page,
    (name) => {
      const target = [...document.querySelectorAll('nav[aria-label="Project steps"] button')].find(
        (node) => (node.querySelector('.journey-step-name')?.textContent ?? '').trim() === name,
      );
      return target !== undefined && !target.disabled;
    },
    `the ${label} step to be offered`,
    { args: [label], timeout: 30_000 },
  );
  await page.evaluate((name) => {
    [...document.querySelectorAll('nav[aria-label="Project steps"] button')]
      .find((node) => (node.querySelector('.journey-step-name')?.textContent ?? '').trim() === name)
      .click();
  }, label);
  await until(
    page,
    (arena) =>
      document.querySelector('.vpp-web-shell')?.getAttribute('data-arena') === arena &&
      document.querySelector('nav[aria-label="Project steps"] button[aria-current="page"]')?.getAttribute('data-arena') === arena,
    `${label} to open`,
    { args: [key], timeout: 30_000 },
  );
  await settle(page);
  return true;
};

/**
 * Clicks the button with this accessible name once it exists and is enabled;
 * throws ScenarioError if it never is. (The old clickButton returned false
 * and let a scenario carry on in the wrong state.)
 */
export const mustClick = async (page, name, { timeout = 60_000 } = {}) => {
  await until(
    page,
    (label) => [...document.querySelectorAll('button')].some((node) => (node.getAttribute('aria-label') ?? node.textContent ?? '').trim() === label && !node.disabled),
    `the "${name}" button to be available`,
    { args: [name], timeout },
  );
  await page.evaluate((label) => {
    [...document.querySelectorAll('button')].find((node) => (node.getAttribute('aria-label') ?? node.textContent ?? '').trim() === label && !node.disabled).click();
  }, name);
  await settle(page);
};

/** Kept for ad-hoc scripts; scenarios use mustClick. */
export const clickButton = async (page, name) => {
  const ok = await page.evaluate((label) => {
    const target = [...document.querySelectorAll('button')].find(
      (node) => (node.getAttribute('aria-label') ?? node.textContent ?? '').trim() === label,
    );
    if (target === undefined || target.disabled) return false;
    target.click();
    return true;
  }, name);
  await settle(page);
  return ok;
};

/** Wait for animations and fonts, and let toasts leave. */
export const settle = async (page, ms = 500) => {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined)));
  });
  await sleep(ms);
};

export const withoutToasts = async (page) => {
  for (let i = 0; i < 30; i += 1) {
    if (await page.evaluate(() => document.querySelector('[data-sonner-toast]') === null)) return;
    await sleep(300);
  }
};

/* --------------------------------------------------------------- boards */
export const boardSize = (name) => {
  const svg = readFileSync(join(boardsDir, `${name}.svg`), 'utf8');
  const [, w, h] = svg.match(/width="(\d+)" height="(\d+)"/u);
  return { width: Number(w), height: Number(h) };
};

export const renderBoard = async (browser, name, path) => {
  const { width, height } = boardSize(name);
  const page = await newPage(browser, width, height);
  await page.goto(`file://${join(boardsDir, `${name}.svg`)}`, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path });
  await page.close();
  return { width, height };
};
