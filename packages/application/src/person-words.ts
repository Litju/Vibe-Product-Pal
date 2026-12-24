import type { ProductPalPersistenceV1 } from '@vibeproductpal/contracts';

/**
 * Checks what Product Pal says the person said against what the person really wrote.
 *
 * The model marks its own homework otherwise. The rules are plain word matching, so they can
 * miss a paraphrase; then the item is kept as Product Pal's proposal, which is the safe way to
 * be wrong. They never turn a proposal into the person's words.
 */
export interface PersonWords {
  /** The person's messages, oldest first. */
  readonly messages: readonly { readonly id: string; readonly text: string }[];
  /** The message being answered now, when it is in the conversation. */
  readonly current?: { readonly id: string; readonly text: string };
  /** What Product Pal said just before that message, so "yes" has something to mean. */
  readonly answered?: string;
}

const words = (text: string): readonly string[] =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

const COMMON = new Set(
  (
    'about also been being could does each every from have into just like made make more most ' +
    'must need only other over should some such than that them then there they this user users ' +
    'very want wants what when where which while will with without would your ' +
    'algo cada como con cual cuando debe desde donde ellos esta este esto hace hasta mas muy ' +
    'nada para pero poder porque puede quien quiero sobre solo tiene tienen todo todos una unos'
  ).split(' '),
);
/** Words worth comparing, cut short so that "loan" and "loans" meet. */
const stems = (text: string): ReadonlySet<string> =>
  new Set(
    words(text).flatMap((word) => {
      // Scripts without spaces: compare pairs of characters.
      if (/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}]/u.test(word))
        return [...word].slice(1).map((char, index) => [...word][index]! + char);
      if (/^\d+$/u.test(word)) return [word];
      return word.length < 4 || COMMON.has(word) ? [] : [word.slice(0, 4)];
    }),
  );

export const normalizedText = (text: string): string => words(text).join(' ');

const contains = (message: string, quote: string): boolean => {
  const said = ` ${normalizedText(message)} `;
  const parts = quote
    .split(/\.{3,}|…/u)
    .map(normalizedText)
    .filter((part) => part !== '');
  return parts.length > 0 && parts.every((part) => said.includes(` ${part} `));
};

/** Whether two texts talk about the same thing at all. */
export const sharesWords = (left: string, right: string): boolean => {
  const other = stems(right);
  return [...stems(left)].some((stem) => other.has(stem));
};

/** Whether most of what the text says is in the source. */
export const covers = (source: string, text: string): boolean => {
  const wanted = [...stems(text)];
  const has = stems(source);
  return wanted.length > 0 && wanted.filter((stem) => has.has(stem)).length >= wanted.length * 0.6;
};

/** Whether a message is about the difference between two versions, not only about their subject. */
export const speaksOfChange = (message: string, before: string, after: string): boolean => {
  const [was, is, said] = [stems(before), stems(after), stems(message)];
  const added = [...is].filter((stem) => !was.has(stem));
  const dropped = [...was].filter((stem) => !is.has(stem));
  return (added.length > 0 ? added : dropped).some((stem) => said.has(stem));
};

const AGREEMENT = new Set(
  (
    'yes yeah yep yup ok okay right correct exactly agreed agree sure good great perfect fine ' +
    'confirm confirmed approve approved happy si vale claro correcto exacto exactamente ' +
    'perfecto bien confirmo confirmado acuerdo adelante dale genial'
  ).split(' '),
);
/** Any of these makes an answer more than a plain yes, whatever else it says. */
const REFUSAL = new Set(
  (
    'no nope not nah never none neither nor don doesn didn isn aren wasn won wouldn shouldn can ' +
    'cannot couldn disagree disagreed wrong incorrect instead rather except unless but however ' +
    'nunca tampoco incorrecto incorrecta mal pero sino excepto salvo'
  )
    .split(' ')
    .filter((word) => word !== 'can'),
);
/**
 * A plain yes, and nothing that takes part of it back. "Yes, but not the deposit" is not one: it
 * may agree to something, but nobody can tell to what, so it confirms nothing by itself.
 */
export const agrees = (text: string): boolean => {
  const all = words(text);
  return (
    !doesNotKnow(text) &&
    !all.some((word) => REFUSAL.has(word)) &&
    all.slice(0, 8).some((word) => AGREEMENT.has(word))
  );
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

export interface FoundQuote {
  readonly quote: string;
  readonly messageId: string;
  /** The whole message the quote is from. What it supports is judged by this, not by the part. */
  readonly message: string;
}

/** The person's words behind a new text, or null when they never said it. */
export const wordsBehind = (
  person: PersonWords,
  text: string,
  said: string | undefined,
): FoundQuote | null => {
  if (said !== undefined && sharesWords(said, text)) {
    const message = [...person.messages]
      .reverse()
      .find((candidate) => contains(candidate.text, said) && covers(candidate.text, text));
    if (message !== undefined)
      return { quote: said.trim(), messageId: message.id, message: message.text };
  }
  const { current, answered } = person;
  // They answered "yes" to a message that already said this.
  return current !== undefined &&
    answered !== undefined &&
    agrees(current.text) &&
    covers(answered, text)
    ? {
        quote: current.text.trim().slice(0, 200),
        messageId: current.id,
        message: current.text,
      }
    : null;
};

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

/**
 * Whether the person agreed to exactly this: a plain yes now, to a message from Product Pal that
 * already said it. A yes to something else, or to nothing in particular, is not agreement to it.
 */
export const agreedTo = (person: PersonWords, quote: string, text: string): boolean =>
  agrees(person.current?.text ?? '') && agrees(quote) && covers(person.answered ?? '', text);

/** Whether their words are about this item, for a change that says nothing new, such as removing it. */
export const speaksOf = ({ quote, message }: FoundQuote, item: string): boolean =>
  sharesWords(message, item) && (sharesWords(quote, item) || words(quote).length >= 3);
