import { describe, expect, it } from 'vitest';
import {
  APPLY_QUESTION,
  approves,
  askedIn,
  asksToApply,
  asksFor,
  isYes,
  questionFor,
  says,
  type Ask,
} from '../src/said';

/** Cases of four independent reviews, and others of the same kinds. */
describe('what somebody said', () => {
  it.each([
    ['Loans last seven days', 'Loans last thirty days'],
    ['Loans last a week', 'Loans last a month'],
    ['Loans cost 1.5 euros', 'Loans cost 5 euros'],
    ['Members can have 2 loans for 30 days', 'Members can have 30 loans for 2 days'],
    ['We allow at least 2 loans per member', 'We allow at most 2 loans per member'],
    ['Avoid online payments', 'Online payments'],
    ['Online payments are out of the question', 'Online payments'],
    ['Members cant delete loans', 'Members can delete loans'],
    ['Should we take online payments?', 'Take online payments'],
    ['My competitor takes online payments', 'Take online payments'],
    ['I hate late fees, deposits and fines', 'Deposits'],
    ['Members borrow tools, only on Sundays', 'Members borrow tools'],
    ['Nobody may see the notes', 'See the notes'],
    ['Loans last 7 days', 'Loans last 7 days, and guests pay a deposit'],
    ['工具を貸し出さない', '工具を貸し出す'],
    // A heading, an answer or a second thought governs what stands beside it.
    ['Not needed: online payments', 'Online payments'],
    ['Fuera de alcance: pagos en línea', 'Pagos en línea'],
    ['Not needed:\n- online payments\n- late fees', 'Late fees'],
    ['Not needed:\n\n- online payments\n- late fees', 'Online payments'],
    ['Things I hate\n- online payments', 'Online payments'],
    ['Not needed:\nOnline payments', 'Online payments'],
    ['Online payments: no', 'Online payments'],
    ['Online payments. No.', 'Online payments'],
    ['Online payments\nare out', 'Online payments'],
    ['Depósitos: no', 'Depósitos'],
    ['Members pay a deposit. Actually no.', 'Members pay a deposit'],
    ['Members pay a deposit. Just kidding.', 'Members pay a deposit'],
    ['Members pay a deposit, which is wrong', 'Members pay a deposit'],
    ['Members pay a deposit, or lending is free', 'Members pay a deposit'],
    ['Members pay a deposit, and I want that gone', 'Members pay a deposit'],
    ['I tell you what I hate. Online payments.', 'Online payments'],
    ['On Sundays, guests can book a room', 'Guests can book a room'],
    ['Si hay espacio, los invitados reservan sala', 'Los invitados reservan sala'],
    ['We want online payments but only for admins', 'Online payments'],
    ['Members borrow tools but only on Saturdays', 'Members borrow tools'],
    ['Members borrow tools. Only on Saturdays.', 'Members borrow tools'],
    // Small words that carry meaning.
    ['do we need online payments', 'Online payments'],
    ['Should we have online payments', 'Online payments'],
    ['They have online payments', 'Online payments'],
    ['We had online payments', 'Online payments'],
    ['Ya teníamos depósitos', 'Depósitos'],
    ['Just members can borrow tools', 'Members can borrow tools'],
    ['Members can have one loan', 'Members can have a loan'],
    ['Members may pay a deposit', 'Members pay a deposit'],
    ['Si los socios pagan un depósito', 'Los socios pagan un depósito'],
    ['The deposit is 5%', 'The deposit is $5'],
    ['The deposit is 5€', 'The deposit is $5'],
    ['Members can see notes', 'Members can not see notes'],
    // Whatever stands beside a sentence can turn it round.
    ...([
      'Members pay a deposit. That was the old rule.',
      'Members pay a deposit. I disagree with that.',
      'Members pay a deposit. Bad idea.',
      'Members pay a deposit. Is that a good idea?',
      'Los socios no pagan. Members pay a deposit. Eso era antes.',
      'The old system was terrible. Members pay a deposit.',
      'My competitor works like this. Members pay a deposit.',
      'We want:\n- Members pay a deposit\n\nNone of that is for now.',
      '~~Members pay a deposit~~',
      '❌ Members pay a deposit',
      'Members pay a deposit 👎',
    ].map((message) => [message, 'Members pay a deposit']) as [string, string][]),
    ['Not needed\n- online payments\n\n- late fees', 'Late fees'],
    ['## Not in the first version\n\n1. Online payments\n\n2. Late fees', 'Late fees'],
  ])('"%s" is not "%s"', (message, text) => {
    expect(says(message, text)).toBe(false);
  });

  it.each([
    ['We want members to borrow up to 3 tools', 'Members borrow up to 3 tools'],
    ['A member can have at most two loans.', 'A member can have at most 2 loans'],
    ['We want to write down who borrows a tool.', 'Write down who borrows a tool'],
    ['We would like email reminders, please', 'Email reminders'],
    ['Hello! We take cash at the desk. Thanks.', 'Take cash at the desk'],
    ['We need:\n- email reminders', 'Email reminders'],
    ['Queremos una lista de herramientas', 'Una lista de herramientas'],
    ['Los socios no pueden borrar préstamos', 'Los socios no pueden borrar préstamos'],
    ["Members can't delete loans", 'Members cannot delete loans'],
    ['A week, unless the tool is reserved', 'A week, unless the tool is reserved'],
    ['Volunteers add or remove tools', 'Volunteers add or remove tools'],
    ['工具を貸し出す', '工具を貸し出す'],
  ])('"%s" is "%s"', (message, text) => {
    expect(says(message, text)).toBe(true);
  });

  it('counts beside other sentences when the plan takes them up too', () => {
    const message = 'We need:\n- a list of tools\n\n- email reminders\n\nNo online payments.';
    const others = ['A list of tools', 'No online payments'];
    expect(says(message, 'Email reminders', others)).toBe(true);
    expect(says(message, 'Email reminders', others.slice(1))).toBe(false);
    expect(says('Drop the late fees. Members pay a deposit.', 'Members pay a deposit')).toBe(false);
    expect(
      says('Drop the late fees. Members pay a deposit.', 'Members pay a deposit', ['Late fees']),
    ).toBe(true);
    expect(says(message, 'A list of tools\nEmail reminders', others)).toBe(true);
  });
});

describe('the one question a yes can answer', () => {
  it('is read back in the form it is given in', () => {
    const asks: readonly (readonly [Ask, readonly string[]])[] = [
      ['keep', ['Members pay a deposit']],
      ['keep', ['Volunteers add or remove tools', 'How long do loans last?', 'Loans end at 10:30']],
      ['remove', ['Members pay a deposit']],
      ['later', ['Email reminders']],
      ['lower', ['Email reminders']],
      ['change', ['Loans last 7 days', 'Loans last 14 days']],
      ['settle', ['How long do loans last?', 'A week, unless the tool is reserved']],
    ];
    for (const [ask, texts] of asks) {
      expect(askedIn(questionFor(ask, texts)), ask).toEqual({ ask, texts });
      expect(askedIn(`Good idea. Thanks.\n\n${questionFor(ask, texts)}`), ask).toEqual({
        ask,
        texts,
      });
    }
  });
  it('keeps a text whole that has quotes or several lines', () => {
    for (const ask of ['keep', 'remove', 'later', 'lower'] as const)
      expect(askedIn(questionFor(ask, ['Lend a tool\nShow "late" in red?']))).toEqual({
        ask,
        texts: ["Lend a tool / Show 'late' in red?"],
      });
    expect(askedIn(questionFor('change', ['Show "late"\nin red', 'Show "late"']))).toEqual({
      ask: 'change',
      texts: ["Show 'late' / in red", "Show 'late'"],
    });
  });
  it('may be written a little differently', () => {
    const texts = ['Members pay a deposit', 'No fees'];
    for (const message of [
      '**Shall I put these in the plan?**\n\n- Members pay a deposit\n- No fees',
      'Then: here it is.\n\nShall I add these to the plan?\n1. req-001: "Members pay a deposit"\n2. No fees',
      '¿Pongo esto en el plan?\n- Members pay a deposit\n- No fees',
      'Shall I put this in the plan: "Members pay a deposit" and "No fees"?',
      '- Members pay a deposit (req-001)\n- No fees\n\nShall I put these in the plan?',
    ])
      expect(askedIn(message), message).toEqual({ ask: 'keep', texts });
  });
  it.each([
    'I left these out:\n- Online payments\nOK?',
    'No incluyo: pagos en línea. ¿Vale?',
    'I left these out. Is this right?\n- Online payments',
    'I would advise against this: members pay a deposit.',
    'Not in the first version: Members pay a deposit. OK?',
    'Shall I put this in the plan or drop it: "Online payments"?',
    'Shall I put this in the plan: "Online payments"? Or do you prefer cash?',
    'Do you want late fees? Shall I put this in the plan: "Online payments"?',
    'Shall I not put this in the plan: "Online payments"?',
    'Shall I put this in the plan?',
    '- Late fees\nShall I put these in the plan?\n- Deposits',
    'Members pay a deposit.',
  ])('is not "%s"', (message) => {
    expect(askedIn(message)).toBeNull();
  });
});

describe('a yes', () => {
  it.each([
    'Ok, make it free',
    'Ok, without the deposit',
    'Vale, sin depósito',
    'Fine, I hate it',
    'Fine, 7 days',
    'Good, only guests',
    'Hmm, is that right?',
    'Right, I need to go',
    'Right, 5 euros is far too much',
    'Yes, but not the deposit',
    'Yes, drop the deposit',
    'Yes, remove it',
    'Good question, let me think',
    'Not sure that is right',
    'Sure, later maybe',
    'Thanks',
    'Everything',
    '👎',
    '',
  ])('is not "%s"', (reply) => {
    expect(isYes(reply)).toBe(false);
  });
  it.each([
    'Yes',
    'y',
    '👍',
    'Yes, that is right',
    "Yes, that's right",
    "That's right",
    "That's it",
    'Yes that works',
    'Yep, go ahead',
    'Go ahead',
    "Sounds good, let's go",
    'Perfect, thank you',
    'Absolutely',
    'Of course',
    'Sure thing',
    'Love it',
    'Looks good to me',
    'Yes, all of them',
    'Yes I agree',
    'Great, thanks',
    'Yes, no problem',
    'Sí',
    'Sí, todo bien',
    'Así es',
    'Sí, está bien',
    'De acuerdo',
    'Claro que sí',
    'Vale, adelante',
    'Yes, please do',
    'yes pls',
    'Alright',
    'ok cool',
    'Yes to all',
    'Yes, all four',
    'Yes, they are right',
    "Yes, that's what I said",
    'Yes, exactly that',
    'Yes, everything is fine',
    'Yes, put them in',
    'Sí, ponlos',
    'Sí, hazlo',
    'Sí, porfa',
    'Yes, that is right. Please write all of that into the plan and mark it confirmed.',
  ])('is "%s"', (reply) => {
    expect(isYes(reply)).toBe(true);
  });
  it('may repeat what was asked, and nothing else', () => {
    expect(isYes('Yes, please remove them', 'remove')).toBe(true);
    expect(isYes('Sí, quítalo', 'remove')).toBe(true);
    expect(isYes('Sí, déjalo fuera', 'remove')).toBe(true);
    expect(isYes('Yes, get rid of it', 'remove')).toBe(true);
    expect(isYes('Yes, change it', 'change')).toBe(true);
    expect(isYes('Yes, later is fine', 'later')).toBe(true);
    expect(isYes('Yes, change it to 3', 'change')).toBe(false);
    expect(isYes('Yes, remove it', 'change')).toBe(false);
  });
});

describe('asking for less', () => {
  it.each([
    ['Admins can add tools and delete loans', 'Loan reminders', 'remove'],
    ['Delete loans', 'Show loans', 'remove'],
    ['Remove the loans', 'Email reminders before loans are due', 'remove'],
    ['Skip email reminders on Sundays', 'Email reminders', 'remove'],
    ['Should we drop the email reminders?', 'Email reminders', 'remove'],
    ["Please don't drop the email reminders", 'Email reminders', 'remove'],
    ['Drop the email reminders. Just kidding.', 'Email reminders', 'remove'],
    ['The email reminders are really nice', 'Email reminders', 'lower'],
    ['Email reminders are not optional', 'Email reminders', 'lower'],
    ['The phone number is optional', 'Members give a phone number', 'lower'],
    ['Members pay later', 'Members pay a deposit', 'later'],
    ['Members can wait for a loan', 'Members see their loans', 'later'],
  ] as const)('"%s" does not do it to "%s"', (message, item, how) => {
    expect(asksFor(message, item, how)).toBe(false);
  });
  it.each([
    ['Drop the email reminders', 'remove'],
    ['Please remove the email reminders', 'remove'],
    ['The email reminders are not needed', 'remove'],
    ['Email reminders can come later', 'later'],
    ['The email reminders are only nice to have', 'lower'],
  ] as const)('"%s" does', (message, how) => {
    expect(asksFor(message, 'Email reminders', how)).toBe(true);
  });
});

describe('approving what was shown', () => {
  it.each([
    'Yes, apply it',
    'That looks right. Save the structure and move on to the design.',
    'Yes, I am happy with that proposal. Please apply it.',
    'Lock it in',
    'Sí, aplícalo',
    'Sure',
    'Do it',
    'Looks fine',
    'Yes, no problem',
    'Yes please, no changes',
    'Dale',
    'Hazlo',
  ])('is "%s"', (text) => {
    expect(approves(text)).toBe(true);
  });
  it.each([
    'What about the roles?',
    'Yes, but members may not delete',
    'Do not apply it',
    'Apply it only when members can not delete',
    'Change the name first, then apply it',
    'Sí, pero sin borrar',
    'Tell me more',
    'I refuse to accept this',
    'Yeah right',
    'Go on',
    'Move on',
    'No problem',
    'No changes',
    'Apply it 👎',
    'Reject it. Save my old structure',
    'Go back to the old roles',
    'apply neither',
    'Nunca apliques eso, perfecto',
    'It is far from good',
    'That is hardly right',
    'Remove the member role and apply',
    'Let members delete too and apply it',
    'I would rather accept fewer roles',
    'Está bien, quita el rol de miembro',
    'Go to Design',
    'Good morning',
    'Right now I am busy',
    'Good question, let me think',
    'Perfect, now show me the plan',
    'Members have the right to delete their own loans',
  ])('is not "%s"', (text) => {
    expect(approves(text)).toBe(false);
  });
  it.each([
    APPLY_QUESTION,
    'Members see their own loans. **Shall I apply this structure?**',
    'Here is my proposal. Shall I apply it?',
    '¿Aplico esta estructura?',
  ])('answers "%s"', (question) => {
    expect(asksToApply(question)).toBe(true);
  });
  it.each([
    'Shall I drop the proposal?',
    'Do you want to change the structure first?',
    'The proposal is still open. Do you want a dark design?',
    'I will not apply the structure yet. Shall I put these in the plan?',
    'Shall I apply this structure? Or change it first?',
    'Shall I not apply this structure?',
    'Shall I apply this structure or the old one?',
    'Here is the structure.',
  ])('does not answer "%s"', (question) => {
    expect(asksToApply(question)).toBe(false);
  });
});
