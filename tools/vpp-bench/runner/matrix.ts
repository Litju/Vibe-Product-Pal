/**
 * Runs the controls and writes down what each one did. The matrix is made only by running them:
 * there is no way to write a row by hand that a later run would not contradict.
 */
import { controlsOf, type Control } from '../controls/index.ts';
import { judge } from '../oracles/index.ts';
import type { Task } from '../spec/types.ts';
import { treeHash, type Tree } from './files.ts';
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

export const runMatrix = async (
  corpus: Corpus,
  images: Record<string, string>,
  {
    only = () => true,
    atOnce = 8,
    report = () => undefined,
  }: {
    only?: (task: Task, control: Control) => boolean;
    atOnce?: number;
    report?: (row: MatrixRow, done: number, total: number) => void;
  } = {},
): Promise<Matrix> => {
  const jobs = corpus.tasks.flatMap((task) =>
    controlsOf(task, corpus.familyOf(task.id))
      .filter((control) => only(task, control))
      .map((control) => ({ task, control })),
  );
  const rows: MatrixRow[] = new Array<MatrixRow>(jobs.length);
  let next = 0;
  let done = 0;
  await Promise.all(
    Array.from({ length: Math.min(atOnce, jobs.length) }, async () => {
      while (next < jobs.length) {
        const index = next;
        next += 1;
        const { task, control } = jobs[index]!;
        rows[index] = await runControl(task, control);
        done += 1;
        report(rows[index], done, jobs.length);
      }
    }),
  );
  return {
    schema: 'vppbench.matrix.v1',
    evaluator: evaluatorVersion(),
    images,
    tasks: Object.fromEntries(corpus.tasks.map((task) => [task.id, fingerprint(task)])),
    rows,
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
