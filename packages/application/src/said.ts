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
const BULLET = /^\s*(?:[-*•–]|\d+[.)])\s+/u;
/** Headings under which a list is what they want. */
const WANTED =
  /^(?:(?:we|i) (?:need|want|would like|must have)|(?:the )?(?:app|system) (?:should|must)(?: have)?|(?:the )?(?:requirements|features|must haves)|necesitamos|necesito|queremos|quiero|(?:los )?requisitos)$/u;

/** Sentences and list entries. Commas, colons and "but" never end one. */
const sentencesIn = (message: string): readonly string[] =>
  message
    // A line that goes on in lower case is the same sentence.
    .replace(/([^\s.!?:;])[ \t]*\n(?!\s*(?:[-*•–]|\d+[.)])\s)[ \t]*(?=\p{Ll})/gu, '$1 ')
    .split('\n')
    .flatMap((line) => line.replace(BULLET, '').split(/(?<=[.!?])\s+/u))
    .map((text) => text.trim())
    .filter((text) => /[\p{L}\p{N}]/u.test(text));

const isQuestion = (text: string): boolean =>
  /\?/u.test(text) || ASKS.has(wordsOf(text).replace(GREETING, '').split(' ')[0]!);
const COURTESY = /^(?:hello|hi|hola|thanks|thank you|gracias|yes|ok|okay|please|por favor)$/u;

/** The ways to read one sentence: as it stands, and without the wish in front of it. */
const formsOf = (sentence: string): readonly string[] => {
  const spoken = wordsOf(sentence).replace(GREETING, '').replace(CLOSING, '');
  const bare = spoken.replace(WISH, '');
  // "We want members to pay" is "members pay".
  const verb = bare === spoken ? bare : bare.replace(/^((?:\S+ ){0,3})to /u, '$1');
  return [spoken, bare, verb].map(plain);
};

/**
 * The sentences of a message, or none when it says anything that the plan does not take up. A
 * heading, a doubt or a second thought beside a sentence can turn it round, and there is no list
 * of all the ways to do that. So every sentence has to be one of the texts on record or in the
 * same call, or name one of them as something to drop, postpone or leave optional.
 */
const assertionsIn = (message: string, beside: readonly string[]): readonly string[] => {
  // A sign can turn a sentence round as well, so only the friendly ones may stand beside it.
  if (/~~|[✗✘]/u.test(message)) return [];
  if (/\p{Extended_Pictographic}/u.test(message.replace(/[👍✅👌🙂😊🙏©®™]/gu, ''))) return [];
  // "Not needed:" and what stands right above a list speak about the list, whoever recorded them.
  const lines = message.split('\n').filter((line) => line.trim() !== '');
  const heads = lines.filter(
    (line, index) =>
      /:\s*$/u.test(line) || (!BULLET.test(line) && BULLET.test(lines[index + 1] ?? '')),
  );
  if (heads.some((line) => !WANTED.test(wordsOf(line)) && !COURTESY.test(wordsOf(line)))) return [];
  const texts = beside.flatMap((text) => [text, ...sentencesIn(text)]);
  const known = new Set(texts.map((text) => plain(wordsOf(text))));
  const sentences = sentencesIn(message);
  const taken = (sentence: string): boolean =>
    !isQuestion(sentence) &&
    (COURTESY.test(wordsOf(sentence)) ||
      WANTED.test(wordsOf(sentence)) ||
      formsOf(sentence).some((form) => known.has(form)) ||
      texts.some((text) => WEAKENINGS.some((how) => namesAsLess(sentence, text, how))));
  return sentences.length > 0 && sentences.every(taken) ? sentences : [];
};

/** Whether a text is what this message says: each sentence of it is a sentence of the message. */
export const says = (message: string, text: string, beside: readonly string[] = []): boolean => {
  const said = assertionsIn(message, [text, ...beside]).map(formsOf);
  const dropped = (part: string) =>
    sentencesIn(message).some((sentence) =>
      WEAKENINGS.some((how) => namesAsLess(sentence, part, how)),
    );
  const holds = (part: string) => {
    const wanted = plain(wordsOf(part));
    return wanted !== '' && !dropped(part) && said.some((forms) => forms.includes(wanted));
  };
  const parts = sentencesIn(text);
  return holds(text) || (parts.length > 0 && parts.every(holds));
};

/** Whether a message shows this text, word for word. */
export const shows = (message: string, text: string): boolean =>
  wordsOf(text) !== '' && ` ${wordsOf(message)} `.includes(` ${wordsOf(text)} `);

/** What a change does to something they asked for. */
export type Weakening = 'remove' | 'later' | 'lower';
const WEAKENINGS: readonly Weakening[] = ['remove', 'later', 'lower'];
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
    `^(?:${MAY}(?:remove|drop|delete) (?:this|these)? ?from (?:the|your) plan|${MAY}leave (?:this|these) out(?: of (?:the|your) plan)?|(?:quito|elimino) (?:esto|estos|estas) del plan|(?:dejo) (?:esto|estos|estas) fuera(?: del plan)?)$`,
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

/** A text on one line and without the quotes that mark where it ends. */
const oneLine = (text: string): string =>
  text
    .trim()
    .replace(/\s*\n+\s*/gu, ' / ')
    .replace(/["“”«»]/gu, "'");
/** The question to ask, in the only form a yes is taken for. */
export const questionFor = (ask: Ask, texts: readonly string[]): string => {
  const quoted = texts.map((text) => `"${oneLine(text)}"`);
  if (ask === 'change') return `Shall I change ${quoted.join(' to ')}?`;
  if (ask === 'settle') return `Shall I settle ${quoted.join(' with ')}?`;
  const form = {
    keep: 'Shall I put this in the plan',
    remove: 'Shall I leave this out of the plan',
    later: 'Shall I move this to a later version',
    lower: 'Shall I make this optional',
  }[ask];
  return texts.length === 1
    ? `${form}: ${quoted[0]}?`
    : `${form}?\n${texts.map((text) => `- ${oneLine(text)}`).join('\n')}`;
};

export interface Asked {
  readonly ask: Ask;
  readonly texts: readonly string[];
}

const shown = (entry: string): string =>
  entry
    .replace(BULLET, '')
    .replace(/^[a-z]+-\d{3}\s*[:—–-]\s*|\s*\([a-z]+-\d{3}\)\s*$/giu, '')
    .trim()
    .replace(/^["“«]([^"“”«»]*)["”»][.,;]?$/u, '$1');

/**
 * What a message asked, when it asked one thing, in a form above. The texts stand in quotes in the
 * question, after its colon, or in the list right below or above it.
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
  const at = masked.findIndex((line) => !BULLET.test(line) && line.includes('?'));
  if (at < 0) return null;
  let end = at + 1;
  while (end < lines.length && (lines[end]!.trim() === '' || BULLET.test(lines[end]!))) end += 1;
  const rest = [...masked.slice(at + 1, end).filter((l) => !BULLET.test(l)), ...masked.slice(end)];
  // Two questions: nobody can tell which one a yes answers.
  if (rest.some((line) => line.includes('?')) || masked[at]!.split('?').length !== 2) return null;
  if (!/\?\s*$/u.test(masked[at]!)) return null;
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
  let start = at;
  while (start > 0 && (lines[start - 1]!.trim() === '' || BULLET.test(lines[start - 1]!)))
    start -= 1;
  const bulletsIn = (from: number, to: number) =>
    lines
      .slice(from, to)
      .filter((line) => BULLET.test(line))
      .map(shown);
  const below = bulletsIn(at + 1, end);
  const above = bulletsIn(start, at);
  // A list on both sides: nobody can tell which one it is about.
  if (above.length > 0 && below.length > 0) return null;
  const listed = below.length > 0 || inline.length > 0 ? below : above;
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
  /(?<!\S)(?:yes|yeah|yep|yup|y|ok|okay|alright|all right|they are (?:right|correct|fine)|that(?: is| s) what i (?:said|meant|want)|exactly (?:that|this)|everything is (?:right|correct|fine|good)|correct|exactly|agreed|i agree|approved|confirmed|i confirm|perfect|absolutely|definitely|of course|sure(?: thing)?|(?:(?:that|it|this|all)(?: is| s)? |all )?(?:right|correct|fine|good|great|perfect)|(?:that|it|this) (?:works|looks (?:good|great|right|fine))|(?:looks|sounds) (?:good|great|right|fine)(?: to me)?|go ahead|do it|(?:i )?love it|that(?: is| s) it|si|claro(?: que si)?|vale|correcto|exacto|exactamente|perfecto|de acuerdo|asi es|(?:todo |esta )(?:bien|correcto)|adelante|dale|hazlo|por supuesto|confirmo|confirmado)(?!\S)/gu;
/** What may come with a yes: thanks, "all of them", and asking for the next step. */
const WITH_YES =
  /(?<!\S)(?:please(?: do)?|pls|cool|thanks|thank you|gracias|por favor|porfa|and|these|to all|all (?:\d+|of these)|todos|todas|y|then|now|ahora|all of (?:it|them|that|this)|both|everything|todo|no (?:problem|worries|hay problema)|put (?:it|them) in(?! the)|let s go(?: on)?|(?:go|move) on(?: to the (?:next step|structure|system|design))?|next|(?:write|save|add|put|record|keep) (?:all of )?(?:it|them|that|this|these|everything)(?: (?:in|into|to) the (?:plan|brief))?|guardal[oa]s?|ponl[oa]s?|apuntal[oa]s?)(?!\S)/gu;
const DOES: Readonly<Record<Ask, RegExp | null>> = {
  keep: null,
  change: /(?<!\S)(?:change (?:it|them|that)|cambialo|cambiala)(?!\S)/gu,
  settle: null,
  remove:
    /(?<!\S)(?:(?:remove|drop|delete) (?:it|them|that|this)|take (?:it|them) out|leave (?:it|them|that) out|get rid of (?:it|them|that)|dejal[oa]s? fuera|quitalos?|quitalas?|eliminalos?)(?!\S)/gu,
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

/** Asking for the shown structure to be applied, and for the step after it. */
const APPLY =
  /(?<!\S)(?:(?:apply|save|accept|approve|use) (?:(?:the|this|that) (?:structure|system|architecture|proposal)|it|that|this)|i (?:accept|approve)(?: it| that| this)?|lock it in|save and continue|i am happy with (?:(?:the|that|this) (?:structure|proposal)|it|that|this)|do it|aplical[oa]|aplica (?:la estructura|la propuesta)|guardal[oa]|lo apruebo|la apruebo|apruebo|acepto)(?!\S)/gu;
/** What may stand beside a yes and is none by itself. */
const BESIDE_YES =
  /(?<!\S)(?:(?:and )?(?:move|go) on(?: to the (?:design|next step))?|no (?:problem|changes))(?!\S)/gu;
/**
 * Whether a message approves a structure that was shown and says nothing else at all. Every other
 * wording leaves the Apply button, so a misread sentence never decides who may do what.
 */
export const approves = (text: string): boolean => {
  const rest = wordsOf(text)
    .replace(/(?<!\S)i m(?!\S)/gu, 'i am')
    .replace(APPLY, ' yes ')
    .replace(BESIDE_YES, ' ');
  const signs = text.replace(/[👍✅👌🙂😊🙏🏻-🏿]/gu, '');
  return !/\?|\p{Extended_Pictographic}/u.test(signs) && !/^yeah right$/u.test(rest) && isYes(rest);
};

/** "Shall I apply this structure?", and nothing else that a yes could answer. */
const ASKS_TO_APPLY =
  /^(?:(?:so|then|ok) )?(?:(?:shall|should|may|can) i|do you want me to) (?:apply|save|use) (?:it|this|that|(?:the|this|that) (?:structure|system|architecture|proposal))(?: now)?$|^(?:(?:aplico|guardo) (?:la|esta) (?:estructura|propuesta)|la (?:aplico|guardo))$/u;
export const APPLY_QUESTION = 'Shall I apply this structure?';
/** Whether the only question in a message is whether to apply the structure it speaks of. */
export const asksToApply = (message: string): boolean => {
  const questions = message
    .replace(/\*\*|__|`/gu, '')
    .split(/(?<=[.!?:])\s+|\n+/u)
    .filter((sentence) => sentence.includes('?'));
  return questions.length === 1 && ASKS_TO_APPLY.test(wordsOf(questions[0]!));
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

/** Whether a sentence names the item in full and asks for less of it. */
const namesAsLess = (sentence: string, item: string, how: Weakening): boolean => {
  const name = literal(plain(wordsOf(item)));
  const spoken = plain(wordsOf(sentence).replace(GREETING, '').replace(CLOSING, ''));
  return (
    name !== '' &&
    LESS[how].some(([before, after]) => new RegExp(`^${before}${name}${after}$`, 'u').test(spoken))
  );
};
/** Whether this message asks for less of the item, and says nothing else that is not taken up. */
export const asksFor = (
  message: string,
  item: string,
  how: Weakening,
  beside: readonly string[] = [],
): boolean =>
  assertionsIn(message, [item, ...beside]).some((sentence) => namesAsLess(sentence, item, how));
