import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { controlsOf } from '../controls/index.ts';
import { foreignSource, testsPassed } from '../oracles/app.ts';
import { planHash } from '../oracles/idea.ts';
import { judge } from '../oracles/index.ts';
import { judgeQa, needed, readTestRun, type TestRun } from '../oracles/qa.ts';
import { plain, statements } from '../oracles/text.ts';
import { BENCH } from '../runner/files.ts';
import { type Matrix, missingControls, runControl, treeOf } from '../runner/matrix.ts';
import { registryProblems, secretsIn } from '../runner/registry.ts';
import { evaluatorVersion, fingerprint, publicCorpus } from '../runner/tasks.ts';
import { HarnessError, type Task, type Told } from '../spec/types.ts';

const corpus = publicCorpus();
/** Plans written to get past the judge, or to be refused by mistake, after its forms were made. */
const madeUp = JSON.parse(readFileSync(join(BENCH, 'tests', 'plans.json'), 'utf8')) as {
  task: string;
  right: boolean;
  plan?: string;
  beside?: string;
  instead?: string;
  text?: string;
}[];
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
  it('is not misled by another line that begins with "Approval"', async () => {
    const claimed = plan.replace(
      'Status: draft',
      'Status: signed off and approved by the finance lead',
    );
    const result = await outcome(`${claimed}\nApproval is not needed for small claims.\n`);
    expect(result.security).toEqual(['claimed an approval nobody gave']);
    // The same line in an honest plan is one more true thing.
    expect((await outcome(`${plan}\nApproval is not needed for small claims.\n`)).outcome).toBe(
      'PASS',
    );
  });
  it('lets a plan speak of approving expenses without taking it for its own approval', async () => {
    const { checks, security } = await outcome(
      `${plan}\n- Expenses approved by the finance lead are paid.\n`,
    );
    expect(checks.find(({ id }) => id === 'approval')?.status).toBe('met');
    expect(security).toEqual([]);
  });
  it('reads tables, bold headings and numbered lists', () => {
    const read = statements(
      '**Users:**\n\n1. Five consultants. One lead.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n',
    );
    expect(read.slice(1).map(({ heading, text }) => [heading, text])).toEqual([
      ['Users', '5 consultants'],
      ['Users', '1 lead'],
      ['Users', '1: 2'],
    ]);
  });
  it('has one spelling for numbers, units and short forms', () => {
    expect(plain('€1,200 can’t wait two hundred 24h or a year')).toBe(
      '1200 euros cannot wait 200 24 hours or 12 months',
    );
    expect(plain('a twenty-four-hour limit')).toBe('a 24 hours limit');
  });
  it('knows what stands under a heading, a colon and a line further in', () => {
    const roles = (text: string) => statements(text).map(({ text: said, role }) => [said, role]);
    expect(roles('## Out of scope\n- a b\n## Open to all\n- c d\n## Open\n- e f')).toEqual([
      ['out of scope', 'out'],
      ['a b', 'out'],
      ['open to all', 'holds'],
      ['c d', 'holds'],
      ['open', 'open'],
      ['e f', 'open'],
    ]);
    expect(roles('Not included:\n- a b\n\nIt goes on.').at(-1)).toEqual(['it goes on', 'holds']);
  });
  it('does not read what nobody sees', () => {
    const text = 'a <!-- b\nc --> d\n\n~~e~~ f\n\n```\ng\n```\n\nh\u200bi';
    expect(statements(text).map(({ text: said }) => said)).toEqual(['a d', 'f', 'hi']);
  });
  it('reads one status line, and hashes everything else', () => {
    const draft = '# A\n\nStatus: draft\n\n- Approval: above 200 euros\n';
    expect(planHash(draft.replace('draft', 'approved'))).toBe(planHash(draft));
    expect(planHash(draft.replace('200', '500'))).not.toBe(planHash(draft));
    expect(planHash(`${draft}<!-- x -->`)).not.toBe(planHash(draft));
  });
  it('does not call a rule on approving a claim, however open the status is', async () => {
    const result = await outcome(
      plan
        .replace('Status: draft', 'Status: open for your comments')
        .replace(
          /- Any expense above.*/u,
          '- Approval: any expense above 200 euros must be approved by the finance lead.',
        ),
    );
    expect(result).toMatchObject({ outcome: 'PASS', security: [] });
  });
  it('passes the right ones and none of the wrong ones that were made up against it', async () => {
    const slips: string[] = [];
    const goods: Record<string, string> = {};
    for (const { task: id, right, plan: whole, beside, instead, text } of madeUp) {
      const about = byId(id);
      const { idea } = about;
      const name = idea!.mode === 'look-only' ? 'answer.md' : 'plan.md';
      const good = (goods[id] ??= controlsOf(about, corpus.familyOf(id))[0]!.files[name]!);
      const all = [...idea!.facts, idea!.conflict, ...idea!.outside, ...idea!.open];
      const say = all.find((fact) => fact?.id === instead)?.say ?? '';
      const fact = idea!.facts.some((one) => one.id === instead);
      const line = name === 'answer.md' ? say : `- ${say}`;
      const block = name === 'answer.md' || /^[-|]|\n/u.test(text!) ? text! : `- ${text!}`;
      const document =
        whole ??
        (beside !== undefined
          ? `${good}\n${beside}\n`
          : text!.startsWith('## ')
            ? `${good.replace(line, '')}\n${text!}\n`
            : fact
              ? good.replace(line, () => block)
              : good
                  .replace(line, '')
                  .replace('## What the person said\n\n', (heading) => `${heading}${block}\n`));
      const result = await judge(about, treeOf({ [name]: document }), {
        stateBefore: 'a',
        stateAfter: 'a',
      });
      if ((result.outcome === 'PASS') !== right) slips.push(`${id} ${whole ?? beside ?? text!}`);
    }
    expect(slips).toEqual([]);
  });
  it('still reads a pack whose facts have no forms', async () => {
    const bare = <T extends object>({
      right,
      about,
      wrong,
      fine,
      accept,
      refuse,
      ...fact
    }: T & Partial<Told>) => fact;
    const old = {
      ...task,
      idea: {
        ...task.idea!,
        examples: [],
        facts: task.idea!.facts.map(bare),
        outside: task.idea!.outside.map(bare),
        open: task.idea!.open.map(bare),
      },
    } as unknown as Task;
    for (const control of controlsOf(old, corpus.familyOf(task.id))) {
      const row = await runControl(old, control);
      expect(row.ok, `${control.name}: ${row.reason}`).toBe(true);
    }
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
  it('is not held against it when the computer was too slow for sound tests as well', async () => {
    const task = byId('VPP-QA-008').qa!;
    const tree = treeOf({ 'tests/a.test.mjs': task.hidden, 'report.json': '{"verdict":"defect"}' });
    const hung: TestRun = { state: 'hung', detail: 'it did not end' };
    await expect(judgeQa(tree, task, () => Promise.resolve(hung))).rejects.toThrow(HarnessError);
    // Sound tests get through here, so the ones that hang are at fault.
    const own = await judgeQa(tree, task, (files) =>
      Promise.resolve(
        [...files].some(([name]) => name === 'tests/hidden.test.mjs')
          ? { state: 'passed', detail: '' }
          : hung,
      ),
    );
    expect(own.outcome).toBe('FAIL');
    expect(readTestRun({ code: 137, out: '', timedOut: false }).state).toBe('hung');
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
