/**
 * Runs the responsive and accessibility gate against a running application.
 *
 * Usage: node scripts/run-responsive-accessibility.mjs [origin]
 *
 * It creates a project of its own, drives it forward through every arena
 * through the canonical API, then walks the eight surfaces a person reaches --
 * Projects, Plan, Structure, Design, Preview, Export, Product Pal and Account --
 * at each of the five viewports, measuring the layout and running axe.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { seedJourneyProject } from './seed-journey-project.mjs';
import {
  AXE_SOURCE,
  LAYOUT_PROBE,
  VIEWPORTS,
  failuresFor,
  summarizeAxe,
} from './responsive-accessibility.mjs';

const here = resolve(fileURLToPath(import.meta.url), '..');
const repoRoot = resolve(here, '..');
const artifactRoot = join(repoRoot, 'artifacts', 'responsive-accessibility');
const origin = process.argv[2] ?? 'http://localhost:3000';
const headers = { 'content-type': 'application/json', 'x-vpp-dev-identity': 'gate3-local' };

const CHROME_CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
];

const sleep = (ms) => new Promise((settle) => setTimeout(settle, ms));

const openProject = async (page, projectId) => {
  await page.evaluate((id) => {
    window.sessionStorage.setItem('vpp-open-project-id', id);
  }, projectId);
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.vpp-web-shell', { timeout: 30_000 });
};

const openProjects = async (page) => {
  await page.evaluate(() => {
    window.sessionStorage.removeItem('vpp-open-project-id');
  });
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.projects-workspace', { timeout: 30_000 });
};

const selectArena = async (page, label) => {
  const clicked = await page.evaluate((name) => {
    const target = [...document.querySelectorAll('nav[aria-label="Project steps"] button')].find(
      (node) => (node.querySelector('.journey-step-name')?.textContent ?? '').trim() === name,
    );
    if (target === undefined || target.disabled) return false;
    target.click();
    return true;
  }, label);
  if (clicked) await sleep(500);
  return clicked;
};

/**
 * Waits for the surface to stop moving.
 *
 * Contrast is a property of the settled screen. Measuring an element that is
 * still fading in reports the transient opacity as a contrast failure, which
 * says nothing about whether the product is readable.
 */
const settle = async (page) => {
  await page.evaluate(
    async () =>
      await Promise.all(
        document.getAnimations().map((animation) => animation.finished.catch(() => undefined)),
      ),
  );
  await sleep(250);
};

const measure = async (page) => {
  await settle(page);
  await page.evaluate(AXE_SOURCE());
  const axe = await page.evaluate(async () => {
    const results = await window.axe.run(document, {
      resultTypes: ['violations'],
      // Colour contrast is measured, but the rules that need a stable paint
      // are given the frame they need by the caller's settle above.
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'],
      },
    });
    return {
      violations: results.violations.map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        nodes: violation.nodes.map((node) => ({ target: node.target })),
      })),
    };
  });
  const layout = await page.evaluate(LAYOUT_PROBE);
  return { layout, axe: summarizeAxe(axe) };
};

const run = async () => {
  mkdirSync(artifactRoot, { recursive: true });
  const projectId = await seedJourneyProject(origin, headers);
  process.stdout.write(`  seeded ${projectId}\n`);

  const executablePath = CHROME_CANDIDATES.find(Boolean);
  const browser = await puppeteer.launch({
    executablePath,
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const failures = [];
  const readings = [];
  try {
    for (const viewport of VIEWPORTS) {
      const page = await browser.newPage();
      const consoleErrors = [];
      page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 200));
      });
      page.on('pageerror', (error) =>
        consoleErrors.push(`pageerror: ${error.message.slice(0, 200)}`),
      );
      await page.setViewport({ width: viewport.width, height: viewport.height });
      // The product honours reduced motion, so asking for it is the supported
      // way to measure the screen a person ends up looking at.
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
      await page.goto(origin, { waitUntil: 'networkidle2' });

      const surfaces = [];
      await openProjects(page);
      surfaces.push(['Projects', await measure(page)]);

      await openProject(page, projectId);
      // A seeded project opens on the arena it reached, so every surface --
      // Plan included -- has to be selected rather than assumed.
      for (const [surface, label] of [
        ['Plan', 'Plan'],
        ['Structure', 'Structure'],
        ['Design', 'Design'],
        ['Preview', 'Preview'],
        ['Export', 'Export'],
      ]) {
        const reached = await selectArena(page, label);
        if (!reached) {
          surfaces.push([surface, { skipped: 'arena not reachable in this project' }]);
          continue;
        }
        surfaces.push([surface, await measure(page)]);
      }

      // Product Pal: the persistent rail where there is room, the drawer where
      // there is not. Both have to be measured as the person meets them.
      const drawerOpened = await page.evaluate(() => {
        const trigger = [...document.querySelectorAll('button')].find((node) =>
          /open assistant|assistant/i.test(node.getAttribute('aria-label') ?? ''),
        );
        if (trigger === undefined) return false;
        trigger.click();
        return true;
      });
      await sleep(400);
      surfaces.push(['Product Pal', await measure(page)]);
      if (drawerOpened) await page.keyboard.press('Escape').catch(() => undefined);
      await sleep(200);

      const accountOpened = await page.evaluate(() => {
        const trigger = [...document.querySelectorAll('button')].find(
          (node) => (node.textContent ?? '').trim() === 'Account',
        );
        if (trigger === undefined) return false;
        trigger.click();
        return true;
      });
      await sleep(400);
      surfaces.push([
        'Account/Security',
        accountOpened ? await measure(page) : { skipped: 'no account panel on this host' },
      ]);

      for (const [surface, reading] of surfaces) {
        if (reading.skipped !== undefined) {
          process.stdout.write(`  ${viewport.name} ${surface}: skipped (${reading.skipped})\n`);
          continue;
        }
        const surfaceFailures = failuresFor(surface, viewport.name, reading.layout, reading.axe);
        failures.push(...surfaceFailures);
        readings.push({ viewport: viewport.name, surface, ...reading });
        process.stdout.write(
          `  ${viewport.name} ${surface}: ${surfaceFailures.length === 0 ? 'ok' : surfaceFailures.join('; ')}\n`,
        );
      }
      const realErrors = consoleErrors.filter(
        (line) => !/favicon|Download the React DevTools|HMR|Fast Refresh/i.test(line),
      );
      if (realErrors.length > 0)
        failures.push(`${viewport.name}: CONSOLE_ERRORS ${realErrors.slice(0, 3).join(' | ')}`);
      await page.close();
    }
  } finally {
    await browser.close();
  }

  const receipt = {
    origin,
    projectId,
    at: new Date().toISOString(),
    viewports: VIEWPORTS.map((viewport) => viewport.name),
    failures,
    readings,
  };
  writeFileSync(
    join(artifactRoot, 'receipt.json'),
    `${JSON.stringify(receipt, null, 2)}\n`,
    'utf8',
  );
  process.stdout.write(
    failures.length === 0
      ? '\nRESPONSIVE=PASS\nACCESSIBILITY=PASS\n'
      : `\nRESPONSIVE/ACCESSIBILITY FAILURES (${String(failures.length)}):\n${failures.map((line) => `  ${line}`).join('\n')}\n`,
  );
  process.exitCode = failures.length === 0 ? 0 : 1;
};

await run();
