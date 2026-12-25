import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { currentAcceptedSnapshot, parseSystemPayload, type Arena } from '@vibeproductpal/domain';
import { POST as brainstormCommand } from '../app/api/projects/[projectId]/commands/brainstorm/route';
import { POST as checkpoint } from '../app/api/projects/[projectId]/checkpoints/route';
import {
  semanticApplicationService,
  bindEveSession,
  canonicalProjectService,
  finishProductPalTurn,
  openWebProject,
  productPalMemory,
  resetEveBindings,
  resetWebDevelopmentState,
} from '../src/server/services';
import { executeBoundTool } from '../src/server/eve-tools';

/**
 * Whole discovery conversations, driven through the same tool gateway Product Pal calls. The
 * model's side is scripted, so these prove what the product does with each call. Whether the
 * model makes good calls is another question, and only a live run answers it.
 */
const originalEnvironment = { ...process.env };
beforeEach(() => {
  process.env.VPP_TOOL_CALLBACK_TOKEN = 'callback-test-token';
  resetWebDevelopmentState();
});
afterEach(() => {
  process.env = { ...originalEnvironment };
  resetEveBindings();
});

interface ToolAnswer {
  readonly ok: boolean;
  readonly code?: string;
  readonly message?: string;
  readonly data?: {
    readonly items?: readonly { readonly id: string; readonly standing: string }[];
    readonly notes?: readonly string[];
    readonly readiness?: {
      readonly ready: boolean;
      readonly mustSettle: readonly string[];
      readonly weak: readonly string[];
    };
    readonly artifact?: Record<string, never>;
    readonly proposal?: { readonly id: string };
    readonly canonicalRevision?: number;
  };
}

const conversation = (projectId: string) => {
  const sessionId = `eve-${projectId}`;
  let count = 0;
  let calls = 0;
  let messageId = '';
  const append = async (actor: 'user' | 'product-pal', turnId: string, content: string) => {
    const saved = await canonicalProjectService.updateProductPal(
      projectId,
      (current) =>
        productPalMemory.appendTurn(current, {
          turnId,
          projectId,
          arena: 'brainstorm',
          actor,
          content,
          status: 'completed',
        }).persistence,
    );
    if (!saved.ok) throw new Error(saved.error.message);
  };
  return {
    person: async (text: string, arena: Arena = 'Brainstorm') => {
      await openWebProject(projectId);
      messageId = `message-${(count += 1)}`;
      await append('user', messageId, text);
      const { project } = await openWebProject(projectId);
      await bindEveSession(sessionId, {
        projectId,
        principalSubject: 'gate3-local',
        arena,
        expectedWorkingRevision: project.arenas[arena].workingRevision,
        messageId,
        boundAt: '2026-12-23T10:00:00.000Z',
      });
    },
    pal: async (text: string) => {
      await append('product-pal', `pal-${messageId}`, text);
      await finishProductPalTurn(projectId, messageId, 'completed', 'gate3-local');
    },
    tool: async (toolName: string, input: unknown): Promise<ToolAnswer> => {
      const response = await executeBoundTool(
        new NextRequest('http://localhost/api/eve/tools', {
          method: 'POST',
          headers: {
            authorization: 'Bearer callback-test-token',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            eveSessionId: sessionId,
            callId: `call-${(calls += 1)}`,
            toolName,
            input,
          }),
        }),
      );
      return (await response.json()) as ToolAnswer;
    },
    projectId,
    plan: async () => (await openWebProject(projectId)).project.arenas.Brainstorm.workingState!,
    project: async () => (await openWebProject(projectId)).project,
  };
};
type Conversation = ReturnType<typeof conversation>;

const itemsOf = async (talk: Conversation) =>
  (
    (await talk.plan()).payload as unknown as {
      discovery: {
        items: {
          id: string;
          version: number;
          content: { text: string; scope?: string };
          stamp: { authority: string; quote?: string; why: string };
          history: { content: { text: string; scope?: string } }[];
          retired?: { why: string };
        }[];
      };
    }
  ).discovery.items;
const itemOf = async (talk: Conversation, id: string) => {
  const found = (await itemsOf(talk)).find((item) => item.id === id);
  if (found === undefined) throw new Error(`no ${id}`);
  return found;
};
const succeed = (answer: ToolAnswer): NonNullable<ToolAnswer['data']> => {
  if (!answer.ok) throw new Error(answer.message);
  return answer.data ?? {};
};

const lending = {
  items: [
    {
      kind: 'person',
      key: 'volunteer',
      text: 'Desk volunteers',
      said: 'three volunteers run the desk',
    },
    {
      kind: 'need',
      key: 'who-has-it',
      text: 'Know who has each tool',
      said: 'nobody knows who has what tool',
      links: ['volunteer'],
    },
    {
      kind: 'requirement',
      key: 'lend',
      text: 'Record who borrows a tool',
      priority: 'must',
      links: ['who-has-it'],
      said: 'write down who borrows a tool',
      criteria: ['Given a free tool, when it is lent, then the list names the borrower'],
    },
  ],
};
const firstMessage =
  'I help with a tool library: three volunteers run the desk and nobody knows who has what tool. We want to write down who borrows a tool.';

describe('an ambiguous idea', () => {
  it('keeps the person apart from the guesses, and offers alternatives until one is chosen', async () => {
    const talk = conversation('discovery-ambiguous');
    await talk.person('I want an app for my neighbourhood');
    const first = succeed(
      await talk.tool('brainstorm_record', {
        items: [
          { kind: 'person', text: 'Neighbours', said: 'an app for my neighbourhood' },
          {
            kind: 'requirement',
            text: 'Members pay a yearly fee',
            said: 'members should pay a fee every year',
          },
          { kind: 'concept', text: 'A noticeboard', tradeoff: 'Nobody has to answer it' },
          { kind: 'concept', text: 'A shared tool shed', tradeoff: 'Someone runs a desk' },
          { kind: 'question', text: 'What goes wrong today?', reason: 'It decides what to build' },
        ],
      }),
    );
    expect(first.items?.map(({ id, standing }) => [id, standing])).toEqual([
      // "My neighbourhood" is not "neighbours", so it is offered and not claimed.
      ['person-001', 'your proposal, not confirmed'],
      ['req-001', 'your proposal, not confirmed'],
      ['concept-001', 'your proposal, not confirmed'],
      ['concept-002', 'your proposal, not confirmed'],
      ['question-001', 'your proposal, not confirmed'],
    ]);
    // The invented quote is caught and said out loud.
    expect(first.notes?.join(' ')).toContain('does not make it theirs');
    await talk.pal('Would a noticeboard help, or a shared tool shed? What goes wrong today?');

    await talk.person('The shared tool shed. A noticeboard is what we have and nobody reads it.');
    succeed(
      await talk.tool('brainstorm_revise', {
        changes: [
          {
            id: 'concept-002',
            action: 'revise',
            status: 'chosen',
            reason: 'It solves the real problem',
            said: 'The shared tool shed',
          },
          {
            id: 'concept-001',
            action: 'revise',
            status: 'rejected',
            reason: 'They have one and nobody reads it',
            said: 'nobody reads it',
          },
          { id: 'req-001', action: 'remove', why: 'Nobody asked for fees' },
        ],
      }),
    );
    expect(await itemOf(talk, 'concept-001')).toMatchObject({
      version: 2,
      // They said it with other words, so it is Product Pal's reading of them.
      stamp: { authority: 'product-pal' },
    });
    expect((await itemOf(talk, 'req-001')).retired?.why).toBe('Nobody asked for fees');

    // Nothing to build yet, so the plan cannot be built on, and the answer says what is missing.
    const early = await talk.tool('navigate_arena', { target: 'System' });
    expect(early).toMatchObject({
      ok: false,
      code: 'PLAN_NOT_READY',
      message: expect.stringContaining('Nothing is in the first version yet'),
    });
  });

  it('answers a wrong call with everything that is wrong and what to do', async () => {
    const talk = conversation('discovery-errors');
    await talk.person(firstMessage);
    const answer = await talk.tool('brainstorm_record', {
      items: [
        { kind: 'requirement', text: 'Lend tools', links: ['nobody'] },
        { kind: 'question', text: 'How long?', links: ['nothing'], criteria: ['x'] },
      ],
    });
    expect(answer.ok).toBe(false);
    expect(answer.message).toContain('Nothing was saved');
    expect(answer.message).toContain('"nobody" in the links of "Lend tools"');
    expect(answer.message).toContain('"nothing" in the links of "How long?"');
    expect(answer.message).toContain('Only a requirement has criteria');
    expect(await talk.tool('brainstorm_record', { items: [{ text: 'x' }] })).toMatchObject({
      ok: false,
      message: expect.stringContaining('needs a "text" and a "kind"'),
    });
    expect(
      await talk.tool('brainstorm_revise', { changes: [{ id: 'req-009', action: 'remove' }] }),
    ).toMatchObject({ ok: false, message: expect.stringContaining('There is no item "req-009"') });
  });
});

describe('words that are not agreement', () => {
  const deposit = 'Members pay a 50 dollar deposit';
  it.each([
    "I don't agree with the deposit",
    "That's not right",
    'this is not ok for us',
    'Yes, but no deposit please',
  ])('does not take "%s" as a yes', async (answer) => {
    const talk = conversation(`discovery-refusal-${answer.length}`);
    await talk.person(firstMessage);
    await talk.pal(`Shall I add this: ${deposit}?`);
    await talk.person(answer);
    succeed(
      await talk.tool('brainstorm_record', {
        items: [{ kind: 'requirement', text: deposit, said: answer }],
      }),
    );
    expect((await itemOf(talk, 'req-001')).stamp.authority).toBe('product-pal');
  });

  it('does not let one shared word carry a new requirement, a rewrite or a removal', async () => {
    const talk = conversation('discovery-one-word');
    await talk.person('I want members to borrow up to 3 tools at a time');
    succeed(
      await talk.tool('brainstorm_record', {
        items: [
          {
            kind: 'requirement',
            text: 'Members borrow up to 3 tools at a time',
            said: 'borrow up to 3 tools',
          },
          { kind: 'requirement', text: `${deposit} that an admin approves`, said: 'members' },
        ],
      }),
    );
    expect((await itemOf(talk, 'req-001')).stamp.authority).toBe('user');
    expect((await itemOf(talk, 'req-002')).stamp.authority).toBe('product-pal');
    await talk.pal('Noted.');
    await talk.person('What should the page for members look like?');
    for (const change of [
      { action: 'revise', text: 'Members borrow any number of tools', said: 'members' },
      { action: 'revise', scope: 'out', said: 'the' },
      { action: 'remove', said: 'the' },
    ])
      expect(
        await talk.tool('brainstorm_revise', { changes: [{ id: 'req-001', ...change }] }),
      ).toMatchObject({ ok: false });
    expect((await itemOf(talk, 'req-001')).content.text).toBe(
      'Members borrow up to 3 tools at a time',
    );
  });

  it('does not take an ok to something else as confirmation of what was never shown', async () => {
    const talk = conversation('discovery-other-yes');
    await talk.person(firstMessage);
    succeed(
      await talk.tool('brainstorm_record', {
        items: [{ kind: 'requirement', text: 'Charge late fees for overdue tools' }],
      }),
    );
    await talk.pal('Shall we start with a phone-sized page?');
    await talk.person('ok, and it should also work on phones');
    expect(
      await talk.tool('brainstorm_revise', {
        changes: [{ id: 'req-001', action: 'confirm', said: 'ok' }],
      }),
    ).toMatchObject({ ok: false });
  });
});

describe('a contradiction half way', () => {
  it('stops the plan until the person says which side wins', async () => {
    const talk = conversation('discovery-contradiction');
    await talk.person(firstMessage);
    succeed(await talk.tool('brainstorm_record', lending));
    await talk.pal('I kept that. Who may see the list?');

    await talk.person(
      'No accounts, everyone shares one phone. And each volunteer keeps private notes.',
    );
    const found = succeed(
      await talk.tool('brainstorm_record', {
        items: [
          {
            kind: 'requirement',
            key: 'shared',
            text: 'No accounts, everyone shares one phone',
            said: 'No accounts, everyone shares one phone',
          },
          {
            kind: 'requirement',
            key: 'private',
            text: 'Each volunteer keeps private notes',
            said: 'each volunteer keeps private notes',
          },
          {
            kind: 'contradiction',
            text: 'Notes cannot be private on a phone everyone shares without accounts',
            links: ['shared', 'private'],
          },
        ],
      }),
    );
    expect(found.readiness).toMatchObject({
      ready: false,
      mustSettle: [expect.stringContaining('conflict-001')],
    });
    // Product Pal cannot settle it alone, nor quietly drop one side.
    const alone = await talk.tool('brainstorm_revise', {
      changes: [
        { id: 'conflict-001', action: 'resolve', resolution: 'Notes are shared' },
        { id: 'req-003', action: 'remove', why: 'Conflicts' },
      ],
    });
    expect(alone.message).toContain('Only the person can settle conflict-001');
    expect(alone.message).toContain('The person said req-003');
    expect(await talk.tool('navigate_arena', { target: 'System' })).toMatchObject({
      ok: false,
      code: 'PLAN_NOT_READY',
    });
    await talk.pal('Private notes need accounts. Shared notes, or accounts?');

    await talk.person('Forget the private notes. Then the notes are shared.');
    const settle = {
      id: 'conflict-001',
      action: 'resolve',
      resolution: 'The notes are shared, without accounts',
    };
    const open = await talk.tool('brainstorm_revise', {
      changes: [{ ...settle, said: 'the notes are shared' }],
    });
    const which = /your only question: (.+\?) Then/u.exec(open.message!)![1]!;
    expect(which).toContain('"The notes are shared, without accounts"');
    await talk.pal(which);
    await talk.person('Yes');
    succeed(await talk.tool('brainstorm_revise', { changes: [{ ...settle, said: 'Yes' }] }));
    // Clear for a person, and still not the item in full. The refusal names the one question.
    const refused = await talk.tool('brainstorm_revise', {
      changes: [{ id: 'req-003', action: 'remove', said: 'Forget the private notes' }],
    });
    const question = 'Shall I leave this out of the plan: "Each volunteer keeps private notes"?';
    expect(refused.message).toContain(question);
    await talk.pal(question);
    await talk.person('Yes, remove it');
    const settled = succeed(
      await talk.tool('brainstorm_revise', {
        changes: [
          {
            id: 'req-003',
            action: 'remove',
            why: 'Private notes would need accounts',
            said: 'Yes, remove it',
          },
        ],
      }),
    );
    expect(settled.readiness?.ready).toBe(true);
    // Both sides of the argument are still on record.
    expect(await itemOf(talk, 'req-003')).toMatchObject({
      content: { text: 'Each volunteer keeps private notes' },
      retired: { why: 'Private notes would need accounts' },
    });
    expect(succeed(await talk.tool('navigate_arena', { target: 'System' }))).toMatchObject({
      actualArena: 'System',
    });
  });
});

describe('a smaller first version', () => {
  it('moves requirements out without losing them, and Structure never sees them as work', async () => {
    const talk = conversation('discovery-scope');
    await talk.person(`${firstMessage} Also reminders by text message and a yearly report.`);
    succeed(
      await talk.tool('brainstorm_record', {
        items: [
          ...lending.items,
          {
            kind: 'requirement',
            text: 'Send reminders by text message',
            said: 'reminders by text message',
          },
          { kind: 'requirement', text: 'Yearly report', said: 'a yearly report' },
        ],
      }),
    );
    await talk.pal('I would start with lending. Reminders later, and no report?');

    await talk.person('Yes, reminders later. Drop the yearly report.');
    succeed(
      await talk.tool('brainstorm_revise', {
        changes: [
          {
            id: 'req-002',
            action: 'revise',
            scope: 'later',
            why: 'Lending comes first',
            said: 'reminders later',
          },
          { id: 'req-003', action: 'revise', scope: 'out', said: 'Drop the yearly report' },
        ],
      }),
    );
    expect(await itemOf(talk, 'req-002')).toMatchObject({
      version: 2,
      history: [{ content: { scope: 'mvp' } }],
    });
    succeed(await talk.tool('navigate_arena', { target: 'System' }));
    const system = parseSystemPayload((await talk.project()).arenas.System.workingState?.payload);
    if (!system.ok) throw new Error(system.error.message);
    const { acceptedDecisions, deferredRequirements } = system.value.brainstormAuthority;
    expect(acceptedDecisions.map(({ id }) => id)).toEqual(['req-001']);
    expect(deferredRequirements).toEqual([
      { id: 'req-002', version: 2, text: 'Send reminders by text message', scope: 'later' },
      { id: 'req-003', version: 2, text: 'Yearly report', scope: 'out' },
    ]);
  });
});

const architecture = {
  actors: [{ name: 'Volunteer', summary: 'Runs the desk.', traceIds: ['req-001'] }],
  components: [
    { name: 'Lending', boundary: 'Lends tools.', kind: 'API', traceIds: ['req-001'] },
    { name: 'Catalogue', boundary: 'Lists tools.', kind: 'API', traceIds: ['req-002'] },
  ],
};

describe('a requirement revised after Structure was accepted', () => {
  it('keeps the id, marks only the parts that trace it, and lets each one be cleared', async () => {
    const talk = conversation('discovery-revised');
    await talk.person(`${firstMessage} And a list of all tools.`);
    succeed(
      await talk.tool('brainstorm_record', {
        items: [
          ...lending.items,
          { kind: 'requirement', text: 'List of all tools', said: 'a list of all tools' },
        ],
      }),
    );
    succeed(await talk.tool('navigate_arena', { target: 'System' }));
    const proposed = succeed(await talk.tool('system_compose', architecture));
    await talk.pal('Here is a structure.');
    await talk.person('Yes, apply it and go to the design', 'System');
    succeed(await talk.tool('system_apply', { proposalId: proposed.proposal!.id }));
    succeed(await talk.tool('navigate_arena', { target: 'Design' }));
    await talk.pal('Done.');
    const before = await talk.project();
    expect(currentAcceptedSnapshot(before, 'System')).not.toBeNull();

    await talk.person('Record who borrows a tool, for at most 14 days', 'Design');
    const { canonicalRevision } = succeed(
      await talk.tool('inspect_workspace', { arena: 'Brainstorm' }),
    );
    succeed(await talk.tool('reopen_brainstorm', { expectedCanonicalRevision: canonicalRevision }));
    succeed(
      await talk.tool('brainstorm_revise', {
        changes: [
          {
            id: 'req-001',
            action: 'revise',
            text: 'Record who borrows a tool, for at most 14 days',
            why: 'Loans need an end',
            said: 'for at most 14 days',
          },
        ],
      }),
    );
    expect(await itemOf(talk, 'req-001')).toMatchObject({
      version: 2,
      stamp: { authority: 'user', why: 'Loans need an end' },
      history: [{ content: { text: 'Record who borrows a tool' } }],
    });
    succeed(await talk.tool('navigate_arena', { target: 'System' }));
    const seen = succeed(await talk.tool('inspect_workspace', { arena: 'System' })) as unknown as {
      artifact: { staleParts: { partId: string; partName: string; change: string }[] };
    };
    expect(seen.artifact.staleParts.map(({ partName, change }) => [partName, change])).toEqual([
      ['Volunteer', 'revised'],
      ['Lending', 'revised'],
    ]);
    const idOf = (name: string) =>
      seen.artifact.staleParts.find(({ partName }) => partName === name)!.partId;
    succeed(
      await talk.tool('system_patch', {
        targetId: idOf('Lending'),
        changes: { responsibility: 'Lends tools for at most 14 days.' },
      }),
    );
    // Saying that a part still fits is the person's call, so Product Pal has no tool for it.
    expect(await talk.tool('system_review', { partIds: [idOf('Volunteer')] })).toMatchObject({
      ok: false,
    });
    const reviewed = await semanticApplicationService.acknowledgeSystemParts({
      projectId: talk.projectId,
      arena: 'System',
      commandId: 'review-1',
      idempotencyKey: 'review-1',
      expectedWorkingRevision: (await talk.project()).arenas.System.workingRevision,
      authority: { classification: 'user-directed', sourceUserInstructionId: 'button' },
      partIds: [idOf('Volunteer')],
    });
    expect(reviewed.success).toBe(true);
    const system = (await talk.project()).arenas.System.workingState?.payload;
    expect(system).not.toHaveProperty('staleParts');
  });
});

describe('a person who does not know', () => {
  it('goes on with an assumption that never turns into something they said', async () => {
    const talk = conversation('discovery-unknown');
    await talk.person(firstMessage);
    succeed(
      await talk.tool('brainstorm_record', {
        items: [
          ...lending.items,
          {
            kind: 'question',
            text: 'How long may a tool be out?',
            reason: 'Decides when it is late',
            links: ['lend'],
          },
        ],
      }),
    );
    await talk.pal('How long may a tool be out?');

    await talk.person("I don't know, honestly");
    const pushed = await talk.tool('brainstorm_revise', {
      changes: [
        { id: 'question-001', action: 'resolve', resolution: '14 days', said: "I don't know" },
      ],
    });
    expect(pushed).toMatchObject({
      ok: false,
      message: expect.stringContaining(
        'Leave it open and add an assumption that links question-001',
      ),
    });
    const assumed = succeed(
      await talk.tool('brainstorm_record', {
        items: [
          {
            kind: 'assumption',
            text: 'A loan lasts 14 days',
            links: ['question-001', 'req-001'],
            said: "I don't know",
          },
        ],
      }),
    );
    expect(assumed.items).toMatchObject([
      { id: 'assumption-001', standing: 'assumed, nobody knows' },
    ]);
    expect(assumed.readiness?.ready).toBe(true);
    expect(assumed.readiness?.weak.join(' ')).toContain('rests on something nobody has confirmed');
    // Confirming needs an answer that comes after the proposal.
    expect(
      await talk.tool('brainstorm_revise', {
        changes: [{ id: 'assumption-001', action: 'confirm', said: "I don't know, honestly" }],
      }),
    ).toMatchObject({ ok: false, message: expect.stringContaining('has not seen assumption-001') });

    await talk.pal('Shall I put this in the plan: "Nobody knows who has what tool"?');
    await talk.person('Yes, that is right');
    // Four of the eight lines stay empty, and the plan is still usable.
    succeed(
      await talk.tool('brainstorm_update', {
        changes: {
          productDirection: 'A tool library desk',
          problem: 'Nobody knows who has what tool',
          successCriteria: 'Ninety percent retention',
        },
        suggested: ['successCriteria'],
      }),
    );
    const { decisions } = (await talk.plan()).payload as unknown as {
      decisions: { id: string; status: string }[];
    };
    expect(decisions.find(({ id }) => id === 'problem')?.status).toBe('Confirmed');
    expect(decisions.find(({ id }) => id === 'success-signals')?.status).toBe('Proposed');
    succeed(await talk.tool('navigate_arena', { target: 'System' }));
    const system = parseSystemPayload((await talk.project()).arenas.System.workingState?.payload);
    if (!system.ok) throw new Error(system.error.message);
    expect(system.value.unresolvedItems.map(({ summary }) => summary)).toEqual([
      'How long may a tool be out?',
      'Assumed, not confirmed: A loan lasts 14 days',
    ]);
    expect(system.value.brainstormAuthority.acceptedDecisions.map(({ id }) => id)).not.toContain(
      'success-signals',
    );
  });

  it('needs more than one shared word to count a line as the person’s or to replace theirs', async () => {
    const talk = conversation('discovery-own-lines');
    await talk.person('Volunteers lend tools to neighbours. Volunteers lose track of tools.');
    const status = async (id: string) =>
      (
        (await talk.plan()).payload as unknown as {
          decisions: { id: string; status: string; value: string }[];
        }
      ).decisions.find((line) => line.id === id);
    succeed(
      await talk.tool('brainstorm_update', {
        changes: {
          productDirection: 'Volunteers lend tools to neighbours',
          problem: 'Volunteers lose track of tools',
          valueProposition: 'Tools with predictive maintenance alerts for insurance companies',
        },
      }),
    );
    expect((await status('problem'))?.status).toBe('Confirmed');
    expect((await status('value-proposition'))?.status).toBe('Proposed');

    await talk.pal('Noted.');
    await talk.person('What colour should the tools page have?');
    const replaced = await talk.tool('brainstorm_update', {
      changes: { problem: 'Volunteers lend drills to neighbours' },
    });
    expect(replaced).toMatchObject({ ok: false });
    expect((await status('problem'))?.value).toBe('Volunteers lose track of tools');

    await talk.pal('Any you like.');
    await talk.person('Volunteers lose track of drills');
    const next = { changes: { problem: 'Volunteers lose track of drills' } };
    // It may be a new rule or a better one. The refusal names the question that tells.
    const refused = await talk.tool('brainstorm_update', next);
    const question =
      'Shall I change "Volunteers lose track of tools" to "Volunteers lose track of drills"?';
    expect(refused.message).toContain(question);
    await talk.pal(question);
    await talk.person('Yes, change it');
    succeed(await talk.tool('brainstorm_update', next));
    expect(await status('problem')).toMatchObject({
      status: 'Confirmed',
      value: 'Volunteers lose track of drills',
    });
  });

  it('confirms a proposal once the person agrees to it, and not before', async () => {
    const talk = conversation('discovery-confirm');
    await talk.person(firstMessage);
    succeed(
      await talk.tool('brainstorm_update', {
        changes: { valueProposition: 'Peace of mind at a glance' },
      }),
    );
    const status = async () =>
      (
        (await talk.plan()).payload as unknown as {
          decisions: { id: string; status: string }[];
        }
      ).decisions.find(({ id }) => id === 'value-proposition')?.status;
    // Nothing the person wrote says anything like it, so it is not theirs.
    expect(await status()).toBe('Proposed');
    await talk.pal('Shall I put this in the plan: "Peace of mind at a glance"?');

    await talk.person('Hmm, let me think');
    expect(
      (
        await talk.tool('brainstorm_revise', {
          changes: [{ id: 'valueProposition', action: 'confirm', said: 'yes, that is right' }],
        })
      ).message,
    ).toContain('Shall I put this in the plan: "Peace of mind at a glance"?');
    await talk.pal('Take your time. Shall I put this in the plan: "Peace of mind at a glance"?');
    await talk.person('Yes, that is right');
    succeed(
      await talk.tool('brainstorm_revise', {
        changes: [{ id: 'valueProposition', action: 'confirm', said: 'Yes, that is right' }],
      }),
    );
    expect(await status()).toBe('Confirmed');
  });

  it('takes a yes to a drafted plan as agreement to what the draft said, and no more', async () => {
    const talk = conversation('discovery-draft');
    await talk.person('Something for lending tools');
    await talk.pal('Shall I put this in the plan?\n- Volunteers see overdue tools in red');
    await talk.person('Yes, that is right. Please write all of that into the plan.');
    const { items } = succeed(
      await talk.tool('brainstorm_record', {
        items: [
          { kind: 'requirement', text: 'Volunteers see overdue tools in red' },
          { kind: 'requirement', text: 'Borrowers pay a deposit by card' },
        ],
      }),
    );
    expect(items?.map(({ standing }) => standing)).toEqual([
      'the person said so',
      'your proposal, not confirmed',
    ]);
  });
});

describe('the person editing the plan directly', () => {
  const send = (projectId: string, body: object) =>
    brainstormCommand(
      new NextRequest(`http://localhost/api/projects/${projectId}/commands/brainstorm`, {
        method: 'POST',
        headers: { 'x-vpp-dev-identity': 'gate3-local', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ projectId }) },
    );

  it('needs no proof, and a removed id is not reused after the plan is rolled back', async () => {
    const projectId = 'discovery-manual';
    const talk = conversation(projectId);
    await openWebProject(projectId);
    const added = await send(projectId, {
      action: 'discovery',
      add: [{ kind: 'requirement', text: 'Lend tools', criteria: ['It is on the list'] }],
    });
    expect(added.status).toBe(200);
    expect(await itemOf(talk, 'req-001')).toMatchObject({ stamp: { authority: 'user' } });
    const save = async () =>
      checkpoint(
        new NextRequest(`http://localhost/api/projects/${projectId}/checkpoints`, {
          method: 'POST',
          headers: { 'x-vpp-dev-identity': 'gate3-local', 'content-type': 'application/json' },
          body: JSON.stringify({
            arena: 'Brainstorm',
            expectedWorkingRevision: (await talk.project()).arenas.Brainstorm.workingRevision,
          }),
        }),
        { params: Promise.resolve({ projectId }) },
      );
    expect((await save()).status).toBe(200);

    // Something put the working plan back to before the requirement existed.
    const record = await openWebProject(projectId);
    const { Brainstorm } = record.project.arenas;
    const { discovery: _gone, ...earlier } = Brainstorm.workingState!.payload as Record<
      string,
      never
    >;
    void _gone;
    const { commitArenaProject } = await import('../src/server/arena-transitions');
    const rolledBack = await commitArenaProject(
      record,
      {
        ...record.project,
        revision: record.project.revision + 1,
        arenas: {
          ...record.project.arenas,
          Brainstorm: {
            ...Brainstorm,
            workingRevision: Brainstorm.workingRevision + 1,
            workingState: {
              ...Brainstorm.workingState!,
              revision: Brainstorm.workingRevision + 1,
              payload: earlier,
            },
          },
        },
      },
      record.history,
    );
    expect(rolledBack.ok).toBe(true);
    await send(projectId, { action: 'discovery', add: [{ kind: 'requirement', text: 'Sell' }] });
    expect((await itemsOf(talk)).map(({ id }) => id)).toEqual(['req-002']);
  });

  it('refuses to save a plan that contradicts itself', async () => {
    const projectId = 'discovery-manual-conflict';
    const talk = conversation(projectId);
    await openWebProject(projectId);
    await send(projectId, {
      action: 'discovery',
      add: [
        { kind: 'requirement', key: 'a', text: 'Everything is public' },
        { kind: 'requirement', key: 'b', text: 'Phone numbers stay private' },
        { kind: 'contradiction', text: 'Public or private?', links: ['a', 'b'] },
      ],
    });
    const response = await checkpoint(
      new NextRequest(`http://localhost/api/projects/${projectId}/checkpoints`, {
        method: 'POST',
        headers: { 'x-vpp-dev-identity': 'gate3-local', 'content-type': 'application/json' },
        body: JSON.stringify({
          arena: 'Brainstorm',
          expectedWorkingRevision: (await talk.project()).arenas.Brainstorm.workingRevision,
        }),
      }),
      { params: Promise.resolve({ projectId }) },
    );
    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatchObject({ code: 'PLAN_NOT_READY' });
    expect((await talk.project()).arenas.Brainstorm.acceptedSnapshots).toHaveLength(0);
  });
});

describe('a plan saved before discovery existed', () => {
  it('keeps every word and its old rule, and takes its first item without losing anything', async () => {
    const projectId = 'discovery-old-plan';
    const talk = conversation(projectId);
    await talk.person(
      'A route log for climbers. Plans get lost for climbers. Partners for climbers. One log for climbers. Log a route for climbers. Works on a phone for climbers. Nothing is lost for climbers. Nothing open for climbers.',
    );
    const line = (text: string) => `${text} for climbers`;
    succeed(
      await talk.tool('brainstorm_update', {
        changes: {
          productDirection: line('A route log'),
          problem: line('Plans get lost'),
          audience: line('Partners'),
          valueProposition: line('One log'),
          coreUseCases: line('Log a route'),
          constraints: line('Works on a phone'),
          successCriteria: line('Nothing is lost'),
          notes: line('Nothing open'),
        },
      }),
    );
    const old = structuredClone((await talk.plan()).payload) as Record<string, unknown>;
    expect(old).not.toHaveProperty('discovery');
    const seen = succeed(await talk.tool('inspect_workspace', { arena: 'Brainstorm' }));
    expect(seen.artifact).toEqual(old);
    expect(seen.readiness).toEqual({ ready: true, mustSettle: [], weak: [] });

    succeed(
      await talk.tool('brainstorm_record', {
        items: [{ kind: 'question', text: 'Who may see the log?', links: ['problem'] }],
      }),
    );
    const { discovery, ...rest } = (await talk.plan()).payload as Record<string, unknown>;
    expect(rest).toEqual(old);
    expect(discovery).toMatchObject({ schemaVersion: 1, items: [{ id: 'question-001' }] });
    // Eight confirmed lines were enough before, and one open question does not change that.
    succeed(await talk.tool('navigate_arena', { target: 'System' }));
  });
});
