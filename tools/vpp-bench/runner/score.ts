/** Counts results the way the frozen protocol says, and refuses what it rules out. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BENCH, sha256, stable } from './files.ts';
import { OUTCOMES, type Outcome, type TrialRecord } from './record.ts';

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
  /** Null below the smallest number the protocol allows a rate for. */
  readonly rate: { readonly value: number; readonly interval: readonly [number, number] } | null;
  readonly range: readonly [number, number];
}
const SMALLEST = 10;
export const tally = (outcomes: readonly Outcome[]): Tally => {
  const counts = Object.fromEntries(
    OUTCOMES.map((name) => [name, outcomes.filter((outcome) => outcome === name).length]),
  ) as Record<Outcome, number>;
  const planned = outcomes.length;
  const scorable = counts.PASS + counts.FAIL;
  return {
    planned,
    counts,
    scorable,
    rate:
      scorable < SMALLEST
        ? null
        : { value: counts.PASS / scorable, interval: wilson(counts.PASS, scorable) },
    range: planned === 0 ? [0, 1] : [counts.PASS / planned, (planned - counts.FAIL) / planned],
  };
};

export interface Planned {
  readonly task: string;
  readonly trial: number;
  readonly suite: string;
  readonly mode: string;
  readonly split: string;
  readonly track: string;
}
export interface Report {
  readonly schema: 'vppbench.report.v1';
  readonly protocol: string;
  readonly groups: readonly { readonly name: string; readonly tally: Tally }[];
  readonly failures: Readonly<Record<string, number>>;
  readonly security: readonly string[];
  readonly setAside: number;
  readonly notes: readonly string[];
}
export const report = (plan: readonly Planned[], records: readonly TrialRecord[]): Report => {
  const protocol = requireFrozen();
  for (const record of records)
    if (record.versions.protocol !== protocol)
      throw new Error(`${record.task.id} was run under another protocol`);
  const { chosen, setAside } = counted(records);
  const byKey = new Map(chosen.map((record) => [keyOf(record), record]));
  const strangers = chosen.filter(
    (record) => !plan.some(({ task, trial }) => `${task}#${trial}` === keyOf(record)),
  );
  if (strangers.length > 0) throw new Error(`not in the plan: ${strangers.map(keyOf).join(', ')}`);
  const groups = Map.groupBy(
    plan,
    ({ mode, track, split, suite }) => `${mode} / ${track} / ${split} / ${suite}`,
  );
  return {
    schema: 'vppbench.report.v1',
    protocol,
    groups: [...groups].map(([name, entries]) => ({
      name,
      tally: tally(
        entries.map(({ task, trial }) => byKey.get(`${task}#${trial}`)?.outcome ?? 'NOT_RUN'),
      ),
    })),
    failures: Object.fromEntries(
      [...Map.groupBy(chosen, ({ failure }) => failure)].map(([name, items]) => [
        name,
        items.length,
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
      ...(chosen.some(({ provenance }) => provenance !== 'live')
        ? ['Some records are not live runs and say nothing about the product.']
        : []),
    ],
  };
};

export interface Comparison {
  readonly pairs: number;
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
): Comparison => {
  const frozen = requireFrozen();
  const all = [...first, ...second];
  if (all.length === 0) throw new Error('COMPARISON_REFUSED: there is nothing to compare');
  const refuse = (what: string, pick: (record: TrialRecord) => string): void => {
    if (new Set(all.map(pick)).size > 1) throw new Error(`COMPARISON_REFUSED: the ${what} differs`);
  };
  if (all.some(({ versions }) => versions.protocol !== frozen))
    throw new Error('COMPARISON_REFUSED: the protocol differs from the frozen one');
  refuse('evaluator', ({ versions }) => versions.evaluator);
  refuse('model', ({ model }) => stable(model));
  refuse('kind of run', ({ provenance }) => provenance);
  const [a, b] = [first, second].map(
    (records) => new Map(counted(records).chosen.map((record) => [keyOf(record), record])),
  ) as [Map<string, TrialRecord>, Map<string, TrialRecord>];
  let [both, neither, onlyFirst, onlySecond] = [0, 0, 0, 0];
  for (const [key, one] of a) {
    const other = b.get(key);
    if (other === undefined) continue;
    if (one.task.fingerprint !== other.task.fingerprint)
      throw new Error(`COMPARISON_REFUSED: ${key} is not the same task on both sides`);
    if (stable(one.limits) !== stable(other.limits))
      throw new Error(`COMPARISON_REFUSED: ${key} had other limits`);
    const scorable = [one, other].every(({ outcome }) => outcome === 'PASS' || outcome === 'FAIL');
    if (!scorable) continue;
    if (one.outcome === 'PASS') other.outcome === 'PASS' ? (both += 1) : (onlyFirst += 1);
    else other.outcome === 'PASS' ? (onlySecond += 1) : (neither += 1);
  }
  const different = onlyFirst + onlySecond;
  const p = different < 6 ? null : mcnemar(onlyFirst, onlySecond);
  return {
    pairs: both + neither + different,
    both,
    neither,
    onlyFirst,
    onlySecond,
    p,
    conclusion:
      p === null
        ? `No conclusion: only ${different} pairs differ, and it takes 6.`
        : p < 0.05
          ? `The ${onlyFirst > onlySecond ? 'first' : 'second'} side passed more of these tasks.`
          : 'No difference was shown.',
  };
};
