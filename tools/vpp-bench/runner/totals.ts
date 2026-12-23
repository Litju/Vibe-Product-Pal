/** Holds a whole run to its plan. It reads the request ledgers, so a crashed trial still counts. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BENCH } from './files.ts';
import { readLedger } from './gateway.mjs';
import type { TrialRecord } from './record.ts';
import type { Plan } from './trial.ts';

export const spent = (
  run: string,
  root = join(BENCH, 'runs'),
): { requests: number; tokens: number; minutes: number; repeats: number } => {
  const folder = join(root, run);
  const total = { requests: 0, tokens: 0, minutes: 0, repeats: 0 };
  if (!existsSync(folder)) return total;
  for (const name of readdirSync(folder)) {
    if (name.endsWith('.2')) total.repeats += 1;
    const ledger = join(folder, name, 'requests');
    if (existsSync(join(ledger, 'run.json'))) {
      const { used, tokens } = readLedger(ledger);
      total.requests += used;
      total.tokens += tokens;
    }
    const record = join(folder, name, 'record.json');
    if (existsSync(record))
      total.minutes +=
        (JSON.parse(readFileSync(record, 'utf8')) as TrialRecord).use.wallMs / 60_000;
  }
  return total;
};

/** Refuses to start what the rest of the plan's allowance could not cover. */
export const checkTotals = (
  plan: Plan,
  task: string,
  trial: number,
  attempt: number,
  root?: string,
): void => {
  const used = spent(plan.run, root);
  const own = plan.limits[task]!;
  if (used.requests + own.requests > plan.total.requests)
    throw new Error(
      'RUN_TOTAL: this trial could pass the requests of the whole run. Nothing was sent.',
    );
  if (used.tokens + own.tokens > plan.total.tokens)
    throw new Error(
      'RUN_TOTAL: this trial could pass the tokens of the whole run. Nothing was sent.',
    );
  if (used.minutes + own.minutes > plan.total.minutes)
    throw new Error(
      'RUN_TOTAL: this trial could pass the time of the whole run. Nothing was sent.',
    );
  if (attempt === 1) return;
  if (used.repeats >= plan.repeats)
    throw new Error(`RUN_TOTAL: the plan allows ${plan.repeats} repeats. Nothing was sent.`);
  const first = join(root ?? join(BENCH, 'runs'), plan.run, `${task}.${trial}.1`, 'record.json');
  if (
    !existsSync(first) ||
    (JSON.parse(readFileSync(first, 'utf8')) as TrialRecord).outcome !== 'INVALID'
  )
    throw new Error('Only a trial that was INVALID may be repeated. Nothing was sent.');
};
