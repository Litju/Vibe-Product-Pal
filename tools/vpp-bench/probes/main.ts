/**
 * Runs in the evaluator's own container, beside the app's. The two share a loopback network and
 * nothing else: no files, no processes. The job is a file only this container has, and the result
 * goes out on stdout behind a mark that is chosen anew for each job.
 */
import { readFileSync } from 'node:fs';
import {
  Broken,
  World,
  NotMet,
  compareAbsent,
  compareSaved,
  runRules,
  type Access,
  type CheckResult,
  type People,
  type Concept,
  type Row,
  type Rule,
} from './api.ts';

interface Job {
  readonly mark: string;
  readonly base: string;
  readonly concepts: Record<string, Concept>;
  readonly access?: Access;
  readonly rules: [string, Rule][];
  readonly screens: [string, Rule][];
  /** Records saved before a restart, to be looked for now. */
  readonly saved?: { path: string; row: Row }[];
  readonly durable?: [string, string];
  /** The records are looked for on another, empty folder, where none of them may be. */
  readonly elsewhere?: boolean;
  /** The accounts made before the restart, with their cookies. */
  readonly people?: People;
  /** The id and sentence of the check that they are still signed in. */
  readonly sessions?: [string, string];
}

const job = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as Job;
const finish = (result: object): void => {
  process.stdout.write(`\n${job.mark}${JSON.stringify(result)}\n`);
};
const WAIT_MS = 120_000;

const awake = async (): Promise<boolean> => {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    const reply = await fetch(job.base, {
      signal: AbortSignal.timeout(Math.min(10_000, Math.max(1, deadline - Date.now()))),
    }).catch(() => undefined);
    if (reply !== undefined) return true;
    await new Promise((done) => setTimeout(done, 250));
  }
  return false;
};

const unreached = (entries: readonly (readonly [string, Rule])[], detail: string): CheckResult[] =>
  entries.map(([id, { say }]) => ({ id, say, status: 'not-reached' as const, detail }));

const main = async (): Promise<void> => {
  const checks: CheckResult[] = [];
  const all = [...job.screens, ...job.rules];
  if (!(await awake()))
    return finish({ answered: false, checks: unreached(all, 'the app did not answer'), saved: [] });
  const world = new World(job.base, job.concepts, job.access, job.people);
  if (job.saved !== undefined && job.durable !== undefined) {
    const [id, say] = job.durable;
    if (job.sessions !== undefined)
      try {
        await world.discover();
        const [own, sentence] = job.sessions;
        const detail = await world.stillIn();
        checks.push({ id: own, say: sentence, status: 'met', detail });
      } catch (error) {
        if (!(error instanceof NotMet)) throw error;
        const [own, sentence] = job.sessions;
        checks.push({ id: own, say: sentence, status: 'not-met', detail: error.message });
      }
    try {
      const compare = job.elsewhere === true ? compareAbsent : compareSaved;
      checks.push({ id, say, status: 'met', detail: await compare(world, job.saved) });
    } catch (error) {
      if (!(error instanceof NotMet)) throw error;
      checks.push({ id, say, status: 'not-met', detail: error.message });
    }
    return finish({ answered: true, checks, saved: [] });
  }
  try {
    await world.discover();
  } catch (error) {
    if (error instanceof Broken) throw error;
    // Whatever is odd about the description is the app's, since nothing else has been read yet.
    const problem = error instanceof Error ? error.message : String(error);
    return finish({
      answered: true,
      problem,
      checks: unreached(all, 'the API was not found'),
      saved: [],
    });
  }
  try {
    await world.enter();
  } catch (error) {
    if (!(error instanceof NotMet)) throw error;
    return finish({
      answered: true,
      outside: error.message,
      checks: unreached(all, 'nobody could sign in'),
      saved: [],
    });
  }
  world.learn(job.rules);
  // What is known so far, for the case that the app uses up the time for all of it.
  const report = (check: CheckResult): void => {
    checks.push(check);
    finish({ answered: true, unfinished: true, checks, saved: [] });
  };
  finish({ answered: true, unfinished: true, checks, saved: [] });
  if (job.screens.length > 0) {
    const { default: puppeteer } = await import('puppeteer-core');
    const { Person, runScreens } = await import('./ui.ts');
    const browser = await puppeteer.launch({
      executablePath: '/usr/bin/chromium',
      headless: true,
      pipe: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
      defaultViewport: { width: 1280, height: 900 },
      // A page that never answers is given up long before the time for all checks is over.
      protocolTimeout: 45_000,
    });
    try {
      await runScreens(
        new Person(browser, world),
        job.screens,
        '/tools/node_modules/axe-core/axe.min.js',
        report,
      );
    } finally {
      await browser.close();
    }
  }
  await runRules(world, job.rules, report);
  // Some records changed on purpose since they were saved, so each is read once more before the restart.
  const saved = [];
  for (const entry of world.saved) {
    const reply = await world.request('GET', entry.path);
    saved.push(
      reply.status === 200 &&
        reply.body !== null &&
        typeof reply.body === 'object' &&
        !Array.isArray(reply.body)
        ? { path: entry.path, row: reply.body }
        : entry,
    );
  }
  finish({ answered: true, checks, saved, people: world.people });
};

await main();
