import type { ProductPalPersistenceV1 } from '@vibeproductpal/contracts';
import {
  agreedText,
  asksFor,
  inCommon,
  isYes,
  saysAll,
  tokensOf,
  type Spoken,
  type Weakening,
} from './said';

/**
 * Checks what Product Pal says the person said against what the person really wrote.
 *
 * The model marks its own homework otherwise. Something is the person's when they said it in
 * these words, or gave a plain yes to a message that did. See said.ts for how strict that is. All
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

/** What stands on record already, or was asked: words of it need no new proof. */
type Known = NonNullable<Spoken['known']>;

/** Whether the message with this id says the text, and nothing they wrote later takes it back. */
const saidInMessage = (person: PersonWords, id: string, text: string, known: Known = []) => {
  const texts = person.messages.map((message) => message.text);
  const at = person.messages.findIndex((message) => message.id === id);
  return (
    at >= 0 &&
    saysAll(
      { about: texts[at]!, before: texts.slice(0, at), after: texts.slice(at + 1), known },
      text,
    )
  );
};
const saysYes = ({ current, answered }: PersonWords): boolean =>
  current !== undefined && answered !== undefined && isYes(current.text, answered);
/** A plain yes to a message that had this text, word for word. */
const saidYesTo = (person: PersonWords, text: string, known: Known = []): boolean =>
  saysYes(person) &&
  saysAll({ about: agreedText(person.answered ?? ''), known, asked: true }, text);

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
  return current !== undefined && saidYesTo(person, text)
    ? { quote: current.text.trim().slice(0, 200), messageId: current.id, message: current.text }
    : null;
};
/** Whether the person said this in any message, without a quote that names one. */
export const saidAnywhere = (person: PersonWords, text: string): boolean =>
  saidYesTo(person, text) || person.messages.some(({ id }) => saidInMessage(person, id, text));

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

/** Whether the words found say this text, or are the yes to a message that had it. */
export const stands = (
  person: PersonWords,
  found: FoundQuote,
  text: string,
  known: Known = [],
): boolean =>
  saidInMessage(person, found.messageId, text, known) ||
  (found.messageId === person.current?.id && saidYesTo(person, text, known));

/** Whether their words are about this item, for a change that takes nothing away from it. */
export const speaksOf = ({ quote, message }: FoundQuote, item: string): boolean =>
  sharesWords(message, item) && (sharesWords(quote, item) || tokensOf(quote).length >= 3);

/**
 * Whether the person asked for something of theirs to go, to wait or to matter less. Speaking of
 * it is not enough. The words must say so about it, or be a yes to a message that said so.
 */
export const asksTo = (
  person: PersonWords,
  found: FoundQuote,
  item: string,
  how: Weakening,
): boolean =>
  asksFor(found.message, item, how) ||
  (found.messageId === person.current?.id &&
    saysYes(person) &&
    asksFor(agreedText(person.answered ?? ''), item, how, true));
