import type { ProductPalPersistenceV1 } from '@vibeproductpal/contracts';
import {
  approves,
  askedIn,
  asksFor,
  isYes,
  sameText,
  says,
  shows,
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
  /** What the plan holds and what this call adds. Every sentence of theirs has to be in it. */
  readonly beside?: readonly string[];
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

/**
 * Whether the message being answered now approves a structure: it is the first one since that was
 * proposed, or answers a message that asked about it, and it says nothing but yes.
 */
export const approvesStructure = (
  { messages, current, answered = '' }: PersonWords,
  proposedFor: string | undefined,
): boolean => {
  if (current === undefined || !approves(current.text)) return false;
  const before = messages[messages.findIndex(({ id }) => id === current.id) - 1];
  return (
    (proposedFor !== undefined && before?.id === proposedFor) ||
    /\b(?:apply|structure|proposal|architecture|aplico|aplique|estructura|propuesta)\b[^?]*\?/iu.test(
      answered,
    )
  );
};

export interface FoundQuote {
  readonly quote: string;
  readonly messageId: string;
  /** The whole message the quote is from. What it supports is judged by this, not by the part. */
  readonly message: string;
}

/** Only the message being answered counts. Later ones could have taken back what an earlier said. */
const saysNow = ({ current, beside }: PersonWords, text: string): boolean =>
  current !== undefined && says(current.text, text, beside);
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
  ask: Ask = 'keep',
): FoundQuote | null => {
  const { current } = person;
  if (current === undefined) return null;
  const quote =
    ask === 'keep' && said !== undefined && contains(current.text, said) && saysNow(person, text)
      ? said.trim()
      : saidYesTo(person, ask, [text])
        ? current.text.trim().slice(0, 200)
        : null;
  return quote === null ? null : { quote, messageId: current.id, message: current.text };
};
/** Whether the person says this now, without a quote that names the words. */
export const saysNowOrAgrees = (person: PersonWords, text: string): boolean =>
  saidYesTo(person, 'keep', [text]) || saysNow(person, text);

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

/** "I will ask my wife" is a reply and no answer. */
const leavesOpen = (text: string): boolean =>
  doesNotKnow(text) ||
  /\b(?:i ll|i will|let me|ask|check|think|you (?:decide|choose|tell)|up to you|your call|no preference|not decided|undecided|tomorrow|whatever|either|any|skip|pass|later|next|good question|depends|maybe|perhaps|voy a|pregunto|preguntar|decide|decides|elige|lo que|cualquiera|luego|despues|depende|quizas|paso|buena pregunta)\b/u.test(
    normalizedText(text),
  );

const isCurrent = (person: PersonWords, found: FoundQuote): boolean =>
  found.messageId === person.current?.id;

/** Whether the words found say this text, or are the yes to the question that showed it. */
export const stands = (person: PersonWords, found: FoundQuote, text: string): boolean =>
  isCurrent(person, found) && saysNowOrAgrees(person, text);

/**
 * Whether the person agreed to put the new text in the place of the old one. A new sentence of
 * theirs is a new rule. Only they know whether it replaces another one that is alike.
 */
export const replaces = (person: PersonWords, before: string, next: string): boolean =>
  saidYesTo(person, 'change', [before, next]);

/**
 * Whether the person answered this question with this text: by a yes to exactly that, by the side
 * they named in full, or in the reply to a message that asked it.
 */
export const settles = (
  person: PersonWords,
  found: FoundQuote,
  { question, sides }: { readonly question: string; readonly sides?: readonly string[] },
  answer: string,
): boolean =>
  isCurrent(person, found) &&
  (saidYesTo(person, 'settle', [question, answer]) ||
    (saysNow(person, answer) &&
      (sides === undefined
        ? // With two questions in the message, nobody can tell which one was answered.
          (person.answered ?? '').split('?').length === 2 &&
          shows(person.answered!, question) &&
          !leavesOpen(answer)
        : sides.some((side) => sameText(side, answer)))));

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
  isCurrent(person, found) &&
  (asksFor(found.message, item, how, person.beside) || saidYesTo(person, how, [item]));
