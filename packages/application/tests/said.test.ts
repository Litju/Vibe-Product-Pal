import { describe, expect, it } from 'vitest';
import { asksFor, isYes, saysAll } from '../src/said';

const says = (about: string, text: string) => saysAll({ about }, text);

/** Cases of two independent reviews, and others of the same kinds. */
describe('what somebody said', () => {
  it.each([
    ['Loans last seven days', 'Loans last thirty days'],
    ['Loans last fifteen days', 'Loans last twenty days'],
    ['Los préstamos duran quince días', 'Los préstamos duran treinta días'],
    ['Loans last a week', 'Loans last a month'],
    ['Loans cost 1.5 euros', 'Loans cost 5 euros'],
    ['Members can have 2 loans for 30 days', 'Members can have 30 loans for 2 days'],
    ['We allow at least 2 loans per member', 'We allow at most 2 loans per member'],
    ['Loans end before noon', 'Loans end after noon'],
    ['Avoid online payments', 'Online payments'],
    ['I hate online payments', 'Online payments'],
    ['Online payments are out of the question', 'Online payments'],
    ['Members cant delete loans', 'Members can delete loans'],
    ['Evitar pagos en línea', 'Pagos en línea'],
    ['Los pagos en línea quedan prohibidos', 'Pagos en línea'],
    ['Should we take online payments?', 'Take online payments'],
    ['My competitor takes online payments', 'Take online payments'],
    ['Teachers can delete loans', 'Librarians can delete loans'],
    ['We do not want late fees, deposits and fines', 'Deposits'],
    ['I hate late fees, deposits and fines', 'Deposits'],
    ['Members borrow tools, only on Sundays', 'Members borrow tools'],
    ['Members borrow tools if the desk is open', 'Members borrow tools'],
    ['We lend tools to members of the club', 'We lend tools to members'],
    ['Nobody may see the notes', 'See the notes'],
    ['Loans last 7 days', 'Loans last 7 days, and guests pay a deposit'],
    ['工具を貸し出さない', '工具を貸し出す'],
  ])('"%s" is not "%s"', (message, text) => {
    expect(says(message, text)).toBe(false);
  });

  it.each([
    ['We want members to borrow up to 3 tools', 'Members borrow up to 3 tools'],
    ['A member can have at most two loans.', 'A member can have at most 2 loans'],
    ['We would like email reminders, please', 'Email reminders'],
    ['No online payments please. We take cash at the desk.', 'No online payments'],
    ['No online payments please. We take cash at the desk.', 'Take cash at the desk'],
    ['No accounts, everyone shares one phone', 'No accounts'],
    ['We take cash but not cards', 'Take cash'],
    ['We lend ladders, drills and saws', 'Lend ladders'],
    ['The limit is 1,000 euros', 'A limit of 1000 euros'],
    ['Queremos una lista de herramientas', 'Lista de herramientas'],
    ['Los socios no pueden borrar préstamos', 'Los socios no pueden borrar préstamos'],
    ["Members can't delete loans", 'Members cannot delete loans'],
    ['工具を貸し出す', '工具を貸し出す'],
  ])('"%s" is "%s"', (message, text) => {
    expect(says(message, text)).toBe(true);
  });

  it('takes the last word on a subject', () => {
    const text = 'Members keep tools for 7 days';
    expect(saysAll({ about: text, after: ['No wait, 14 days'] }, text)).toBe(false);
    expect(saysAll({ about: text, after: ['Thanks'] }, text)).toBe(true);
    expect(
      saysAll(
        { about: 'We take online payments', after: ['Actually no online payments'] },
        'Online payments',
      ),
    ).toBe(false);
  });

  it('lets a short answer change what is on record, and nothing else do so', () => {
    const known = ['A member can have at most 2 loans'];
    const next = 'A member can have at most 9 loans';
    expect(saysAll({ about: 'Make it 9', known }, next)).toBe(true);
    for (const about of [
      'We have 9 members and they love loans',
      'We own 9 ladders and members like them',
      'Should it be 9?',
      'Not 9',
      'Thanks',
    ])
      expect(saysAll({ about, known }, next), about).toBe(false);
    expect(
      saysAll({ about: '10 days', known: ['How long does a loan last?'] }, 'A loan lasts 10 days'),
    ).toBe(true);
  });
});

describe('a yes', () => {
  const answered = 'Members pay a deposit of 5 euros. Is that right?';
  it.each([
    'Ok, make it free',
    'Ok, lending is free',
    'Ok, without the deposit',
    'Vale, sin depósito',
    'Fine, I hate it',
    'Good, only guests',
    'Hmm, is that right?',
    'Are you sure?',
    'I am happy to hear other options',
    'Right, 5 euros is far too much',
    'Yes, 10 euros',
    'Yes, but not the deposit',
    'Good question, let me think',
    'Not sure that is right',
    'Drop the deposit',
    '',
  ])('is not "%s"', (reply) => {
    expect(isYes(reply, answered)).toBe(false);
  });
  it.each([
    'Yes',
    'Yes, that is right',
    'Yes, exactly',
    'That looks good',
    'Great, thanks',
    'Yes, no problem',
    'Sí, perfecto',
    'Vale, adelante',
    'Yes, members pay the deposit',
    'Yes, that is right. Please write all of that into the plan and mark it confirmed.',
  ])('is "%s"', (reply) => {
    expect(isYes(reply, answered)).toBe(true);
  });
  it('may repeat what was proposed', () => {
    expect(isYes('Yes, please remove them', 'Shall I remove the reminders?')).toBe(true);
    expect(isYes('Yes, later is fine', 'Shall the reminders come later?')).toBe(true);
    expect(isYes('Yes, change it to 3', 'Shall I change the limit?')).toBe(false);
  });
});

describe('asking for less', () => {
  const item = 'Email reminders before loans are due';
  it.each([
    'Can you add a page to cancel loans?',
    'Please add a button to delete loans that are done',
    'Remove the loans of a member who leaves',
    'Remove the loans',
    'People forget to return loans, so the email reminders matter',
    'Skip email reminders on Sundays',
    'Send no email reminders to guests',
    'Should we drop the email reminders?',
    "Please don't drop the email reminders",
    'The email reminders must not arrive late',
    'I love the email reminders',
  ])('is not "%s"', (message) => {
    expect(asksFor(message, item, 'remove')).toBe(false);
  });
  it.each([
    'Drop the email reminders',
    'Please remove the reminders for good',
    "We don't need email reminders",
    'No email reminders after all',
    'The email reminders are not part of it',
  ])('is "%s"', (message) => {
    expect(asksFor(message, item, 'remove')).toBe(true);
  });
  it('tells later and less important from the same words elsewhere', () => {
    expect(asksFor('Email reminders can come later', item, 'later')).toBe(true);
    expect(asksFor('Send a second email reminder later in the week', item, 'later')).toBe(false);
    expect(asksFor('Send the email reminders two days later', item, 'later')).toBe(false);
    expect(asksFor('The email reminders are only nice to have', item, 'lower')).toBe(true);
    expect(asksFor('Email reminders are not optional', item, 'lower')).toBe(false);
    expect(asksFor('Members can cancel a booking', 'Members can book a room', 'remove')).toBe(
      false,
    );
    expect(asksFor('Quita los recordatorios', 'Recordatorios por correo', 'remove')).toBe(true);
  });
});
