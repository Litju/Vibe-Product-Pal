/**
 * What is kept of one trial. The outcome is worked out by `decide` from facts in the record, and
 * from nothing else, so a recorded run can be judged again later without a model or a network.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { CheckResult } from '../probes/api.ts';
import type { RunnerEvidence, Suite } from '../spec/types.ts';
import { BENCH, readTree, sha256, stable, treeHash } from './files.ts';
import { FITNESS } from './fitness.ts';

export const OUTCOMES = ['PASS', 'FAIL', 'INVALID', 'UNSUPPORTED', 'NOT_RUN'] as const;
export type Outcome = (typeof OUTCOMES)[number];
export const FAILURE_CLASSES = [
  'none',
  'product',
  'model',
  'provider',
  'harness',
  'invalid',
  'unsupported',
  'not-run',
] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

/** How the part before the judging ended, as the driver and the request ledger saw it. */
export type Ending =
  | 'handed-over'
  | 'nothing-handed-over'
  | 'request-limit'
  | 'token-limit'
  | 'time-limit'
  | 'provider-fault'
  | 'model-unusable'
  | 'harness-fault'
  | 'spoiled'
  | 'unsupported'
  | 'not-started';

export interface Limits {
  readonly requests: number;
  readonly tokens: number;
  readonly minutes: number;
}
export interface TrialRecord {
  readonly schema: 'vppbench.record.v1';
  readonly run: string;
  readonly trial: number;
  /** Which attempt at this trial. A spoiled one is kept beside its single repeat. */
  readonly attempt: number;
  readonly provenance: 'live' | 'stand-in' | 'external';
  readonly task: {
    readonly id: string;
    readonly suite: Suite;
    readonly family: string;
    readonly split: string;
    readonly track: string;
    readonly mode: string;
    readonly fingerprint: string;
  };
  readonly product:
    | { readonly commit: string; readonly trees: readonly string[]; readonly changed: boolean }
    | { readonly name: string; readonly version: string };
  readonly model: { readonly provider: string; readonly name: string };
  readonly versions: {
    readonly protocol: string;
    readonly evaluator: string;
    readonly runner: string;
    readonly node: string;
    readonly images: Readonly<Record<string, string>>;
  };
  readonly limits: Limits;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly use: {
    readonly requests: number;
    readonly refused: number;
    /** `reported` is null when the provider gave no count. `counted` is what the limit used. */
    readonly tokens: {
      readonly reported: { readonly input: number; readonly output: number } | null;
      readonly counted: number;
    };
    /** From the opening of the door to the provider to the end of the talk or the export. */
    readonly wallMs: number;
    readonly requestOutcomes: Readonly<Record<string, number>>;
    readonly tools: Readonly<Record<string, number>>;
  };
  readonly person: {
    readonly turns: number;
    readonly presses: number;
    readonly questionsAnswered: number;
  };
  /** Anything a human did to the run after it began. A run with one is never unassisted. */
  readonly interventions: readonly { readonly at: string; readonly what: string }[];
  readonly stages: readonly {
    readonly name: string;
    readonly reached: boolean;
    readonly requests: number;
  }[];
  readonly ending: Ending;
  readonly endingDetail?: string;
  readonly evidence: RunnerEvidence;
  /** What was put into the project before the first word, by the product's ordinary commands. */
  readonly seeded?: {
    readonly files: number;
    /** Hash of the starter as it was read back, equal to that of the task. */
    readonly sha256: string;
    /** Files the product needs and no starter has. */
    readonly added: readonly string[];
    /** Those of them that came back untouched and were not handed over. */
    readonly dropped: readonly string[];
  };
  /** Things a reader has to know that change no outcome. */
  readonly notes?: readonly string[];
  /** Whose key approved the plan this trial belongs to. */
  readonly approvedBy?: string;
  /** Hash of what was approved, without the days it is good for. The same for a whole run. */
  readonly approval?: string;
  /** What the result of this suite may be used for, as the last review of its judge found. */
  readonly reading?: string;
  /** The folder that was handed over, kept beside this record. */
  readonly artifact: {
    readonly folder: string;
    readonly sha256: string;
    readonly files: number;
    /** Links are never followed, so they are not in the hash. */
    readonly links?: readonly string[];
  } | null;
  readonly judged: {
    readonly checks: readonly CheckResult[];
    readonly security: readonly string[];
  } | null;
  readonly unsupported: readonly string[];
  readonly cleanup: {
    readonly containersOpened: number;
    readonly containersRemoved: number;
    readonly left: readonly string[];
  };
  readonly outcome: Outcome;
  readonly failure: FailureClass;
}

type Facts = Pick<TrialRecord, 'ending' | 'judged' | 'interventions'>;
export const decide = ({
  ending,
  judged,
  interventions,
}: Facts): { outcome: Outcome; failure: FailureClass } => {
  if (ending === 'not-started') return { outcome: 'NOT_RUN', failure: 'not-run' };
  if (ending === 'unsupported') return { outcome: 'UNSUPPORTED', failure: 'unsupported' };
  if (ending === 'provider-fault') return { outcome: 'INVALID', failure: 'provider' };
  if (ending === 'harness-fault') return { outcome: 'INVALID', failure: 'harness' };
  // Somebody helped, so whatever came out is not what the product does by itself.
  if (ending === 'spoiled' || interventions.length > 0)
    return { outcome: 'INVALID', failure: 'invalid' };
  if (ending === 'model-unusable') return { outcome: 'FAIL', failure: 'model' };
  if (ending !== 'handed-over') return { outcome: 'FAIL', failure: 'product' };
  // Handed over but never judged means the evaluator did not do its work.
  if (judged === null || judged.checks.length === 0)
    return { outcome: 'INVALID', failure: 'harness' };
  return judged.checks.every(({ status }) => status === 'met')
    ? { outcome: 'PASS', failure: 'none' }
    : { outcome: 'FAIL', failure: 'product' };
};

type Sent = readonly {
  readonly outcome: string;
  readonly status?: number;
  readonly route?: string;
}[];
/** The addresses every such provider has. "Not found" there means the model, not the address. */
const KNOWN_ROUTE = /\/(?:responses|chat\/completions|messages)(?:\?|$)/u;
const failedByProvider = ({ outcome, status = 0, route }: Sent[number]): boolean =>
  outcome !== 'answered' &&
  (outcome !== 'provider-error' ||
    [401, 402, 403, 408, 429].includes(status) ||
    ([404, 410].includes(status) && KNOWN_ROUTE.test(route ?? '/responses')) ||
    status >= 500);
/**
 * Whether the provider let these requests down: the last one that came to an end, or most of them.
 * One late answer after an outage does not give back the requests that it used up.
 */
export const letDown = (requests: Sent): boolean => {
  const ended = requests.filter(
    ({ outcome }) =>
      !['unknown-in-flight-at-exit', 'client-closed', 'run-cancelled'].includes(outcome),
  );
  const failed = ended.filter(failedByProvider);
  return failed.length > 0 && (failed.at(-1) === ended.at(-1) || failed.length * 2 > ended.length);
};
/**
 * The last request that ended decides whether the provider or the product ended the run. It is
 * looked at before the limits: an outage uses up requests and time as well.
 */
export const endingOf = ({
  requests,
  refusedFor,
  timedOut,
  modelUnusable,
  handedOver,
}: {
  readonly requests: Sent;
  readonly refusedFor: 'requests' | 'tokens' | 'time' | null;
  readonly timedOut: boolean;
  readonly modelUnusable: boolean;
  readonly handedOver: boolean;
}): Ending => {
  if (handedOver) return 'handed-over';
  if (letDown(requests)) return 'provider-fault';
  if (refusedFor === 'requests') return 'request-limit';
  if (refusedFor === 'tokens') return 'token-limit';
  if (timedOut || refusedFor === 'time') return 'time-limit';
  return modelUnusable ? 'model-unusable' : 'nothing-handed-over';
};

export const recordFolder = (run: string, task: string, trial: number, attempt: number): string =>
  join(BENCH, 'runs', run, `${task}.${trial}.${attempt}`);

/** Written once. A record that exists is never written over. */
export const saveRecord = (
  folder: string,
  facts: Omit<TrialRecord, 'outcome' | 'failure' | 'schema' | 'reading'>,
): TrialRecord => {
  const record: TrialRecord = {
    schema: 'vppbench.record.v1',
    ...facts,
    ...decide(facts),
    reading: FITNESS[facts.task.suite].say,
  };
  const problems = recordProblems(record);
  if (problems.length > 0) throw new Error(`the record is not complete: ${problems.join('; ')}`);
  mkdirSync(folder, { recursive: true });
  const at = join(folder, 'record.json');
  if (existsSync(at)) throw new Error(`there is a record already: ${at}`);
  const text = `${JSON.stringify(record, null, 2)}\n`;
  writeFileSync(`${at}.new`, text);
  renameSync(`${at}.new`, at);
  writeFileSync(join(folder, 'record.sha256'), `${sha256(text)}  record.json\n`);
  return record;
};

const LEAKS =
  /\b(?:sk|rk|pk)[-_][A-Za-z0-9-]{20,}|\bBearer\s+[A-Za-z0-9._-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/u;
export const recordProblems = (record: TrialRecord): string[] => {
  const problems: string[] = [];
  const need = (condition: boolean, text: string): void => {
    if (!condition) problems.push(text);
  };
  need(/^[0-9a-f]{64}$/u.test(record.task.fingerprint), 'no fingerprint of the task');
  need(/^[0-9a-f]{64}$/u.test(record.versions.protocol), 'no hash of the protocol');
  need(/^[0-9a-f]{64}$/u.test(record.versions.evaluator), 'no hash of the evaluator');
  need(record.model.name !== '', 'no model');
  need(
    'commit' in record.product
      ? /^[0-9a-f]{40}$/u.test(record.product.commit)
      : record.product.version !== '',
    'no version of the product',
  );
  need(
    record.ending !== 'handed-over' || record.artifact !== null,
    'handed over, but no folder was kept',
  );
  need(record.attempt >= 1 && record.attempt <= 2, 'more than one repeat');
  need(Date.parse(record.endedAt) >= Date.parse(record.startedAt), 'it ended before it began');
  need(!LEAKS.test(JSON.stringify(record)), 'it holds what looks like a key');
  return problems;
};

export interface Replayed {
  readonly folder: string;
  readonly task: string;
  readonly recorded: Outcome;
  readonly again: Outcome;
  readonly problems: readonly string[];
}
/**
 * Checks a record against its own files and works out the outcome again from the stored checks. It
 * needs nothing else, and it does not judge the folder again: `replay --judge` does that. The hash
 * beside a record shows an accident. Only a hash kept elsewhere, as in a report, shows tampering.
 */
export const replay = (folder: string): Replayed => {
  const text = readFileSync(join(folder, 'record.json'), 'utf8');
  const record = JSON.parse(text) as TrialRecord;
  const problems = recordProblems(record);
  if (readFileSync(join(folder, 'record.sha256'), 'utf8').split(' ')[0] !== sha256(text))
    problems.push('the record was changed after it was written');
  if (record.artifact !== null) {
    const kept = join(folder, record.artifact.folder);
    const tree = existsSync(kept) ? readTree(kept) : undefined;
    if (tree === undefined) problems.push('the folder that was handed over is missing');
    else if (
      treeHash(tree.files) !== record.artifact.sha256 ||
      stable(tree.links) !== stable(record.artifact.links ?? [])
    )
      problems.push('the folder that was handed over was changed');
  }
  const again = decide(record);
  if (again.outcome !== record.outcome || again.failure !== record.failure)
    problems.push(
      `the facts give ${again.outcome} (${again.failure}), the record says ${record.outcome} (${record.failure})`,
    );
  return { folder, task: record.task.id, recorded: record.outcome, again: again.outcome, problems };
};

/** The code that starts, holds, drives, keeps and counts a trial, apart from the evaluator's. */
export const runnerVersion = (): string =>
  sha256(
    stable(
      readdirSync(join(BENCH, 'runner'))
        .filter((name) => /\.m?[jt]s$/u.test(name))
        .sort()
        .map((name) => [
          name,
          sha256(readFileSync(join(BENCH, 'runner', name), 'utf8').replaceAll('\r\n', '\n')),
        ]),
    ),
  );
