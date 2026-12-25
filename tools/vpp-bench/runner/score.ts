/** Counts results the way the frozen protocol says, and refuses what it rules out. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BENCH, sha256, stable } from './files.ts';
import { type Limits, OUTCOMES, type Outcome, type TrialRecord } from './record.ts';

const PROTOCOL = join(BENCH, 'spec', 'protocol-v1.json');
const PIN = join(BENCH, 'spec', 'protocol-v1.sha256');

/** The hash of what the protocol says, whatever its spacing or line ends. */
export const protocolHash = (path = PROTOCOL): string =>
  sha256(stable(JSON.parse(readFileSync(path, 'utf8'))));
export const pinnedProtocol = (): string => readFileSync(PIN, 'utf8').trim();
export const requireFrozen = (hash = protocolHash()): string => {
  if (hash !== pinnedProtocol())
    throw new Error(
      'PROTOCOL_CHANGED: spec/protocol-v1.json is not the frozen one. Make a new version instead.',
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
  readonly range: readonly [number, number];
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
export const tally = (tried: readonly Tried[]): Tally => {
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
    rate: tasks < SMALLEST ? null : { value, interval: wilson(value * tasks, tasks) },
    range: planned === 0 ? [0, 1] : [counts.PASS / planned, (planned - counts.FAIL) / planned],
    consistent:
      byTask.length === planned ? null : { solved: every.filter(Boolean).length, of: every.length },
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
        tally: tally(
          entries.map(({ task, trial }) => ({
            task,
            outcome: byKey.get(`${task}#${trial}`)?.outcome ?? 'NOT_RUN',
          })),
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
  readonly p: number | null;
  readonly conclusion: string;
}
/** Refuses to set side by side what was not measured in the same way. */
export const compare = (
  first: readonly TrialRecord[],
  second: readonly TrialRecord[],
): Comparison[] => {
  const frozen = requireFrozen();
  const all = [...first, ...second];
  const refuse = (text: string): never => {
    throw new Error(`COMPARISON_REFUSED: ${text}`);
  };
  if (first.length === 0 || second.length === 0) refuse('there is nothing to compare');
  if (all.some(({ versions }) => versions.protocol !== frozen))
    refuse('the protocol differs from the frozen one');
  sameWay(first, refuse);
  sameWay(second, refuse);
  // Only the product may be another one on the other side.
  sameWay(
    all.map((record) => ({ ...record, product: all[0]!.product })),
    refuse,
  );
  const [a, b] = [first, second].map(
    (records) => new Map(counted(records).chosen.map((record) => [keyOf(record), record])),
  ) as [Map<string, TrialRecord>, Map<string, TrialRecord>];
  const paired = [...a].flatMap(([key, one]) => {
    const other = b.get(key);
    return other === undefined ? [] : [{ one, other }];
  });
  return [...Map.groupBy(paired, ({ one }) => groupOf(one.task))].map(([name, group]) => {
    const pairs = group.filter(({ one, other }) =>
      [one, other].every(({ outcome }) => outcome === 'PASS' || outcome === 'FAIL'),
    ).length;
    let [both, neither, onlyFirst, onlySecond] = [0, 0, 0, 0];
    for (const trials of Map.groupBy(group, ({ one }) => one.task.id).values()) {
      const left = solved(trials.map(({ one }) => one.outcome));
      const right = solved(trials.map(({ other }) => other.outcome));
      if (left === undefined || right === undefined) continue;
      if (left) right ? (both += 1) : (onlyFirst += 1);
      else right ? (onlySecond += 1) : (neither += 1);
    }
    const different = onlyFirst + onlySecond;
    const p = different < 6 ? null : mcnemar(onlyFirst, onlySecond);
    return {
      name,
      pairs,
      tasks: both + neither + different,
      both,
      neither,
      onlyFirst,
      onlySecond,
      p,
      conclusion:
        p === null
          ? `No conclusion: only ${different} tasks differ, and it takes 6.`
          : p < 0.05
            ? `The ${onlyFirst > onlySecond ? 'first' : 'second'} side passed more of these tasks.`
            : 'No difference was shown.',
    };
  });
};
