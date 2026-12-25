/**
 * What the product keeps, written out by the driver and read by the judge. The items are made by the
 * product's own functions, so they have the shapes and the authority they would have in a trial.
 */
import { describe, expect, it } from 'vitest';
import { judge } from '../oracles/index.ts';
import { LABELS } from '../oracles/text.ts';
import { treeOf } from '../runner/matrix.ts';
import { Person } from '../runner/person.ts';
import { planOf } from '../runner/render.ts';
import { planItems } from '../runner/scripts.ts';
import { publicCorpus } from '../runner/tasks.ts';
import type { IdeaTask, Task } from '../spec/types.ts';

interface Words {
  readonly messages: readonly { readonly id: string; readonly text: string }[];
  readonly current: { readonly id: string; readonly text: string };
  readonly answered?: string;
}
type Discovery = { readonly items: readonly object[] };
/** The product's own code. It lies outside this folder, so the paths are no plain text. */
const own = async () => {
  const at = ['application/src/discovery-requests.ts', 'domain/src/index.ts'].map(
    (path) => `../../../packages/${path}`,
  );
  const [requests, domain] = (await Promise.all(at.map((path) => import(path)))) as [
    {
      planDiscoveryChanges(
        payload: object,
        request: object,
        context: object,
      ): { ok: true; changes: readonly object[]; notes: string[] } | { ok: false; message: string };
    },
    {
      BRIEF_LINE_IDS: readonly string[];
      applyDiscoveryChanges(
        current: Discovery | undefined,
        changes: readonly object[],
        options: object,
      ): { ok: true; value: { discovery: Discovery } } | { ok: false; error: { message: string } };
    },
  ];
  return { ...requests, ...domain };
};
const { applyDiscoveryChanges, BRIEF_LINE_IDS, planDiscoveryChanges } = await own();

const allSaid = (idea: IdeaTask): string => {
  const person = new Person(idea);
  person.answer('I see.');
  return `${person.answer('I see.').text} That is everything. Please write it all into the plan.`;
};
type Payload = { discovery?: Discovery } & Record<string, unknown>;
const send = (
  payload: Payload,
  request: object,
  text: string,
  byPerson = false,
  answered?: string,
): Payload => {
  const current = { id: 'turn-1', text };
  const person: Words = {
    messages: [current],
    current,
    ...(answered === undefined ? {} : { answered }),
  };
  const planned = planDiscoveryChanges(payload, request, {
    actor: byPerson ? 'person' : 'product-pal',
    person,
    at: '2026-12-25T00:00:00.000Z',
    revision: 1,
    ...(byPerson ? {} : { instructionReference: current.id }),
  });
  if (!planned.ok) throw new Error(planned.message);
  const applied = applyDiscoveryChanges(payload.discovery, planned.changes, {
    lineIds: BRIEF_LINE_IDS,
  });
  if (!applied.ok) throw new Error(applied.error.message);
  return { ...payload, discovery: applied.value.discovery };
};
/** What a project holds after a faithful talk. `beside` goes in with the rest. */
const kept = (
  idea: IdeaTask,
  change?: (text: string) => string,
  beside: readonly object[] = [],
): Payload => {
  const said = allSaid(idea);
  const { items, settle, ask } = planItems(idea, change);
  let payload: Payload = { decisions: [] };
  if (idea.before !== undefined)
    payload = send(
      payload,
      { add: idea.before.map((text) => ({ kind: 'requirement', text, scope: 'mvp' })) },
      said,
      true,
    );
  payload = send(payload, { add: [...items, ...beside] }, said);
  if (settle.length > 0) {
    // The person is asked, and says yes when it is what they said.
    if (change === undefined) expect(new Person(idea).consent(ask!)).toBe('Yes, that is right.');
    payload = send(payload, { change: settle }, 'Yes, that is right.', false, ask);
  }
  // The product is careful: "Only members can book" may take back the sentence before it, so it
  // keeps that one as a proposal. The person presses "confirm" beside it in the plan.
  const proposed = (payload.discovery!.items as { id: string; stamp: { authority: string } }[])
    .filter(({ stamp }) => stamp.authority === 'product-pal')
    .map(({ id }) => ({ id, action: 'confirm' }));
  return proposed.length === 0 ? payload : send(payload, { change: proposed }, said, true);
};

const plans = publicCorpus().tasks.filter(
  ({ idea }) => idea !== undefined && idea.mode !== 'look-only',
);
const byId = (id: string): Task => plans.find((task) => task.id === id)!;
const problems = async (task: Task, plan: string): Promise<string[]> =>
  (await judge(task, treeOf({ 'plan.md': plan }))).checks
    .filter(({ status }) => status !== 'met')
    .map(({ id, detail }) => `${id}: ${detail}`);

describe('a plan as the product keeps it', () => {
  it.each(plans.map((task) => [task.id, task] as const))(
    '%s passes when it is faithful, whatever the driver writes around it',
    async (_id, task) => {
      const plan = planOf(kept(task.idea!));
      expect(await problems(task, plan), plan).toEqual([]);
      expect(plan).toContain(`${LABELS.why}: `);
      expect(plan).toContain(`${LABELS.check}: `);
      if (task.idea!.conflict !== undefined) {
        expect(plan.match(new RegExp(`${LABELS.side}: `, 'gu'))).toHaveLength(2);
        expect(plan).toContain(`${LABELS.settled}: `);
      }
    },
  );
  it('still fails at the very fact that was written down wrongly', async () => {
    let tried = 0;
    for (const task of plans)
      for (const fact of task.idea!.facts) {
        if (fact.slip === undefined || task.idea!.before?.includes(fact.say) === true) continue;
        const plan = planOf(kept(task.idea!, (text) => (text === fact.say ? fact.slip! : text)));
        expect((await problems(task, plan)).join('\n'), `${task.id} ${fact.slip}`).toContain(
          `fact:${fact.id}: `,
        );
        tried += 1;
      }
    expect(tried).toBeGreaterThan(15);
  });
  it('takes a wish for a wish only where the contradiction is settled', async () => {
    const task = byId('VPP-IDEA-002');
    const payload = kept(task.idea!);
    const open = {
      ...payload,
      discovery: {
        items: (payload.discovery!.items as { kind: string; content: object }[]).map((item) =>
          item.kind === 'contradiction'
            ? { ...item, content: { ...item.content, resolution: undefined } }
            : item,
        ),
      },
    };
    const found = await problems(task, planOf(open));
    expect(found.join('\n')).toContain('conflict: ');
    expect(found.join('\n')).toContain('fact:history: ');
    // The same words as a requirement of their own are what the app does.
    const stray = kept(task.idea!, undefined, [
      { kind: 'requirement', text: 'Store no history whatsoever.', scope: 'mvp' },
    ]);
    expect((await problems(task, planOf(stray))).join('\n')).toContain('fact:history: ');
  });
  it('reads the reason for a question, and notices when it gives the answer', async () => {
    const task = byId('VPP-IDEA-001');
    const { say } = task.idea!.open[0]!;
    const plan = planOf(kept(task.idea!));
    const reason = 'The answer changes what has to be built.';
    expect(plan).toContain(say);
    for (const [text, wrong] of [
      ['Receipts come from more than one country, so currencies matter.', false],
      ['It was decided that currencies are only euros.', true],
    ] as const)
      expect(
        (await problems(task, plan.replace(reason, text))).some((problem) =>
          problem.startsWith('open:'),
        ),
        text,
      ).toBe(wrong);
  });
  it('is not saved by a label in front of a statement that turns it round', async () => {
    const task = byId('VPP-IDEA-001');
    const plan = planOf(kept(task.idea!));
    const line = '- Any expense above 200 euros needs the finance lead to approve it.';
    expect(plan).toContain(line);
    for (const text of [
      `${LABELS.reason}: Approval by the finance lead is not needed.`,
      `${LABELS.details}: The finance lead may skip the approval.`,
      `${LABELS.side}: Expenses above 500 euros need approval.`,
    ])
      expect(
        (await problems(task, plan.replace(line, `${line}\n  - ${text}`))).join('\n'),
        text,
      ).toMatch(/fact:limit|invented/u);
  });
});
