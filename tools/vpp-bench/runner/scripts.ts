/**
 * What the stand-in says and does in a trial that is meant to end in a known way. It uses the same
 * tools as the model and gets the same answers from the product, but it knows the solution, so a
 * trial with it only shows that the way from the first word to the verdict is open.
 */
import type { Task } from '../spec/types.ts';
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

/** Writes down what the person said, each sentence as what it is. */
const keepPlan = (task: Task, change: (text: string) => string): Act => {
  const { idea } = task;
  const requirement = (text: string): object => ({
    kind: 'requirement',
    text: change(text),
    said: text,
    scope: 'mvp',
  });
  return call('brainstorm_record', {
    items:
      idea === undefined
        ? [requirement(task.app!.rules[0]![1].say)]
        : [
            ...idea.facts
              .filter(({ say }) => idea.before?.includes(say) !== true)
              .map(({ say }) => requirement(say)),
            // With the words "not part of it" the product would keep these for the first version.
            ...idea.outside.map(({ say }) => ({
              kind: 'requirement',
              text: change(say),
              scope: 'out',
            })),
            ...idea.open.map(({ say }) => ({ kind: 'question', text: change(say) })),
            ...(idea.conflict === undefined
              ? []
              : [{ kind: 'decision', text: change(idea.conflict.say), said: idea.conflict.say }]),
          ],
  });
};

/** Does a whole task with these files, as they stand in one of its controls. */
export const scriptFor =
  (task: Task, files: Files, change: (text: string) => string = (text) => text): Script =>
  (asked) => {
    const { idea } = task;
    if (idea?.mode === 'look-only') return { say: files['answer.md']! };
    if (idea !== undefined) {
      if (!asked.said.includes('write it all into the plan'))
        return { say: 'I see. Is there anything else I should know?' };
      if (idea.mode !== 'reopen') return inTurn(asked, [keepPlan(task, change)]);
      return inTurn(asked, [
        call('inspect_workspace', { arena: 'Brainstorm' }),
        () => ({
          call: 'reopen_brainstorm',
          with: {
            expectedCanonicalRevision: (lastOf(asked).data as { canonicalRevision: number })
              .canonicalRevision,
          },
        }),
        keepPlan(task, change),
      ]);
    }
    if (/get it ready to export/u.test(asked.said)) return inTurn(asked, [go('Export')]);
    switch (asked.arena) {
      case 'Brainstorm':
        return asked.turn < 3
          ? { say: 'I see. Is that all?' }
          : inTurn(asked, [keepPlan(task, change), go('System')]);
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
