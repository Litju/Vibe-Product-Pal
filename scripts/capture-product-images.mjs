/**
 * Captures the product images used by the README.
 *
 * Usage: node scripts/capture-product-images.mjs [origin]
 *
 * It seeds a project that has reached every arena, walks the surfaces at
 * 1440x900, and writes one curated screenshot per surface into docs/images.
 * These are product visuals, not diagnostics: one image per surface, replaced
 * in place, never accumulated.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { seedJourneyProject } from './seed-journey-project.mjs';

const here = resolve(fileURLToPath(import.meta.url), '..');
const repoRoot = resolve(here, '..');
const imageRoot = join(repoRoot, 'docs', 'images');
const origin = process.argv[2] ?? 'http://localhost:3000';
const headers = { 'content-type': 'application/json', 'x-vpp-dev-identity': 'gate3-local' };

const CHROME_CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
];

const sleep = (ms) => new Promise((settle) => setTimeout(settle, ms));

const settle = async (page) => {
  await page.evaluate(
    async () =>
      await Promise.all(
        document.getAnimations().map((animation) => animation.finished.catch(() => undefined)),
      ),
  );
  await sleep(400);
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
  if (clicked) await sleep(700);
  return clicked;
};

/** Transient confirmations belong in the product, not in a product image. */
const withoutToasts = async (page) => {
  const gone = async () =>
    await page.evaluate(() => document.querySelector('[data-sonner-toast]') === null);
  for (let attempt = 0; attempt < 20 && !(await gone()); attempt += 1) await sleep(400);
};

const shoot = async (page, name) => {
  await settle(page);
  await withoutToasts(page);
  await page.screenshot({ path: join(imageRoot, `${name}.png`) });
  process.stdout.write(`  docs/images/${name}.png\n`);
};

const run = async () => {
  mkdirSync(imageRoot, { recursive: true });
  const projectId = await seedJourneyProject(origin, headers);
  process.stdout.write(`  seeded ${projectId}\n`);

  const browser = await puppeteer.launch({
    executablePath: CHROME_CANDIDATES.find(Boolean),
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.goto(origin, { waitUntil: 'networkidle2' });

    await page.evaluate(() => window.sessionStorage.removeItem('vpp-open-project-id'));
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('.projects-workspace', { timeout: 30_000 });
    await shoot(page, 'projects');

    await page.evaluate((id) => {
      window.sessionStorage.setItem('vpp-open-project-id', id);
    }, projectId);
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('.vpp-web-shell', { timeout: 30_000 });

    // A project that has reached every arena opens on the last one, so every
    // surface -- Plan included -- has to be selected deliberately.
    for (const [label, name] of [
      ['Plan', 'plan'],
      ['Structure', 'structure'],
      ['Design', 'design'],
      ['Preview', 'preview'],
      ['Export', 'export'],
    ]) {
      if (!(await selectArena(page, label))) {
        process.stdout.write(`  skipped ${label}: not reachable\n`);
        continue;
      }
      await shoot(page, name);
    }

    // Product Pal has its own surface only where the workspace is too narrow
    // to hold the rail beside it. At a wide size the rail is already in every
    // image above, so the one worth capturing on its own is the drawer.
    await page.setViewport({ width: 430, height: 932, deviceScaleFactor: 2 });
    await selectArena(page, 'Plan');
    await page.evaluate(() => {
      const trigger = [...document.querySelectorAll('button')].find((node) =>
        /open assistant|assistant|open product pal/i.test(node.getAttribute('aria-label') ?? ''),
      );
      trigger?.click();
    });
    await sleep(800);
    await shoot(page, 'product-pal');
  } finally {
    await browser.close();
  }
};

await run();
