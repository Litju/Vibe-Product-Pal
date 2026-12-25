/** Counts results the way the frozen protocol says, and refuses what it rules out. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Suite } from '../spec/types.ts';
import { BENCH, sha256, stable } from './files.ts';
import { FITNESS } from './fitness.ts';
import { type Limits, OUTCOMES, type Outcome, type TrialRecord } from './record.ts';

/** The version in force is the last. The earlier ones are kept as they were frozen. */
const VERSIONS = ['protocol-v1', 'protocol-v2'] as const;
const PROTOCOL = join(BENCH, 'spec', `${VERSIONS.at(-1)}.json`);

/** The hash of what the protocol says, whatever its spacing or line ends. */
export const protocolHash = (path = PROTOCOL): string =>
  sha256(stable(JSON.parse(readFileSync(path, 'utf8'))));
export const pinnedProtocol = (name: string = VERSIONS.at(-1)!): string =>
  readFileSync(join(BENCH, 'spec', `${name}.sha256`), 'utf8').trim();
/** The hash of the version in force, when it and every earlier one are as they were frozen. */
export const requireFrozen = (hash = protocolHash()): string => {
  const changed = VERSIONS.filter(
    (name) =>
      (name === VERSIONS.at(-1) ? hash : protocolHash(join(BENCH, 'spec', `${name}.json`))) !==
      pinnedProtocol(name),
  );
  if (changed.length > 0)
    throw new Error(
      `PROTOCOL_CHANGED: spec/${changed[0]}.json is not the frozen one. Make a new version instead.`,
    );
  return hash;
};

export const wilson = (passed: number, total: number): readonly [number, number] => {
  if (total === 0) return [0, 1];
  const z = 1.959964;
  const p = passed / total;
  const low = 1 + (z * z) / total;
  const middle = (p + (z * z) / (2 * total)) / low;
  const half = (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) / low;
  return [Math.max(0, middle - half), Math.min(1, middle + half)];
};
/** Two-sided exact McNemar on the pairs that differ. */
export const mcnemar = (onlyA: number, onlyB: number): number => {
  const n = onlyA + onlyB;
  if (n === 0) return 1;
  let term = 0.5 ** n;
  let tail = 0;
  for (let k = 0; k <= Math.min(onlyA, onlyB); k += 1) {
    tail += term;
    term = (term * (n - k)) / (k + 1);
  }
  return Math.min(1, 2 * tail);
};

const keyOf = (record: TrialRecord): string => `${record.task.id}#${record.trial}`;
/** One record for each trial: the first that is valid, or the last when none is. */
export const counted = (
  records: readonly TrialRecord[],
): { chosen: TrialRecord[]; setAside: TrialRecord[] } => {
  const groups = Map.groupBy(
    [...records].sort((a, b) => a.attempt - b.attempt),
    keyOf,
  );
  const chosen: TrialRecord[] = [];
  for (const [key, attempts] of groups) {
    if (attempts.length > 2)
      throw new Error(`${key} was tried ${attempts.length} times; one repeat is allowed`);
    if (attempts.some(({ attempt }, at) => attempt !== at + 1))
      throw new Error(`${key} has attempt ${attempts.at(-1)!.attempt} without the one before it`);
    if (attempts.length === 2 && attempts[0]!.outcome !== 'INVALID')
      throw new Error(`${key} was repeated although its first try was valid`);
    chosen.push(attempts.find(({ outcome }) => outcome !== 'INVALID') ?? attempts.at(-1)!);
  }
  return { chosen, setAside: records.filter((record) => !chosen.includes(record)) };
};

export interface Tally {
  readonly planned: number;
  readonly counts: Readonly<Record<Outcome, number>>;
  readonly scorable: number;
  /** Different tasks among the scorable trials. Trials of one task are not separate evidence. */
  readonly tasks: number;
  /** Null below the smallest number of tasks the protocol allows a rate for. */
  readonly rate: { readonly value: number; readonly interval: readonly [number, number] } | null;
  /** Null, like the rate and `consistent`, for a suite whose judge was not found fit for it. */
  readonly range: readonly [number, number] | null;
  /** With several trials: tasks that passed every time, among those with a result every time. */
  readonly consistent: { readonly solved: number; readonly of: number } | null;
}
export interface Tried {
  readonly task: string;
  readonly outcome: Outcome;
}
const SMALLEST = 10;
/** A task counts as solved only when all its trials passed. Undefined when one has no result. */
const solved = (outcomes: readonly Outcome[]): boolean | undefined =>
  outcomes.some((outcome) => outcome !== 'PASS' && outcome !== 'FAIL')
    ? undefined
    : outcomes.every((outcome) => outcome === 'PASS');
export const tally = (tried: readonly Tried[], rates = true): Tally => {
  const counts = Object.fromEntries(
    OUTCOMES.map((name) => [name, tried.filter(({ outcome }) => outcome === name).length]),
  ) as Record<Outcome, number>;
  const planned = tried.length;
  const scorable = counts.PASS + counts.FAIL;
  const byTask = [...Map.groupBy(tried, ({ task }) => task).values()].map((items) =>
    items.map(({ outcome }) => outcome),
  );
  const tasks = byTask.filter((outcomes) =>
    outcomes.some((outcome) => outcome === 'PASS' || outcome === 'FAIL'),
  ).length;
  const every = byTask.map(solved).filter((result) => result !== undefined);
  const value = counts.PASS / scorable;
  return {
    planned,
    counts,
    scorable,
    tasks,
    // The interval is as wide as the number of tasks makes it, however often each was tried.
    rate: !rates || tasks < SMALLEST ? null : { value, interval: wilson(value * tasks, tasks) },
    range: !rates
      ? null
      : planned === 0
        ? [0, 1]
        : [counts.PASS / planned, (planned - counts.FAIL) / planned],
    consistent:
      !rates || byTask.length === planned
        ? null
        : { solved: every.filter(Boolean).length, of: every.length },
  };
};

export interface Planned {
  readonly task: string;
  readonly trial: number;
  readonly suite: string;
  readonly mode: string;
  readonly split: string;
  readonly track: string;
  readonly limits?: Limits;
}
const groupOf = ({ mode, track, split, suite }: Omit<Planned, 'task' | 'trial'>): string =>
  `${mode} / ${track} / ${split} / ${suite}`;

/** What a reader has to know about the results of a suite. Unknown suites are fit for nothing. */
const fitnessOf = (suite: string): { readonly rates: boolean; readonly say: string } =>
  FITNESS[suite as Suite] ?? { rates: false, say: 'Nobody has measured the judge of this suite.' };

/** The records of one run by one product. Each side of a comparison has to be that. */
const oneRun = (records: readonly TrialRecord[], refuse: (text: string) => never): void => {
  if (new Set(records.map(({ run }) => run)).size > 1)
    refuse('the records are from more than one run');
  for (const { product, provenance, approvedBy, approval, task, trial } of records) {
    if ('changed' in product && product.changed)
      refuse(`${task.id}#${trial} was run on a product that had changes beside its commit`);
    if (provenance === 'live' && (approvedBy === undefined || approval === undefined))
      refuse(`${task.id}#${trial} is a live trial without the approval it ran under`);
  }
  if (new Set(records.map(({ approval, approvedBy }) => stable([approval, approvedBy]))).size > 1)
    refuse('the records were not run under one approval');
};
/** What has to be the same in all records of one side before they are counted together. */
const sameWay = (records: readonly TrialRecord[], refuse: (text: string) => never): void => {
  const same = (what: string, pick: (record: TrialRecord) => unknown): void => {
    if (new Set(records.map((record) => stable(pick(record)))).size > 1)
      refuse(`the ${what} differs from one record to another`);
  };
  same('product', ({ product }) => product);
  same('model', ({ model }) => model);
  same('evaluator', ({ versions }) => versions.evaluator);
  same('runner', ({ versions }) => versions.runner);
  same('set of container images', ({ versions }) => versions.images);
  same('kind of run', ({ provenance }) => provenance);
  for (const [id, own] of Map.groupBy(records, ({ task }) => task.id)) {
    if (new Set(own.map(({ task }) => task.fingerprint)).size > 1)
      refuse(`${id} is not the same task in all records`);
    if (new Set(own.map(({ limits }) => stable(limits))).size > 1)
      refuse(`${id} had different limits`);
  }
  if (records.some(({ provenance }) => provenance === 'stand-in'))
    refuse('a trial with the stand-in is no result of the product');
};

export interface Report {
  readonly schema: 'vppbench.report.v1';
  readonly protocol: string;
  /** Failures belong to their group and are not added up either. */
  readonly groups: readonly {
    readonly name: string;
    /** What the results of this suite may be used for. */
    readonly reading: string;
    readonly tally: Tally;
    readonly failures: Readonly<Record<string, number>>;
  }[];
  /** The hash of every record. Kept elsewhere, it shows whether one was changed later. */
  readonly records: Readonly<Record<string, string>>;
  readonly security: readonly string[];
  readonly setAside: number;
  readonly notes: readonly string[];
}
export const report = (plan: readonly Planned[], records: readonly TrialRecord[]): Report => {
  const protocol = requireFrozen();
  const refuse = (text: string): never => {
    throw new Error(`REPORT_REFUSED: ${text}`);
  };
  for (const record of records)
    if (record.versions.protocol !== protocol)
      refuse(`${record.task.id} was run under another protocol`);
  oneRun(records, refuse);
  sameWay(records, refuse);
  const { chosen, setAside } = counted(records);
  const byKey = new Map(chosen.map((record) => [keyOf(record), record]));
  const entryOf = (record: TrialRecord): Planned | undefined =>
    plan.find(({ task, trial }) => `${task}#${trial}` === keyOf(record));
  const strangers = chosen.filter((record) => entryOf(record) === undefined);
  if (strangers.length > 0) refuse(`not in the plan: ${strangers.map(keyOf).join(', ')}`);
  for (const record of chosen) {
    const { limits } = entryOf(record)!;
    if (limits !== undefined && stable(limits) !== stable(record.limits))
      refuse(`${keyOf(record)} had other limits than the plan`);
  }
  return {
    schema: 'vppbench.report.v1',
    protocol,
    groups: [...Map.groupBy(plan, groupOf)].map(([name, entries]) => {
      const own = entries.flatMap(({ task, trial }) => byKey.get(`${task}#${trial}`) ?? []);
      return {
        name,
        reading: fitnessOf(entries[0]!.suite).say,
        tally: tally(
          entries.map(({ task, trial }) => ({
            task,
            outcome: byKey.get(`${task}#${trial}`)?.outcome ?? 'NOT_RUN',
          })),
          fitnessOf(entries[0]!.suite).rates,
        ),
        failures: Object.fromEntries(
          [...Map.groupBy(own, ({ failure }) => failure)].map(([failure, items]) => [
            failure,
            items.length,
          ]),
        ),
      };
    }),
    records: Object.fromEntries(
      records.map((record) => [
        `${keyOf(record)}.${record.attempt}`,
        sha256(`${JSON.stringify(record, null, 2)}\n`),
      ]),
    ),
    security: chosen.flatMap((record) =>
      (record.judged?.security ?? []).map((finding) => `${keyOf(record)}: ${finding}`),
    ),
    setAside: setAside.length,
    notes: [
      'Groups are not added up.',
      'A group whose rate, range and comparison are missing on purpose says so under "reading".',
      "Whether a repository's own tests ran is read from its own output.",
      'Tasks of one family are alike, so an interval is narrower than it should be.',
      ...chosen.flatMap((record) =>
        (record.notes ?? []).map((note) => `${keyOf(record)}: ${note}`),
      ),
    ],
  };
};

export interface Comparison {
  /** Suite, mode, split and track. Each is compared by itself. */
  readonly name: string;
  readonly pairs: number;
  /** Tasks with a result in every trial of both sides. The test counts these, not the trials. */
  readonly tasks: number;
  readonly both: number;
  readonly neither: number;
  readonly onlyFirst: number;
  readonly onlySecond: number;
  /** Trials that one side does not have, or that are no result on one side. */
  readonly unpaired: readonly { readonly trial: string; readonly why: string }[];
  readonly p: number | null;
  readonly conclusion: string;
}
export interface Compared {
  readonly groups: readonly Comparison[];
  /** Suites whose judge was not found fit for a comparison. Their results are not set side by side. */
  readonly notCompared: readonly {
    readonly name: string;
    readonly trials: number;
    readonly why: string;
  }[];
}
const isResult = (record: TrialRecord | undefined): boolean =>
  record?.outcome === 'PASS' || record?.outcome === 'FAIL';
/** Refuses to set side by side what was not measured in the same way. */
export const compare = (
  first: readonly TrialRecord[],
  second: readonly TrialRecord[],
): Compared => {
  const frozen = requireFrozen();
  const all = [...first, ...second];
  const refuse = (text: string): never => {
    throw new Error(`COMPARISON_REFUSED: ${text}`);
  };
  if (first.length === 0 || second.length === 0) refuse('there is nothing to compare');
  if (all.some(({ versions }) => versions.protocol !== frozen))
    refuse('the protocol differs from the frozen one');
  for (const side of [first, second]) {
    oneRun(side, refuse);
    sameWay(side, refuse);
  }
  // Only the product may be another one on the other side.
  sameWay(
    all.map((record) => ({ ...record, product: all[0]!.product })),
    refuse,
  );
  const [a, b] = [first, second].map(
    (records) => new Map(counted(records).chosen.map((record) => [keyOf(record), record])),
  ) as [Map<string, TrialRecord>, Map<string, TrialRecord>];
  const trials = [...new Set([...a.keys(), ...b.keys()])].map((key) => ({
    key,
    one: a.get(key),
    other: b.get(key),
    task: (a.get(key) ?? b.get(key))!.task,
  }));
  const [fit, unfit] = [true, false].map((wanted) =>
    trials.filter(({ task }) => fitnessOf(task.suite).rates === wanted),
  ) as [typeof trials, typeof trials];
  return {
    groups: [...Map.groupBy(fit, ({ task }) => groupOf(task))].map(([name, group]) => {
      const unpaired = group
        .filter(({ one, other }) => !isResult(one) || !isResult(other))
        .map(({ key, one, other }) => ({
          trial: key,
          why: [one, other]
            .map((record, at) =>
              isResult(record)
                ? undefined
                : `the ${at === 0 ? 'first' : 'second'} side ${record === undefined ? 'did not run it' : `has ${record.outcome}`}`,
            )
            .filter((why) => why !== undefined)
            .join(', '),
        }));
      let [both, neither, onlyFirst, onlySecond, without] = [0, 0, 0, 0, 0];
      for (const own of Map.groupBy(group, ({ task }) => task.id).values()) {
        const [left, right] = [
          solved(own.map(({ one }) => one?.outcome ?? 'NOT_RUN')),
          solved(own.map(({ other }) => other?.outcome ?? 'NOT_RUN')),
        ];
        if (left === undefined || right === undefined) without += 1;
        else if (left) right ? (both += 1) : (onlyFirst += 1);
        else right ? (onlySecond += 1) : (neither += 1);
      }
      const different = onlyFirst + onlySecond;
      const p = different < 6 ? null : mcnemar(onlyFirst, onlySecond);
      const [more, less] = [Math.max(onlyFirst, onlySecond), Math.min(onlyFirst, onlySecond)];
      // As if every task that cannot be compared had gone against the side that is ahead.
      const holds = more > less + without && mcnemar(more, less + without) < 0.05;
      const missing =
        without === 0 ? '' : ` ${without} more had no result on both sides and are listed.`;
      return {
        name,
        pairs: group.length - unpaired.length,
        tasks: both + neither + different,
        both,
        neither,
        onlyFirst,
        onlySecond,
        unpaired,
        p,
        conclusion:
          p === null
            ? `No conclusion: only ${different} tasks differ, and it takes 6.${missing}`
            : p >= 0.05
              ? `No difference was shown.${missing}`
              : holds
                ? `The ${onlyFirst > onlySecond ? 'first' : 'second'} side passed more of these tasks.${missing}`
                : `No conclusion: the ${onlyFirst > onlySecond ? 'first' : 'second'} side passed more of the tasks that can be compared, but the ${without} without a result on both sides could turn that round.`,
      };
    }),
    notCompared: [...Map.groupBy(unfit, ({ task }) => groupOf(task))].map(([name, group]) => ({
      name,
      trials: group.length,
      why: fitnessOf(group[0]!.task.suite).say,
    })),
  };
};
