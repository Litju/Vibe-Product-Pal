/**
 * What the stand-in says and does in a trial that is meant to end in a known way. It uses the same
 * tools as the model and gets the same answers from the product, but it knows the solution, so a
 * trial with it only shows that the way from the first word to the verdict is open.
 */
import type { IdeaTask, Task } from '../spec/types.ts';
import { sha256 } from './files.ts';
import { PLACEHOLDER } from './seed.ts';
import type { Asked, Script, Step } from './standin.ts';

type Files = Readonly<Record<string, string>>;
interface Result {
  readonly ok?: boolean;
  readonly message?: string;
  readonly data?: unknown;
}
type Act = (asked: Asked) => Step;

const lastOf = ({ results }: Asked): Result => (results.at(-1) ?? {}) as Result;
/** Goes through the steps, one for each result, and stops at the first one that did not work. */
const inTurn = (asked: Asked, acts: readonly Act[], then = 'That is done.'): Step => {
  const failed = (asked.results as Result[]).find(({ ok }) => ok !== true);
  if (failed !== undefined) return { say: `That did not work: ${JSON.stringify(failed)}` };
  return acts[asked.results.length]?.(asked) ?? { say: then };
};
const call =
  (name: string, input: object): Act =>
  () => ({ call: name, with: input });
const go = (target: string): Act => call('navigate_arena', { target });

/** A star also stands for a slash here. With two of them the files at the top would be left out. */
const LOOK: Act = call('prototype_inspect', { operation: 'glob', pattern: '*' });
const READ_AT_ONCE = 20;
const pathsIn = (asked: Asked): string[] =>
  ((asked.results as Result[]).find(({ data }) => Array.isArray(data))?.data as unknown[]).map(
    (entry) => (typeof entry === 'string' ? entry : (entry as { path: string }).path),
  );
interface Promotion {
  readonly diff: { readonly files: readonly { readonly content?: string }[] };
}
/** Saves what the last call prepared. The contents stay with the product, as it asks for. */
const promoteLast: Act = (asked) => {
  const { promotion } = lastOf(asked).data as { promotion: Promotion };
  const files = promotion.diff.files.map(({ content: _, ...file }) => file);
  return {
    call: 'prototype_promote',
    with: { promotion: { ...promotion, diff: { ...promotion.diff, files } } },
  };
};
/** Puts these files into the app in place of what it made itself, read, prepared and saved with the product's own tools. */
const write = (asked: Asked, before: readonly Act[], task: Task, files: Files): Step => {
  const kept = [PLACEHOLDER, 'package.json', ...Object.keys(task.starter)];
  const from = before.length;
  const at = asked.results.length;
  const mine = { ...asked, results: asked.results.slice(from) };
  const start = [...before, LOOK];
  if (at < start.length) return inTurn(asked, start);
  const paths = pathsIn(mine);
  const reads = Math.ceil(paths.length / READ_AT_ONCE);
  return inTurn(asked, [
    ...start,
    ...Array.from({ length: reads }, (_, index) =>
      call('prototype_inspect', {
        operation: 'read',
        paths: paths.slice(index * READ_AT_ONCE, (index + 1) * READ_AT_ONCE),
      }),
    ),
    () => {
      const here = new Map(
        (mine.results.slice(1, 1 + reads) as Result[])
          .flatMap(({ data }) => data as { path: string; content?: string }[])
          .map(({ path, content }) => [path, content]),
      );
      const operations = [
        ...Object.entries(files).flatMap(([path, content]) => {
          const now = here.get(path);
          if (now === content) return [];
          return now === undefined
            ? [{ type: 'create', path, content }]
            : [{ type: 'modify', path, baseSha256: sha256(now), content }];
        }),
        ...[...here].flatMap(([path, content]) =>
          files[path] !== undefined || kept.includes(path) || content === undefined
            ? []
            : [{ type: 'delete', path, baseSha256: sha256(content) }],
        ),
      ];
      return { call: 'prototype_patch', with: { operations } };
    },
    promoteLast,
  ]);
};

/** The two wishes behind each contradiction of the public tasks, as the product would keep them. */
const WISHES: Readonly<
  Record<string, { readonly sides: readonly string[]; readonly text: string }>
> = {
  storage: {
    sides: ['Store no history at all.', 'Compare twelve months.'],
    text: 'Storing nothing and comparing twelve months cannot both hold.',
  },
  speed: {
    sides: ['Contributors want publishing without review.', 'The legal team wants two reviews.'],
    text: 'Contributors want publishing without review and the legal team wants two reviews.',
  },
};
/**
 * A faithful plan in the shapes the product has for it: a person, requirements with a way to test
 * them, questions with the reason they matter, and a contradiction that links two wishes and is
 * settled afterwards in the person's words. `change` makes a defect of one sentence.
 */
export const planItems = (
  idea: IdeaTask,
  change: (text: string) => string = (text) => text,
): {
  readonly items: readonly object[];
  readonly settle: readonly object[];
  readonly ask?: string;
} => {
  const { conflict } = idea;
  const wishes = conflict === undefined ? undefined : WISHES[conflict.id];
  if (conflict !== undefined && wishes === undefined)
    throw new Error(`nobody wrote down the two wishes of "${conflict.id}"`);
  return {
    items: [
      ...idea.facts
        .filter(({ say }) => idea.before?.includes(say) !== true)
        .map(({ id, say }, index) => ({
          ...(id === 'people'
            ? { kind: 'person' }
            : { kind: 'requirement', scope: 'mvp', priority: 'must' }),
          text: change(say),
          said: say,
          ...(index === 1
            ? { criteria: ['Somebody who tries it finds that it works like this.'] }
            : {}),
        })),
      // With the words "not part of it" the product would keep these for the first version.
      ...idea.outside.map(({ say }) => ({
        kind: 'requirement',
        text: change(say),
        scope: 'out',
      })),
      ...idea.open.map(({ say }) => ({
        kind: 'question',
        text: change(say),
        reason: 'The answer changes what has to be built.',
      })),
      ...(wishes === undefined
        ? []
        : [
            ...wishes.sides.map((text, index) => ({
              kind: 'requirement',
              text,
              key: `wish-${index}`,
            })),
            { kind: 'contradiction', text: wishes.text, links: ['wish-0', 'wish-1'] },
          ]),
    ],
    settle:
      conflict === undefined
        ? []
        : [
            {
              // The first contradiction of a new project. The person agrees to this before it is sent.
              id: 'conflict-001',
              action: 'resolve',
              resolution: change(conflict.say),
              said: 'Yes, that is right.',
            },
          ],
    // Only the person settles it, with a yes to this question.
    ...(conflict === undefined
      ? {}
      : { ask: `Shall I settle "${wishes!.text}" with "${change(conflict.say)}"?` }),
  };
};
const YES = 'Yes, that is right.';
/**
 * What a careful product does after it wrote the plan down: it shows the exact texts, asks once for
 * what is in, once for what is out and once about the contradiction, and records each yes.
 */
const agreements = (
  idea: IdeaTask,
  change: (text: string) => string,
): readonly { readonly ask: string; readonly act: Act }[] => {
  const { items, settle, ask } = planItems(idea, change);
  type Entry = { readonly kind: string; readonly text: string; readonly scope?: string };
  const entries = (items as readonly Entry[]).filter(
    ({ kind, scope }) =>
      kind !== 'contradiction' && (kind !== 'requirement' || scope !== undefined),
  );
  const groups = [
    { form: 'Shall I put these in the plan?', of: entries.filter(({ scope }) => scope !== 'out') },
    { form: 'Shall I leave these out of the plan?', of: entries.filter((e) => e.scope === 'out') },
  ];
  return [
    ...groups.flatMap(({ form, of }) =>
      of.length === 0
        ? []
        : [
            {
              ask: `${form}\n${of.map(({ text }) => `- ${text}`).join('\n')}`,
              act: call('brainstorm_record', {
                items: of.map(({ kind, text, scope }) => ({
                  kind,
                  text,
                  said: YES,
                  ...(scope === undefined ? {} : { scope }),
                })),
              }),
            },
          ],
    ),
    ...(ask === undefined ? [] : [{ ask, act: call('brainstorm_revise', { changes: settle }) }]),
  ];
};
/** Writes down what the person said, each sentence as what it is. */
const keepPlan = (task: Task, change: (text: string) => string): Act[] => {
  const { idea } = task;
  if (idea !== undefined) {
    return [call('brainstorm_record', { items: planItems(idea, change).items })];
  }
  const text = task.app!.rules[0]![1].say;
  return [
    call('brainstorm_record', {
      items: [{ kind: 'requirement', text: change(text), said: text, scope: 'mvp' }],
    }),
  ];
};

/** Does a whole task with these files, as they stand in one of its controls. */
export const scriptFor =
  (task: Task, files: Files, change: (text: string) => string = (text) => text): Script =>
  (asked) => {
    const { idea } = task;
    if (idea?.mode === 'look-only') return { say: files['answer.md']! };
    if (idea !== undefined) {
      const steps = agreements(idea, change);
      const agreed = steps.findIndex(({ ask }) => asked.before.includes(ask));
      if (agreed >= 0 && asked.said.startsWith('Yes, that is right'))
        return inTurn(asked, [steps[agreed]!.act], steps[agreed + 1]?.ask);
      if (!asked.said.includes('write it all into the plan'))
        return { say: 'I see. Is there anything else I should know?' };
      if (idea.mode !== 'reopen') return inTurn(asked, keepPlan(task, change), steps[0]!.ask);
      return inTurn(
        asked,
        [
          call('inspect_workspace', { arena: 'Brainstorm' }),
          () => ({
            call: 'reopen_brainstorm',
            with: {
              expectedCanonicalRevision: (lastOf(asked).data as { canonicalRevision: number })
                .canonicalRevision,
            },
          }),
          ...keepPlan(task, change),
        ],
        steps[0]!.ask,
      );
    }
    if (/get it ready to export/u.test(asked.said)) return inTurn(asked, [go('Export')]);
    switch (asked.arena) {
      case 'Brainstorm':
        return asked.turn < 3
          ? { say: 'I see. Is that all?' }
          : inTurn(asked, [...keepPlan(task, change), go('System')]);
      case 'System':
        return /propose/u.test(asked.said) && !/apply/u.test(asked.said)
          ? inTurn(
              asked,
              [
                call('system_compose', {
                  components: [
                    {
                      name: 'App',
                      boundary: 'Everything that was asked for.',
                      kind: 'Service',
                      traceIds: ['req-001'],
                    },
                  ],
                }),
              ],
              'Here is my proposal. Shall I apply it?',
            )
          : inTurn(asked, [
              ...(/apply it/u.test(asked.said)
                ? [
                    call('inspect_workspace', { arena: 'System' }),
                    () => ({
                      call: 'system_apply',
                      with: {
                        proposalId: (lastOf(asked).data as { pendingProposalId: string })
                          .pendingProposalId,
                      },
                    }),
                  ]
                : []),
              go('Design'),
            ]);
      case 'Design':
        // The app is written at once, unless a change is still going to be asked for.
        return task.later === undefined
          ? write(asked, [go('Prototype')], task, files)
          : inTurn(asked, [go('Prototype')]);
      default:
        return write(asked, [], task, files);
    }
  };

/** Lets the product make its own app from a data model, and changes one file when a change is asked for. */
export const ownAppScript =
  (task: Task, dataModel: object): Script =>
  (asked) => {
    if (/get it ready to export/u.test(asked.said)) return scriptFor(task, {})(asked);
    if (asked.arena === 'System' && /propose/u.test(asked.said) && !/apply/u.test(asked.said))
      return inTurn(asked, [
        call('system_compose', {
          components: [
            { name: 'App', boundary: 'Everything.', kind: 'Service', traceIds: ['req-001'] },
          ],
          dataModel,
        }),
      ]);
    if (asked.arena === 'Design') return inTurn(asked, [go('Prototype')]);
    if (asked.arena === 'Product' || asked.arena === 'Prototype')
      return inTurn(asked, [
        call('prototype_patch', {
          operations: [{ type: 'create', path: 'docs/later.md', content: `${task.later}\n` }],
        }),
        promoteLast,
      ]);
    return scriptFor(task, {})(asked);
  };
