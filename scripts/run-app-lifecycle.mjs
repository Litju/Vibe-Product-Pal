/**
 * The whole life of one application, with no model call.
 *
 *   node scripts/run-app-lifecycle.mjs <app.json> --out <dir> [--page-host localhost] [--desktop]
 *
 * Requirements, architecture and design go through the product's own HTTP commands,
 * the ones the editor and Product Pal use. The running app, the change, the checks,
 * the approval and the export are driven in the real page. The host is the production
 * standalone build with the fixture model, so this never reaches a provider. With
 * --desktop it is the packaged Windows application and its own window.
 *
 * Nothing here repairs what the product produced. The first step that is not true
 * ends the run as a failure, and the receipt keeps what was seen.
 */
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import puppeteer from 'puppeteer-core';
import { chromeExecutable, sleep, startDesktopHost, startWebHost } from './twin-parity.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index < 0 ? fallback : args[index + 1];
};
const appPath = args[0];
const out = option('--out') === undefined ? undefined : resolve(option('--out'));
if (appPath === undefined || appPath.startsWith('--') || out === undefined) {
  process.stderr.write('usage: run-app-lifecycle.mjs <app.json> --out <dir>\n');
  process.exit(2);
}
const app = JSON.parse(readFileSync(resolve(appPath), 'utf8'));
const pageHost = option('--page-host', '127.0.0.1');
const until = option('--until');
const desktop = args.includes('--desktop');
mkdirSync(out, { recursive: true });

const started = Date.now();
const receipt = {
  app: app.id,
  host: desktop ? (process.env.VPP_PACKAGED_APP ?? 'packaged build') : 'web',
  commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  dirty: execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim() !== '',
  providerRequests: 0,
  startedAt: new Date().toISOString(),
  steps: [],
  browser: [],
  outcome: 'incomplete',
};
const save = () => writeFileSync(join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
const say = (line) => process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);
const step = async (name, work) => {
  const from = Date.now();
  say(`== ${name}`);
  try {
    const detail = await work();
    receipt.steps.push({ name, status: 'passed', ms: Date.now() - from, detail: detail ?? null });
    say(`   ok ${Date.now() - from} ms ${detail === undefined ? '' : JSON.stringify(detail)}`);
    save();
    return detail;
  } catch (error) {
    receipt.steps.push({ name, status: 'failed', ms: Date.now() - from, detail: String(error) });
    save();
    throw error;
  }
};
const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};

const hostToken = randomBytes(32).toString('hex');
const dataRoot = mkdtempSync(join(tmpdir(), 'vpp-app-lifecycle-'));
/** The packaged app brings its own server, window and host token. */
const openDesktop = async () => {
  const started = await startDesktopHost(dataRoot);
  const connected = await puppeteer.connect({
    browserURL: `http://127.0.0.1:${started.debugPort}`,
    defaultViewport: null,
    protocolTimeout: 600_000,
  });
  for (let wait = 0; wait < 240; wait += 1) {
    for (const candidate of await connected.pages()) {
      const token = await candidate
        .evaluate(() => (location.protocol === 'http:' ? window.vppHost?.hostToken : undefined))
        .catch(() => undefined);
      if (token === undefined) continue;
      return {
        origin: new URL(candidate.url()).origin,
        headers: { 'content-type': 'application/json', 'x-vpp-desktop-host-token': token },
        stop: started.stop,
        browser: connected,
        page: candidate,
      };
    }
    await sleep(500);
  }
  await started.stop();
  throw new Error('DESKTOP_WINDOW_DID_NOT_OPEN');
};
const host = desktop ? await openDesktop() : await startWebHost(dataRoot, hostToken);
const origin = host.origin.replace('127.0.0.1', pageHost);
const api = async (path, init = {}) => {
  const response = await fetch(`${host.origin}${path}`, { ...init, headers: host.headers });
  return { status: response.status, body: await response.json().catch(() => ({})) };
};
const must = (name, result) => {
  if (!(result.status >= 200 && result.status < 300 && result.body?.success !== false))
    throw new Error(
      `${name}: ${result.status} ${JSON.stringify(result.body?.error ?? result.body).slice(0, 1500)}`,
    );
  return result.body;
};
let projectId;
const workspace = async (arena) =>
  must(`read ${arena}`, await api(`/api/projects/${projectId}/workspace/${arena}`));
const send = async (path, arena, payload) => {
  const { workingRevision } = await workspace(arena);
  return must(
    `${path} ${payload.action ?? payload.field ?? arena}`,
    await api(`/api/projects/${projectId}/${path}`, {
      method: 'POST',
      body: JSON.stringify({ ...payload, expectedWorkingRevision: workingRevision }),
    }),
  );
};
const command = (arena, payload) => send(`commands/${arena.toLowerCase()}`, arena, payload);
const accept = (arena) => send('checkpoints', arena, { arena, advance: true, reason: 'accept' });
const start = (arena) => send('commands/start', arena, { arena });
const productFiles = async () => (await workspace('Product')).artifact.source.files;

const browser =
  host.browser ??
  (await puppeteer.launch({
    executablePath: chromeExecutable(),
    headless: true,
    protocolTimeout: 600_000,
    args: ['--no-first-run', '--window-size=1440,960'],
    defaultViewport: { width: 1440, height: 960 },
  }));
let page;
let shots = 0;
const shot = async (name) => {
  shots += 1;
  await page.screenshot({ path: join(out, `${String(shots).padStart(2, '0')}-${name}.png`) });
};
const observe = (kind, text) => receipt.browser.push({ at: Date.now() - started, kind, text });

/** Presses a visible, enabled button the way a person does; fails when there is none. */
const press = async (pattern, scope = 'body') => {
  const label = await page.evaluate(
    (source, root) => {
      const match = new RegExp(source, 'iu');
      const button = [...document.querySelectorAll(`${root} button`)].find(
        (item) =>
          match.test((item.textContent ?? '').trim()) && !item.disabled && item.offsetParent,
      );
      button?.click();
      return button?.textContent?.trim() ?? null;
    },
    pattern.source,
    scope,
  );
  expect(label !== null, `no button matches ${pattern}`);
  say(`   pressed "${label}"`);
};
const text = () => page.evaluate(() => document.body.innerText);
const waitText = (pattern, timeout) =>
  page.waitForFunction(
    (source) => new RegExp(source, 'iu').test(document.body.innerText),
    { timeout, polling: 500 },
    pattern.source,
  );

/** What a person sees in the frame: its own document, its text and its actual pixels. */
const frameState = async () => {
  const element = await page.$('iframe[title="Running app"]');
  if (element === null) return { present: false };
  const src = await element.evaluate((node) => node.src);
  const frame = await element.contentFrame();
  const inner = await Promise.race([
    frame
      .evaluate(() => ({
        url: location.href,
        readyState: document.readyState,
        text: document.body?.innerText.trim().slice(0, 120) ?? '',
        root: document.getElementById('root')?.childElementCount ?? null,
        headings: document.querySelectorAll('h1,h2').length,
      }))
      .catch((error) => ({ error: String(error).slice(0, 200) })),
    sleep(5000).then(() => ({ error: 'frame did not answer in 5 s' })),
  ]);
  // Clipped from the page: a screenshot of the element alone never returns in Electron.
  const box = await element.boundingBox();
  const image =
    box === null
      ? null
      : await page.screenshot({ encoding: 'base64', clip: box }).catch(() => null);
  const colours =
    image === null
      ? 0
      : await page.evaluate(async (data) => {
          const picture = new Image();
          picture.src = `data:image/png;base64,${data}`;
          await picture.decode();
          const canvas = document.createElement('canvas');
          canvas.width = picture.width;
          canvas.height = picture.height;
          const context = canvas.getContext('2d');
          context.drawImage(picture, 0, 0);
          const { data: pixels } = context.getImageData(0, 0, canvas.width, canvas.height);
          const seen = new Set();
          for (let i = 0; i < pixels.length; i += 4 * 7)
            seen.add((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]);
          return seen.size;
        }, image);
  return { present: true, src, ...inner, colours };
};
/** A blank frame is one flat colour or no text; both must be false for it to count as shown. */
const isShown = (state) =>
  state.present &&
  /^https?:/u.test(state.url ?? '') &&
  state.headings > 0 &&
  (state.text ?? '').length > 0 &&
  state.colours > 8;

try {
  await step('requirements', async () => {
    const created = must(
      'create project',
      await api('/api/projects', { method: 'POST', body: '{}' }),
    );
    projectId = created.project.projectId;
    for (const [field, value] of app.brief) await command('Brainstorm', { field, value });
    await accept('Brainstorm');
    return { projectId, decisions: app.brief.length };
  });
  await step('architecture', async () => {
    await start('System');
    await command('System', { action: 'compose', mode: 'apply', draft: app.architecture });
    await accept('System');
    return { entities: app.architecture.dataModel.entities.map(({ name }) => name) };
  });
  await step('design', async () => {
    await start('Design');
    const design = (await workspace('Design')).artifact;
    await accept('Design');
    return { screens: design.screens.map(({ route }) => route) };
  });
  await step('generated source', async () => {
    await start('Product');
    const product = (await workspace('Product')).artifact;
    expect(product.implementation?.profile === 'fullstack-hono-pglite.v1', 'not a full-stack app');
    writeFileSync(join(out, 'spec.json'), JSON.stringify(product.implementation, null, 2));
    return {
      files: product.source.files.length,
      predicates: product.implementation.predicates.length,
      notBuilt: product.implementation.gaps.map(({ reason }) => reason),
    };
  });

  page = host.page ?? (await browser.newPage());
  page.on('console', (message) =>
    observe(`console-${message.type()}`, message.text().slice(0, 300)),
  );
  page.on('pageerror', (error) => observe('page-error', String(error).slice(0, 300)));
  page.on('requestfailed', (request) =>
    observe('request-failed', `${request.url().slice(0, 160)} ${request.failure()?.errorText}`),
  );
  page.on('response', (response) => {
    const frame = response.frame();
    if (frame === null || frame === page.mainFrame()) return;
    const headers = response.headers();
    observe(
      'frame-response',
      `${response.status()} ${response.url()} csp=${headers['content-security-policy'] ?? 'none'} xfo=${headers['x-frame-options'] ?? 'none'}`,
    );
  });
  await page.evaluateOnNewDocument(
    (token, id) => {
      if (window.top !== window) return;
      if (window.vppHost === undefined)
        Object.defineProperty(window, 'vppHost', { value: Object.freeze({ hostToken: token }) });
      sessionStorage.setItem('vpp-open-project-id', id);
      window.__longestStall = 0;
      let last = performance.now();
      setInterval(() => {
        const now = performance.now();
        window.__longestStall = Math.max(window.__longestStall, now - last - 100);
        last = now;
      }, 100);
    },
    hostToken,
    projectId,
  );
  const exported = join(out, 'exported');
  rmSync(exported, { recursive: true, force: true });
  let exportedFiles = 0;
  await page.exposeFunction('__vppWriteExport', (path, content) => {
    const target = resolve(exported, path);
    if (!target.startsWith(exported + sep)) throw new Error('Export path left the chosen folder.');
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
    exportedFiles += 1;
  });
  await page.evaluateOnNewDocument(() => {
    const written = new Set();
    const folder = (prefix) => ({
      kind: 'directory',
      name: prefix || 'export',
      getDirectoryHandle: async (name) => folder(prefix ? `${prefix}/${name}` : name),
      removeEntry: async (name) => void written.delete(prefix ? `${prefix}/${name}` : name),
      getFileHandle: async (name, options) => {
        const path = prefix ? `${prefix}/${name}` : name;
        if (options?.create !== true && !written.has(path))
          throw new DOMException(`${path} was not found`, 'NotFoundError');
        return {
          kind: 'file',
          name,
          createWritable: async () => {
            const parts = [];
            return {
              write: async (data) => {
                parts.push(typeof data === 'string' ? data : await new Blob([data]).text());
              },
              close: async () => {
                await window.__vppWriteExport(path, parts.join(''));
                written.add(path);
              },
            };
          },
        };
      },
    });
    window.showDirectoryPicker = async () => folder('');
  });

  const showApp = async (label, button) => {
    const history = [];
    await press(button);
    await page.waitForFunction(
      () =>
        document.querySelector('iframe[title="Running app"]') !== null ||
        document.body.innerText.includes('The app did not start'),
      { timeout: 600_000, polling: 100 },
    );
    expect(!(await text()).includes('The app did not start'), `app did not start: ${await text()}`);
    const from = Date.now();
    for (;;) {
      const state = await frameState();
      // The claim the page makes at this instant, next to what is really in the frame.
      state.claims = await page.evaluate(
        () => document.querySelector('.runtime-live-state')?.textContent?.trim() ?? '',
      );
      state.at = Date.now() - from;
      history.push(state);
      if (isShown(state) || Date.now() - from > 60_000) break;
      await sleep(250);
    }
    await shot(label);
    const last = history.at(-1);
    receipt[`${label}Frames`] = history;
    const falseReady = history.filter((state) => state.claims === 'Running' && !isShown(state));
    receipt[`${label}LongestStallMs`] = Math.round(
      await page.evaluate(() => window.__longestStall),
    );
    expect(isShown(last), `the frame stayed blank: ${JSON.stringify(last)}`);
    return { ...last, samplesBlankWhileClaimedRunning: falseReady.length };
  };

  await step('page opens on the app', async () => {
    await page.goto(origin, { waitUntil: 'networkidle2', timeout: 120_000 });
    await page.waitForSelector('.app-preview-shell', { timeout: 60_000 });
    await shot('before-start');
  });
  await step('running app is visible', () => showApp('running', /^start the app$/u));
  if (until === 'running') {
    receipt.outcome = 'stopped-at-running';
  } else if (until === 'blank-probe') {
    const claims = () =>
      page.evaluate(() => document.querySelector('.runtime-live-state')?.textContent?.trim() ?? '');
    const reopen = async () => {
      await press(/^code$/u);
      await sleep(150);
      await press(/^preview$/u);
      await sleep(1200);
      return { ...(await frameState()), claims: await claims() };
    };
    const running = receipt.runningFrames.at(-1).src;
    await step('a blank frame while checks build', async () => {
      // The page's own Run checks, then a person looking back at the app while it works.
      const served = [];
      let watching = true;
      const watch = (async () => {
        while (watching) {
          const html = await fetch(running).then(
            async (r) => ({ status: r.status, body: await r.text() }),
            (error) => ({ status: 0, body: String(error) }),
          );
          const asset = /src="(\/assets\/[^"]+)"/u.exec(html.body)?.[1];
          const js =
            asset === undefined
              ? null
              : await fetch(new URL(asset, running)).then(
                  async (r) => (await r.arrayBuffer(), r.status),
                  () => 0,
                );
          const last = served.at(-1);
          if (last === undefined || last.html !== html.status || last.js !== js)
            served.push({ at: Date.now() - started, html: html.status, js });
          await sleep(60);
        }
      })();
      await press(/^code$/u);
      await sleep(300);
      await press(/^run checks$/u);
      const seen = [];
      while (!/All checks passed|Checks failed|\d+ problems?/u.test(await text())) {
        const state = await reopen();
        seen.push({
          at: Date.now() - started,
          claims: state.claims,
          shown: isShown(state),
          error: state.error,
          root: state.root,
          url: state.url,
        });
        await press(/^code$/u);
        await sleep(200);
      }
      watching = false;
      await watch;
      receipt.duringChecks = { served, seen };
      const final = await reopen();
      return {
        served,
        blankWhileClaimedRunning: seen.filter((s) => s.claims === 'Running' && !s.shown).length,
        samples: seen.length,
        finallyShown: isShown(final),
      };
    });
    await step('a blank frame after a source save', async () => {
      const readme = (await productFiles()).find(({ path }) => path === 'README.md');
      await send('commands/prototype', 'Product', {
        action: 'save',
        sessionId: 'web-prototype-session',
        files: [{ path: 'README.md', patch: `${readme.content}\nEdited.\n` }],
      });
      await sleep(1500);
      const state = await reopen();
      await shot('after-save');
      const direct = await fetch(running).then(
        (r) => r.status,
        () => 'refused',
      );
      receipt.afterSave = { ...state, direct };
      return receipt.afterSave;
    });
    receipt.outcome = 'stopped-after-probe';
  } else {
    const change = app.change;
    const source = (path) => readFileSync(resolve(dirname(resolve(appPath)), path), 'utf8');
    const once = (content, { path, from, to }) => {
      expect(content.split(from).length === 2, `the change does not fit ${path}`);
      return content.replace(from, () => to);
    };
    const propose = (operations) =>
      send('commands/prototype', 'Product', { action: 'patch', operations });
    const promote = (promotion) =>
      send('commands/prototype', 'Product', { action: 'promote', promotion });
    const runScenario = async (scenario) => {
      for (const item of scenario) {
        const element = await page.waitForSelector('iframe[title="Running app"]');
        const frame = await element.contentFrame();
        if (item.open !== undefined) {
          await frame.evaluate((path) => {
            history.pushState({}, '', path);
            dispatchEvent(new PopStateEvent('popstate'));
          }, item.open);
        } else {
          await frame.waitForSelector(`form[id="${item.form}"], form`, { timeout: 15_000 });
          for (const [label, value] of Object.entries(item.fill)) {
            // Options that name another row arrive from the API after the form does.
            await frame.waitForFunction(
              (name, wanted) => {
                const control = [...document.querySelectorAll('label')].filter(
                  (node) =>
                    node.textContent.trim().replace(/\s*\(required\)$/iu, '') === name &&
                    node.control !== null,
                )[0]?.control;
                if (!control) return false;
                const text =
                  control.tagName === 'SELECT'
                    ? [...control.options].find((option) => option.text === wanted)?.value
                    : wanted;
                if (text === undefined) return false;
                Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), 'value').set.call(
                  control,
                  text,
                );
                control.dispatchEvent(new Event('input', { bubbles: true }));
                control.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
              },
              { timeout: 15_000, polling: 200 },
              label,
              value,
            );
          }
          await frame.evaluate((name) => {
            const label = [...document.querySelectorAll('label')].find((node) =>
              node.textContent.trim().startsWith(name),
            );
            label.control.form.requestSubmit();
          }, Object.keys(item.fill)[0]);
        }
        await frame
          .waitForFunction(
            (pattern) => new RegExp(pattern, 'u').test(document.body.innerText),
            { timeout: 20_000, polling: 200 },
            item.see,
          )
          .catch(async () => {
            const shown = await frame.evaluate(() => document.body.innerText);
            throw new Error(`expected "${item.see}" in the app, saw: ${shown.slice(0, 900)}`);
          });
      }
      return scenario.map(({ see }) => see);
    };
    const checks = async (wanted) => {
      await press(/^code$/u);
      await sleep(300);
      await press(/^run checks$/u);
      await page.waitForFunction(
        () =>
          document.body.innerText.includes('Running checks') === false &&
          /All checks passed|Checks failed|\d+ problems?/u.test(document.body.innerText),
        { timeout: 900_000, polling: 1000 },
      );
      const seen = /All checks passed|Checks failed|\d+ problems?/u.exec(await text())[0];
      await shot(wanted === 'pass' ? 'checks-passed' : 'checks-failed');
      await press(/^preview$/u);
      expect((seen === 'All checks passed') === (wanted === 'pass'), `checks said "${seen}"`);
      return { checks: seen };
    };

    await step('change is proposed, approved and refused when replayed stale', async () => {
      const before = await productFiles();
      const operations = Object.entries(change.create).map(([path, from]) => ({
        type: 'create',
        path,
        content: source(from),
      }));
      for (const path of new Set(change.replace.map((item) => item.path))) {
        const current = before.find((file) => file.path === path).content;
        operations.push({
          type: 'modify',
          path,
          baseSha256: createHash('sha256').update(current).digest('hex'),
          content: change.replace
            .filter((item) => item.path === path)
            .reduce((content, item) => once(content, item), current),
        });
      }
      // The first draft has a mistake, which is corrected in the draft before it is approved.
      const [draftPath] = Object.keys(change.create);
      const finished = operations.find(({ path }) => path === draftPath);
      const mistaken = { ...finished, content: `// first draft\n${finished.content}` };
      await propose(operations.map((item) => (item === finished ? mistaken : item)));
      const proposal = await propose([
        {
          type: 'modify',
          path: draftPath,
          baseSha256: createHash('sha256').update(mistaken.content).digest('hex'),
          content: finished.content,
        },
      ]);
      expect(
        proposal.data.promotion.diff.files.length === operations.length,
        'correcting one file lost the rest of the draft',
      );
      expect(
        (await productFiles()).length === before.length,
        'a proposal changed the project before it was approved',
      );
      await promote(proposal.data.promotion);
      const after = await productFiles();
      expect(after.length === before.length + Object.keys(change.create).length, 'files missing');
      expect(
        after.find(({ path }) => path === draftPath).content === finished.content,
        'the corrected draft is not what was saved',
      );
      const replay = await promote(proposal.data.promotion).then(
        () => 'accepted',
        (error) => String(error),
      );
      expect(/STALE|CONFLICT/u.test(replay), `a stale approval was not refused: ${replay}`);
      return { files: after.length, staleReplay: /STALE_[A-Z]+|CONFLICT/u.exec(replay)[0] };
    });
    await step('the page notices its running app was replaced', async () => {
      await page.waitForFunction(() => document.body.innerText.includes('The app stopped'), {
        timeout: 40_000,
        polling: 500,
      });
      expect((await frameState()).present === false, 'a dead frame is still shown');
    });
    await step('changed app is visible', () => showApp('changed', /^start the app again$/u));
    await step('changed app behaves', () => runScenario(change.scenario));
    await shot('behaviour');
    await step('data survives a restart', async () => {
      const first = (await frameState()).src;
      await showApp('restarted', /^restart the app$/u);
      const second = (await frameState()).src;
      await runScenario(change.afterRestart);
      return { first, second };
    });
    await step('checks fail on a defect that still compiles', async () => {
      const { path, from, to } = change.defect;
      const edit = async (find, put) => {
        const current = (await productFiles()).find((file) => file.path === path).content;
        const proposal = await propose([
          {
            type: 'modify',
            path,
            baseSha256: createHash('sha256').update(current).digest('hex'),
            content: once(current, { path, from: find, to: put }),
          },
        ]);
        await promote(proposal.data.promotion);
        await page.reload({ waitUntil: 'networkidle2', timeout: 120_000 });
        await page.waitForSelector('.app-preview-shell', { timeout: 60_000 });
      };
      await edit(from, to);
      const failed = await checks('fail');
      await edit(to, from);
      return failed;
    });
    await step('checks pass on the approved source', () => checks('pass'));
    await step('approval', async () => {
      await press(/^prepare export$/u);
      // Nothing is exported that was not saved, and the page says so.
      await waitText(/Save the preview first/u, 10_000);
      await press(/^save preview$/u);
      await waitText(/Preview saved/u, 60_000);
      await press(/^prepare export$/u);
      await page.waitForSelector('.export-workspace', { timeout: 60_000 });
      const { project } = await workspace('Product');
      expect(project.arenas.Product.currentAcceptedSnapshotId, 'the app was not saved');
      return { activeArena: project.activeArena };
    });
    await step('export', async () => {
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll('.export-workspace button')].some(
            (item) => /^check files$/iu.test(item.textContent.trim()) && !item.disabled,
          ),
        { timeout: 30_000, polling: 500 },
      );
      await press(/^check files$/u, '.export-workspace');
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll('.export-workspace button')].some(
            (item) => /^confirm files$/iu.test(item.textContent.trim()) && !item.disabled,
          ),
        { timeout: 60_000, polling: 500 },
      );
      await press(/^confirm files$/u, '.export-workspace');
      await page.waitForFunction(
        () => document.querySelector('button[form="export-form"]')?.disabled === false,
        { timeout: 60_000, polling: 500 },
      );
      // Not page.click(): it first waits for a paint, which a covered window never does.
      await page.evaluate(() => document.querySelector('button[form="export-form"]').click());
      await waitText(/Export saved\./u, 180_000);
      await shot('export');
      const root = existsSync(join(exported, 'package.json'))
        ? exported
        : join(exported, readdirSync(exported)[0]);
      const accepted = await productFiles();
      for (const file of accepted)
        expect(
          readFileSync(join(root, file.path), 'utf8') === file.content,
          `${file.path} was exported with other bytes`,
        );
      receipt.exportFolder = root;
      return { exportedFiles, sourceFiles: accepted.length };
    });
    receipt.outcome = 'exported';
  }
} catch (error) {
  receipt.error = error instanceof Error ? error.message : String(error);
  say(`STOPPED: ${receipt.error}`);
  if (page !== undefined) await shot('stopped').catch(() => undefined);
} finally {
  if (projectId !== undefined)
    await send('commands/prototype', 'Product', { action: 'preview', previewAction: 'stop' }).catch(
      (error) => observe('stop-failed', String(error)),
    );
  receipt.finishedAt = new Date().toISOString();
  save();
  await browser.close().catch(() => undefined);
  await host.stop();
  cpSync(dataRoot, join(out, 'project-data'), { recursive: true });
  rmSync(dataRoot, { recursive: true, force: true });
}
say(receipt.outcome);
process.exitCode = receipt.outcome === 'exported' || receipt.outcome.startsWith('stopped') ? 0 : 1;
