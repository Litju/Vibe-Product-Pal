/** Starts one live trial, and only when it belongs to a run the owner approved. */
import { readFileSync } from 'node:fs';
import type { Task } from '../spec/types.ts';
import { type Approval, checkApproval, type Statement } from './approval.ts';
import { sha256, stable } from './files.ts';
import { canDrive, productVersion, runLive } from './live.ts';
import { type Limits, runnerVersion } from './record.ts';
import { type Planned, requireFrozen } from './score.ts';
import type { Script } from './standin.ts';
import { evaluatorVersion, fingerprint, publicCorpus } from './tasks.ts';
import { checkAttempt, checkTotals, holdRun } from './totals.ts';

export interface Plan {
  readonly schema: 'vppbench.plan.v1';
  readonly run: string;
  readonly model: string;
  readonly upstream: string;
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
      ...(plan.limits[id] === undefined ? {} : { limits: plan.limits[id] }),
    }));
  });
  return { plan, hash: sha256(stable(plan)), planned };
};
/** What the owner approves, worked out from what is here now. */
export const statementOf = (path: string, productRoot: string): Statement => {
  const { plan, hash } = readPlan(path);
  const { commit, dirty } = productVersion(productRoot);
  if (dirty) throw new Error('The product is not a clean checkout of one commit.');
  if (stable(plan.total) !== stable(planTotals(plan)))
    throw new Error('the totals of the plan do not add up');
  return {
    schema: 'vppbench.approval.v1',
    run: plan.run,
    plan: hash,
    tasks: Object.fromEntries(
      publicCorpus()
        .tasks.filter(({ id }) => plan.tasks.includes(id))
        .map((task) => [task.id, fingerprint(task)]),
    ),
    evaluator: evaluatorVersion(),
    runner: runnerVersion(),
    protocol: requireFrozen(),
    product: commit,
    upstream: plan.upstream,
    model: plan.model,
    total: plan.total,
  };
};
export const planTotals = (plan: Plan): Limits => {
  const tries = plan.tasks.map((id) => plan.limits[id]);
  if (tries.some((limits) => limits === undefined))
    throw new Error('a task of the plan has no limits');
  const all = tries as Limits[];
  // Any trial may be the one that is repeated, so the largest of each count.
  const sum = (pick: (limits: Limits) => number): number =>
    all.reduce((total, limits) => total + pick(limits), 0) * plan.trials +
    all
      .flatMap((limits) => Array.from({ length: plan.trials }, () => pick(limits)))
      .sort((a, b) => b - a)
      .slice(0, plan.repeats)
      .reduce((total, amount) => total + amount, 0);
  return {
    requests: sum(({ requests }) => requests),
    tokens: sum(({ tokens }) => tokens),
    minutes: sum(({ minutes }) => minutes),
  };
};

/** Enough for a script, which never looks around. */
const STAND_IN: Limits = { requests: 60, tokens: 9_000_000, minutes: 30 };

export const liveTrial = async (
  task: Task,
  options: {
    standIn?: Script;
    trial: number;
    attempt: number;
    productRoot: string;
    plan?: string;
    approval?: string;
    run?: string;
    requests?: number;
  },
  say: (text: string) => void,
): Promise<boolean> => {
  checkAttempt(options.attempt);
  if (!Number.isInteger(options.trial) || options.trial < 1)
    throw new Error('trials are counted from 1. Nothing was sent.');
  const why = canDrive(task);
  if (why !== null) {
    say(`UNSUPPORTED ${task.id}: ${why}`);
    return false;
  }
  const base = {
    trial: options.trial,
    attempt: options.attempt,
    productRoot: options.productRoot,
  };
  let release = (): void => undefined;
  let record;
  try {
    if (options.standIn !== undefined)
      record = await runLive(task, {
        ...base,
        run: options.run ?? `stand-in-${new Date().toISOString().replace(/[:.]/gu, '-')}`,
        limits: {
          ...STAND_IN,
          ...(options.requests === undefined ? {} : { requests: options.requests }),
        },
        model: 'stand-in-model',
        standIn: options.standIn,
      });
    else {
      if (options.plan === undefined || options.approval === undefined)
        throw new Error("A live trial needs --plan and the owner's --approval. Nothing was sent.");
      const { plan } = readPlan(options.plan);
      const approvedBy = checkApproval(
        JSON.parse(readFileSync(options.approval, 'utf8')) as Approval,
        statementOf(options.plan, options.productRoot),
      );
      const limits = plan.limits[task.id];
      if (!plan.tasks.includes(task.id) || limits === undefined)
        throw new Error(`${task.id} is not in the plan. Nothing was sent.`);
      if (options.trial > plan.trials)
        throw new Error(`the plan has ${plan.trials} trials. Nothing was sent.`);
      say(`Approved with the key ${approvedBy}`);
      release = holdRun(plan.run);
      checkTotals(plan, task.id, options.trial, options.attempt);
      record = await runLive(task, {
        ...base,
        run: plan.run,
        limits,
        model: plan.model,
        upstream: plan.upstream,
        approvedBy,
      });
    }
  } finally {
    release();
  }
  say(
    `${record.outcome} (${record.failure}) ${task.id}: ended ${record.ending}${record.endingDetail === undefined ? '' : `, ${record.endingDetail}`}`,
  );
  say(
    `${record.use.requests} requests, ${record.use.refused} refused, ${record.use.tokens.counted} tokens, ${Math.round(record.use.wallMs / 1000)} s`,
  );
  return record.outcome === 'PASS';
};
