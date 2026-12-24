import { describe, expect, it } from 'vitest';
import {
  agrees,
  doesNotKnow,
  sharesWords,
  wordsBehind,
  wordsSince,
  type PersonWords,
} from '../src';

const talk = (messages: readonly string[], answered?: string): PersonWords => {
  const list = messages.map((text, index) => ({ id: `m${index + 1}`, text }));
  const current = list.at(-1);
  return {
    messages: list,
    ...(current === undefined ? {} : { current }),
    ...(answered === undefined ? {} : { answered }),
  };
};

describe('what the person said', () => {
  it('finds a quote whatever its case, accents and punctuation', () => {
    const person = talk(['Nadie sabe quién tiene la escalera; ¡es un lío!']);
    expect(
      wordsBehind(person, 'Saber quién tiene cada escalera', 'quien tiene la ESCALERA'),
    ).toMatchObject({ quote: 'quien tiene la ESCALERA', messageId: 'm1' });
  });

  it('refuses an invented quote, half a word, and a real quote about something else', () => {
    const person = talk(['We lend ladders. The garage is cold.']);
    expect(wordsBehind(person, 'Lend ladders to members', 'we rent ladders')).toBeNull();
    expect(wordsBehind(person, 'Lend ladders', 'end ladders')).toBeNull();
    expect(wordsBehind(person, 'Members pay by card', 'The garage is cold')).toBeNull();
    expect(wordsBehind(person, 'Lend ladders', undefined)).toBeNull();
  });

  it('accepts a quote with the middle left out', () => {
    const person = talk(['We lend ladders, drills and saws to the whole street']);
    expect(wordsBehind(person, 'Lend ladders', 'We lend ladders ... the whole street')).not.toBe(
      null,
    );
  });

  it('works for writing without spaces', () => {
    expect(sharesWords('工具を貸し出す', '工具の一覧')).toBe(true);
    expect(sharesWords('工具を貸し出す', '予約')).toBe(false);
  });

  it('ties a plain yes to what was just said, and to nothing else', () => {
    const person = talk(
      ['Something for tools', 'Yes, exactly'],
      'So volunteers see overdue tools in red?',
    );
    expect(wordsBehind(person, 'Volunteers see overdue tools in red', undefined)?.messageId).toBe(
      'm2',
    );
    expect(wordsBehind(person, 'Borrowers pay a deposit', undefined)).toBeNull();
  });

  it('only lets words from after an item was written change it', () => {
    const person = talk(['Loans last 7 days', 'Thanks', 'Make it 14 days']);
    expect(wordsSince(person, 'm1', 'Make it 14 days')?.messageId).toBe('m3');
    expect(wordsSince(person, 'm1', 'Loans last 7 days')).toBeNull();
    expect(wordsSince(person, 'm3', 'Make it 14 days')?.messageId).toBe('m3');
    // Written in the workspace, so there is no message to count from: only the latest one counts.
    expect(wordsSince(person, 'web-command', 'Thanks')).toBeNull();
    expect(wordsSince(person, 'web-command', '14 days')?.messageId).toBe('m3');
  });

  it('tells a yes from a no and from not knowing', () => {
    for (const yes of ['Yes, that is right', 'ok do it', 'Sí, perfecto', 'That looks good'])
      expect(agrees(yes), yes).toBe(true);
    for (const no of ['No, that is not right', 'Hmm', 'Not sure that is right', ''])
      expect(agrees(no), no).toBe(false);
    for (const unknown of ["I don't know", 'no idea', 'Not really sure', 'No lo sé', 'ni idea'])
      expect(doesNotKnow(unknown), unknown).toBe(true);
    expect(doesNotKnow('I know what I want')).toBe(false);
  });
});
