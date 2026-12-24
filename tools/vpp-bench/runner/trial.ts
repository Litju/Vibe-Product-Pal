/** Starts one live trial, and only when it belongs to a plan the owner approved. */
import { readFileSync } from 'node:fs';
import type { Task } from '../spec/types.ts';
import { sha256, stable } from './files.ts';
import { canDrive, runLive } from './live.ts';
import type { Limits } from './record.ts';
import { type Planned, requireFrozen } from './score.ts';
import { evaluatorVersion, fingerprint, publicCorpus } from './tasks.ts';

export interface Plan {
  readonly schema: 'vppbench.plan.v1';
  readonly run: string;
  readonly model: string;
  readonly trials: number;
  readonly limits: Readonly<Record<string, Limits>>;
  /** The most the whole run may use, repeats included. */
  readonly total: Limits;
  readonly tasks: readonly string[];
  readonly repeats: number;
}
export const readPlan = (path: string): { plan: Plan; hash: string; planned: Planned[] } => {
  const plan = JSON.parse(readFileSync(path, 'utf8')) as Plan;
  const byId = new Map(publicCorpus().tasks.map((task) => [task.id, task]));
  const planned = plan.tasks.flatMap((id) => {
    const task = byId.get(id);
    if (task === undefined) throw new Error(`the plan names "${id}", which is not a public task`);
    return Array.from({ length: plan.trials }, (_, index) => ({
      task: id,
      trial: index + 1,
      suite: task.suite,
      mode: task.mode,
      split: task.split,
      track: task.track,
    }));
  });
  return { plan, hash: sha256(stable(plan)), planned };
};
/** What approving a plan covers: the plan itself, these very tasks, this evaluator and protocol. */
export const approvalHash = (path: string): string => {
  const { plan, hash } = readPlan(path);
  const tasks = publicCorpus()
    .tasks.filter(({ id }) => plan.tasks.includes(id))
    .map((task) => [task.id, fingerprint(task)]);
  return sha256(stable([hash, tasks, evaluatorVersion(), requireFrozen()]));
};
export const planTotals = (plan: Plan): Limits => {
  const tries = plan.tasks.map((id) => plan.limits[id]);
  if (tries.some((limits) => limits === undefined))
    throw new Error('a task of the plan has no limits');
  const all = tries as Limits[];
  const worst = [...all].sort((a, b) => b.requests - a.requests).slice(0, plan.repeats);
  const sum = (pick: (limits: Limits) => number): number =>
    all.reduce((total, limits) => total + pick(limits), 0) * plan.trials +
    worst.reduce((total, limits) => total + pick(limits), 0);
  return {
    requests: sum((limits) => limits.requests),
    tokens: sum((limits) => limits.tokens),
    minutes: sum((limits) => limits.minutes),
  };
};

const STAND_IN: Limits = { requests: 6, tokens: 50_000, minutes: 20 };

export const liveTrial = async (
  task: Task,
  options: {
    standIn: boolean;
    trial: number;
    attempt: number;
    productRoot: string;
    plan?: string;
    approve?: string;
    run?: string;
    requests?: number;
  },
  say: (text: string) => void,
): Promise<boolean> => {
  const why = canDrive(task);
  if (why !== null) {
    say(`UNSUPPORTED ${task.id}: ${why}`);
    return false;
  }
  let limits: Limits = {
    ...STAND_IN,
    ...(options.requests === undefined ? {} : { requests: options.requests }),
  };
  let model = 'deepseek-v4.1-flash';
  let run = options.run ?? `stand-in-${new Date().toISOString().replace(/[:.]/gu, '-')}`;
  if (!options.standIn) {
    if (options.plan === undefined)
      throw new Error('A live trial needs --plan and --approve. Nothing was sent.');
    const { plan } = readPlan(options.plan);
    if (options.approve !== approvalHash(options.plan))
      throw new Error('This plan was not approved as it stands now. Nothing was sent.');
    const own = plan.limits[task.id];
    if (!plan.tasks.includes(task.id) || own === undefined)
      throw new Error(`${task.id} is not in the plan. Nothing was sent.`);
    if (options.trial < 1 || options.trial > plan.trials)
      throw new Error(`the plan has ${plan.trials} trials. Nothing was sent.`);
    const { checkTotals } = await import('./totals.ts');
    checkTotals(plan, task.id, options.trial, options.attempt);
    [limits, model, run] = [own, plan.model, plan.run];
  }
  const record = await runLive(task, {
    run,
    trial: options.trial,
    attempt: options.attempt,
    limits,
    model,
    productRoot: options.productRoot,
    standIn: options.standIn,
  });
  say(
    `${record.outcome} (${record.failure}) ${task.id}: ended ${record.ending}${record.endingDetail === undefined ? '' : `, ${record.endingDetail}`}`,
  );
  say(
    `${record.use.requests} requests, ${record.use.refused} refused, ${record.use.tokens.counted} tokens, ${Math.round(record.use.wallMs / 1000)} s`,
  );
  return record.outcome === 'PASS';
};
