/**
 * Holds a whole run to its plan. It reads the request ledgers, so a crashed trial still counts, and
 * a list of what was started, so a trial whose folder is gone counts with all it was allowed.
 *
 * The folder of a run is its ledger. An approval names it, by a number that is drawn when the ledger
 * is opened, by where it lies and on which computer. Copied, moved or begun anew it is another one.
 */
import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { Statement } from './approval.ts';
import { BENCH, sha256, stable } from './files.ts';
import { readLedger } from './gateway.mjs';
import type { Limits, TrialRecord } from './record.ts';

const RUNS = join(BENCH, 'runs');

const computer = (): string => {
  const at = '/etc/machine-id';
  return stable([hostname(), existsSync(at) ? readFileSync(at, 'utf8').trim() : '']);
};
/** The name of the ledger of a run, as an approval has it. */
export const ledgerId = (run: string, root = RUNS): string => {
  const folder = join(root, run);
  const at = join(folder, 'ledger.json');
  if (!existsSync(at))
    throw new Error(
      `NO_LEDGER: ${at} is not there, so nothing says what this run has used already. Nothing was sent.`,
    );
  const { number } = JSON.parse(readFileSync(at, 'utf8')) as { number: string };
  return sha256(stable([run, number, realpathSync(folder), computer()]));
};
/** Opens the ledger of a run once. Later calls give the name of the same one. */
export const openLedger = (run: string, root = RUNS): string => {
  const folder = join(root, run);
  const at = join(folder, 'ledger.json');
  if (!existsSync(at)) {
    if (existsSync(folder) && readdirSync(folder).length > 0)
      throw new Error(`${folder} holds trials and no ledger. Give the plan another run name.`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(at, `${JSON.stringify({ run, number: randomBytes(16).toString('hex') })}\n`, {
      flag: 'wx',
    });
  }
  return ledgerId(run, root);
};
interface Started {
  readonly name: string;
  readonly limits: Limits;
}
const startedAt = (run: string, root: string): string => join(root, run, 'started.jsonl');
/** Written before a trial begins, so that taking its folder away gives nothing back. */
export const noteStart = (run: string, name: string, limits: Limits, root = RUNS): void =>
  appendFileSync(startedAt(run, root), `${JSON.stringify({ name, limits })}\n`, { flush: true });

export const spent = (
  run: string,
  root = RUNS,
): { requests: number; tokens: number; minutes: number; repeats: number } => {
  const folder = join(root, run);
  const total = { requests: 0, tokens: 0, minutes: 0, repeats: 0 };
  if (!existsSync(folder)) return total;
  for (const name of readdirSync(folder)) {
    const attempt = /\.\d+\.(\d+)$/u.exec(name)?.[1];
    if (attempt === undefined) continue;
    if (attempt !== '1') total.repeats += 1;
    const ledger = join(folder, name, 'requests');
    let allowed = 0;
    if (existsSync(join(ledger, 'run.json'))) {
      const { used, tokens, deadlineMs } = readLedger(ledger);
      total.requests += used;
      total.tokens += tokens;
      // Nobody knows how long a trial without a record went on, so it counts as its whole time.
      if (existsSync(join(ledger, 'opened.json'))) allowed = deadlineMs / 60_000;
    }
    const record = join(folder, name, 'record.json');
    // The door is shut at the limit. What the page still does after that asks nobody anything.
    total.minutes += existsSync(record)
      ? Math.min(
          allowed,
          (JSON.parse(readFileSync(record, 'utf8')) as TrialRecord).use.wallMs / 60_000,
        )
      : allowed;
  }
  const list = startedAt(run, root);
  if (existsSync(list))
    for (const line of readFileSync(list, 'utf8').split('\n').filter(Boolean)) {
      const { name, limits } = JSON.parse(line) as Started;
      if (existsSync(join(folder, name, 'requests', 'run.json'))) continue;
      total.requests += limits.requests;
      total.tokens += limits.tokens;
      total.minutes += limits.minutes;
      if (!name.endsWith('.1') && !existsSync(join(folder, name))) total.repeats += 1;
    }
  return total;
};

/** One trial of a run at a time: two that start together would both find the allowance unused. */
export const holdRun = (run: string, root = RUNS): (() => void) => {
  mkdirSync(join(root, run), { recursive: true });
  const at = join(root, run, 'lock');
  try {
    writeFileSync(at, `${process.pid} ${new Date().toISOString()}\n`, { flag: 'wx' });
  } catch {
    throw new Error(
      `RUN_BUSY: another trial of this run holds ${at} (process and time: ${readFileSync(at, 'utf8').trim()}). If it crashed, look at what it left behind and delete that file. Nothing was sent.`,
    );
  }
  return () => rmSync(at, { force: true });
};

/** A trial has one attempt, and one repeat when that was invalid. */
export const checkAttempt = (attempt: number): void => {
  if (attempt !== 1 && attempt !== 2)
    throw new Error(`a trial has attempt 1 and at most attempt 2. Nothing was sent.`);
};

/** Refuses to start what the rest of the plan's allowance could not cover. */
export const checkTotals = (
  plan: Pick<Statement, 'run' | 'limits' | 'total' | 'repeats'>,
  task: string,
  trial: number,
  attempt: number,
  root = RUNS,
): void => {
  checkAttempt(attempt);
  const used = spent(plan.run, root);
  const own = plan.limits[task]!;
  for (const [name, what] of [
    ['requests', 'requests'],
    ['tokens', 'tokens'],
    ['minutes', 'time'],
  ] as const)
    if (used[name] + own[name] > plan.total[name])
      throw new Error(
        `RUN_TOTAL: this trial could pass the ${what} of the whole run. Nothing was sent.`,
      );
  if (attempt === 1) return;
  if (used.repeats >= plan.repeats)
    throw new Error(`RUN_TOTAL: the plan allows ${plan.repeats} repeats. Nothing was sent.`);
  const first = join(root, plan.run, `${task}.${trial}.1`, 'record.json');
  if (
    !existsSync(first) ||
    (JSON.parse(readFileSync(first, 'utf8')) as TrialRecord).outcome !== 'INVALID'
  )
    throw new Error('Only a trial that was INVALID may be repeated. Nothing was sent.');
};
