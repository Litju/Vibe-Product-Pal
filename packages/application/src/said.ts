/**
 * Whether somebody's words say a text, and nothing but it.
 *
 * Nothing here understands a sentence, so nothing here takes one apart. There are two ways for a
 * text to be the person's: a whole sentence of theirs is that text, or they gave a plain yes to a
 * question in a fixed form that shows it word for word. Every other wording is a proposal. That is
 * the safe way to be wrong, because the plan has buttons to confirm, edit and remove, and Product
 * Pal is told the exact question to ask.
 */
const NUMBERS = new Map(
  [
    'zero cero',
    '',
    'two dos',
    'three tres',
    'four cuatro',
    'five cinco',
    'six seis',
    'seven siete',
    'eight ocho',
    'nine nueve',
    'ten diez',
    'eleven once',
    'twelve doce',
  ].flatMap((names, value) => names.split(' ').map((name) => [name, String(value)] as const)),
);

/** Contractions written out, with and without the apostrophe, so that a "not" is never hidden. */
const spelledOut = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’`´]/gu, "'")
    .replace(/\bcan(?:'t|t|not)\b/gu, 'can not')
    .replace(/\bwon'?t\b/gu, 'will not')
    .replace(
      /\b(do|does|did|is|are|was|were|has|have|had|should|would|could|must)n'?t\b/gu,
      '$1 not',
    )
    .replace(/(?<=\d)[ ,.'](?=\d{3}(?!\d))/gu, '')
    .replace(/(?<=\d),(?=\d)/gu, '.');

/** Words, numbers with their decimals, signs that carry meaning, and writing without spaces. */
export const tokensOf = (text: string): readonly string[] =>
  (
    spelledOut(text)
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .match(
        /\d+(?:\.\d+)?|[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}]|[\p{L}\p{N}]+|[%<>≤≥=+]|\p{Sc}|(?<![\p{L}\p{N}])-(?=\d)|(?<=\d)[/:](?=\d)/gu,
      ) ?? []
  ).map((word) => NUMBERS.get(word) ?? word.replace(/^0+(?=\d)/u, ''));

const wordsOf = (text: string): string => tokensOf(text).join(' ');
const words = (list: string): ReadonlySet<string> => new Set(list.split(/\s+/u).filter(Boolean));

const ARTICLES = words('a an the el la los las');
const plain = (tokens: string): string =>
  tokens
    .split(' ')
    .filter((word) => !ARTICLES.has(word))
    .join(' ');

/** What may stand before a wish without changing it: "we need", "the app should". */
const GREETING =
  /^(?:(?:so|and|also|well|then|ok|okay|yes|please|hello|hi|y|tambien|entonces|pues|hola|por favor) )+/u;
const WISH =
  /^(?:(?:we|i) (?:also )?(?:need|want|would like|d like|must have|should have) |(?:the )?(?:app|system) (?:should|must) |there (?:should|must) be |(?:tambien )?(?:necesitamos|necesito|queremos|quiero|quisieramos|quisiera) (?:que )?|(?:we|i) )/u;
const CLOSING = /(?: (?:please|thanks|thank you|too|also|por favor|gracias|tambien))+$/u;

/** A sentence that asks, also without its question mark. */
const ASKS = words(`do does did should shall can could would will may might is are was were has have
  what how who which why when where if whether que como quien cual cuanto cuando donde podemos
  puedo podria deberia deberiamos debemos si`);
/** A sentence that opens with one of these may take back, or limit, the one before it. */
const TAKES_BACK = words(`no not nope nah never actually just kidding joking scrap forget wait wrong
  sorry instead nevermind except unless but only however though although if when until maybe perhaps
  or later cancel drop remove ignore false lol jk hmm mejor pero salvo excepto solo
  solamente nunca espera perdon olvida olvidalo broma si cuando hasta quizas aunque o y tampoco`);
/** Anywhere in a later message, these may be about anything said before. */
const CHANGES_MIND = words(`no not never actually scrap forget wait wrong instead nevermind except
  unless only but cancel drop remove ignore change make kidding mind longer less more mejor pero
  salvo solo nunca olvida olvidalo cambia cambialo quita ponlo broma`);

const BULLET = /^\s*(?:[-*•–]|\d+[.)])\s+/u;
/** Headings under which a list is what they want. */
const WANTED =
  /^(?:(?:we|i) (?:need|want|would like|must have)|(?:the )?(?:app|system) (?:should|must)(?: have)?|(?:the )?(?:requirements|features|must haves)|necesitamos|necesito|queremos|quiero|(?:los )?requisitos)$/u;

interface Statement {
  readonly text: string;
  /** Stands under a line that may govern it, such as "Not needed:". */
  readonly governed: boolean;
  readonly bullet: boolean;
}

/** Sentences and list entries. Commas, colons and "but" never end one. */
const statementsIn = (message: string): readonly Statement[] => {
  // A line that goes on in lower case is the same sentence.
  const lines = message
    .replace(/([^\s.!?:;])[ \t]*\n(?!\s*(?:[-*•–]|\d+[.)])\s)[ \t]*(?=\p{Ll})/gu, '$1 ')
    .split('\n');
  const found: Statement[] = [];
  let head: string | null = null;
  let under = false;
  for (const line of lines) {
    if (line.trim() === '') {
      if (under) head = null;
      continue;
    }
    const bullet = BULLET.test(line);
    const governs = head !== null && !WANTED.test(wordsOf(head));
    const governed = head !== null && (bullet || !/[.!?]\s*$/u.test(head)) && governs;
    if (head !== null) under = true;
    for (const text of line.replace(BULLET, '').split(/(?<=[.!?])\s+/u))
      if (/[\p{L}\p{N}]/u.test(text)) found.push({ text: text.trim(), governed, bullet });
    if (!bullet && !governed) {
      head = line;
      under = false;
    }
  }
  return found;
};

const isQuestion = (text: string): boolean =>
  /\?/u.test(text) || ASKS.has(wordsOf(text).replace(GREETING, '').split(' ')[0]!);

/** The sentences of a message that assert something and are not taken back by the next one. */
const assertionsIn = (message: string): readonly { words: string; bare: string }[] => {
  const all = statementsIn(message);
  return all.flatMap(({ text, governed, bullet }, index) => {
    const next = all[index + 1];
    if (governed || isQuestion(text) || /:\s*$/u.test(text)) return [];
    if (next !== undefined) {
      const after = tokensOf(next.text.replace(/^(?:and|y)\s+/iu, ''));
      // "No accounts" as an entry of the same list is an entry. "No" alone is not.
      const entry = bullet && next.bullet && after.length > 2;
      if (!entry && TAKES_BACK.has(after[0] ?? '')) return [];
    }
    const spoken = wordsOf(text).replace(GREETING, '').replace(CLOSING, '');
    const bare = spoken.replace(WISH, '');
    // "I tell you what I hate. Online payments." Two words after a sentence say nothing alone.
    if (index > 0 && !bullet && bare === spoken && spoken.split(' ').length < 3) return [];
    return [{ words: spoken, bare }];
  });
};

const saysText = (message: string, text: string): boolean => {
  const wanted = plain(wordsOf(text));
  return (
    wanted !== '' &&
    assertionsIn(message).some(({ words: spoken, bare }) =>
      // "We want members to pay" is "members pay".
      [spoken, bare, ...(bare === spoken ? [] : [bare.replace(/^((?:\S+ ){0,3})to /u, '$1')])].some(
        (form) => plain(form) === wanted,
      ),
    )
  );
};

/** One form for "loan" and "loans". Short words are left alone: "notes" is not "not". */
const root = (word: string): string =>
  word.length < 5 || /\d/u.test(word) ? word : word.replace(/(?:es|s|e)$/u, '');
const NO_SUBJECT =
  words(`a an the of to in on at by for from with and or we i you they it he she our
  my your us me them this that these those there here is are was were be been do does did can could
  will would shall should may might must have has had need want like so then well just very really
  also too please thanks yes no not ok okay know think see mean guess honestly app system make
  el la los las lo un una de del al en por para con y o que se es son su sus mi nos si no como mas
  saber creo quiero queremos necesitamos puede pueden debe deben`);
/** Content words two texts share, whatever their order. */
export const inCommon = (left: string, right: string): number => {
  const other = new Set(tokensOf(right).map(root));
  return new Set(
    tokensOf(left)
      .filter((word) => !NO_SUBJECT.has(word))
      .map(root)
      .filter((word) => other.has(word)),
  ).size;
};

export interface Spoken {
  /** The message the claim is about, and what the same person wrote before and after it. */
  readonly about: string;
  readonly before?: readonly string[];
  readonly after?: readonly string[];
}

/** Whether a later message leaves this sentence as it was. */
const leaves = (message: string, part: string): boolean =>
  saysText(message, part) ||
  (inCommon(message, part) === 0 &&
    // "I do not know" answers a question and takes nothing back.
    !wordsOf(message)
      .replace(/^(?:i do not know|no lo se|no se|not sure)\b/u, '')
      .split(' ')
      .some((word) => CHANGES_MIND.has(word)));

/**
 * Whether a text is what the person said. Each sentence of it has to be a sentence of theirs, at
 * least one in the message the claim is about, and nothing they wrote later may touch it.
 */
export const saysAll = ({ about, before = [], after = [] }: Spoken, text: string): boolean => {
  const messages = [...before, about, ...after];
  const parts = text.split(/(?<=[.!?])\s+|\n+/u).filter((part) => /[\p{L}\p{N}]/u.test(part));
  const upheld = (part: string, at: number) =>
    saysText(messages[at]!, part) &&
    messages.slice(at + 1).every((message) => leaves(message, part));
  return (
    parts.some((part) => upheld(part, before.length)) &&
    parts.every((part) => messages.some((_message, at) => at <= before.length && upheld(part, at)))
  );
};

/** What a change does to something they asked for. */
export type Weakening = 'remove' | 'later' | 'lower';
/** What Product Pal can ask in one question. */
export type Ask = 'keep' | 'change' | 'settle' | Weakening;

const MAY = '(?:so |then |ok )?(?:shall|should|may|can) i ';
/** The whole question besides the texts it shows. A choice or a condition in it does not fit. */
const QUESTIONS: Readonly<Record<Ask, RegExp>> = {
  keep: new RegExp(
    `^(?:${MAY}(?:put|add|keep|record|save|write) (?:this|these|it|them)? ?(?:in|into|to) (?:the|your) (?:plan|brief)|(?:pongo|anado|guardo|apunto) (?:esto|estos|estas) en (?:el|tu) (?:plan|brief))$`,
    'u',
  ),
  remove: new RegExp(
    `^(?:${MAY}(?:remove|drop|delete) (?:this|these)? ?from (?:the|your) plan|(?:quito|elimino) (?:esto|estos|estas) del plan)$`,
    'u',
  ),
  later: new RegExp(
    `^(?:${MAY}move (?:this|these)? ?to a later version|(?:dejo|paso) (?:esto|estos|estas) (?:para|a) una version posterior)$`,
    'u',
  ),
  lower: new RegExp(
    `^(?:${MAY}make (?:this|these)? ?optional|(?:dejo|marco) (?:esto|estos|estas) como opcional(?:es)?)$`,
    'u',
  ),
  change: new RegExp(`^(?:${MAY}change § to §|cambio § por §)$`, 'u'),
  settle: new RegExp(`^(?:${MAY}settle § with §|resuelvo § con §)$`, 'u'),
};

/** The question to ask, in the only form a yes is taken for. */
export const questionFor = (ask: Ask, texts: readonly string[]): string => {
  const quoted = texts.map((text) => `"${text}"`);
  if (ask === 'change') return `Shall I change ${quoted.join(' to ')}?`;
  if (ask === 'settle') return `Shall I settle ${quoted.join(' with ')}?`;
  const form = {
    keep: 'Shall I put this in the plan',
    remove: 'Shall I remove this from the plan',
    later: 'Shall I move this to a later version',
    lower: 'Shall I make this optional',
  }[ask];
  return texts.length === 1 && !/["“”«»\n]/u.test(texts[0]!)
    ? `${form}: ${quoted[0]}?`
    : `${form}?\n${texts.map((text) => `- ${text}`).join('\n')}`;
};

export interface Asked {
  readonly ask: Ask;
  readonly texts: readonly string[];
}

const shown = (entry: string): string =>
  entry
    .replace(BULLET, '')
    .replace(/^[a-z]+-\d{3}\s*[:—–-]\s*/iu, '')
    .trim()
    .replace(/^["“«]([^"“”«»]*)["”»][.,;]?$/u, '$1');

/**
 * What a message asked, when it asked one thing, in a form above. The texts stand in quotes in the
 * question, after its colon, or in the list right below it.
 */
export const askedIn = (message: string): Asked | null => {
  const lines = message.replace(/\*\*|__|`/gu, '').split('\n');
  const texts: string[] = [];
  const masked = lines.map((line) =>
    BULLET.test(line)
      ? line
      : line.replace(
          /["“«]([^"“”«»]+)["”»]/gu,
          (_all, text: string) => `⟦${texts.push(text) - 1}⟧`,
        ),
  );
  const at = masked.findIndex((line) => line.includes('?'));
  if (at < 0) return null;
  let end = at + 1;
  while (end < lines.length && (lines[end]!.trim() === '' || BULLET.test(lines[end]!))) end += 1;
  const rest = [...masked.slice(at + 1, end).filter((l) => !BULLET.test(l)), ...masked.slice(end)];
  // Two questions, or one inside a list above it: nobody can tell which one a yes answers.
  if (rest.some((line) => line.includes('?')) || masked[at]!.split('?').length !== 2) return null;
  if (BULLET.test(lines[at]!) || !/\?\s*$/u.test(masked[at]!)) return null;
  const sentence = masked[at]!.split(/(?<=[.!])\s+/u)
    .at(-1)!
    .replace(/^[\s¿]+|\?\s*$/gu, '');
  const [form, ...inline] = sentence.split(/:\s+/u);
  const marks = [...sentence.matchAll(/⟦(\d+)⟧/gu)].map(([, index]) => texts[Number(index)]!);
  const wordsIn = (text: string) =>
    text.split(/⟦\d+⟧/u).map(wordsOf).join(' § ').replace(/\s+/gu, ' ').trim();
  const pair = (['change', 'settle'] as const).find((ask) =>
    QUESTIONS[ask].test(wordsIn(sentence)),
  );
  if (pair !== undefined) return { ask: pair, texts: marks };
  const kind = (['keep', 'remove', 'later', 'lower'] as const).find((ask) =>
    QUESTIONS[ask].test(wordsIn(form!).replace(/ ?§ ?/u, ' ')),
  );
  if (kind === undefined) return null;
  const listed = lines
    .slice(at + 1, end)
    .filter((line) => BULLET.test(line))
    .map(shown);
  const after = inline.join(': ');
  const direct =
    marks.length > 0
      ? /^(?:⟦\d+⟧(?:,? and |, )?)*$/u.test(after)
        ? marks
        : []
      : after === ''
        ? []
        : [after];
  if (after !== '' && direct.length === 0) return null;
  const all = [...direct, ...listed];
  return all.length === 0 ? null : { ask: kind, texts: all };
};
/** Whether two texts are the same but for capitals, signs of punctuation and accents. */
export const sameText = (left: string, right: string): boolean =>
  wordsOf(left) !== '' && wordsOf(left) === wordsOf(right);

const YES =
  /(?<!\S)(?:yes|yeah|yep|yup|y|ok|okay|correct|exactly|agreed|i agree|approved|confirmed|i confirm|perfect|absolutely|definitely|of course|sure(?: thing)?|(?:(?:that|it|this|all)(?: is| s)? |all )?(?:right|correct|fine|good|great|perfect)|(?:that|it|this) (?:works|looks (?:good|great|right|fine))|(?:looks|sounds) (?:good|great|right|fine)(?: to me)?|go ahead|do it|(?:i )?love it|that(?: is| s) it|si|claro(?: que si)?|vale|correcto|exacto|exactamente|perfecto|de acuerdo|asi es|(?:todo |esta )(?:bien|correcto)|adelante|dale|por supuesto|confirmo|confirmado)(?!\S)/gu;
/** What may come with a yes: thanks, "all of them", and asking for the next step. */
const WITH_YES =
  /(?<!\S)(?:please|thanks|thank you|gracias|por favor|and|y|then|now|ahora|all of (?:it|them|that|this)|both|everything|todo|no (?:problem|worries|hay problema)|let s go(?: on)?|(?:go|move) on(?: to the (?:next step|structure|system|design))?|next|(?:write|save|add|put|record|keep) (?:all of )?(?:it|them|that|this|these|everything)(?: (?:in|into|to) the (?:plan|brief))?|guardalo|ponlo|apuntalo)(?!\S)/gu;
const DOES: Readonly<Record<Ask, RegExp | null>> = {
  keep: null,
  change: /(?<!\S)(?:change (?:it|them|that)|cambialo|cambiala)(?!\S)/gu,
  settle: null,
  remove:
    /(?<!\S)(?:(?:remove|drop|delete) (?:it|them|that|this)|quitalos?|quitalas?|eliminalos?)(?!\S)/gu,
  later: /(?<!\S)(?:move (?:it|them|that)|later is (?:fine|ok|okay|good)|mas adelante)(?!\S)/gu,
  lower: /(?<!\S)(?:make (?:it|them|that) optional|optional is (?:fine|ok|okay|good))(?!\S)/gu,
};
/** Whether a message is a plain yes: when all agreement is taken out, nothing is left. */
export const isYes = (text: string, ask: Ask = 'keep'): boolean => {
  if (/\?/u.test(text)) return false;
  if (/^[\s👍✅👌🏻-🏿\uFE0F]+$/u.test(text) && /[👍✅👌]/u.test(text)) return true;
  const spoken = wordsOf(text);
  const doing = DOES[ask] === null ? spoken : spoken.replace(DOES[ask], ' ');
  const rest = doing
    .replace(/\bmark (?:it|them|that) (?:as )?confirmed\b/u, ' and ')
    .replace(YES, ' ');
  return rest !== doing && rest.replace(WITH_YES, ' ').trim() === '';
};

const DROP = '(?:drop|remove|delete|skip|cut|forget|quita|elimina|olvida)';
const BE = '(?:is|are|can be|son|es)';
/** The few whole sentences that take something away, with the item in full between them. */
const LESS: Readonly<Record<Weakening, readonly (readonly [string, string])[]>> = {
  remove: [
    [`${DROP} `, ''],
    ['', ` ${BE} not needed`],
    ['', ` ${BE} no longer needed`],
    ['', ' no (?:hace falta|hacen falta)'],
  ],
  later: [
    ['(?:postpone|aplaza) ', ''],
    ['move ', ' to (?:later|a later version)'],
    ['', ' can (?:come|wait until) later'],
    ['', ' (?:puede|pueden) (?:esperar|venir despues)'],
  ],
  lower: [
    ['', ` ${BE} optional`],
    ['', ` ${BE} (?:only )?nice to have`],
    ['', ` ${BE} opcional(?:es)?`],
  ],
};
const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&');

/** Whether a sentence of theirs names the item in full and asks for less of it. */
export const asksFor = (message: string, item: string, how: Weakening): boolean => {
  const name = literal(plain(wordsOf(item)));
  return (
    name !== '' &&
    assertionsIn(message).some(({ words: spoken }) =>
      LESS[how].some(([before, after]) =>
        new RegExp(`^${before}${name}${after}$`, 'u').test(plain(spoken)),
      ),
    )
  );
};
