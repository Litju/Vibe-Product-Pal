/**
 * Sends messages that carry a screenshot through the production build, with the fixture model.
 *
 *   node scripts/check-screenshot-turn.mjs
 *
 * Eve puts each screenshot in its own sandbox before the model is asked. A build whose
 * sandbox cannot open answers every such message with "could not finish", and no other gate
 * sends one. Two messages, because the second reopens what the first created.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { seedJourneyProject } from './seed-journey-project.mjs';
import { chromeExecutable, sleep, startWebHost } from './twin-parity.mjs';

const token = randomBytes(32).toString('hex');
const dataRoot = mkdtempSync(join(tmpdir(), 'vpp-screenshot-'));
const startedAt = Date.now();
const host = await startWebHost(dataRoot, token);
let browser;
try {
  const id = await seedJourneyProject(host.origin, {
    ...host.headers,
    'content-type': 'application/json',
  });
  browser = await puppeteer.launch({ executablePath: chromeExecutable(), headless: true });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument(
    (hostToken, projectId) => {
      Object.defineProperty(window, 'vppHost', { value: Object.freeze({ hostToken }) });
      sessionStorage.setItem('vpp-open-project-id', projectId);
    },
    token,
    id,
  );
  await page.goto(host.origin, { waitUntil: 'networkidle2', timeout: 120_000 });
  // Only the steps that show drawn work are photographed; Plan and Export are not.
  const step = async (name) => {
    await page.evaluate((wanted) => {
      [...document.querySelectorAll('nav[aria-label="Project steps"] button')]
        .find((node) => node.querySelector('.journey-step-name')?.textContent?.trim() === wanted)
        ?.click();
    }, name);
    await page.waitForSelector('.vpp-web-shell');
    await sleep(3000);
  };
  await step('Structure');
  for (const text of ['What is on this screen?', 'And what should I look at next?']) {
    if ((await page.$('[aria-label="Message Product Pal"]')) === null)
      await (await page.$('.product-pal-collapsed button'))?.click();
    const composer = await page.waitForSelector('[aria-label="Message Product Pal"]');
    const count = () =>
      page.evaluate(() =>
        ['complete', 'failed', 'stopped'].map(
          (state) => document.querySelectorAll(`.message-assistant.message-${state}`).length,
        ),
      );
    const before = await count();
    await composer.type(text);
    await page.keyboard.press('Enter');
    const deadline = Date.now() + 120_000;
    let now = before;
    while (String(now) === String(before)) {
      if (Date.now() > deadline) throw new Error(`no answer to "${text}"`);
      await sleep(500);
      now = await count();
    }
    if (now[0] <= before[0]) throw new Error(`"${text}" was not answered: ${now}`);
    await sleep(1500);
  }
  // The proof that a screenshot was really in the message is the runtime's own record.
  const logs = join(import.meta.dirname, '..', 'artifacts', 'twin-parity');
  const runtime = readdirSync(logs)
    .filter((name) => name.startsWith('web-eve-runtime-'))
    .map((name) => join(logs, name))
    .filter((path) => statSync(path).mtimeMs >= startedAt)
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n');
  if (!/opening sandbox session .* on backend "just-bash"/u.test(runtime))
    throw new Error('no message carried a screenshot, so this proves nothing');
  process.stdout.write('SCREENSHOT_TURNS=PASS\n');
} finally {
  await browser?.close();
  await host.stop();
  rmSync(dataRoot, { recursive: true, force: true });
}
