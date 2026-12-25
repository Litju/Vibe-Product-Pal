import type { ProductPalPersistenceV1 } from '@vibeproductpal/contracts';
import {
  askedIn,
  asksFor,
  inCommon,
  isYes,
  sameText,
  saysAll,
  type Ask,
  type Weakening,
} from './said';

/**
 * Checks what Product Pal says the person said against what the person really wrote.
 *
 * The model marks its own homework otherwise. Something is the person's when they said it in
 * these words, or gave a plain yes to the question that shows them. See said.ts for how strict. All
 * the rest stays Product Pal's proposal until they agree to it.
 */
export interface PersonWords {
  /** The person's messages, oldest first. */
  readonly messages: readonly { readonly id: string; readonly text: string }[];
  /** The message being answered now, when it is in the conversation. */
  readonly current?: { readonly id: string; readonly text: string };
  /** What Product Pal said just before that message, so "yes" has something to mean. */
  readonly answered?: string;
}
export type { Weakening };

export const normalizedText = (text: string): string =>
  (
    text
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).join(' ');

const contains = (message: string, quote: string): boolean => {
  const said = ` ${normalizedText(message)} `;
  const parts = quote
    .split(/\.{3,}|…/u)
    .map(normalizedText)
    .filter((part) => part !== '');
  return parts.length > 0 && parts.every((part) => said.includes(` ${part} `));
};

/** Whether two texts talk about the same thing at all. */
export const sharesWords = (left: string, right: string): boolean => inCommon(left, right) > 0;

export const doesNotKnow = (text: string): boolean =>
  /\b(?:(?:do not|don t|dont) (?:really |actually )?know|no idea|not (?:really |quite )?sure|no (?:lo )?se|ni idea|no estoy segur[oa])\b/u.test(
    normalizedText(text),
  );

export const personWordsFrom = (
  memory: ProductPalPersistenceV1 | undefined,
  currentId: string | undefined,
): PersonWords => {
  const turns = [...(memory?.conversation ?? [])].sort(
    (left, right) => left.sequence - right.sequence,
  );
  const position = turns.findIndex(({ actor, turnId }) => actor === 'user' && turnId === currentId);
  const current = turns[position];
  const answered = turns.slice(0, Math.max(0, position)).reverse()[0];
  return {
    messages: turns
      .filter(({ actor }) => actor === 'user')
      .map(({ turnId, content }) => ({ id: turnId, text: content })),
    ...(current === undefined ? {} : { current: { id: current.turnId, text: current.content } }),
    ...(answered?.actor === 'product-pal' ? { answered: answered.content } : {}),
  };
};

export interface FoundQuote {
  readonly quote: string;
  readonly messageId: string;
  /** The whole message the quote is from. What it supports is judged by this, not by the part. */
  readonly message: string;
}

/** Whether the message with this id says the text, and nothing they wrote later takes it back. */
const saidInMessage = (person: PersonWords, id: string, text: string): boolean => {
  const texts = person.messages.map((message) => message.text);
  const at = person.messages.findIndex((message) => message.id === id);
  return (
    at >= 0 &&
    saysAll({ about: texts[at]!, before: texts.slice(0, at), after: texts.slice(at + 1) }, text)
  );
};
/** A plain yes to the one question that Product Pal asked, about exactly these texts. */
const saidYesTo = (
  { current, answered }: PersonWords,
  ask: Ask,
  texts: readonly string[],
): boolean => {
  if (current === undefined || answered === undefined) return false;
  const asked = askedIn(answered);
  if (asked === null || asked.ask !== ask || !isYes(current.text, ask)) return false;
  return ask === 'change' || ask === 'settle'
    ? texts.length === asked.texts.length &&
        texts.every((text, index) => sameText(text, asked.texts[index]!))
    : texts.every((text) => asked.texts.some((entry) => sameText(entry, text)));
};

/** The person's words behind a new text, or null when they never said it. */
export const wordsBehind = (
  person: PersonWords,
  text: string,
  said: string | undefined,
): FoundQuote | null => {
  const message =
    said === undefined
      ? undefined
      : [...person.messages]
          .reverse()
          .find(
            ({ id, text: written }) => contains(written, said) && saidInMessage(person, id, text),
          );
  if (said !== undefined && message !== undefined)
    return { quote: said.trim(), messageId: message.id, message: message.text };
  const { current } = person;
  return current !== undefined && saidYesTo(person, 'keep', [text])
    ? { quote: current.text.trim().slice(0, 200), messageId: current.id, message: current.text }
    : null;
};
/** Whether the person said this in any message, without a quote that names one. */
export const saidAnywhere = (person: PersonWords, text: string): boolean =>
  saidYesTo(person, 'keep', [text]) ||
  person.messages.some(({ id }) => saidInMessage(person, id, text));

/**
 * The person's words that change something already on record. They must come after it was
 * written: words from before cannot be about it, unless both happen in the message being
 * answered now.
 */
export const wordsSince = (
  person: PersonWords,
  recordedIn: string | undefined,
  said: string | undefined,
): FoundQuote | null => {
  if (said === undefined) return null;
  const { messages, current } = person;
  const written = messages.findIndex(({ id }) => id === recordedIn);
  const later =
    written < 0 || recordedIn === current?.id
      ? current === undefined
        ? []
        : [current]
      : messages.slice(written + 1);
  const message = [...later].reverse().find((candidate) => contains(candidate.text, said));
  return message === undefined
    ? null
    : { quote: said.trim(), messageId: message.id, message: message.text };
};

/** Whether the words found say this text, or are the yes to the question that showed it. */
export const stands = (person: PersonWords, found: FoundQuote, text: string): boolean =>
  saidInMessage(person, found.messageId, text) ||
  (found.messageId === person.current?.id && saidYesTo(person, 'keep', [text]));

/**
 * Whether the person put the new text in the place of the old one: they agreed to that change, or
 * wrote the new text and it is plainly about the same thing.
 */
export const replaces = (
  person: PersonWords,
  found: FoundQuote,
  before: string,
  next: string,
): boolean =>
  (found.messageId === person.current?.id && saidYesTo(person, 'change', [before, next])) ||
  (saidInMessage(person, found.messageId, next) &&
    inCommon(before, next) * 2 >= Math.min(inCommon(before, before), inCommon(next, next)) &&
    inCommon(before, next) > 0);

/** Whether the person answered this question with this text. */
export const settles = (
  person: PersonWords,
  found: FoundQuote,
  question: string,
  answer: string,
): boolean =>
  saidInMessage(person, found.messageId, answer) ||
  (found.messageId === person.current?.id && saidYesTo(person, 'settle', [question, answer]));

/** Whether their words are about this item, for a change that takes nothing away from it. */
export const speaksOf = ({ message }: FoundQuote, item: string): boolean =>
  sharesWords(message, item);

/**
 * Whether the person asked for something of theirs to go, to wait or to matter less. Speaking of
 * it is not enough: the words name it in full, or are a yes to the question that did.
 */
export const asksTo = (
  person: PersonWords,
  found: FoundQuote,
  item: string,
  how: Weakening,
): boolean =>
  asksFor(found.message, item, how) ||
  (found.messageId === person.current?.id && saidYesTo(person, how, [item]));
