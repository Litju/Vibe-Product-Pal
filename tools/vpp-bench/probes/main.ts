/**
 * Runs in the evaluator's own container, beside the app's. The two share a loopback network and
 * nothing else: no files, no processes. The job is a file only this container has, and the result
 * goes out on stdout behind a mark that is chosen anew for each job.
 */
import { readFileSync } from 'node:fs';
import {
  World,
  NotMet,
  compareSaved,
  runRules,
  type Access,
  type CheckResult,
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
}

const job = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as Job;
const finish = (result: object): void => {
  process.stdout.write(`\n${job.mark}${JSON.stringify(result)}\n`);
};

const awake = async (): Promise<boolean> => {
  for (let attempt = 0; attempt < 480; attempt += 1) {
    const reply = await fetch(job.base, { signal: AbortSignal.timeout(5000) }).catch(
      () => undefined,
    );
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
  const world = new World(job.base, job.concepts, job.access);
  if (job.saved !== undefined && job.durable !== undefined) {
    const [id, say] = job.durable;
    try {
      checks.push({ id, say, status: 'met', detail: await compareSaved(world, job.saved) });
    } catch (error) {
      if (!(error instanceof NotMet)) throw error;
      checks.push({ id, say, status: 'not-met', detail: error.message });
    }
    return finish({ answered: true, checks, saved: [] });
  }
  try {
    await world.discover();
  } catch (error) {
    // Whatever is odd about the description is the app's, since nothing else has been read yet.
    const problem = error instanceof Error ? error.message : String(error);
    return finish({
      answered: true,
      problem,
      checks: unreached(all, 'the API was not found'),
      saved: [],
    });
  }
  if (job.screens.length > 0) {
    const { default: puppeteer } = await import('puppeteer-core');
    const { Person, runScreens } = await import('./ui.ts');
    const browser = await puppeteer.launch({
      executablePath: '/usr/bin/chromium',
      headless: true,
      pipe: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
      defaultViewport: { width: 1280, height: 900 },
    });
    try {
      const page = await browser.newPage();
      if (job.access !== undefined) await page.setExtraHTTPHeaders(job.access.as);
      checks.push(
        ...(await runScreens(
          new Person(page, world),
          job.screens,
          '/tools/node_modules/axe-core/axe.min.js',
        )),
      );
    } finally {
      await browser.close();
    }
  }
  checks.push(...(await runRules(world, job.rules)));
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
  finish({ answered: true, checks, saved });
};

await main();
