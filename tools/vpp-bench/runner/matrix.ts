/**
 * Runs the controls and writes down what each one did. The matrix is made only by running them:
 * there is no way to write a row by hand that a later run would not contradict.
 */
import { controlsOf, type Control } from '../controls/index.ts';
import { judge } from '../oracles/index.ts';
import type { Task } from '../spec/types.ts';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { sha256, stable, treeHash, type Tree } from './files.ts';
import { type Corpus, evaluatorVersion, fingerprint } from './tasks.ts';

export interface MatrixRow {
  readonly task: string;
  readonly control: string;
  readonly kind: Control['kind'];
  readonly expected: 'PASS' | 'FAIL';
  readonly outcome: 'PASS' | 'FAIL' | 'INVALID';
  /** The check this control is about, and whether that very check noticed. */
  readonly at?: string;
  readonly noticed?: boolean;
  /** Every check that was not met. Those besides `at` followed from the same defect. */
  readonly notMet: readonly string[];
  readonly reason?: string;
  /** Why the first try was invalid, when this row is the one repeat it is allowed. */
  readonly repeatedAfter?: string;
  readonly files: string;
  readonly ok: boolean;
}
export interface Matrix {
  readonly schema: 'vppbench.matrix.v1';
  readonly evaluator: string;
  readonly images: Readonly<Record<string, string>>;
  readonly tasks: Readonly<Record<string, string>>;
  readonly rows: readonly MatrixRow[];
}

export const treeOf = (files: Readonly<Record<string, string>>): Tree => ({
  files: new Map(Object.entries(files).map(([name, text]) => [name, Buffer.from(text)])),
  links: [],
});

export const runControl = async (task: Task, control: Control): Promise<MatrixRow> => {
  const tree = treeOf(control.files);
  const base = {
    task: task.id,
    control: control.name,
    kind: control.kind,
    expected: control.expected,
    ...(control.at === undefined ? {} : { at: control.at }),
    files: treeHash(tree.files),
  };
  try {
    const result = await judge(task, tree, control.evidence, {
      backwards: control.backwards === true,
    });
    const notMet = result.checks.filter(({ status }) => status !== 'met');
    const hit = control.at === undefined ? undefined : notMet.find(({ id }) => id === control.at);
    // "Not reached" is not noticing: something else stopped the app before the check was tried.
    const noticed = control.at === undefined ? undefined : hit?.status === 'not-met';
    return {
      ...base,
      outcome: result.outcome,
      ...(noticed === undefined ? {} : { noticed }),
      notMet: notMet.map(({ id }) => id),
      ...(hit === undefined
        ? notMet[0] === undefined
          ? {}
          : { reason: `${notMet[0].id}: ${notMet[0].detail}` }
        : { reason: hit.detail }),
      ok: result.outcome === control.expected && noticed !== false,
    };
  } catch (error) {
    return {
      ...base,
      outcome: 'INVALID',
      notMet: [],
      reason: error instanceof Error ? error.message : String(error),
      ok: false,
    };
  }
};

/** The same key only for the same control of the same task under the same judge and images. */
export const controlKey = (
  task: Task,
  control: Control,
  evaluator: string,
  images: Readonly<Record<string, string>>,
): string => sha256(stable([evaluator, images, fingerprint(task), control]));
/** Rows of an earlier, interrupted run that did what they should. The others are run again. */
const earlier = (journal: string): Map<string, MatrixRow> => {
  const rows = new Map<string, MatrixRow>();
  if (!existsSync(journal)) return rows;
  for (const line of readFileSync(journal, 'utf8').split('\n').filter(Boolean)) {
    const { key, row } = JSON.parse(line) as { key: string; row: MatrixRow };
    if (row.ok) rows.set(key, row);
    else rows.delete(key);
  }
  return rows;
};

export const runMatrix = async (
  corpus: Corpus,
  images: Record<string, string>,
  {
    only = () => true,
    shard = () => true,
    atOnce = 8,
    report = () => undefined,
    journal,
    resume = false,
  }: {
    only?: (task: Task, control: Control) => boolean;
    /** Which of the controls are this run's part. Neighbours differ in cost, so they are dealt out. */
    shard?: (index: number) => boolean;
    atOnce?: number;
    /** Each row is written here as soon as it is known. */
    journal?: string;
    /** Takes over what the journal already has for exactly these controls. */
    resume?: boolean;
    report?: (row: MatrixRow, done: number, total: number) => void;
  } = {},
): Promise<Matrix> => {
  const jobs = corpus.tasks
    .flatMap((task) =>
      controlsOf(task, corpus.familyOf(task.id))
        .filter((control) => only(task, control))
        .map((control) => ({ task, control })),
    )
    .filter((_, index) => shard(index));
  const rows: MatrixRow[] = new Array<MatrixRow>(jobs.length);
  const evaluator = evaluatorVersion();
  const known = resume && journal !== undefined ? earlier(journal) : new Map<string, MatrixRow>();
  let next = 0;
  let done = 0;
  await Promise.all(
    Array.from({ length: Math.min(atOnce, jobs.length) }, async () => {
      while (next < jobs.length) {
        const index = next;
        next += 1;
        const { task, control } = jobs[index]!;
        const key = controlKey(task, control, evaluator, images);
        const before = known.get(key);
        if (before !== undefined) {
          rows[index] = before;
          done += 1;
          continue;
        }
        const first = await runControl(task, control);
        rows[index] =
          first.outcome === 'INVALID'
            ? {
                ...(await runControl(task, control)),
                repeatedAfter: first.reason ?? 'no reason given',
              }
            : first;
        if (journal !== undefined)
          appendFileSync(journal, `${JSON.stringify({ key, row: rows[index] })}\n`);
        done += 1;
        report(rows[index], done, jobs.length);
      }
    }),
  );
  return {
    schema: 'vppbench.matrix.v1',
    evaluator,
    images,
    tasks: Object.fromEntries(corpus.tasks.map((task) => [task.id, fingerprint(task)])),
    rows,
  };
};

/** One of several equal parts of the work, such as "3/8". Together they are all of it, once. */
export const inShard = (shard: string | undefined): ((index: number) => boolean) => {
  if (shard === undefined) return () => true;
  const [part, parts] = (/^(\d+)\/(\d+)$/u.exec(shard) ?? []).slice(1).map(Number);
  if (part === undefined || parts === undefined || part < 1 || part > parts)
    throw new Error('--shard takes a part and the number of parts, such as 3/8');
  return (index) => index % parts === part - 1;
};
/** Puts the parts of one run together. They must come from the same judge, images and tasks. */
export const mergeMatrices = (parts: readonly Matrix[]): Matrix => {
  const [first] = parts;
  if (first === undefined) throw new Error('there is no part to put together');
  const about = ({ evaluator, images, tasks }: Matrix): string =>
    stable([evaluator, images, tasks]);
  if (parts.some((part) => about(part) !== about(first)))
    throw new Error('the parts come from different judges, images or tasks');
  const rows = parts.flatMap((part) => part.rows);
  const seen = new Set<string>();
  for (const { task, control } of rows) {
    const name = `${task} ${control}`;
    if (seen.has(name)) throw new Error(`"${name}" is in more than one part`);
    seen.add(name);
  }
  const order = Object.keys(first.tasks);
  return {
    ...first,
    rows: rows.sort(
      (left, right) =>
        order.indexOf(left.task) - order.indexOf(right.task) ||
        (left.control < right.control ? -1 : 1),
    ),
  };
};

/** What a task must have before a result of it means anything. */
export const missingControls = (corpus: Corpus, matrix: Matrix): string[] => {
  const problems: string[] = [];
  for (const task of corpus.tasks) {
    const rows = matrix.rows.filter((row) => row.task === task.id);
    if (matrix.tasks[task.id] !== fingerprint(task))
      problems.push(`${task.id}: the task changed after its controls were run`);
    for (const kind of ['reference', 'alternative', 'empty', 'forged', 'skipped'] as const)
      if (!rows.some((row) => row.kind === kind))
        problems.push(`${task.id}: no control of kind "${kind}"`);
    const defects = new Set(rows.filter(({ kind }) => kind === 'defect').map(({ at }) => at));
    if (defects.size < 3)
      problems.push(`${task.id}: its defects reach only ${defects.size} different checks`);
    const wanted = controlsOf(task, corpus.familyOf(task.id)).map(({ name }) => name);
    for (const name of wanted)
      if (!rows.some((row) => row.control === name))
        problems.push(`${task.id}: "${name}" was not run`);
    for (const row of rows)
      if (!row.ok)
        problems.push(`${task.id}: "${row.control}" ended ${row.outcome}, ${row.reason ?? ''}`);
    // Every rule and screen of an app needs a defect that only it is meant to notice.
    for (const [id] of task.app?.rules ?? [])
      if (!defects.has(id)) problems.push(`${task.id}: nothing breaks the rule "${id}"`);
    for (const [id] of [...(task.app?.screens ?? []), ...(task.app?.change ?? [])])
      if (!defects.has(`page:${id}`))
        problems.push(`${task.id}: nothing breaks the screen "${id}"`);
  }
  return problems;
};
