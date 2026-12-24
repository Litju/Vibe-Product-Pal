/** Holds a whole run to its plan. It reads the request ledgers, so a crashed trial still counts. */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BENCH } from './files.ts';
import { readLedger } from './gateway.mjs';
import type { TrialRecord } from './record.ts';
import type { Plan } from './trial.ts';

const RUNS = join(BENCH, 'runs');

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
  plan: Plan,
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
