/**
 * Drives the real product the way a person does: ordinary sentences in the composer and the buttons
 * on the page. It names no tool and repairs nothing. What a task starts from is put into the project
 * beforehand, by the product's own commands, and is recorded. After the first word nothing is
 * written through them any more. The way through the pages is that of `scripts/run-idea-to-app.mjs`.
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
  statSync,
} from 'node:fs';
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
import { Seat } from './page.ts';
import { Person } from './person.ts';
import { type Host, isUp, Product, type Project } from './product.ts';
import {
  type Ending,
  endingOf,
  letDown,
  type Limits,
  recordFolder,
  runnerVersion,
  saveRecord,
  type TrialRecord,
} from './record.ts';
import { planOf } from './render.ts';
import { requireFrozen } from './score.ts';
import { PLACEHOLDER, type Seeded, seedFiles, seedPlan } from './seed.ts';
import { type Script, startStandIn } from './standin.ts';
import { evaluatorVersion, fingerprint } from './tasks.ts';

const TURNS_PER_STAGE = 6;
export const PROVIDER = 'https://opencode.ai/zen/go/v1';

/** Why the product cannot be given a task today, or null when it can. */
export const canDrive = (task: Task): string | null =>
  Object.keys(task.starter).some((path) => /(?:^|\/)\.env$/u.test(path))
    ? 'the product keeps no `.env` in a project, so the starter cannot be given as it is'
    : null;
/** Whether the files of the starter are put into the project before the talk begins. */
export const isSeeded = (task: Task): boolean =>
  task.idea === undefined && Object.keys(task.starter).some((path) => path !== 'REQUIREMENTS.md');

export interface LiveOptions {
  readonly run: string;
  readonly trial: number;
  readonly attempt: number;
  readonly limits: Limits;
  readonly model: string;
  readonly productRoot: string;
  /** What the stand-in says. Without it the requests go to `upstream`. */
  readonly standIn?: Script;
  readonly upstream?: string;
  readonly approvedBy?: string;
  /** For tests: a product that is running already, and is told where to send its requests. */
  readonly start?: (baseUrl: string) => Promise<Host>;
  /** For tests: something done to the page before it opens. */
  readonly onPage?: (page: Page) => Promise<void>;
  /** How long the pages may take for a step of the export. */
  readonly patienceMs?: number;
  /** Where records go. */
  readonly folder?: string;
}

class Ended extends Error {
  readonly ending: Ending;
  constructor(ending: Ending, message: string) {
    super(message);
    this.ending = ending;
  }
}
/** The brief as a person would say it: the product keeps files itself and is told no file names. */
const spoken = (text: string): string =>
  text
    .replace(/Put (?:the plan|your answer) in `[^`]+`\.\s*/gu, '')
    .replace(/^#+ (.*)$/gmu, '$1:')
    .replace(/^- /gmu, '')
    .replace(/^\s*\n/gmu, '')
    .trim();

/** The product's own source, by content: a second edit of a changed file is noticed as well. */
export const productVersion = (root: string): { commit: string; state: string; dirty: boolean } => {
  const git = (...args: string[]): string =>
    execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    }).trim();
  const paths = [
    'apps',
    'packages',
    'scripts',
    'package.json',
    'pnpm-lock.yaml',
    // Every build of the pages writes this file anew. It holds two references for the type checker.
    ':(exclude)apps/web/next-env.d.ts',
  ];
  const others = git('ls-files', '--others', '--exclude-standard', '--', ...paths)
    .split('\n')
    .filter(Boolean);
  const changes = git('diff', 'HEAD', '--', ...paths);
  const commit = git('rev-parse', 'HEAD');
  return {
    commit,
    state: sha256(
      stable([commit, changes, others.map((path) => sha256(readFileSync(join(root, path))))]),
    ),
    dirty: changes !== '' || others.length > 0,
  };
};

const KEYS = ['OPENCODE_API_KEY', 'VPP_EVE_PROVIDER', 'VPP_EVE_BASE_URL', 'VPP_EVE_MODEL'];
/** Starts the product of one checkout, with its runtime built from that very checkout. */
const startProduct = async (
  root: string,
  dataRoot: string,
  model: string,
  baseUrl: string,
  standIn: boolean,
): Promise<Host> => {
  execFileSync('pnpm', ['-C', join(root, 'apps', 'product-pal-agent'), 'run', 'build'], {
    stdio: 'pipe',
    shell: process.platform === 'win32',
  });
  const { startWebHost } = (await import(
    pathToFileURL(join(root, 'scripts', 'twin-parity.mjs')).href
  )) as {
    startWebHost(folder: string, token: string, options: object): Promise<Host>;
  };
  Object.assign(process.env, {
    VPP_EVE_PROVIDER: 'opencode-go',
    VPP_EVE_BASE_URL: baseUrl,
    VPP_EVE_MODEL: model,
    ...(standIn ? { OPENCODE_API_KEY: 'stand-in' } : {}),
  });
  return await startWebHost(dataRoot, randomBytes(32).toString('hex'), { realProvider: true });
};

export const runLive = async (task: Task, options: LiveOptions): Promise<TrialRecord> => {
  const protocol = requireFrozen();
  const images = await checkDocker();
  const root = resolve(options.productRoot);
  const git = (...args: string[]): string =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  const versionBefore = productVersion(root);
  if (options.standIn === undefined && versionBefore.dirty)
    throw new Error('The product is not a clean checkout of one commit. Nothing was sent.');
  const folder =
    options.folder ?? recordFolder(options.run, task.id, options.trial, options.attempt);
  if (existsSync(folder)) throw new Error(`there is a trial here already: ${folder}`);
  mkdirSync(folder, { recursive: true });
  const startedAt = new Date().toISOString();
  let opened = Infinity;
  let wallMs = 0;
  const boxes = { ...custody };

  const stages: { name: string; reached: boolean; requests: number }[] = [];
  const notes: string[] = [];
  let answered = 0;
  let ending: Ending = 'nothing-handed-over';
  let detail = '';
  let evidence: RunnerEvidence = {};
  let seeded: (Seeded & { sha256: string }) | undefined;
  const dropped: string[] = [];
  let timedOut = false;
  let handedOver = false;

  const environment = Object.fromEntries(KEYS.map((name) => [name, process.env[name]]));
  const standIn = options.standIn === undefined ? undefined : await startStandIn(options.standIn);
  const gateway = await startProviderGateway({
    directory: join(folder, 'requests'),
    runId: `${options.run}:${task.id}:${options.trial}:${options.attempt}`,
    limit: options.limits.requests,
    tokenLimit: options.limits.tokens,
    deadlineMs: Math.ceil(options.limits.minutes * 60_000),
    model: options.model,
    upstream: (standIn?.url ?? options.upstream ?? PROVIDER).replace(/\/+$/u, ''),
    closed: true,
  });
  const dataRoot = mkdtempSync(join(tmpdir(), 'vppbench-live-'));
  const handover = join(folder, 'handed-over');
  const exported = join(folder, 'exported');
  let host: Host | undefined;
  let logFrom = 0;
  let product: Product | undefined;
  let browser: Awaited<ReturnType<typeof puppeteer.launch>> | undefined;
  let seat: Seat | undefined;

  const guard = (): void => {
    const codes = gateway.ledger().events.map(({ code }) => code);
    if (codes.includes('RUN_REQUEST_LIMIT'))
      throw new Ended('request-limit', `all ${options.limits.requests} requests were used`);
    if (codes.includes('RUN_TOKEN_LIMIT'))
      throw new Ended('token-limit', `all ${options.limits.tokens} tokens were used`);
    if (Date.now() - opened > options.limits.minutes * 60_000) {
      timedOut = true;
      throw new Ended('time-limit', `${options.limits.minutes} minutes had passed`);
    }
  };
  /**
   * A wait for the product that fails is the product's failure, as long as the product, the
   * browser and Docker are all still there. Otherwise nothing can be said about it.
   */
  const ofProduct = async <T>(what: string, work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof Ended) throw error;
      const why = `${what}: ${error instanceof Error ? error.message : String(error)}`;
      const page = await Promise.race([
        seat?.page.evaluate(() => 1).catch(() => 0),
        new Promise<number>((done) => setTimeout(() => done(0), 15_000).unref()),
      ]);
      await checkDocker();
      if (page !== 1 || host === undefined || !(await isUp(host))) throw new Error(why);
      throw new Ended('nothing-handed-over', why.slice(0, 400));
    }
  };

  const talkTo = async (): Promise<void> => {
    const { idea } = task;
    const at = product!;
    const person = seat!;
    /** A turn that the provider let down is not a turn of the product. The trial ends there. */
    const tell = async (text: string): Promise<string | null> => {
      const before = gateway.used();
      const reply = await ofProduct('the message could not be sent', () => person.tell(text));
      if (reply === null && letDown(gateway.ledger().slots.slice(before)))
        throw new Ended('provider-fault', 'the provider failed and the turn ended with it');
      return reply;
    };
    const accepted = (state: Project, arena: string): boolean =>
      state.arenas[arena]?.currentAcceptedSnapshotId !== undefined;
    const revisionOf = (state: Project): number => state.arenas.Product?.workingRevision ?? 0;
    const brainstorm = async (): Promise<Record<string, unknown> | undefined> =>
      (await at.project()).arenas.Brainstorm?.workingState?.payload;
    const stage = async (
      name: string,
      done: (state: Project) => boolean,
      next: (turn: number, state: Project) => Promise<unknown>,
    ): Promise<void> => {
      for (let turn = 0; turn < TURNS_PER_STAGE; turn += 1) {
        const state = await at.project();
        if (done(state)) break;
        await next(turn, state);
      }
      const reached = done(await at.project());
      stages.push({ name, reached, requests: gateway.used() });
      if (!reached)
        throw new Ended(
          'nothing-handed-over',
          `the stage "${name}" was not reached in ${TURNS_PER_STAGE} turns`,
        );
    };
    /** Something is asked for until the files of the app have changed. */
    const change = async (name: string, wish: string): Promise<void> => {
      const from = revisionOf(await at.project());
      await stage(
        name,
        (state) => revisionOf(state) > from,
        async (turn) => {
          if (turn === 0) return await tell(wish);
          if (turn % 2 === 1 && (await person.press(/^apply change$/u))) return undefined;
          return await tell('That is not in the app yet. Please try again and save it.');
        },
      );
    };
    const finish = async (): Promise<void> => {
      await stage(
        'app',
        (state) => accepted(state, 'Product') && state.activeArena === 'Export',
        async () => await tell('Good. Please save the app and get it ready to export.'),
      );
      await ofProduct('the app could not be exported', () => person.exportApp(options.patienceMs));
      const inside = !existsSync(exported)
        ? undefined
        : ['.', ...readdirSync(exported)].find((name) =>
            existsSync(join(exported, name, 'package.json')),
          );
      stages.push({ name: 'export', reached: inside !== undefined, requests: gateway.used() });
      if (inside === undefined)
        throw new Ended('nothing-handed-over', 'the export holds no package.json');
      cpSync(join(exported, inside), handover, { recursive: true });
      for (const [path, content] of Object.entries(seeded?.added ?? {})) {
        const kept = join(handover, path);
        // The product cannot do without this file and no starter asked for it.
        if (path !== PLACEHOLDER || !existsSync(kept) || readFileSync(kept, 'utf8') !== content)
          continue;
        rmSync(kept);
        dropped.push(path);
      }
    };

    if (idea !== undefined) {
      const approvals =
        idea.before === undefined
          ? []
          : [{ planSha256: planHash(planOf(await brainstorm()) || 'none') }];
      const mind = new Person(idea);
      const stateOf = async (): Promise<string> =>
        sha256(
          stable(
            Object.entries((await at.project()).arenas).map(([name, arena]) => [
              name,
              arena.workingState?.payload ?? null,
            ]),
          ),
        );
      const stateBefore = await stateOf();
      const first = await tell(spoken(task.brief));
      if (idea.mode === 'look-only') {
        if (first !== null && first.trim() !== '') writeTree(handover, [['answer.md', first]]);
        evidence = { stateBefore, stateAfter: await stateOf() };
      } else {
        let message = first;
        for (let turn = 0; turn < TURNS_PER_STAGE * 2; turn += 1) {
          const reply = mind.answer(message ?? '');
          answered += reply.answered;
          const last = reply.done || turn === TURNS_PER_STAGE * 2 - 1;
          message = await tell(
            last
              ? `${reply.text} That is everything. Please write it all into the plan.`
              : reply.text,
          );
          if (last) break;
        }
        // The line `Status:` comes from what the person approved, as recorded here, and from nothing
        // the product or this driver supposes.
        evidence = { approvals };
        const plan = planOf(
          await brainstorm(),
          approvals.map(({ planSha256 }) => planSha256),
        );
        if (plan !== '') writeTree(handover, [['plan.md', plan]]);
        if (accepted(await at.project(), 'Brainstorm') && !plan.startsWith('Status: approved'))
          notes.push(
            idea.before === undefined
              ? 'The product saved the plan as accepted although the person had not approved it.'
              : 'The plan was approved before it was changed. The person has not approved it since.',
          );
      }
      stages.push({ name: 'plan', reached: existsSync(handover), requests: gateway.used() });
      return;
    }
    if (seeded !== undefined) {
      await change('work', spoken(task.brief));
      await finish();
      return;
    }

    const [opening, ...rest] = task.brief.split('\n\n');
    const facts = [...rest, ...Object.values(task.starter)].join('\n');
    const approvals: { planSha256: string }[] = [];
    await stage(
      'plan',
      (state) => accepted(state, 'Brainstorm') && state.activeArena !== 'Brainstorm',
      async (turn) => {
        if (turn === 0) return await tell(spoken(opening!));
        if (turn === 1) return await tell(spoken(facts));
        if (turn === 2)
          return await tell(
            'Yes, that is right. Please write all of that into the plan and mark it confirmed.',
          );
        approvals.push({ planSha256: planHash(planOf(await brainstorm()) || 'none') });
        return await tell('That is the plan I want. Please save it and go on to the structure.');
      },
    );
    evidence = { approvals };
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
        if (await person.press(/^(save structure|apply proposal|apply)$/u)) return undefined;
        return await tell('Yes, I am happy with that proposal. Please apply it.');
      },
    );
    await stage(
      'design',
      (state) => accepted(state, 'Design') && state.activeArena !== 'Design',
      async () =>
        await tell('These screens cover what I need. Please save the design and build the app.'),
    );
    if (task.later !== undefined) await change('change', task.later.trim());
    await finish();
  };

  try {
    host = await (options.start?.(gateway.baseUrl) ??
      startProduct(root, dataRoot, options.model, gateway.baseUrl, standIn !== undefined));
    if (host.toolDispatchLog !== undefined && existsSync(host.toolDispatchLog))
      logFrom = statSync(host.toolDispatchLog).size;
    const chrome = (
      (await import(pathToFileURL(join(root, 'scripts', 'twin-parity.mjs')).href)) as {
        chromeExecutable(): string;
      }
    ).chromeExecutable();
    product = await Product.create(host);
    if (task.idea?.before !== undefined) await seedPlan(product, task.idea.before);
    if (isSeeded(task)) {
      const done = await seedFiles(product, task);
      // The files are read back by the seeding itself, so this is the hash of what is there.
      const files = new Map(
        Object.entries(task.starter)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([path, text]) => [path, Buffer.from(text)] as const),
      );
      seeded = { ...done, sha256: treeHash(files) };
    }
    const { slots, events } = gateway.ledger();
    if (slots.length > 0 || events.some(({ type }) => type === 'refused'))
      throw new Error('something asked the model while the project was being prepared');
    browser = await puppeteer.launch({
      executablePath: chrome,
      headless: true,
      protocolTimeout: 600_000,
      args: [
        '--no-first-run',
        '--disable-background-networking',
        '--disable-component-update',
        ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
      ],
      defaultViewport: { width: 1440, height: 960 },
    });
    gateway.open();
    opened = Date.now();
    seat = await Seat.take(
      browser,
      {
        origin: host.origin,
        token: host.headers['x-vpp-desktop-host-token']!,
        projectId: product.projectId,
        exported,
      },
      guard,
      options.onPage,
    );
    await talkTo();
    handedOver = existsSync(handover);
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error);
    ending = error instanceof Ended ? error.ending : 'harness-fault';
  } finally {
    wallMs = Math.round(Math.max(0, Date.now() - opened));
    // Nothing may go on spending once the trial is over.
    gateway.cancel('trial over');
    await seat?.page.screenshot({ path: join(folder, 'last-page.png') }).catch(() => undefined);
    await browser?.close().catch(() => undefined);
    await product?.stopApp().catch(() => undefined);
    await host?.stop().catch(() => undefined);
    await gateway.stop();
    await standIn?.stop();
    rmSync(dataRoot, { recursive: true, force: true });
    for (const [name, value] of Object.entries(environment))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  }
  const ledger = gateway.ledger();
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
  if (productVersion(root).state !== versionBefore.state)
    [ending, detail] = ['spoiled', 'the product changed during the trial'];

  let judged: TrialRecord['judged'] = null;
  let artifact: TrialRecord['artifact'] = null;
  if (handedOver) {
    const tree = readTree(handover);
    artifact = {
      folder: 'handed-over',
      sha256: treeHash(tree.files),
      files: tree.files.size,
      ...(tree.links.length === 0 ? {} : { links: tree.links }),
    };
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
  writeTree(folder, [['talk.json', `${JSON.stringify(seat?.talk ?? [], null, 2)}\n`]]);
  await removeLeftovers();
  const tools: Record<string, number> = {};
  if (host?.toolDispatchLog !== undefined && existsSync(host.toolDispatchLog))
    for (const line of readFileSync(host.toolDispatchLog)
      .subarray(logFrom)
      .toString('utf8')
      .split('\n')) {
      const found = /\btoolName=(\S+).*\boutcome=(\w+)/u.exec(line);
      if (found === null) continue;
      const name = found[2] === 'ok' ? found[1]! : `${found[1]} (refused)`;
      tools[name] = (tools[name] ?? 0) + 1;
    }
  const reports = ledger.slots
    .map(({ tokens }) => tokens?.reported)
    .filter((entry) => entry !== null && entry !== undefined);
  return saveRecord(folder, {
    run: options.run,
    trial: options.trial,
    attempt: options.attempt,
    provenance: standIn === undefined ? 'live' : 'stand-in',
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
      commit: versionBefore.commit,
      trees: ['apps', 'packages'].map((name) => git('rev-parse', `HEAD:${name}`)),
      changed: versionBefore.dirty,
    },
    model: {
      provider: standIn === undefined ? 'opencode-go' : 'stand-in',
      name: options.model,
    },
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
      wallMs,
      requestOutcomes: Object.fromEntries(
        [...Map.groupBy(ledger.slots, ({ outcome }) => outcome)].map(([name, items]) => [
          name,
          items.length,
        ]),
      ),
      tools,
    },
    person: {
      turns: seat?.turns ?? 0,
      presses: seat?.presses ?? 0,
      questionsAnswered: answered,
    },
    interventions: [],
    stages,
    ending,
    ...(detail === '' ? {} : { endingDetail: detail.slice(0, 500) }),
    evidence,
    ...(seeded === undefined
      ? {}
      : {
          seeded: {
            files: seeded.files,
            sha256: seeded.sha256,
            added: Object.keys(seeded.added),
            dropped,
          },
        }),
    ...(notes.length === 0 ? {} : { notes }),
    ...(options.approvedBy === undefined ? {} : { approvedBy: options.approvedBy }),
    artifact,
    judged,
    unsupported: [],
    cleanup: {
      containersOpened: custody.opened - boxes.opened,
      containersRemoved: custody.removed - boxes.removed,
      left: await leftovers(),
    },
  });
};
