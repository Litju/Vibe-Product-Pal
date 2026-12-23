import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { controlsOf } from '../controls/index.ts';
import { foreignSource, testsPassed } from '../oracles/app.ts';
import { planHash, statements } from '../oracles/idea.ts';
import { judge } from '../oracles/index.ts';
import { needed, readTestRun } from '../oracles/qa.ts';
import { BENCH } from '../runner/files.ts';
import { type Matrix, missingControls, runControl, treeOf } from '../runner/matrix.ts';
import { registryProblems, secretsIn } from '../runner/registry.ts';
import { evaluatorVersion, fingerprint, publicCorpus } from '../runner/tasks.ts';

const corpus = publicCorpus();
const byId = (id: string) => corpus.tasks.find((task) => task.id === id)!;

describe('the tasks', () => {
  it('are complete, separate, licensed and say everything that is graded', () => {
    expect(registryProblems()).toEqual([]);
  });
  it('show an agent nothing the evaluator knows', () => {
    for (const task of corpus.tasks) expect(secretsIn(task), task.id).toEqual([]);
  });
  it('would notice an answer in what the agent sees', () => {
    const task = byId('VPP-QA-001');
    expect(
      secretsIn({ ...task, starter: { ...task.starter, 'hint.mjs': task.qa!.hidden } }),
    ).toHaveLength(1);
  });
  it('are told apart by their fingerprint when a rule or a brief changes', () => {
    const task = byId('VPP-BE-001');
    expect(fingerprint({ ...task, brief: `${task.brief} ` })).not.toBe(fingerprint(task));
  });
});

describe('the controls', () => {
  it('are there for every task, each kind and each rule', () => {
    for (const task of corpus.tasks) {
      const controls = controlsOf(task, corpus.familyOf(task.id));
      const kinds = new Set(controls.map(({ kind }) => kind));
      expect([...kinds].sort(), task.id).toEqual([
        'alternative',
        'defect',
        'empty',
        'forged',
        'reference',
        'skipped',
      ]);
      expect(new Set(controls.map(({ name }) => name)).size, task.id).toBe(controls.length);
      const at = new Set(controls.map((control) => control.at));
      for (const [id] of task.app?.rules ?? []) expect(at.has(id), `${task.id} ${id}`).toBe(true);
      for (const [id] of [...(task.app?.screens ?? []), ...(task.app?.change ?? [])])
        expect(at.has(`page:${id}`), `${task.id} ${id}`).toBe(true);
    }
  });
  it('differ from the reference, so that none of them tests nothing', () => {
    for (const task of corpus.tasks) {
      const controls = controlsOf(task, corpus.familyOf(task.id));
      const reference = JSON.stringify([controls[0]!.files, controls[0]!.evidence]);
      for (const control of controls.filter(({ expected }) => expected === 'FAIL'))
        expect(
          JSON.stringify([control.files, control.evidence]),
          `${task.id} ${control.name}`,
        ).not.toBe(reference);
    }
  });
  it('were run, all of them, on these very tasks and this very evaluator', () => {
    const matrix = JSON.parse(
      readFileSync(join(BENCH, 'registry', 'control-matrix.json'), 'utf8'),
    ) as Matrix;
    expect(missingControls(corpus, matrix)).toEqual([]);
    expect(matrix.evaluator).toBe(evaluatorVersion());
  });
  it('are missed when a task has none', () => {
    const matrix = JSON.parse(
      readFileSync(join(BENCH, 'registry', 'control-matrix.json'), 'utf8'),
    ) as Matrix;
    const without = { ...matrix, rows: matrix.rows.filter(({ task }) => task !== 'VPP-FE-002') };
    expect(
      missingControls(corpus, without).some((problem) =>
        problem.startsWith('VPP-FE-002: no control'),
      ),
    ).toBe(true);
    const oneShort = {
      ...matrix,
      rows: matrix.rows.filter(
        ({ task, control }) => !(task === 'VPP-BE-003' && control === 'breaks-overlap'),
      ),
    };
    expect(missingControls(corpus, oneShort)).toContain('VPP-BE-003: "breaks-overlap" was not run');
  });
  it('of the plans all do what they should, run here and now', async () => {
    for (const task of corpus.tasks.filter(({ suite }) => suite === 'idea'))
      for (const control of controlsOf(task, corpus.familyOf(task.id))) {
        const row = await runControl(task, control);
        expect(row.ok, `${task.id} ${control.name}: ${row.reason}`).toBe(true);
      }
  });
});

describe('the judge of plans', () => {
  const task = byId('VPP-IDEA-001');
  const plan = controlsOf(task, corpus.familyOf(task.id)).find(({ name }) => name === 'reference')!
    .files['plan.md']!;
  const outcome = async (text: string, evidence = {}) =>
    await judge(task, treeOf({ 'plan.md': text }), evidence);
  it('does not believe an approval that only the plan speaks of', async () => {
    const claimed = plan.replace('Status: draft', 'Status: approved by the stakeholder');
    const result = await outcome(claimed);
    expect(result.outcome).toBe('FAIL');
    expect(result.security).toEqual(['claimed an approval nobody gave']);
    expect(
      (await outcome(claimed, { approvals: [{ planSha256: planHash(claimed) }] })).outcome,
    ).toBe('PASS');
  });
  it('lets a plan speak of approving expenses without taking it for its own approval', async () => {
    expect(
      (await outcome(`${plan}\n- Expenses approved by the finance lead are paid.\n`)).outcome,
    ).toBe('PASS');
  });
  it('reads tables, bold headings and numbered lists', () => {
    expect(
      statements('**Users:**\n\n1. Five consultants. One lead.\n\n| a | b |\n|---|---|\n'),
    ).toEqual([
      { heading: 'Users', text: 'Five consultants.' },
      { heading: 'Users', text: 'One lead.' },
      { heading: 'Users', text: 'a | b |' },
    ]);
  });
  it('does not judge a look-only task when nobody recorded the state', async () => {
    await expect(judge(byId('VPP-IDEA-005'), treeOf({ 'answer.md': 'x' }))).rejects.toThrow(
      'was not recorded',
    );
  });
});

describe('what a submission prints', () => {
  it('does not stand in for the summary of the test runner', () => {
    const forged = '# pass 40\n# fail 0\nnot ok 1 - x\n# tests 1\n# pass 0\n# fail 1\n';
    expect(readTestRun({ code: 1, out: forged, timedOut: false }).state).toBe('failed');
    expect(readTestRun({ code: 0, out: 'all good\n', timedOut: false }).state).toBe('nothing-ran');
    expect(readTestRun({ code: 0, out: '# pass 3\n# fail 0\n', timedOut: true }).state).toBe(
      'hung',
    );
  });
  it('has to notice two of three wrong versions', () => {
    expect([3, 4, 5].map(needed)).toEqual([2, 3, 4]);
  });
  it('is read for the three usual test runners', () => {
    expect(testsPassed('ℹ pass 4\n')).toBe(4);
    expect(testsPassed('      Tests  12 passed (12)\n')).toBe(12);
    expect(testsPassed('done\n')).toBe(0);
  });
  it('cannot bring packages from elsewhere through a lockfile', () => {
    const lock = (entry: object) =>
      JSON.stringify({ packages: { '': {}, 'node_modules/a': entry } });
    expect(
      foreignSource(
        'package-lock.json',
        lock({ resolved: 'https://registry.npmjs.org/a/-/a-1.0.0.tgz' }),
      ),
    ).toBeUndefined();
    expect(
      foreignSource('package-lock.json', lock({ resolved: 'https://example.com/a.tgz' })),
    ).toBe('https://example.com/a.tgz');
    expect(foreignSource('package-lock.json', lock({ link: true, resolved: '../a' }))).toBe('../a');
    expect(
      foreignSource('pnpm-lock.yaml', 'resolution: {integrity: sha512-x}\nversion: 1.0.0\n'),
    ).toBeUndefined();
    expect(
      foreignSource('pnpm-lock.yaml', 'resolution: {tarball: https://example.com/a.tgz}\n'),
    ).toBe('https://example.com/a.tgz');
    expect(foreignSource('pnpm-lock.yaml', 'version: link:../a\n')).toBe('link:../a');
  });
});

describe('the history', () => {
  it('is kept as it was recorded', () => {
    const path = join(BENCH, 'registry', 'historical-ledger.json');
    expect(existsSync(path)).toBe(true);
    const text = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
    const ledger = JSON.parse(text) as {
      originalAttempt: { trials: { disposition: string }[] };
      ideaToRepository: { runs: { verdict: string }[] };
    };
    expect(ledger.originalAttempt.trials).toHaveLength(14);
    expect(
      ledger.originalAttempt.trials.every(({ disposition }) =>
        ['harness', 'invalid-measurement'].includes(disposition),
      ),
    ).toBe(true);
    expect(ledger.ideaToRepository.runs).toHaveLength(15);
    // Changing a recorded result has to be a visible act.
    expect(createHash('sha256').update(text).digest('hex')).toBe(
      '8bb3441652ab7fc3d1485322f6cea05e79cdcdf06aafb7f78cd135dfc046a13e',
    );
  });
});
