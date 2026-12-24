import type { ProductPalPersistenceV1 } from '@vibeproductpal/contracts';

/**
 * Checks what Product Pal says the person said against what the person really wrote.
 *
 * The model marks its own homework otherwise. The rules are plain word matching. They are strict
 * about what a changed meaning hides in: numbers, a "no", and who may do something. So they miss
 * many a paraphrase; then the item is kept as Product Pal's proposal, which is the safe way to be
 * wrong. They cannot understand a sentence, so the plan shows the quote behind each item.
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
const NUMBER_WORDS = new Map(
  (
    'two dos,three tres,four cuatro,five cinco,six seis,seven siete,eight ocho,nine nueve,' +
    'ten diez,eleven once,twelve doce'
  )
    .split(',')
    .flatMap((names, index) => names.split(' ').map((name) => [name, String(index + 2)] as const)),
);
/** The same number written another way is the same number: "1,000" and 1000, "two" and 2. */
const withDigits = (text: string): string =>
  words(text.replace(/(?<=\d)[,.'\u00a0 ](?=\d{3}(?!\d))/gu, ''))
    .map((word) => NUMBER_WORDS.get(word) ?? word)
    .join(' ');
const numbers = (text: string): readonly string[] =>
  (withDigits(text).match(/\d+/gu) ?? []).map((digits) => digits.replace(/^0+(?=\d)/u, ''));

/** Words worth comparing, cut short so that "loan" and "loans" meet. */
const stems = (text: string): ReadonlySet<string> =>
  new Set(
    words(withDigits(text)).flatMap((word) => {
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

/** Who may do something. Another one of these is another rule, however alike the rest is. */
const WHO = new Set(
  (
    'admi mana memb user gues visi staf empl owne clie cust volu team lead ever anyo some publ ' +
    'boss teac stud pati doct supe usua miem clie empl todo cual'
  ).split(' '),
);
const NOT =
  /\b(?:no|not|never|none|neither|nor|cannot|without|except|unless|exclud\w*|t|nunca|jamas|tampoco|ningun[oa]?|sin|(?:nobody|no one|nadie) (?:can|may|should|must|is|gets?|puede|debe))\b/u;
const denies = (text: string): boolean => NOT.test(normalizedText(text));

/** Sentences, and the halves around a "but". A "no" at the start of an answer stands alone. */
const statementsIn = (text: string): readonly string[] =>
  text
    .split(/[.!?;:](?=\s|$)|\n+|\b(?:but|pero|sino)\b/iu)
    .map((part) => part.replace(/^\s*(?:no|nope|yes|ok|okay|si|sí)\s*[,–—-]\s*/iu, '').trim())
    .filter((part) => part !== '');
const shared = (left: ReadonlySet<string>, right: ReadonlySet<string>): number =>
  [...left].filter((stem) => right.has(stem)).length;

/** Whether one source says one part of a text: the same thing, numbers and people, and no "not" more or less. */
const says = (source: string, part: string): boolean => {
  const wanted = stems(part);
  const has = stems(source);
  const missing = [...wanted].filter((stem) => !has.has(stem));
  if (missing.length > wanted.size * 0.4 || missing.some((stem) => WHO.has(stem))) return false;
  const statements = statementsIn(source);
  const most = Math.max(...statements.map((statement) => shared(wanted, stems(statement))));
  const alike = statements.filter((statement) => denies(statement) === denies(part));
  return (
    alike.some((statement) => shared(wanted, stems(statement)) === most) &&
    numbers(part).every((number) => alike.some((statement) => numbers(statement).includes(number)))
  );
};

/**
 * Whether the person's words say a text. Each part of it has to be in one of the sources, and at
 * least one part in the first, which is the message the claim is about.
 */
export const covers = (source: string | readonly string[], text: string): boolean => {
  const [about = '', ...rest] = typeof source === 'string' ? [source] : source;
  const parts = statementsIn(text)
    .flatMap((statement) => statement.split(/,\s/u))
    .filter((part) => stems(part).size > 0);
  return (
    parts.some((part) => says(about, part)) &&
    parts.every((part) => [about, ...rest].some((entry) => says(entry, part)))
  );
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
    'nunca tampoco incorrecto incorrecta mal pero sino excepto salvo ' +
    // These ask for something else, or put the answer off.
    'drop remove skip stop cancel forget delete change later wait think question maybe perhaps ' +
    'depends almost partly quita quitar elimina cambia luego despues espera quizas depende casi'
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

/** What Product Pal said, without questions that offered a choice: a yes picks none of the sides. */
const shownTo = (person: PersonWords): string =>
  (person.answered ?? '')
    .split(/(?<=[.!?])\s+|\n+/u)
    .filter((sentence) => !(/\?\s*$/u.test(sentence) && /\b(?:or|o)\b/iu.test(sentence)))
    .join('\n');
/** Whether their latest message is a plain yes, without a number that was not in the question. */
const saysYes = ({ current, answered }: PersonWords): boolean =>
  current !== undefined &&
  answered !== undefined &&
  agrees(current.text) &&
  numbers(current.text).every((number) => numbers(answered).includes(number));

export interface FoundQuote {
  readonly quote: string;
  readonly messageId: string;
  /** The whole message the quote is from. What it supports is judged by this, not by the part. */
  readonly message: string;
}
const earlier = (person: PersonWords, message: string): readonly string[] => [
  message,
  ...person.messages.map(({ text }) => text).filter((text) => text !== message),
];

/** The person's words behind a new text, or null when they never said it. */
export const wordsBehind = (
  person: PersonWords,
  text: string,
  said: string | undefined,
): FoundQuote | null => {
  if (said !== undefined && sharesWords(said, text)) {
    const message = [...person.messages]
      .reverse()
      .find(
        (candidate) =>
          contains(candidate.text, said) && covers(earlier(person, candidate.text), text),
      );
    if (message !== undefined)
      return { quote: said.trim(), messageId: message.id, message: message.text };
  }
  const { current } = person;
  // They answered "yes" to a message that already said this.
  return current !== undefined && saysYes(person) && covers(shownTo(person), text)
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
  saysYes(person) && agrees(quote) && covers(shownTo(person), text);

/** Whether the message a quote is from says this, together with what they wrote before. */
export const saidIn = (person: PersonWords, found: FoundQuote, text: string): boolean =>
  covers(earlier(person, found.message), text);

/** Whether their words are about this item, for a change that says nothing new, such as removing it. */
export const speaksOf = ({ quote, message }: FoundQuote, item: string): boolean =>
  sharesWords(message, item) && (sharesWords(quote, item) || words(quote).length >= 3);

/** What a change does to something on record, when it sends no new words for it. */
export type Weakening = 'remove' | 'later' | 'lower';
const DROPS =
  /\b(?:drop|remove|delete|skip|cut|scrap|forget|cancel|leave out|take out|get rid|quita\w*|elimina\w*|olvida\w*)\b/u;
const UNWANTED =
  /\b(?:(?:do not|don t|dont|not|no longer|never) (?:really |actually )?(?:need|want|needed|wanted|necessary|required)|not (?:a |any )?part of|out of scope|never mind|no (?:hace falta|necesit\w+|quier\w+))\b/u;
const LATER =
  /(?<!\b(?:minutes?|hours?|days?|weeks?|months?|years?) )\b(?:later|afterwards|eventually|postpone\w*|(?:next|second|future) (?:version|release|phase)|in the future|not (?:now|yet)|luego|despues|mas adelante)\b/u;
const LESS =
  /\b(?:nice to have|optional|if possible|less important|lower priority|not (?:that |so |very )?(?:important|urgent|essential|critical)|not a must|could have|would be nice|opcional|menos importante)\b/u;

const weakens = (statement: string, item: string, how: Weakening): boolean => {
  if (!sharesWords(statement, item)) return false;
  const text = normalizedText(statement);
  if (how === 'later') return LATER.test(text);
  if (how === 'lower') return LESS.test(text);
  if (DROPS.test(text)) return !denies(statement);
  if (UNWANTED.test(text)) return true;
  // "No reminders", "without the reminders": the "no" has to be about the thing itself.
  const subject = [...stems(item)].map((stem) => `${stem}\\p{L}*`).join('|');
  return new RegExp(`\\b(?:no|without|sin) (?:the |any |las? |los )?(?:${subject})`, 'u').test(
    text,
  );
};

/**
 * Whether the person asked for something of theirs to go, to wait or to matter less. Speaking of
 * it is not enough. The words must say so about it, or be a yes to a message that said so.
 */
export const asksTo = (
  person: PersonWords,
  { quote, message }: FoundQuote,
  item: string,
  how: Weakening,
): boolean =>
  statementsIn(message)
    .filter((statement) => contains(statement, quote) || contains(quote, statement))
    .some((statement) => weakens(statement, item, how)) ||
  (saysYes(person) &&
    agrees(quote) &&
    statementsIn(shownTo(person)).some((statement) => weakens(statement, item, how)));
