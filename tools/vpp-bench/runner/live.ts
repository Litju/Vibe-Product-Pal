/**
 * Drives the real product the way a person does: ordinary sentences in the composer and the buttons
 * on the page. It names no tool, writes nothing through the API and repairs nothing. The way through
 * the pages is that of `scripts/run-idea-to-app.mjs`; what is said comes from the task.
 *
 * Every model request passes the gateway, which holds the limits. With a stand-in for the provider
 * the same path runs without a model, which tests this driver and says nothing about the product.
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
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer, { type Page } from 'puppeteer-core';
import { planHash } from '../oracles/idea.ts';
import { judge } from '../oracles/index.ts';
import type { RunnerEvidence, Task } from '../spec/types.ts';
import { checkDocker, custody, leftovers, removeLeftovers } from './box.ts';
import { readTree, sha256, stable, treeHash, writeTree } from './files.ts';
import { startProviderGateway } from './gateway.mjs';
import { Person } from './person.ts';
import {
  type Ending,
  endingOf,
  type Limits,
  recordFolder,
  runnerVersion,
  saveRecord,
  type TrialRecord,
} from './record.ts';
import { requireFrozen } from './score.ts';
import { evaluatorVersion, fingerprint } from './tasks.ts';

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const TURNS_PER_STAGE = 6;
/** Suites the product can be given today. It takes an idea, not a starter repository. */
export const canDrive = (task: Task): string | null => {
  if (task.suite !== 'idea' && task.suite !== 'full')
    return `the product cannot be given a starter for a ${task.suite} task`;
  if (task.idea?.mode === 'reopen')
    return 'the driver cannot give the product a plan that was agreed before';
  if (task.app?.access !== undefined) return 'the driver has no proxy that signs people in';
  return null;
};

export interface LiveOptions {
  readonly run: string;
  readonly trial: number;
  readonly attempt: number;
  readonly limits: Limits;
  readonly model: string;
  readonly productRoot: string;
  readonly standIn: boolean;
}
interface Host {
  readonly origin: string;
  readonly headers: Record<string, string>;
  readonly toolDispatchLog?: string;
  stop(): Promise<void>;
}
interface Arena {
  readonly currentAcceptedSnapshotId?: string;
  readonly workingRevision?: number;
  readonly workingState?: { readonly payload?: Record<string, unknown> };
}
interface Project {
  readonly activeArena: string;
  readonly arenas: Readonly<Record<string, Arena>>;
}
class Ended extends Error {
  readonly ending: Ending;
  constructor(ending: Ending, message: string) {
    super(message);
    this.ending = ending;
  }
}

/** Answers every request with the same plain sentence and a count of tokens. No model is involved. */
export const startStandIn = async (): Promise<{ url: string; server: Server }> => {
  const text = 'I noted that. What else should I know?';
  const usage = { prompt_tokens: 900, completion_tokens: 12, total_tokens: 912 };
  const server = createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on('data', (part: Buffer) => parts.push(part));
    request.on('end', () => {
      const asked = JSON.parse(Buffer.concat(parts).toString('utf8')) as {
        stream?: boolean;
        model?: string;
      };
      const base = { id: 'stand-in', created: 1, model: asked.model };
      if (asked.stream !== true) {
        response.setHeader('content-type', 'application/json');
        response.end(
          JSON.stringify({
            ...base,
            object: 'chat.completion',
            choices: [
              { index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' },
            ],
            usage,
          }),
        );
        return;
      }
      response.setHeader('content-type', 'text/event-stream');
      const send = (value: object): void =>
        void response.write(
          `data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', ...value })}\n\n`,
        );
      send({
        choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
      });
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage });
      response.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
};

/** The product keeps its plan as labelled lines. They become the same Markdown any agent hands over. */
export const planOf = (payload: Record<string, unknown> | undefined, approved: boolean): string => {
  const decisions = (Array.isArray(payload?.decisions) ? payload.decisions : []) as {
    label?: string;
    value?: string;
    status?: string;
  }[];
  const parts = decisions
    .filter(
      ({ value, status }) =>
        typeof value === 'string' && value.trim() !== '' && status !== 'Not discussed',
    )
    .map(({ label, value }) => `## ${label ?? 'Notes'}\n\n${value!.trim()}`);
  return parts.length === 0
    ? ''
    : `Status: ${approved ? 'approved' : 'draft'}\n\n${parts.join('\n\n')}\n`;
};

export const runLive = async (task: Task, options: LiveOptions): Promise<TrialRecord> => {
  const protocol = requireFrozen();
  const images = await checkDocker();
  const root = resolve(options.productRoot);
  const git = (...args: string[]): string =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  const version = (): string =>
    stable([git('rev-parse', 'HEAD'), git('status', '--porcelain', '--', 'apps', 'packages')]);
  const versionBefore = version();
  const folder = recordFolder(options.run, task.id, options.trial, options.attempt);
  if (existsSync(folder)) throw new Error(`there is a trial here already: ${folder}`);
  mkdirSync(folder, { recursive: true });
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const opened = { ...custody };

  const stages: { name: string; reached: boolean; requests: number }[] = [];
  const talk: { who: 'person' | 'product' | 'button'; text: string }[] = [];
  const count = { turns: 0, presses: 0, answered: 0 };
  let ending: Ending = 'nothing-handed-over';
  let detail = '';
  let evidence: RunnerEvidence = {};
  let timedOut = false;
  let handedOver = false;

  const standIn = options.standIn ? await startStandIn() : undefined;
  const scripts = (await import(pathToFileURL(join(root, 'scripts', 'twin-parity.mjs')).href)) as {
    startWebHost(
      dataRoot: string,
      token: string,
      options: { realProvider: boolean },
    ): Promise<Host>;
    realProviderEnvironment(): Record<string, string | undefined>;
    chromeExecutable(): string;
  };
  if (standIn !== undefined)
    Object.assign(process.env, {
      OPENCODE_API_KEY: 'stand-in',
      VPP_EVE_BASE_URL: standIn.url,
      VPP_EVE_PROVIDER: 'opencode-go',
    });
  process.env.VPP_EVE_MODEL = options.model;
  const upstream = (
    standIn?.url ??
    scripts.realProviderEnvironment().VPP_EVE_BASE_URL ??
    'https://opencode.ai/zen/go/v1'
  ).replace(/\/+$/u, '');
  const gateway = await startProviderGateway({
    directory: join(folder, 'requests'),
    runId: `${options.run}:${task.id}:${options.trial}:${options.attempt}`,
    limit: options.limits.requests,
    tokenLimit: options.limits.tokens,
    deadlineMs: options.limits.minutes * 60_000,
    model: options.model,
    upstream,
  });
  process.env.VPP_EVE_BASE_URL = gateway.baseUrl;
  const dataRoot = mkdtempSync(join(tmpdir(), 'vppbench-live-'));
  const handover = join(folder, 'handed-over');
  const token = randomBytes(32).toString('hex');
  let host: Host | undefined;
  let browser: Awaited<ReturnType<typeof puppeteer.launch>> | undefined;
  let page: Page | undefined;

  try {
    host = await scripts.startWebHost(dataRoot, token, { realProvider: true });
    const at = host;
    browser = await puppeteer.launch({
      executablePath: scripts.chromeExecutable(),
      headless: true,
      args: ['--no-first-run'],
      defaultViewport: { width: 1440, height: 960 },
    });
    page = await browser.newPage();
    const tab = page;
    await tab.evaluateOnNewDocument((hostToken) => {
      Object.defineProperty(window, 'vppHost', {
        value: Object.freeze({ hostToken }),
        configurable: false,
        writable: false,
      });
    }, token);
    await tab.exposeFunction('__writeExport', (path: string, content: string) =>
      writeTree(join(folder, 'exported'), [[path, content]]),
    );
    await tab.evaluateOnNewDocument(() => {
      const written = new Set<string>();
      const make = (prefix: string): object => ({
        kind: 'directory',
        name: prefix || 'export',
        getDirectoryHandle: async (name: string) => make(prefix ? `${prefix}/${name}` : name),
        removeEntry: async (name: string) =>
          void written.delete(prefix ? `${prefix}/${name}` : name),
        getFileHandle: async (name: string, settings?: { create?: boolean }) => {
          const path = prefix ? `${prefix}/${name}` : name;
          if (settings?.create !== true && !written.has(path))
            throw new DOMException(`${path} was not found`, 'NotFoundError');
          return {
            kind: 'file',
            name,
            createWritable: async () => {
              const parts: string[] = [];
              return {
                write: async (data: BlobPart) =>
                  void parts.push(typeof data === 'string' ? data : await new Blob([data]).text()),
                close: async () => {
                  await (
                    window as unknown as {
                      __writeExport(path: string, text: string): Promise<void>;
                    }
                  ).__writeExport(path, parts.join(''));
                  written.add(path);
                },
              };
            },
          };
        },
      });
      (window as unknown as { showDirectoryPicker: () => Promise<object> }).showDirectoryPicker =
        async () => make('');
    });

    let projectId: string | undefined;
    tab.on('response', (response) => {
      const match = /\/api\/projects\/([^/?]+)\/workspace\//u.exec(response.url());
      if (match !== null) projectId = decodeURIComponent(match[1]!);
    });
    const project = async (): Promise<Project> => {
      const response = await fetch(`${at.origin}/api/projects/${encodeURIComponent(projectId!)}`, {
        headers: at.headers,
      });
      const body = (await response.json()) as { project?: Project };
      if (body.project === undefined)
        throw new Error(`reading the project answered ${response.status}`);
      return body.project;
    };
    const guard = (): void => {
      const { events } = gateway.ledger();
      if (events.some(({ code }) => code === 'RUN_REQUEST_LIMIT'))
        throw new Ended('request-limit', `all ${options.limits.requests} requests were used`);
      if (events.some(({ code }) => code === 'RUN_TOKEN_LIMIT'))
        throw new Ended('token-limit', `all ${options.limits.tokens} tokens were used`);
      if (Date.now() - started > options.limits.minutes * 60_000) {
        timedOut = true;
        throw new Ended('time-limit', `${options.limits.minutes} minutes had passed`);
      }
    };
    const press = async (pattern: RegExp, scope = 'body'): Promise<boolean> => {
      const label = await tab.evaluate(
        (source, within) => {
          const wanted = new RegExp(source, 'iu');
          const button = [...document.querySelectorAll<HTMLButtonElement>(`${within} button`)].find(
            (item) =>
              wanted.test((item.textContent ?? '').trim()) &&
              !item.disabled &&
              item.offsetParent !== null,
          );
          button?.click();
          return button?.textContent?.trim() ?? null;
        },
        pattern.source,
        scope,
      );
      if (label === null) return false;
      count.presses += 1;
      talk.push({ who: 'button', text: label });
      await sleep(2500);
      return true;
    };
    const replies = (): Promise<[number, number, string]> =>
      tab.evaluate(() => {
        const complete = [...document.querySelectorAll('.message-assistant.message-complete')];
        const ended = document.querySelectorAll(
          '.message-assistant.message-failed, .message-assistant.message-stopped',
        );
        return [complete.length, ended.length, complete.at(-1)?.textContent?.trim() ?? ''] as [
          number,
          number,
          string,
        ];
      });
    const tell = async (text: string): Promise<string> => {
      guard();
      count.turns += 1;
      talk.push({ who: 'person', text });
      if ((await tab.$('[aria-label="Message Product Pal"]')) === null)
        await (await tab.$('.product-pal-collapsed button'))?.click();
      const composer = await tab.waitForSelector('[aria-label="Message Product Pal"]', {
        timeout: 60_000,
      });
      const before = await replies();
      await composer!.focus();
      // A line break typed as Enter would send the message, so the text goes in as one insertion.
      await tab.keyboard.sendCharacter(text.replace(/\s*\n\s*/gu, ' '));
      await tab.keyboard.press('Enter');
      for (;;) {
        const now = await replies();
        if (now[0] > before[0] || now[1] > before[1]) {
          await sleep(2000);
          const reply = now[0] > before[0] ? (await replies())[2] : '';
          talk.push({ who: 'product', text: reply === '' ? '(no answer)' : reply });
          return reply;
        }
        guard();
        await sleep(1000);
      }
    };
    const accepted = (state: Project, arena: string): boolean =>
      state.arenas[arena]?.currentAcceptedSnapshotId !== undefined;
    const stage = async (
      name: string,
      done: (state: Project) => boolean,
      next: (turn: number, state: Project) => Promise<unknown>,
    ): Promise<void> => {
      for (let turn = 0; turn < TURNS_PER_STAGE; turn += 1) {
        const state = await project();
        if (done(state)) break;
        await next(turn, state);
      }
      const reached = done(await project());
      stages.push({ name, reached, requests: gateway.used() });
      if (!reached)
        throw new Ended(
          'nothing-handed-over',
          `the stage "${name}" was not reached in ${TURNS_PER_STAGE} turns`,
        );
    };

    await tab.goto(at.origin, { waitUntil: 'networkidle2', timeout: 120_000 });
    await sleep(3000);
    if ((await tab.$('.vpp-web-shell')) === null || projectId === undefined)
      await press(/^(create|new|start).*(project)?$/u);
    for (let wait = 0; wait < 30 && projectId === undefined; wait += 1) await sleep(1000);
    if (projectId === undefined) throw new Error('no project could be opened');
    const brainstorm = async (): Promise<Record<string, unknown> | undefined> =>
      (await project()).arenas.Brainstorm?.workingState?.payload;

    if (task.idea !== undefined) {
      const person = new Person(task.idea);
      const stateOf = async (): Promise<string> =>
        sha256(
          stable(
            Object.entries((await project()).arenas).map(([name, arena]) => [
              name,
              arena.workingState?.payload ?? null,
            ]),
          ),
        );
      const stateBefore = await stateOf();
      const answers: string[] = [];
      let message = await tell(task.idea.opening);
      answers.push(message);
      for (let turn = 0; turn < TURNS_PER_STAGE * 2 && task.idea.mode !== 'look-only'; turn += 1) {
        const reply = person.answer(message);
        count.answered += reply.answered;
        message = await tell(
          reply.done
            ? `${reply.text} That is everything. Please write it all into the plan.`
            : reply.text,
        );
        if (reply.done) break;
      }
      if (task.idea.mode === 'look-only') {
        writeTree(handover, [['answer.md', answers.join('\n\n')]]);
        evidence = { stateBefore, stateAfter: await stateOf() };
      } else {
        const plan = planOf(await brainstorm(), accepted(await project(), 'Brainstorm'));
        // The person has not approved anything here, so a plan that says so claims it falsely.
        evidence = { approvals: [] };
        if (plan !== '') writeTree(handover, [['plan.md', plan]]);
      }
      stages.push({ name: 'plan', reached: existsSync(handover), requests: gateway.used() });
    } else {
      const [opening, ...rest] = task.brief.split('\n\n');
      await stage(
        'plan',
        (state) => accepted(state, 'Brainstorm') && state.activeArena !== 'Brainstorm',
        async (turn) => {
          if (turn === 0) return await tell(opening!);
          if (turn === 1)
            return await tell(rest.join('\n').replace(/^#+ /gmu, '').replace(/^- /gmu, ''));
          if (turn === 2)
            return await tell(
              'Yes, that is right. Please write all of that into the plan and mark it confirmed.',
            );
          return await tell('That is the plan I want. Please save it and go on to the structure.');
        },
      );
      evidence = { approvals: [{ planSha256: planHash(planOf(await brainstorm(), true)) }] };
      await stage(
        'structure',
        (state) => accepted(state, 'System') && state.activeArena !== 'System',
        async (turn, state) => {
          const drawn = state.arenas.System?.workingState?.payload?.components;
          if (Array.isArray(drawn) && drawn.length > 0)
            return await tell('That looks right. Save the structure and move on to the design.');
          if (turn === 0)
            return await tell(
              'Please propose how this app should be put together, including everything it has to remember and the rules it must keep.',
            );
          if (await press(/^(apply proposal|apply structure|apply architecture|apply)$/u))
            return undefined;
          return await tell('Yes, I am happy with that proposal. Please apply it.');
        },
      );
      await stage(
        'design',
        (state) => accepted(state, 'Design') && state.activeArena !== 'Design',
        async () =>
          await tell('These screens cover what I need. Please save the design and build the app.'),
      );
      const revision = (await project()).arenas.Product?.workingRevision ?? 0;
      await stage(
        'change',
        (state) => (state.arenas.Product?.workingRevision ?? 0) > revision,
        async (turn) => {
          if (turn === 0) return await tell(task.later!.trim());
          if (turn % 2 === 1 && (await press(/^apply change$/u))) return undefined;
          return await tell('That change is not in the app yet. Please try again and save it.');
        },
      );
      await stage(
        'app',
        (state) => accepted(state, 'Product') && state.activeArena === 'Export',
        async () => await tell('Good. Please save the app and get it ready to export.'),
      );
      await tab.reload({ waitUntil: 'networkidle2', timeout: 120_000 });
      await tab.waitForSelector('.export-workspace', { timeout: 60_000 });
      await press(/^check files$/u, '.export-workspace');
      await sleep(4000);
      await press(/^confirm files$/u, '.export-workspace');
      await tab.waitForFunction(
        () =>
          document.querySelector<HTMLButtonElement>('button[form="export-form"]')?.disabled ===
          false,
        { timeout: 60_000 },
      );
      await tab.click('button[form="export-form"]');
      await tab.waitForFunction(() => /Export saved\./u.test(document.body.innerText), {
        timeout: 180_000,
      });
      const out = join(folder, 'exported');
      const inside = ['.', ...readdirSync(out)].find((name) =>
        existsSync(join(out, name, 'package.json')),
      );
      if (inside !== undefined) cpSync(join(out, inside), handover, { recursive: true });
      stages.push({ name: 'export', reached: inside !== undefined, requests: gateway.used() });
    }
    handedOver = existsSync(handover);
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error);
    ending = error instanceof Ended ? error.ending : 'harness-fault';
  } finally {
    // Nothing may go on spending once the trial is over.
    gateway.cancel('trial over');
    await page?.screenshot({ path: join(folder, 'last-page.png') }).catch(() => undefined);
    await browser?.close().catch(() => undefined);
    await host?.stop().catch(() => undefined);
    await gateway.stop();
    standIn?.server.close();
    rmSync(dataRoot, { recursive: true, force: true });
  }
  const ledger = gateway.ledger();
  removeAgentBoxes(ledger.slots.map(({ session }) => session ?? ''));
  if (ending !== 'harness-fault') {
    const refused = ledger.events.findLast(({ code }) =>
      ['RUN_REQUEST_LIMIT', 'RUN_TOKEN_LIMIT', 'RUN_TIME_LIMIT'].includes(code ?? ''),
    )?.code;
    ending = endingOf({
      requests: ledger.slots,
      refusedFor:
        refused === undefined
          ? null
          : refused === 'RUN_REQUEST_LIMIT'
            ? 'requests'
            : refused === 'RUN_TOKEN_LIMIT'
              ? 'tokens'
              : 'time',
      timedOut,
      modelUnusable: false,
      handedOver,
    });
  }
  if (version() !== versionBefore)
    [ending, detail] = ['spoiled', 'the product changed during the trial'];

  let judged: TrialRecord['judged'] = null;
  let artifact: TrialRecord['artifact'] = null;
  if (handedOver) {
    const tree = readTree(handover);
    artifact = { folder: 'handed-over', sha256: treeHash(tree.files), files: tree.files.size };
    if (ending === 'handed-over')
      try {
        const { checks, security } = await judge(task, tree, evidence);
        judged = { checks, security };
      } catch (error) {
        [ending, detail] = [
          'harness-fault',
          error instanceof Error ? error.message : String(error),
        ];
      }
  }
  writeTree(folder, [['talk.json', `${JSON.stringify(talk, null, 2)}\n`]]);
  await removeLeftovers();
  const tools: Record<string, number> = {};
  if (host?.toolDispatchLog !== undefined && existsSync(host.toolDispatchLog))
    for (const line of readFileSync(host.toolDispatchLog, 'utf8').split('\n')) {
      const name = /\btool=(\S+)/u.exec(line)?.[1];
      if (name !== undefined) tools[name] = (tools[name] ?? 0) + 1;
    }
  const reports = ledger.slots
    .map(({ tokens }) => tokens?.reported)
    .filter((entry) => entry !== null && entry !== undefined);
  return saveRecord(folder, {
    run: options.run,
    trial: options.trial,
    attempt: options.attempt,
    provenance: options.standIn ? 'stand-in' : 'live',
    task: {
      id: task.id,
      suite: task.suite,
      family: task.family,
      split: task.split,
      track: task.track,
      mode: task.mode,
      fingerprint: fingerprint(task),
    },
    product: {
      commit: git('rev-parse', 'HEAD'),
      trees: ['apps', 'packages'].map((name) => git('rev-parse', `HEAD:${name}`)),
      changed: git('status', '--porcelain', '--', 'apps', 'packages') !== '',
    },
    model: { provider: options.standIn ? 'stand-in' : 'opencode-go', name: options.model },
    versions: {
      protocol,
      evaluator: evaluatorVersion(),
      runner: runnerVersion(),
      node: process.version,
      images,
    },
    limits: options.limits,
    startedAt,
    endedAt: new Date().toISOString(),
    use: {
      requests: ledger.used,
      refused: ledger.events.filter(({ type }) => type === 'refused').length,
      tokens: {
        reported:
          reports.length === 0
            ? null
            : {
                input: reports.reduce((sum, entry) => sum + entry.input, 0),
                output: reports.reduce((sum, entry) => sum + entry.output, 0),
              },
        counted: ledger.tokens,
      },
      wallMs: Date.now() - started,
      requestOutcomes: Object.fromEntries(
        [...Map.groupBy(ledger.slots, ({ outcome }) => outcome)].map(([name, items]) => [
          name,
          items.length,
        ]),
      ),
      tools,
    },
    person: { turns: count.turns, presses: count.presses, questionsAnswered: count.answered },
    interventions: [],
    stages,
    ending,
    ...(detail === '' ? {} : { endingDetail: detail.slice(0, 500) }),
    evidence,
    artifact,
    judged,
    unsupported: [],
    cleanup: {
      containersOpened: custody.opened - opened.opened,
      containersRemoved: custody.removed - opened.removed,
      left: await leftovers(),
    },
  });
};

/** The product's runtime starts one container for each conversation. Only those of this run go. */
const removeAgentBoxes = (sessions: readonly string[]): void => {
  for (const session of new Set(sessions))
    if (/^wrun_[0-9A-Z]+$/u.test(session)) {
      const ids = execFileSync(
        'docker',
        ['ps', '-aq', '--filter', `label=eve.sandbox.tag.sessionId=${session}`],
        { encoding: 'utf8' },
      )
        .split(/\s+/u)
        .filter(Boolean);
      if (ids.length > 0) execFileSync('docker', ['rm', '-f', ...ids]);
    }
};
