/**
 * The packaged Windows app looks at a running generated app, with no model call.
 *
 *   node scripts/check-desktop-visual-loop.mjs --out <dir>
 *
 * Needs Windows, Docker and a packaged build; VPP_PACKAGED_APP names another copy of it. A
 * full-stack app with a planted layout defect is started from Preview. Product Pal (the
 * fixture model) is asked to look at it. The source is repaired through the ordinary patch
 * and approval, the app is looked at again, and it is then stopped from Export.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { sleep, startDesktopHost } from './twin-parity.mjs';

const at = process.argv.indexOf('--out');
if (at < 0) throw new Error('usage: check-desktop-visual-loop.mjs --out <dir>');
const out = resolve(process.argv[at + 1]);
mkdirSync(out, { recursive: true });
const root = resolve(import.meta.dirname, '..');
const packaged =
  process.env.VPP_PACKAGED_APP ??
  join(root, 'apps', 'desktop', 'out', 'VibeProductPal-win32-x64', 'VibeProductPal.exe');
const app = JSON.parse(readFileSync(join(root, 'scripts', 'lifecycle', 'roomly.json'), 'utf8'));
const TOO_WIDE = '\n.screen { min-width: 1600px; }\n';

const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};
const say = (line) => process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const filesUnder = (folder) =>
  existsSync(folder)
    ? readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
    : [];

const data = mkdtempSync(join(tmpdir(), 'vpp-visual-loop-'));
const dispatches = join(data, 'tool-dispatch.log');
const receipt = { packaged, steps: [] };
let owner;
const host = await startDesktopHost(data, {
  environment: { VPP_EVE_MOCK_MODEL: '1', VPP_TOOL_DISPATCH_LOG: dispatches },
});
let browser;
let page;
const step = async (name, work) => {
  const from = Date.now();
  say(`== ${name}`);
  const detail = (await work()) ?? null;
  receipt.steps.push({ name, ms: Date.now() - from, detail });
  say(`   ok ${JSON.stringify(detail)?.slice(0, 400)}`);
};
try {
  browser = await puppeteer.connect({
    browserURL: `http://127.0.0.1:${host.debugPort}`,
    defaultViewport: null,
    protocolTimeout: 600_000,
  });
  let token;
  for (let wait = 0; wait < 240 && token === undefined; wait += 1) {
    for (const candidate of await browser.pages()) {
      token = await candidate
        .evaluate(() => (location.protocol === 'http:' ? window.vppHost?.hostToken : undefined))
        .catch(() => undefined);
      if (token === undefined) continue;
      page = candidate;
      break;
    }
    if (token === undefined) await sleep(500);
  }
  expect(token !== undefined, 'the window did not open');
  const origin = new URL(page.url()).origin;
  const call = async (path, body) => {
    const response = await fetch(`${origin}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', 'x-vpp-desktop-host-token': token },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const answer = await response.json();
    if (!response.ok || answer.success === false)
      throw new Error(`${path}: ${response.status} ${JSON.stringify(answer).slice(0, 600)}`);
    return answer;
  };
  let project;
  const workspace = (arena) => call(`/api/projects/${project}/workspace/${arena}`);
  const send = async (path, arena, body) =>
    call(`/api/projects/${project}/${path}`, {
      ...body,
      expectedWorkingRevision: (await workspace(arena)).workingRevision,
    });
  const accept = (arena) => send('checkpoints', arena, { arena, advance: true, reason: 'accept' });
  const begin = (arena) => send('commands/start', arena, { arena });
  const prototype = (body) => send('commands/prototype', 'Product', body);
  const press = async (pattern) => {
    const pressed = await page.evaluate((source) => {
      const button = [...document.querySelectorAll('button')].find(
        (item) =>
          new RegExp(source, 'iu').test((item.textContent ?? '').trim()) &&
          !item.disabled &&
          item.offsetParent !== null,
      );
      button?.click();
      return button !== undefined;
    }, pattern.source);
    expect(pressed, `no button matches ${pattern}`);
  };
  const waitText = (pattern, timeout) =>
    page.waitForFunction(
      (source) => new RegExp(source, 'iu').test(document.body.innerText),
      { timeout, polling: 500 },
      pattern.source,
    );
  const ask = async (message) => {
    if ((await page.$('[aria-label="Message Product Pal"]')) === null)
      await (await page.$('.product-pal-collapsed button'))?.click();
    const composer = await page.waitForSelector('[aria-label="Message Product Pal"]');
    const answered = () =>
      page.evaluate(() => document.querySelectorAll('.message-assistant.message-complete').length);
    const before = await answered();
    await composer.type(message);
    await page.keyboard.press('Enter');
    const deadline = Date.now() + 180_000;
    while ((await answered()) <= before) {
      expect(Date.now() < deadline, `no answer to "${message}"`);
      await sleep(500);
    }
  };

  await step('a generated app with a planted defect', async () => {
    project = (await call('/api/projects', {})).project.projectId;
    for (const [field, value] of app.brief)
      await send('commands/brainstorm', 'Brainstorm', { field, value });
    await accept('Brainstorm');
    await begin('System');
    await send('commands/system', 'System', {
      action: 'compose',
      mode: 'apply',
      draft: app.architecture,
    });
    await accept('System');
    await begin('Design');
    await accept('Design');
    await begin('Product');
    const styles = (await workspace('Product')).artifact.source.files.find(
      ({ path }) => path === 'src/styles.css',
    );
    await prototype({
      action: 'save',
      files: [{ path: styles.path, patch: styles.content + TOO_WIDE }],
    });
    return { project };
  });
  await step('started from Preview', async () => {
    await page.evaluate((id) => sessionStorage.setItem('vpp-open-project-id', id), project);
    await page.goto(origin, { waitUntil: 'networkidle2', timeout: 120_000 });
    await page.waitForSelector('.app-preview-shell', { timeout: 60_000 });
    await press(/^start the app$/u);
    await page.waitForSelector('iframe[title="Running app"]', { timeout: 600_000 });
    const label = 'label=com.vibeproductpal.role=app';
    const newest = docker('ps', '-q', '--filter', label).split(/\s+/u)[0];
    owner = docker(
      'inspect',
      '-f',
      '{{index .Config.Labels "com.vibeproductpal.ownerpid"}}',
      newest,
    );
    return { owner };
  });
  await step('Product Pal is sent real pixels, and looks for itself', async () => {
    await ask('Please look at the running app.');
    const log = readFileSync(dispatches, 'utf8');
    expect(/toolName=prototype_browser .*outcome=ok/u.test(log), `not looked at: ${log}`);
    const stored = filesUnder(join(data, 'product-pal-eve', 'attachments')).filter((path) =>
      path.includes(join('fs', 'workspace', 'attachments')),
    );
    expect(stored.length > 0, 'no picture reached Product Pal');
    const picture = readFileSync(stored[0]);
    expect(picture.length > 5_000, `only ${picture.length} bytes: that is not this app`);
    writeFileSync(join(out, '1-sent-with-the-message.png'), picture);
    const installed = join(dirname(packaged), 'resources', 'product-pal-agent-runtime');
    // The templates come with the package. Anything else was written while it ran.
    const strays = filesUnder(join(installed, '.eve')).filter(
      (path) => !/[\\/]just-bash[\\/]templates[\\/]/u.test(path),
    );
    expect(strays.length === 0, `written into the installation: ${strays[0]}`);
    return { stored: stored.map((path) => path.slice(data.length)), bytes: picture.length };
  });
  const observe = async (name) => {
    const { data: seen } = await prototype({ action: 'observe' });
    expect(seen.available, `not available: ${seen.reason}`);
    const { imageBase64, ...context } = seen.context;
    const kind = context.mediaType === 'image/png' ? 'png' : 'jpg';
    writeFileSync(join(out, `${name}.${kind}`), Buffer.from(imageBase64, 'base64'));
    writeFileSync(join(out, `${name}.json`), JSON.stringify({ ...seen, context }, null, 2));
    expect(seen.blank === undefined, 'the frame is blank');
    return seen;
  };
  await step('repaired through patch and approval', async () => {
    const before = await observe('2-before');
    const styles = (await workspace('Product')).artifact.source.files.find(
      ({ path }) => path === 'src/styles.css',
    );
    const { data: prepared } = await prototype({
      action: 'patch',
      operations: [
        {
          type: 'modify',
          path: styles.path,
          baseSha256: createHash('sha256').update(styles.content).digest('hex'),
          content: styles.content.replace(TOO_WIDE, ''),
        },
      ],
    });
    await prototype({ action: 'promote', promotion: prepared.promotion });
    await prototype({ action: 'preview', previewAction: 'restart' });
    const after = await observe('3-after');
    const width = (seen) => seen.page.horizontalOverflow.pageWidth;
    expect(before.page.horizontalOverflow.overflowing, 'the planted defect was not seen');
    expect(!after.page.horizontalOverflow.overflowing, 'the repair was not seen');
    expect(before.app.sourceFingerprint !== after.app.sourceFingerprint, 'the same source ran');
    expect(after.app.source === 'saved', 'the saved source does not run');
    return { before: width(before), after: width(after) };
  });
  await step('stopped from Export', async () => {
    await accept('Product');
    await page.goto(origin, { waitUntil: 'networkidle2', timeout: 120_000 });
    await waitText(/Your app is still running/u, 60_000);
    await page.screenshot({ path: join(out, '4-export.png') });
    const mine = ['--filter', `label=com.vibeproductpal.ownerpid=${owner}`];
    const apps = () => docker('ps', '-q', ...mine, '--filter', 'label=com.vibeproductpal.role=app');
    expect(apps() !== '', 'the app was not running');
    await press(/^stop the app$/u);
    await page.waitForFunction(
      () => !document.body.innerText.includes('Your app is still running'),
      { timeout: 60_000 },
    );
    expect(apps() === '', 'the container still runs');
    await page.screenshot({ path: join(out, '5-stopped.png') });
  });
  receipt.outcome = 'passed';
  process.stdout.write('DESKTOP_VISUAL_LOOP=PASS\n');
} catch (error) {
  receipt.outcome = String(error);
  await page?.screenshot({ path: join(out, 'failed.png') }).catch(() => undefined);
  throw error;
} finally {
  writeFileSync(join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
  await browser?.disconnect();
  await host.stop();
  // The window was ended by force, so what its own server owned is removed here.
  if (owner !== undefined) {
    const mine = ['--filter', `label=com.vibeproductpal.ownerpid=${owner}`];
    const names = (...list) =>
      docker(...list, '-q', ...mine)
        .split(/\s+/u)
        .filter(Boolean);
    for (const name of names('ps', '-a')) docker('rm', '-f', name);
    for (const name of names('network', 'ls')) docker('network', 'rm', name);
    for (const name of names('volume', 'ls')) docker('volume', 'rm', '-f', name);
  }
  rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
process.exit(process.exitCode ?? 0);
