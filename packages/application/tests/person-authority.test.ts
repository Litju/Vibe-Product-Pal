import { describe, expect, it } from 'vitest';
import {
  applyDiscoveryChanges,
  BRIEF_LINE_IDS,
  discoveryAuthorityOf,
  planReadiness,
  type ProductDiscovery,
} from '@vibeproductpal/domain';
import { planDiscoveryChanges, type DiscoveryRequest, type PersonWords } from '../src';

/** What the person wrote, oldest first, with what Product Pal said before the last message. */
const talk = (messages: readonly string[], answered?: string): PersonWords => {
  const list = messages.map((text, index) => ({ id: `m${index + 1}`, text }));
  return {
    messages: list,
    current: list.at(-1)!,
    ...(answered === undefined ? {} : { answered }),
  };
};
const plan = (discovery?: ProductDiscovery) => ({
  decisions: [],
  ...(discovery === undefined ? {} : { discovery }),
});
/** One call of Product Pal, taken all the way into the plan. */
const act = (person: PersonWords, request: DiscoveryRequest, before?: ProductDiscovery) => {
  const planned = planDiscoveryChanges(plan(before), request, {
    actor: 'product-pal',
    person,
    at: '2026-12-24T00:00:00.000Z',
    revision: (before?.items.length ?? 0) + 1,
    instructionReference: person.current!.id,
  });
  if (!planned.ok) return { refused: planned.message };
  const applied = applyDiscoveryChanges(before, planned.changes, { lineIds: BRIEF_LINE_IDS });
  return applied.ok
    ? { discovery: applied.value.discovery, notes: planned.notes }
    : { refused: applied.error.message };
};
const planOf = (result: ReturnType<typeof act>): ProductDiscovery => {
  if (result.discovery === undefined) throw new Error(result.refused);
  return result.discovery;
};
const requirement = (text: string, more: object = {}): DiscoveryRequest => ({
  add: [{ kind: 'requirement', text, ...more }],
});
const authorityOf = (result: ReturnType<typeof act>) =>
  discoveryAuthorityOf(planOf(result).items.at(-1)!);

describe('whose words a new item is', () => {
  it.each([
    [
      'No online payments please. We take cash at the desk.',
      'Take online payments',
      'online payments',
    ],
    ['A member can have at most 2 loans', 'A member can have at most 5 loans', 'at most 2 loans'],
    ['A member can have at most two loans', 'A member can have at most 5 loans', 'two loans'],
    ["We don't want late fees or deposits", 'Charge deposits', 'deposits'],
    ['Admins can delete loans', 'Members can delete loans', 'delete loans'],
    ['Nobody may see the notes of others', 'See the notes of others', 'see the notes'],
    [
      'Borrowers pay cash',
      'Borrowers pay cash, and guests get a monthly invoice',
      'Borrowers pay cash',
    ],
  ])('"%s" does not say "%s"', (message, text, said) => {
    expect(authorityOf(act(talk([message]), requirement(text, { said })))).toBe('product-pal');
  });

  it.each([
    ['No online payments please.', 'No online payments', 'No online payments'],
    ['We take cash at the desk. Thanks!', 'Take cash at the desk', 'take cash'],
    ['A member can have at most two loans', 'A member can have at most 2 loans', 'two loans'],
    ['Yes, borrowers pay a deposit', 'Borrowers pay a deposit', 'borrowers pay a deposit'],
    ['We take cash but not cards', 'Take cash but not cards', 'We take cash'],
    ['The limit is 1,000 euros', 'The limit is 1000 euros', 'The limit is 1,000 euros'],
  ])('"%s" says "%s"', (message, text, said) => {
    expect(authorityOf(act(talk([message]), requirement(text, { said })))).toBe('user');
  });

  it.each([
    ['Should members pay a deposit, or should lending be free?', 'Good question, let me think'],
    ['Should members pay a deposit, or should lending be free?', 'Yes'],
    ['Shall members pay a deposit?', 'Ok, drop the deposit'],
    ['Shall members pay a deposit?', 'Sure, later maybe'],
    ['Members pay a deposit of 5 euros. Right?', 'Yes, 10 euros'],
  ])('after "%s", "%s" is not a yes to it', (answered, reply) => {
    const text = answered.includes('5')
      ? 'Members pay a deposit of 5 euros'
      : 'Members pay a deposit';
    expect(authorityOf(act(talk([reply], answered), requirement(text)))).toBe('product-pal');
  });

  it('takes a plain yes for what was shown, and for no other number', () => {
    const person = talk(
      ['Great, thanks'],
      'Shall I put this in the plan: "Members keep a tool for 7 days"?',
    );
    expect(authorityOf(act(person, requirement('Members keep a tool for 7 days')))).toBe('user');
    expect(authorityOf(act(person, requirement('Members keep a tool for 60 days')))).toBe(
      'product-pal',
    );
  });

  it('keeps what the model added to their words apart from them, and says so', () => {
    const text = 'Email reminders before loans are due';
    const said = `We must have email reminders before loans are due.`;
    const detailed = act(talk([said]), requirement(text, { said, detail: 'Sent by a vendor' }));
    expect(detailed.discovery!.items[0]).toMatchObject({ stamp: { authority: 'user' } });
    expect(detailed.discovery!.items[0]!.content).not.toHaveProperty('detail');
    expect(detailed.notes!.join(' ')).toMatch(/left out detail/u);
    for (const field of [{ scope: 'out' }, { scope: 'later' }, { priority: 'could' }])
      expect(act(talk([said]), requirement(text, { said, ...field })).discovery!.items[0]).toEqual(
        expect.objectContaining({
          stamp: expect.objectContaining({ authority: 'product-pal' }),
          content: expect.objectContaining(field),
        }),
      );
  });

  it.each([
    ['Not needed:\n- Online payments', { kind: 'requirement', text: 'Not needed' }],
    ['Out of scope\n\n- Online payments', { kind: 'requirement', text: 'Out of scope' }],
    ['Online payments. Nobody liked it.', { kind: 'evidence', text: 'Nobody liked it' }],
    ['Online payments. I am not sure.', { kind: 'question', text: 'I am not sure' }],
    ['Online payments. Remove online payments.', undefined],
    ['Online payments 🤮', undefined],
  ] as const)('"%s" stays a proposal even with the rest on record', (message, beside) => {
    const { discovery } = act(talk([message]), {
      add: [
        { kind: 'requirement', text: 'Online payments', said: 'Online payments' },
        ...(beside === undefined ? [] : [beside]),
      ],
    });
    expect(discovery!.items[0]!.stamp.authority).toBe('product-pal');
  });

  it('confirms what is left out by the question about leaving it out, and by no other', () => {
    const out = { scope: 'out' };
    const before = planOf(act(talk(['Hello']), requirement('Online payments', out)));
    const confirm = (question: string) =>
      act(
        talk(['Hello', 'Yes'], question),
        { change: [{ id: 'req-001', action: 'confirm', said: 'Yes' }] },
        before,
      );
    const wrong = 'Shall I put this in the plan: "Online payments"?';
    const right = 'Shall I leave this out of the plan: "Online payments"?';
    expect(confirm(wrong).refused).toContain(right);
    expect(discoveryAuthorityOf(planOf(confirm(right)).items[0]!)).toBe('user');
    // The same yes also moves a proposal out, and makes that theirs.
    const inside = planOf(act(talk(['Hello']), requirement('Online payments')));
    const moved = act(
      talk(['Hello', 'Yes'], right),
      { change: [{ id: 'req-001', action: 'revise', scope: 'out', said: 'Yes' }] },
      inside,
    );
    expect(planOf(moved).items[0]).toMatchObject({
      content: { scope: 'out' },
      stamp: { authority: 'user' },
    });
    const optional = planOf(
      act(talk(['Hello']), requirement('A dark mode', { priority: 'could' })),
    );
    const agreed = act(
      talk(['Hello', 'Yes'], 'Shall I make this optional: "A dark mode"?'),
      { change: [{ id: 'req-001', action: 'confirm', said: 'Yes' }] },
      optional,
    );
    expect(discoveryAuthorityOf(planOf(agreed).items[0]!)).toBe('user');
    const added = (question: string, more: object) =>
      act(talk(['Yes'], question), requirement('Online payments', { said: 'Yes', ...more }));
    expect(authorityOf(added(right, out))).toBe('user');
    expect(authorityOf(added(right, {}))).toBe('product-pal');
    expect(authorityOf(added(wrong, out))).toBe('product-pal');
  });

  it('does not make a proposal theirs because they said a detail of it', () => {
    const before = planOf(act(talk(['Hello']), requirement('Members pay 50 euros')));
    const said = 'At the desk.';
    const after = act(
      talk(['Hello', said]),
      { change: [{ id: 'req-001', action: 'revise', detail: 'At the desk', said }] },
      before,
    );
    expect(discoveryAuthorityOf(planOf(after).items[0]!)).toBe('product-pal');
  });
});

describe('what the person asked for', () => {
  const first = 'We must have email reminders';
  const owned = planOf(
    act(talk([first]), requirement('Email reminders', { said: first, priority: 'must' })),
  );
  const change = (message: string, revision: object, answered?: string) =>
    act(
      talk([first, message], answered),
      { change: [{ id: 'req-001', action: 'revise', said: message, ...revision }] },
      owned,
    );

  it.each([
    ['I love the email reminders, they matter most to me', { scope: 'out' }],
    ['I love the email reminders, they matter most to me', { scope: 'later' }],
    ['I love the email reminders, they matter most to me', { priority: 'could' }],
    ['I love the email reminders, they matter most to me', { action: 'remove' }],
    ["Please don't drop the email reminders", { action: 'remove' }],
    ['The email reminders must not arrive late', { action: 'remove' }],
    ['Send the email reminders two days later', { scope: 'later' }],
    ['Drop the logo, and make the email reminders blue', { detail: 'Sent by a paid vendor' }],
  ])('is not weakened by "%s"', (message, revision) => {
    expect(change(message, revision).refused).toMatch(/req-001/u);
  });

  it.each([
    ['Drop the email reminders', { scope: 'out' }],
    ['Please remove the email reminders', { action: 'remove' }],
    ['The email reminders are not needed', { scope: 'out' }],
    ['Email reminders can come later', { scope: 'later' }],
    ['The email reminders are only nice to have', { priority: 'could' }],
  ])('is changed by "%s", and the plan says that it was', (message, revision) => {
    const discovery = planOf(change(message, revision));
    const findings = planReadiness(plan(discovery)).findings;
    if (!('priority' in revision))
      expect(findings.find(({ code }) => code === 'REQUEST_LEFT_OUT')).toMatchObject({
        severity: 'warning',
        ids: ['req-001'],
        message: expect.stringContaining(message),
      });
  });

  it('is changed by a yes to exactly that proposal', () => {
    const question = (revision: object): string =>
      /your only question: (.+\?) When/u.exec(change('Hello', revision).refused!)![1]!;
    for (const revision of [
      { scope: 'later' },
      { scope: 'out' },
      { priority: 'could' },
      { action: 'remove' },
      { text: 'Email reminders or letters, 2 days before' },
    ]) {
      // The refusal names the question. A yes to it has to work, or people are asked for ever.
      expect(change("Yes, that's right", revision, question(revision)).refused).toBeUndefined();
      expect(change('Hm', revision, question(revision)).refused).toBeDefined();
      expect(change('Yes', revision, 'Shall the email reminders be blue?').refused).toBeDefined();
    }
    const other = question({ scope: 'later' });
    expect(change('Yes', { action: 'remove' }, other).refused).toBeDefined();
  });

  it.each([
    ['Members can see notes', 'We need the notes', 'Members can not see notes'],
    ['Only admins can delete loans', 'Admins really have loans', 'Admins can delete loans'],
    ['Guests pay members a deposit', 'A deposit, yes', 'Members pay guests a deposit'],
    ['Members pay 5 euros', 'Members pay, yes', 'Members pay 10 euros'],
    ['Members can see notes', 'Lending is free', 'Lending is free'],
  ])('"%s" is not turned round by "%s"', (text, message, next) => {
    const before = planOf(act(talk([text]), requirement(text, { said: text })));
    expect(
      act(
        talk([text, message]),
        { change: [{ id: 'req-001', action: 'revise', said: message, text: next }] },
        before,
      ).refused,
    ).toMatch(/req-001/u);
  });

  it.each([
    ['Members can have at most 2 loans', 'Members can delete loans'],
    ['Members pay a deposit', 'Members pay a late fee'],
    ['Loans last 7 days', 'Loans last 14 days'],
  ])('"%s" stays when they also say "%s", until they agree to the change', (text, next) => {
    const before = planOf(act(talk([text]), requirement(text, { said: text })));
    const revise = (said: string) => ({
      change: [{ id: 'req-001', action: 'revise' as const, said, text: next }],
    });
    expect(act(talk([text, next]), revise(next), before).refused).toMatch(/req-001/u);
    const asked = `Shall I change "${text}" to "${next}"?`;
    const after = act(talk([text, next, 'Yes, change it'], asked), revise('Yes'), before);
    expect(planOf(after).items[0]!.content.text).toBe(next);
  });

  it('is not confirmed or answered with something they denied', () => {
    const proposed = planOf(
      act(talk([first]), {
        add: [
          { kind: 'requirement', text: 'Borrowers pay a deposit' },
          { kind: 'question', text: 'How long do loans last?' },
        ],
      }),
    );
    for (const message of ['No, borrowers should never pay a deposit', 'Ok, drop the deposit'])
      expect(
        act(
          talk([first, message], 'Borrowers pay a deposit?'),
          { change: [{ id: 'req-001', action: 'confirm', said: message }] },
          proposed,
        ).refused,
      ).toMatch(/req-001/u);
    const resolve = (resolution: string) =>
      act(
        talk([first, 'loans last 7 days'], 'How long do loans last?'),
        {
          change: [
            { id: 'question-001', action: 'resolve', resolution, said: 'loans last 7 days' },
          ],
        },
        proposed,
      );
    expect(resolve('Loans last 30 days').refused).toMatch(/question-001/u);
    expect(resolve('Loans last 7 days').discovery).toBeDefined();
  });
});

describe('what is not settled', () => {
  const both = planOf(
    act(talk(['Anyone can borrow. Only members can borrow.']), {
      add: [
        { kind: 'requirement', key: 'a', text: 'Anyone can borrow', said: 'Anyone can borrow' },
        { kind: 'requirement', key: 'b', text: 'Guests get a weekly letter' },
        { kind: 'contradiction', text: 'Who can borrow?', links: ['a', 'b'] },
        { kind: 'question', text: 'Who pays?', links: ['a'] },
        { kind: 'assumption', text: 'The desk is open daily', links: ['a'] },
      ],
    }),
  );
  const person = talk(['Hello', 'What a nice day']);

  it.each([
    ['We take cash', undefined, false],
    ['That is a nice question', 'Who can borrow?', false],
    ['Anyone can borrow', undefined, true],
  ] as const)('"%s" after "%s" settles a contradiction: %s', (message, answered, settled) => {
    const { refused } = act(
      talk(['Hello', message], answered),
      { change: [{ id: 'conflict-001', action: 'resolve', resolution: message, said: message }] },
      both,
    );
    expect(refused === undefined).toBe(settled);
  });

  it('answers a question only in the reply to it', () => {
    const answer = (answered: string, reply = 'The members') =>
      act(
        talk(['Hello', reply], answered),
        {
          change: [{ id: 'question-001', action: 'resolve', resolution: reply, said: reply }],
        },
        both,
      ).refused === undefined;
    expect(answer('One thing: who pays?')).toBe(true);
    expect(answer('Who runs the desk?')).toBe(false);
    expect(answer('Who pays? And how much?')).toBe(false);
    for (const reply of [
      'I will ask my wife',
      'You decide',
      'Whatever you think',
      'Skip',
      'Later',
      'Your call',
      'Not decided yet',
    ])
      expect(answer('Who pays?', reply), reply).toBe(false);
  });

  it('cannot be removed by Product Pal alone', () => {
    for (const id of ['conflict-001', 'question-001', 'assumption-001'])
      expect(
        act(person, { change: [{ id, action: 'remove', why: 'resolved' }] }, both).refused,
        id,
      ).toContain(id);
  });

  it('keeps what it is about, so that it cannot be emptied first', () => {
    const dummy = planOf(act(person, requirement('Dummy'), both));
    expect(
      act(
        person,
        { change: [{ id: 'conflict-001', action: 'revise', links: ['req-003', 'problem'] }] },
        dummy,
      ).refused,
    ).toContain('keeps its links');
    // One side of three is not enough: the other two still contradict each other.
    const three = planOf(
      act(
        person,
        {
          change: [
            { id: 'conflict-001', action: 'revise', links: ['req-001', 'req-002', 'req-003'] },
          ],
        },
        dummy,
      ),
    );
    expect(
      act(
        person,
        {
          change: [
            { id: 'req-003', action: 'remove', why: 'Not needed' },
            { id: 'conflict-001', action: 'remove', why: 'One side is gone' },
          ],
        },
        three,
      ).refused,
    ).toContain('conflict-001');
  });

  it('goes away when a side of it that was only a proposal is withdrawn', () => {
    const discovery = planOf(
      act(
        person,
        {
          change: [
            { id: 'req-002', action: 'remove', why: 'Nobody asked for it' },
            { id: 'conflict-001', action: 'remove', why: 'One side is gone' },
          ],
        },
        both,
      ),
    );
    expect(discovery.items.find(({ id }) => id === 'conflict-001')?.retired).toBeDefined();
  });
});
