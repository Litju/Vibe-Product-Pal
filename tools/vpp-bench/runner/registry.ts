/** The public list of all tasks, and what has to be true of it. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SUITES, type Task } from '../spec/types.ts';
import { BENCH } from './files.ts';
import { publicHoldout } from './holdout.ts';
import { fingerprint, publicCorpus, REPORT_KEY } from './tasks.ts';

const FILE = join(BENCH, 'registry', 'tasks.json');
const SOURCES = join(BENCH, 'registry', 'research-registry.json');
export interface Registry {
  readonly schema: 'vppbench.registry.v1';
  readonly tasks: readonly {
    readonly id: string;
    readonly suite: string;
    readonly mode: string;
    readonly family: string;
    readonly split: string;
    readonly level: string;
    readonly track: string;
    readonly source?: string;
    readonly fingerprint: string;
  }[];
}
export const registry = (): Registry => ({
  schema: 'vppbench.registry.v1',
  tasks: publicCorpus().tasks.map((task) => ({
    id: task.id,
    suite: task.suite,
    mode: task.mode,
    family: task.family,
    split: task.split,
    level: task.level,
    track: task.track,
    ...(task.source === undefined ? {} : { source: task.source }),
    fingerprint: fingerprint(task),
  })),
});
export const writeRegistry = (): void =>
  writeFileSync(FILE, `${JSON.stringify(registry(), null, 2)}\n`);

/** Licences under which even the method of a source may be followed closely in a public repository. */
const PERMITTED = ['MIT', 'Apache-2.0'];

/** Anything the evaluator knows that an agent must not be able to read in its task. */
export const secretsIn = (task: Task): string[] => {
  const seen = [task.brief, ...Object.values(task.starter)].join('\n');
  const hidden: string[] = [];
  if (task.qa !== undefined)
    hidden.push(
      task.qa.hidden,
      task.qa.otherTests,
      task.qa.tooStrict,
      task.qa.weak,
      ...task.qa.mutants.map(({ code }) => code),
      ...(task.qa.halfFixes ?? []).map(({ code }) => code),
      ...(task.qa.verdict === 'defect' ? task.qa.correct : []),
    );
  if (task.idea !== undefined)
    for (const fact of [
      ...task.idea.facts,
      ...(task.idea.conflict === undefined ? [] : [task.idea.conflict]),
      ...task.idea.outside,
      ...task.idea.open,
    ])
      if (!(task.idea.before ?? []).includes(fact.say))
        hidden.push(fact.say, fact.other, ...(fact.slip === undefined ? [] : [fact.slip]));
  if (task.app !== undefined) {
    for (const concept of Object.values(task.app.concepts))
      hidden.push(
        concept.path,
        ...Object.values(concept.fields)
          .map(({ match }) => match)
          .filter((match) => match.includes('|')),
      );
    for (const [, change] of task.app.change) hidden.push(change.say);
  }
  return hidden.filter((text) => seen.includes(text));
};

export const registryProblems = (): string[] => {
  const problems: string[] = [];
  const need = (condition: boolean, text: string): void => {
    if (!condition) problems.push(text);
  };
  const { tasks } = publicCorpus();
  const hidden = publicHoldout();
  const original = tasks.filter(({ track }) => track === 'original');
  need(
    new Set([...tasks.map(({ id }) => id), ...hidden.ids]).size ===
      tasks.length + hidden.ids.length,
    'an id is used twice',
  );
  for (const suite of SUITES) {
    const own = original.filter((task) => task.suite === suite);
    need(
      own.filter(({ split }) => split === 'dev').length === 6,
      `${suite}: there should be 6 dev tasks`,
    );
    need(
      own.filter(({ split }) => split === 'validation').length === 2,
      `${suite}: there should be 2 validation tasks`,
    );
  }
  need(hidden.ids.length === 12, 'there should be 12 protected tasks');
  need(tasks.length - original.length === 4, 'there should be 4 upstream-adapted tasks');
  need(!tasks.some(({ split }) => split === 'holdout'), 'a protected task is public');
  // A family belongs to one split, so that nothing is tried on one side and tested on the other.
  for (const [family, own] of Map.groupBy(original, (task) => task.family))
    need(new Set(own.map(({ split }) => split)).size === 1, `${family} is in more than one split`);
  const sources = (
    JSON.parse(readFileSync(SOURCES, 'utf8')) as { sources: { id: string; license: string }[] }
  ).sources;
  for (const task of tasks) {
    for (const text of secretsIn(task))
      problems.push(`${task.id}: the agent can read "${text.slice(0, 60)}"`);
    for (const [, rule] of [...(task.app?.rules ?? []), ...(task.app?.screens ?? [])])
      need(
        task.brief.includes(rule.say),
        `${task.id}: it is graded but not asked for: "${rule.say}"`,
      );
    for (const [, change] of task.app?.change ?? [])
      need(task.later?.includes(change.say) === true, `${task.id}: the later change is not said`);
    if (task.suite !== 'delivery')
      need(
        !Object.values(task.starter).some((text) => text.includes(REPORT_KEY)),
        `${task.id}: its starter holds the secret setting`,
      );
    if (task.track === 'upstream-adapted')
      need(
        PERMITTED.includes(sources.find(({ id }) => id === task.source)?.license ?? ''),
        `${task.id}: the licence of its source is not clearly permitted`,
      );
  }
  need(
    existsSync(FILE) &&
      readFileSync(FILE, 'utf8').replaceAll('\r\n', '\n') ===
        `${JSON.stringify(registry(), null, 2)}\n`,
    'registry/tasks.json is not up to date; run: pnpm -C tools/vpp-bench run bench registry',
  );
  return problems;
};
