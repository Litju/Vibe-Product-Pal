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
  ARENA_SURFACES,
  AXE_SOURCE,
  LAYOUT_PROBE,
  REQUIRED_SURFACES,
  SURFACE_PROBE,
  VIEWPORTS,
  coverageFailures,
  failuresFor,
  summarizeAxe,
  surfaceMismatch,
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

/**
 * Waits until the live DOM is the surface asked for, or says why it is not.
 * Returns the mismatch reasons of the last probe; empty means reached.
 */
const waitForSurface = async (page, surface, timeout = 15_000) => {
  const deadline = Date.now() + timeout;
  let reasons = ['not probed'];
  while (Date.now() < deadline) {
    const probe = await page.evaluate(SURFACE_PROBE).catch(() => null);
    reasons = surfaceMismatch(surface, probe);
    if (reasons.length === 0) return reasons;
    await sleep(250);
  }
  return reasons;
};

/** Selects an arena by its step and proves the shell actually shows it. */
const selectArena = async (page, entry) => {
  const clicked = await page.evaluate((name) => {
    const target = [...document.querySelectorAll('nav[aria-label="Project steps"] button')].find(
      (node) => (node.querySelector('.journey-step-name')?.textContent ?? '').trim() === name,
    );
    if (target === undefined) return 'no step button';
    if (target.disabled) return 'step is locked';
    target.click();
    return null;
  }, entry.label);
  if (clicked !== null) return [clicked];
  return await waitForSurface(page, entry.surface);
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

  const executablePath = process.env.CHROME_PATH ?? CHROME_CANDIDATES.find(Boolean);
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

      // Every surface is either measured after proving it is the right one,
      // or recorded as a failure with the reason it could not be reached.
      const surfaces = [];
      const reach = async (surface, reasons) => {
        if (reasons.length === 0) surfaces.push([surface, await measure(page)]);
        else surfaces.push([surface, { unreached: reasons.join('; ') }]);
      };

      await openProjects(page);
      await reach('Projects', await waitForSurface(page, 'Projects'));

      await openProject(page, projectId);
      // A seeded project opens on the arena it reached, so every surface --
      // Plan included -- has to be selected rather than assumed.
      for (const entry of ARENA_SURFACES)
        await reach(entry.surface, await selectArena(page, entry));

      // Product Pal: the persistent rail where there is room, the drawer where
      // there is not. Either way it has to be open when it is measured.
      const palAlreadyOpen = (await page.evaluate(SURFACE_PROBE)).palOpen;
      let drawerOpened = false;
      if (!palAlreadyOpen)
        drawerOpened = await page.evaluate(() => {
          const trigger = [...document.querySelectorAll('.product-pal-collapsed button')].find(
            (node) => /open product pal/iu.test(node.getAttribute('aria-label') ?? ''),
          );
          if (trigger === undefined) return false;
          trigger.click();
          return true;
        });
      await reach(
        'Product Pal',
        palAlreadyOpen || drawerOpened
          ? await waitForSurface(page, 'Product Pal')
          : ['no way to open Product Pal'],
      );
      if (drawerOpened) {
        await page.keyboard.press('Escape');
        await sleep(300);
      }

      const accountOpened = await page.evaluate(() => {
        const trigger = [...document.querySelectorAll('button')].find(
          (node) =>
            (node.textContent ?? '').trim() === 'Account' ||
            node.getAttribute('aria-label') === 'Account',
        );
        if (trigger === undefined) return false;
        trigger.click();
        return true;
      });
      await reach(
        'Account/Security',
        accountOpened ? await waitForSurface(page, 'Account/Security') : ['no account control'],
      );

      for (const [surface, reading] of surfaces) {
        const surfaceFailures =
          reading.unreached !== undefined
            ? [`${surface} @ ${viewport.name}: SURFACE_NOT_REACHED (${reading.unreached})`]
            : failuresFor(surface, viewport.name, reading.layout, reading.axe);
        failures.push(...surfaceFailures);
        if (reading.unreached === undefined)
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

  // Nothing counts as a pass unless every surface at every viewport was measured.
  failures.push(...coverageFailures(VIEWPORTS, readings));

  const receipt = {
    origin,
    projectId,
    at: new Date().toISOString(),
    viewports: VIEWPORTS.map((viewport) => viewport.name),
    required: VIEWPORTS.length * REQUIRED_SURFACES.length,
    measured: readings.length,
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
      ? `\nSURFACES=${String(readings.length)}/${String(receipt.required)}\nRESPONSIVE=PASS\nACCESSIBILITY=PASS\n`
      : `\nRESPONSIVE/ACCESSIBILITY FAILURES (${String(failures.length)}):\n${failures.map((line) => `  ${line}`).join('\n')}\n`,
  );
  process.exitCode = failures.length === 0 ? 0 : 1;
};

await run();
