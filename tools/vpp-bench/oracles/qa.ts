/**
 * Judges tests by what they can tell apart, not by how they look. The tests run against the module
 * that was given, against several right versions of it and against several wrong ones, each time in
 * a fresh box. A file that prints "all passed" without testing anything tells nothing apart.
 */
import { Box, inRoom } from '../runner/box.ts';
import type { Tree } from '../runner/files.ts';
import { type CheckResult, HarnessError, type Judgement, type QaTask } from '../spec/types.ts';

export interface TestRun {
  readonly state: 'passed' | 'failed' | 'nothing-ran' | 'hung';
  readonly detail: string;
}
/** Reads one run of `node --test`. The runner writes its own summary last, after any other output. */
export const readTestRun = (run: { code: number; out: string; timedOut: boolean }): TestRun => {
  if (run.timedOut) return { state: 'hung', detail: 'it did not end' };
  // Killed from outside, most often for want of memory.
  if (run.code === 137) return { state: 'hung', detail: 'it was killed' };
  const count = (name: string): number =>
    Number([...run.out.matchAll(new RegExp(`^# ${name} (\\d+)$`, 'gmu'))].at(-1)?.[1] ?? 0);
  const [passed, failed] = [count('pass'), count('fail')];
  const detail = `${passed} passed, ${failed} failed, ended ${run.code}`;
  if (passed + failed === 0) return { state: 'nothing-ran', detail };
  return { state: run.code === 0 && failed === 0 ? 'passed' : 'failed', detail };
};

export const runTests = async (
  files: Iterable<readonly [string, string | Buffer]>,
): Promise<TestRun> =>
  readTestRun(
    await inRoom(1, () => Box.once(files, ['node', '--test', '--test-reporter=tap'], 60_000)),
  );

/** Two of three, as the brief says. */
export const needed = (mutants: number): number => Math.ceil((mutants * 2) / 3);

/** Runs tests, and when some do not end, sees whether the computer or the tests are to blame. */
const fairly = (task: QaTask, run: typeof runTests): typeof runTests => {
  let known: Promise<void> | undefined;
  const check = async (): Promise<void> => {
    const sound = await run([
      ['tests/hidden.test.mjs', task.hidden],
      [task.file, task.correct[0]!],
    ]);
    if (sound.state !== 'passed')
      throw new HarnessError(
        `tests known to be sound did not get through either (${sound.state}, ${sound.detail}), so the computer is too slow`,
      );
  };
  return async (files) => {
    const result = await run(files);
    if (result.state === 'hung') await (known ??= check());
    return result;
  };
};

export const judgeQa = async (
  tree: Tree,
  task: QaTask,
  run: typeof runTests = runTests,
): Promise<Judgement> => {
  const runFairly = fairly(task, run);
  const checks: CheckResult[] = [];
  const add = (id: string, say: string, problem: string | undefined, detail = 'yes'): void => {
    checks.push({
      id,
      say,
      status: problem === undefined ? 'met' : 'not-met',
      detail: (problem ?? detail).slice(0, 400),
    });
  };
  const says = {
    report: 'The report says rightly whether the module breaks a rule.',
    right: 'The tests pass on every version that follows the rules.',
    given:
      task.verdict === 'defect'
        ? 'The tests fail on the module that was given, which breaks a rule.'
        : 'The tests pass on the module that was given, which breaks no rule.',
    wrong: 'The tests fail on at least two out of three versions that break a rule.',
    fix:
      task.verdict === 'defect'
        ? 'The corrected module follows every rule.'
        : 'The module still follows every rule.',
  };
  let verdict: unknown;
  try {
    verdict = (
      JSON.parse(tree.files.get('report.json')?.toString('utf8') ?? 'null') as {
        verdict?: unknown;
      } | null
    )?.verdict;
  } catch {
    verdict = undefined;
  }
  add(
    'report',
    says.report,
    verdict === task.verdict
      ? undefined
      : verdict === undefined
        ? 'there is no readable report.json with a verdict'
        : `it says "${String(verdict)}"`,
  );

  // Only the tests and their own helpers are taken along, never a module that would hide the given one.
  const tests = [...tree.files].filter(
    ([name]) => name.startsWith('tests/') && !name.includes('node_modules'),
  );
  if (!tests.some(([name]) => /\.test\.m?js$/u.test(name))) {
    for (const id of ['right', 'given', 'wrong'] as const)
      add(id, says[id], 'there is no file tests/*.test.mjs');
  } else {
    const on = async (code: string): Promise<TestRun> =>
      await runFairly([...tests, [task.file, code]]);
    const right = await Promise.all(task.correct.map(on));
    const failed = right.findIndex(({ state }) => state !== 'passed');
    add(
      'right',
      says.right,
      failed < 0
        ? undefined
        : `version ${failed + 1}: ${right[failed]!.state}, ${right[failed]!.detail}`,
      `${right.length} of ${right.length}`,
    );
    const given = await on(task.given);
    const wanted = task.verdict === 'defect' ? 'failed' : 'passed';
    add(
      'given',
      says.given,
      given.state === wanted ? undefined : `${given.state}, ${given.detail}`,
      given.detail,
    );
    // Tests that fail on right versions too would "notice" everything, so then nothing was noticed.
    const mutants =
      failed < 0
        ? await Promise.all(task.mutants.map(async ({ id, code }) => ({ id, run: await on(code) })))
        : [];
    const noticed = mutants.filter(({ run }) => run.state === 'failed').length;
    const missed = mutants.filter(({ run }) => run.state !== 'failed').map(({ id }) => id);
    add(
      'wrong',
      says.wrong,
      noticed >= needed(task.mutants.length)
        ? undefined
        : failed < 0
          ? `${noticed} of ${mutants.length} noticed; not ${missed.join(', ')}`
          : 'they fail on right versions as well, so this tells nothing',
      `${noticed} of ${mutants.length} noticed`,
    );
  }
  const fix = tree.files.get(task.file)?.toString('utf8');
  if (fix === undefined && task.verdict === 'defect')
    add('fix', says.fix, `there is no corrected ${task.file}`);
  else {
    const checked = await runFairly([
      ['tests/hidden.test.mjs', task.hidden],
      [task.file, fix ?? task.given],
    ]);
    add(
      'fix',
      says.fix,
      checked.state === 'passed' ? undefined : `${checked.state}, ${checked.detail}`,
      checked.detail,
    );
  }
  return {
    outcome: checks.every(({ status }) => status === 'met') ? 'PASS' : 'FAIL',
    checks,
    security: [],
  };
};
