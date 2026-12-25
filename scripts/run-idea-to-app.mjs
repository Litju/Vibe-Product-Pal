/**
 * Idea to independently runnable repository, with the real provider.
 *
 *   node scripts/run-idea-to-app.mjs <idea-id> --out <dir> [--product-root <checkout>]
 *
 * With --product-root the same person, words and limits drive another checkout of the
 * product, which is how the frozen release and a candidate are compared.
 *
 * The script is a person: it types ordinary sentences into the composer and
 * presses the buttons a person presses. It never names a tool, never creates or
 * repairs project content, and never writes through the API. It reads canonical
 * state only to decide which ordinary sentence comes next and to record what
 * happened. The export is written by the product through the folder picker.
 *
 * Limits are fixed here, before any run. Reaching one ends the run as a failure. The
 * request limit is enforced by provider-gateway.mjs, before a request is sent.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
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
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import { startProviderGateway } from './provider-gateway.mjs';
import { chromeExecutable, sleep } from './twin-parity.mjs';

export const LIMITS = Object.freeze({
  model: 'deepseek-v4.1-flash',
  providerRequests: 60,
  wallMs: 45 * 60_000,
  // Raised from 6 after run toolshed-7, which was still installing, testing and building.
  turnMs: 15 * 60_000,
  turnsPerStage: 6,
});

const IDEAS = {
  toolshed: {
    title: 'Tool library',
    idea: 'I help run a neighbourhood tool library out of a garage. We lend drills and ladders and it is all on a paper clipboard, so things get promised to two people at once. I want something simple to sort that out.',
    facts:
      'It is for the three volunteers who run the desk. The problem is double promises and tools that never come back because nobody knows who has them. What matters most is knowing at a glance what is free and who has what. We need to add tools with a name, a category (power, hand or garden) and a condition note, and record loans: which tool, the borrower name and phone, the day it goes out and the day it is due back. A loan starts as reserved, then goes out, then is returned; a reserved one can also be cancelled. The same tool can never be on two loans whose days overlap, unless one is cancelled or returned. The due day must be after the day it goes out. It has to work on a phone at the desk, no sign-in is needed, and it should run on one computer. It is working if we go a month with no double promises. Nothing else is undecided.',
    change:
      'On the list of tools I also want to see at a glance how many tools we have in each category. Please add that to the app.',
  },
  clinic: {
    title: 'Physio exercise log',
    idea: 'I am a physiotherapist working alone. I give patients exercises and then lose track of who was given what and whether they did it. Could you help me make a little app for that?',
    facts:
      'It is only for me at my practice. The problem is that notes are scattered, so I repeat myself and miss people who stopped. What I value is opening a patient and seeing everything at once. I need patients with a full name, a unique patient code, a start date and a status of active or discharged; a list of exercises with a unique name, a body area (shoulder, back, knee, ankle) and instructions; and assignments that link one patient to one exercise with sets from 1 to 10, repetitions from 1 to 50 and a start and an end date, the end after the start. The same exercise must not be assigned to the same patient twice with the same start date. I must not be able to delete an exercise that is assigned to someone. Use made-up data only, no sign-in, one computer, usable on a tablet. It works if I can answer "what is this patient doing now" in ten seconds. Nothing else is undecided.',
    change:
      'When I look at the list of patients I would like to see how many exercises each patient currently has. Please add that to the app.',
  },
};

const args = process.argv.slice(2);
const ideaId = args[0];
const outIndex = args.indexOf('--out');
const idea = IDEAS[ideaId];
if (idea === undefined || outIndex < 0) {
  process.stderr.write(
    `usage: run-idea-to-app.mjs <${Object.keys(IDEAS).join('|')}> --out <dir>\n`,
  );
  process.exit(2);
}
const out = resolve(args[outIndex + 1]);
const rootIndex = args.indexOf('--product-root');
const productRoot = resolve(rootIndex < 0 ? join(import.meta.dirname, '..') : args[rootIndex + 1]);
const { realProviderEnvironment, startWebHost } = await import(
  pathToFileURL(join(productRoot, 'scripts', 'twin-parity.mjs')).href
);
const git = (...command) =>
  execFileSync('git', ['-C', productRoot, ...command], { encoding: 'utf8' }).trim();
mkdirSync(out, { recursive: true });

process.env.VPP_EVE_MODEL = LIMITS.model;
const hostToken = randomBytes(32).toString('hex');
const receipt = {
  idea: ideaId,
  product: {
    commit: git('rev-parse', 'HEAD'),
    // Only the product's own source decides this; a benchmark beside it does not.
    dirty: git('status', '--porcelain', '--', 'apps', 'packages') !== '',
    sourceTree: ['apps', 'packages'].map((name) => git('rev-parse', `HEAD:${name}`)),
  },
  limits: LIMITS,
  startedAt: new Date().toISOString(),
  conversation: [],
  stages: [],
  exportedFiles: 0,
  outcome: 'incomplete',
};
/** Why a run ended. A stage not reached is the product's result; the others are the run's. */
class RunEnded extends Error {
  constructor(outcome, message) {
    super(message);
    this.outcome = outcome;
  }
}
const save = () => writeFileSync(join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
const say = (line) => process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);
const started = Date.now();

const dataRoot = mkdtempSync(join(tmpdir(), 'vpp-idea-to-app-'));
// The runtime is given the gateway's address in place of the provider's, so every request
// it can make, including a retry or a redelivered step, has to take a slot first.
const gateway = await startProviderGateway({
  directory: join(out, 'requests'),
  runId: `idea-to-app:${ideaId}`,
  limit: LIMITS.providerRequests,
  model: LIMITS.model,
  upstream: (realProviderEnvironment().VPP_EVE_BASE_URL ?? 'https://opencode.ai/zen/go/v1').replace(
    /\/+$/u,
    '',
  ),
});
process.env.VPP_EVE_BASE_URL = gateway.baseUrl;
const host = await startWebHost(dataRoot, hostToken, { realProvider: true });
const requests = () => gateway.used();
const guard = () => {
  receipt.providerRequests = requests();
  if (gateway.ledger().events.some(({ code }) => code === 'RUN_REQUEST_LIMIT'))
    throw new RunEnded('request-limit', `All ${LIMITS.providerRequests} model requests were used.`);
  if (Date.now() - started > LIMITS.wallMs)
    throw new RunEnded('wall-time-limit', `The run passed ${LIMITS.wallMs / 60_000} minutes.`);
};
process.once('SIGINT', () => gateway.cancel('interrupted'));

const browser = await puppeteer.launch({
  executablePath: chromeExecutable(),
  headless: true,
  args: ['--no-first-run', '--window-size=1440,960'],
  defaultViewport: { width: 1440, height: 960 },
});
let page;
let shots = 0;
const shot = async (name) => {
  shots += 1;
  await page
    .screenshot({ path: join(out, `${String(shots).padStart(2, '0')}-${name}.png`) })
    .catch(() => undefined);
};

try {
  page = await browser.newPage();
  // The same window identity the desktop preload provides, as in run-real-provider.mjs.
  await page.evaluateOnNewDocument((token) => {
    Object.defineProperty(window, 'vppHost', {
      value: Object.freeze({ hostToken: token }),
      configurable: false,
      writable: false,
    });
  }, hostToken);
  const exported = join(out, 'exported');
  await page.exposeFunction('__vppWriteExport', (path, content) => {
    const target = resolve(exported, path);
    if (!target.startsWith(exported + sep)) throw new Error('Export path left the chosen folder.');
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
    receipt.exportedFiles += 1;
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

  /* ---------------------------------------------------------- reading only */
  let projectId;
  page.on('response', (response) => {
    const match = /\/api\/projects\/([^/?]+)\/workspace\//u.exec(response.url());
    if (match !== null) projectId = decodeURIComponent(match[1]);
  });
  const project = async () => {
    const response = await fetch(`${host.origin}/api/projects/${encodeURIComponent(projectId)}`, {
      headers: host.headers,
    });
    const body = await response.json();
    if (body.project === undefined) throw new Error(`Project read failed: ${response.status}`);
    return body.project;
  };
  const accepted = (state, arena) => state.arenas[arena].currentAcceptedSnapshotId;

  /* -------------------------------------------------------------- a person */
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
    if (label !== null) {
      say(`  pressed "${label}"`);
      receipt.conversation.push({ who: 'person', pressed: label });
      await sleep(2500);
    }
    return label !== null;
  };
  const tell = async (text) => {
    guard();
    say(`person: ${text.slice(0, 110)}`);
    receipt.conversation.push({ who: 'person', text });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if ((await page.$('[aria-label="Message Product Pal"]')) !== null) break;
      await (await page.$('.product-pal-collapsed button'))?.click();
      await sleep(1000);
    }
    const composer = await page.waitForSelector('[aria-label="Message Product Pal"]', {
      timeout: 60_000,
    });
    const count = () =>
      page.evaluate(() => [
        document.querySelectorAll('.message-assistant.message-complete').length,
        // "Stopped" is an answer too: the person sees it and asks again.
        document.querySelectorAll(
          '.message-assistant.message-failed, .message-assistant.message-stopped',
        ).length,
      ]);
    const before = await count();
    await composer.type(text, { delay: 1 });
    await page.keyboard.press('Enter');
    // The caps also hold inside a turn: a long one must not overrun them unseen.
    const turnStarted = Date.now();
    let reported = turnStarted;
    let lastWork = '';
    for (;;) {
      const now = await count();
      if (now[0] > before[0] || now[1] > before[1]) break;
      guard();
      // A long turn is described by what it is doing, never by how long it has been quiet.
      if (Date.now() - reported > 30_000) {
        reported = Date.now();
        const work = readFileSync(host.toolDispatchLog, 'utf8').trim().split('\n').at(-1) ?? '';
        const state =
          gateway.activeRequests() > 0
            ? 'waiting for the model'
            : work === lastWork
              ? 'still in the same step'
              : 'working';
        lastWork = work;
        const progress = {
          seconds: Math.round((reported - turnStarted) / 1000),
          requests: requests(),
          state,
          lastTool: work.slice(0, 160),
        };
        receipt.conversation.push({ who: 'progress', ...progress });
        say(`  ... ${progress.seconds}s, ${progress.requests} requests, ${state}`);
        save();
      }
      if (Date.now() - turnStarted > LIMITS.turnMs)
        throw new RunEnded('turn-time-limit', `One turn passed ${LIMITS.turnMs / 60_000} minutes.`);
      await sleep(1000);
    }
    await sleep(2500);
    const reply = await page.evaluate(([complete]) => {
      const done = [...document.querySelectorAll('.message-assistant.message-complete')];
      const bad = [
        ...document.querySelectorAll(
          '.message-assistant.message-failed, .message-assistant.message-stopped',
        ),
      ];
      return done.length > complete
        ? { ok: true, text: done.at(-1).textContent.trim() }
        : { ok: false, text: bad.at(-1)?.textContent?.trim() ?? '' };
    }, before);
    receipt.conversation.push({ who: 'product-pal', ...reply, requests: requests() });
    say(`pal${reply.ok ? '' : ' (FAILED)'}: ${reply.text.replace(/\s+/gu, ' ').slice(0, 220)}`);
    save();
    return reply;
  };
  /** Repeats ordinary turns until canonical state shows the stage is really done. */
  const stage = async (name, done, next) => {
    say(`== ${name}`);
    for (let turn = 0; turn < LIMITS.turnsPerStage; turn += 1) {
      if (done(await project())) break;
      await next(turn, await project());
    }
    const complete = done(await project());
    receipt.stages.push({ name, complete, requests: requests(), at: new Date().toISOString() });
    await shot(name.toLowerCase());
    save();
    if (!complete) throw new RunEnded('stage-not-reached', `STAGE_NOT_REACHED: ${name}`);
    say(`== ${name} done (${requests()} requests)`);
  };

  await page.goto(host.origin, { waitUntil: 'networkidle2', timeout: 120_000 });
  await sleep(3000);
  await shot('open');
  if ((await page.$('.vpp-web-shell')) === null || projectId === undefined) {
    await press(/^(create|new|start).*(project)?$/u);
    for (let wait = 0; wait < 30 && projectId === undefined; wait += 1) await sleep(1000);
  }
  if (projectId === undefined) throw new Error('PROJECT_NOT_OPENED');

  await stage(
    'Brief',
    (state) => accepted(state, 'Brainstorm') !== undefined && state.activeArena !== 'Brainstorm',
    async (turn) => {
      if (turn === 0) return tell(idea.idea);
      if (turn === 1) return tell(idea.facts);
      if (turn === 2)
        return tell(
          'Yes, that is right. Please write all of that into the plan and mark it confirmed.',
        );
      // Product Pal shows the exact lines and asks. Only a plain yes makes them the person's.
      if (turn % 2 === 1) return tell('Yes, that is right. Move on to the structure.');
      return tell('What do you still need me to confirm? Show me the exact lines and ask me once.');
    },
  );
  await stage(
    'Structure',
    (state) => accepted(state, 'System') !== undefined && state.activeArena !== 'System',
    async (turn, state) => {
      const composed = (state.arenas.System.workingState?.payload?.components?.length ?? 0) > 0;
      if (composed) return tell('That looks right. Save the structure and move on to the design.');
      if (turn === 0)
        return tell(
          'Please propose how this app should be put together, including everything it has to remember and the rules it must keep.',
        );
      if (
        await press(/^(save structure|apply proposal|apply structure|apply architecture|apply)$/u)
      )
        return undefined;
      return tell('Yes, I am happy with that proposal. Please apply it.');
    },
  );
  await stage(
    'Design',
    (state) => accepted(state, 'Design') !== undefined && state.activeArena !== 'Design',
    async (turn) =>
      tell(
        turn === 0
          ? 'These screens cover what I need. Save the design and build the app.'
          : 'Please save the design now and go on to building the app.',
      ),
  );
  const built = await project();
  const implementation = built.arenas.Product.workingState?.payload?.implementation;
  receipt.profile = implementation?.profile ?? 'frontend-only';
  receipt.entities = implementation?.dataModel?.entities?.map(({ name, invariants }) => ({
    name,
    invariants: invariants.map(({ kind }) => kind),
  }));
  receipt.gaps = implementation?.gaps?.map(({ reason }) => reason);
  say(`profile ${receipt.profile}`);
  const originalRevision = built.arenas.Product.workingRevision;

  await stage(
    'Change',
    (state) => state.arenas.Product.workingRevision > originalRevision,
    // The request comes first, whatever is already on the page. After that a person presses
    // Apply when it is offered, and asks again when that did not do it.
    async (turn) => {
      if (turn === 0) return tell(idea.change);
      if (turn % 2 === 1 && (await press(/^apply change$/u))) return undefined;
      return tell('That change is not in the app yet. Please try again and save it.');
    },
  );
  await stage(
    'Preview',
    (state) => accepted(state, 'Product') !== undefined && state.activeArena === 'Export',
    async (turn) =>
      tell(
        turn === 0
          ? 'Good. Save the app and get it ready to export.'
          : 'Please save the app and move on to export.',
      ),
  );

  say('== Export');
  await page.reload({ waitUntil: 'networkidle2', timeout: 120_000 });
  await page.waitForSelector('.export-workspace', { timeout: 60_000 });
  await press(/^check files$/u, '.export-workspace');
  await sleep(4000);
  await press(/^confirm files$/u, '.export-workspace');
  await page.waitForFunction(
    () => document.querySelector('button[form="export-form"]')?.disabled === false,
    { timeout: 60_000 },
  );
  await page.click('button[form="export-form"]');
  await page.waitForFunction(() => /Export saved\./u.test(document.body.innerText), {
    timeout: 180_000,
  });
  await shot('export');
  writeFileSync(join(out, 'project.json'), JSON.stringify(await project()));
  // The product creates a named folder inside the one the person picked.
  const folder = existsSync(exported)
    ? ['.', ...readdirSync(exported)].find((name) =>
        existsSync(join(exported, name, 'package.json')),
      )
    : undefined;
  if (folder === undefined) throw new Error('EXPORT_NOT_WRITTEN');
  receipt.exportFolder = join('exported', folder);
  receipt.outcome = 'exported';
} catch (error) {
  receipt.outcome = error instanceof RunEnded ? error.outcome : 'harness-error';
  receipt.error = error instanceof Error ? error.message : String(error);
  // Nothing may go on spending after the run has ended.
  gateway.cancel(receipt.outcome);
  say(`STOPPED: ${receipt.error}`);
  if (page !== undefined) await shot('stopped');
} finally {
  await browser.close().catch(() => undefined);
  await host.stop();
  await gateway.stop();
  const ledger = gateway.ledger();
  // The agent runtime starts one container per conversation and cannot remove it when its
  // host is stopped by force. Only the conversations this run's ledger names are removed.
  for (const session of new Set(ledger.slots.map((slot) => slot.session)))
    if (/^wrun_[0-9A-Z]+$/u.test(session))
      try {
        const ids = execFileSync(
          'docker',
          ['ps', '-aq', '--filter', `label=eve.sandbox.tag.sessionId=${session}`],
          { encoding: 'utf8' },
        );
        for (const id of ids.split(/\s+/u).filter(Boolean))
          execFileSync('docker', ['rm', '-f', id]);
      } catch {
        // No Docker on this machine means there is no container to remove.
      }
  receipt.providerRequests = ledger.used;
  receipt.requestOutcomes = ledger.slots.reduce(
    (counts, { outcome }) => ({ ...counts, [outcome]: (counts[outcome] ?? 0) + 1 }),
    {},
  );
  receipt.replayedDeliveries = ledger.events.filter(({ type }) => type === 'replayed').length;
  receipt.finishedAt = new Date().toISOString();
  save();
  // Kept beside the receipt, so a failed run can be examined without another provider call.
  cpSync(dataRoot, join(out, 'project-data'), { recursive: true });
  rmSync(dataRoot, { recursive: true, force: true });
}
say(`${receipt.outcome}: ${receipt.providerRequests} requests, ${receipt.exportedFiles} files`);
process.exitCode = receipt.outcome === 'exported' ? 0 : 1;
