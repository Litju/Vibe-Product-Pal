/**
 * Whether somebody's words say a text, and nothing but it.
 *
 * Nothing here understands a sentence, so nothing here tries to. A text counts as said when one
 * statement has its words, in their order, and no other word that could change the meaning. Which
 * words cannot is a short list. Every other difference means no, so a paraphrase is not recognised.
 * That is the safe way to be wrong: the text is then shown to the person, who can say yes to it.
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

/** Words, numbers with their decimals, and single signs of writing without spaces. */
export const tokensOf = (text: string): readonly string[] =>
  (
    spelledOut(text)
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .match(
        /\d+(?:\.\d+)?|[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}]|[\p{L}\p{N}]+/gu,
      ) ?? []
  ).map((word) => NUMBERS.get(word) ?? word.replace(/^0+(?=\d)/u, ''));

/** One form for "loan" and "loans", "lend" and "lending". Too short a rest is left alone. */
const root = (word: string): string => {
  if (/\d/u.test(word)) return word;
  const cut = word.replace(/(?<=\p{L}{3})(?:ing|ed|es|s)$/u, '');
  return cut.replace(/(?<=\p{L}{3})e$/u, '');
};
export const same = (left: string, right: string): boolean => root(left) === root(right);
const has = (list: readonly string[], word: string): boolean =>
  list.some((entry) => same(entry, word));

const list = (words: string): ReadonlySet<string> => new Set(words.split(/\s+/u).filter(Boolean));
/** An item may add these to what was said. */
const ARTICLES = list('a an the of el la los las un una unos unas lo de');
/** What was said may have these besides the item: they say how, and never whether or which. */
const FILLER = new Set([
  ...ARTICLES,
  ...list(`i we you they it our my your us me them he she
    please so then well just really very also too and that this these those there here ones one
    want wants wanted need needs would like should must will shall can could may have has had
    be is are was were do does app system actually yes ok okay hello hi thanks to of in for
    nos nosotros yo tu usted ustedes ellos ellas mi tu su sus nuestro nuestra por favor pues
    entonces bueno tambien y que esto eso hay ya queremos quiero necesitamos necesito debe deben
    puede pueden es son ser si hola gracias de en para al del se`),
]);
/** "Make it 14 days" changes what is on record already. */
const CHANGES = list(`make change set now instead better rather
  cambia cambialo pon ponlo hazlo ahora mejor`);
/** A statement with one of these is taken whole or not at all, at least from there on. */
const TURNS = list(`no not never none neither nor without except unless only avoid hate stop against
  dislike refuse forbid forbidden prohibit prohibited ban banned bad if when until maybe perhaps
  nunca jamas tampoco ni ningun ninguna ninguno sin salvo excepto solo solamente evitar evita odio
  prohibir prohibido prohibidos prohibida prohibidas nobody nadie cuando hasta quizas`);

/** Sentences, and the halves around a "but". A "no" or "yes" that opens an answer stands alone. */
export const statementsIn = (text: string): readonly string[] =>
  text
    .split(/(?<=\?)|[.!;:](?=\s|$)|\n+|\b(?:but|pero|sino)\b/iu)
    .map((part) =>
      part
        .replace(/^[\s¿¡*\-–•]*(?:(?:no|nope|yes|yep|ok|okay|si|sí|vale)\s*[,–—]\s*)?/iu, '')
        .trim(),
    )
    .filter((part) => /[\p{L}\p{N}]/u.test(part));

/** The statement, and its parts. With a word that governs others, only the part that has it. */
const readings = (statement: string): readonly (readonly string[])[] => {
  const whole = tokensOf(statement);
  const parts = statement.split(/,\s+|\s+(?:and|y|e)\s+/iu).map(tokensOf);
  if (parts.length === 1) return [whole];
  const turn = parts.findIndex((part) => part.some((word) => TURNS.has(word)));
  // "Only on Sundays" at the end limits what stands before it, and "no fees, deposits" what follows.
  const free = turn < 0 ? parts : [parts[turn]!];
  return [whole, ...free];
};

/** All the words of the item in this order, and besides them only words that change nothing. */
const matches = (
  spoken: readonly string[],
  item: readonly string[],
  known: readonly string[],
): boolean => {
  const passes = (word: string): boolean =>
    FILLER.has(word) || (known.length > 0 && CHANGES.has(word));
  let at = 0;
  let found = 0;
  for (const word of item) {
    const next = spoken.findIndex((candidate, index) => index >= at && same(candidate, word));
    if (next < 0) {
      if (ARTICLES.has(word) || has(known, word)) continue;
      return false;
    }
    if (!spoken.slice(at, next).every(passes)) return false;
    if (!FILLER.has(word)) found += 1;
    at = next + 1;
  }
  return found > 0 && spoken.slice(at).every(passes);
};
const isQuestion = (statement: string): boolean => /\?\s*$/u.test(statement);

/** Whether one message says one part of a text. A question asserts nothing. */
const states = (message: string, part: string, known: readonly string[], asked: boolean) =>
  statementsIn(message)
    .filter((statement) => asked || !isQuestion(statement))
    .some((statement) =>
      readings(statement).some((spoken) => matches(spoken, tokensOf(part), known)),
    );

export interface Spoken {
  /** The message the claim is about, and what the same person wrote before and after it. */
  readonly about: string;
  readonly before?: readonly string[];
  readonly after?: readonly string[];
  /** Texts that need no proof: the item as it stands, or the question that was answered. */
  readonly known?: readonly string[];
  /** Read questions too. Only for a message that was shown to the person, who then said yes. */
  readonly asked?: boolean;
}

/** Words that make no subject: "I don't know" is not about "nobody knows who has the drill". */
const NO_SUBJECT = list('know think see mean guess honestly se saber creo');
/** Content words two texts share, whatever their order. */
export const inCommon = (left: string, right: string): number => {
  const other = tokensOf(right);
  return [...new Set(tokensOf(left))].filter(
    (word) => !FILLER.has(word) && !has([...NO_SUBJECT], word) && has(other, word),
  ).length;
};

/**
 * Whether a text is what the person said. Each part has to be, and at least one in the message the
 * claim is about. A part they came back to later has to be said there too: the last word counts.
 */
export const saysAll = (
  { about, before = [], after = [], known = [], asked = false }: Spoken,
  text: string,
): boolean => {
  const parts = statementsIn(text).flatMap((statement) => {
    const pieces = statement.split(/,\s+/u);
    // A part of the item that only names a limit belongs to what stands before it.
    return pieces.length > 1 && pieces.every((piece) => tokensOf(piece).length > 1)
      ? pieces
      : [statement];
  });
  const words = known.flatMap(tokensOf).filter((word) => !TURNS.has(word));
  const isKnown = (part: string) => known.some((entry) => states(entry, part, [], true));
  const said = (message: string, part: string) => states(message, part, words, asked);
  const upheld = (part: string, later: readonly string[]) =>
    later.every((message) => inCommon(message, part) === 0 || said(message, part));
  return (
    parts.some((part) => said(about, part)) &&
    parts.every(
      (part) =>
        (said(about, part) && upheld(part, after)) ||
        isKnown(part) ||
        before.some(
          (message, index) =>
            said(message, part) && upheld(part, [...before.slice(index + 1), about, ...after]),
        ),
    )
  );
};

const AGREEMENT = list(`yes yeah yep yup ok okay right correct exactly agreed agree sure good great
  perfect fine confirm confirmed confirms approve approved happy looks look sounds
  si vale claro correcto exacto exactamente perfecto bien confirmo confirmado acuerdo adelante
  dale genial`);
/** Asking for the next step is part of a yes. */
const NEXT_STEP = list(`write save add keep put mark go on move next step all everything into plan
  structure design as it with now at let start build
  escribe escribelo guarda guardalo anade todo siguiente paso plan estructura diseno ahora`);

/** The questions in a message: with more than one, or with a choice in it, a yes answers none. */
const offersChoice = (text: string): boolean => {
  const questions = text.split(/(?<=[.!?])\s+|\n+/u).filter(isQuestion);
  return (
    questions.length > 1 ||
    questions.some((question) =>
      /(?<!\p{L})(?:or|o|u|which|cual|cuál|cuales|cuáles)(?!\p{L})/iu.test(question),
    )
  );
};

/** Whether a message is a plain yes: nothing in it asks, limits or adds anything. */
export const isYes = (text: string, answered = ''): boolean => {
  if (/\?/u.test(text)) return false;
  const words = tokensOf(text.replace(/\bno (?:problem|worries|hay problema)\b/giu, ' '));
  const echo = tokensOf(answered);
  return (
    words.some((word) => AGREEMENT.has(word)) &&
    // "Yes, remove them" repeats what was proposed. "Ok, drop the deposit" does not.
    words.every(
      (word) => AGREEMENT.has(word) || FILLER.has(word) || NEXT_STEP.has(word) || has(echo, word),
    ) &&
    // A "not" is never an echo that agrees.
    !words.some((word) => TURNS.has(word))
  );
};

/** What a yes agrees to: the message before it, without sentences that leave something to choose. */
export const agreedText = (answered: string): string =>
  offersChoice(answered)
    ? ''
    : answered
        .split(/(?<=[.!?])\s+|\n+/u)
        .filter((sentence) => !/(?<!\p{L})(?:or|o|u)(?!\p{L})/iu.test(sentence))
        .join('\n');

/** What a change does to something they asked for. */
export type Weakening = 'remove' | 'later' | 'lower';
const DROP = list(`drop remove delete skip cut scrap forget cancel
  quita quitar quito quite elimina eliminar elimino elimine olvida olvidar olvide`);
const bag = (words: string): string => words.split(' ').sort().join(' ');
const LEFT: Readonly<Record<Weakening, ReadonlySet<string>>> = {
  remove: new Set(
    [
      'no',
      'without',
      'sin',
      'not',
      'not part',
      'out scope',
      'no longer',
      'not any more',
      'no necesitamos',
      'no necesito',
      'no queremos',
      'no quiero',
    ].map(bag),
  ),
  later: new Set(
    [
      'later',
      'come later',
      'wait',
      'next version',
      '2 version',
      'second version',
      'later version',
      'not now',
      'not yet',
      'postpone',
      'luego',
      'despues',
      'mas adelante',
      'mas tarde',
      'aplaza',
    ].map(bag),
  ),
  lower: new Set(
    [
      'nice',
      'only nice',
      'optional',
      'less important',
      'not important',
      'not urgent',
      'not essential',
      'opcional',
      'menos importante',
      'no urgente',
    ].map(bag),
  ),
};
const PASSING =
  /\b(?:after all|for good|at all|from this|from the app|for the first version|in the first version|del todo|por completo)\b/giu;
/** Words before the first of these name the thing; those after it say more about it. */
const BEFORE_DETAILS =
  /\s(?:before|after|for|that|with|when|of|by|at|from|on|so|which|who|in|para|con|de|que|por|cuando|antes)\s/iu;

const weakens = (part: string, item: string, how: Weakening): boolean => {
  const spoken = tokensOf(part.replace(PASSING, ' ')).filter(
    (word) => !FILLER.has(word) || word === 'no',
  );
  const things = tokensOf(item).filter((word) => !FILLER.has(word));
  const head = tokensOf(item.split(BEFORE_DETAILS)[0]!).filter((word) => !FILLER.has(word));
  const named = head.filter((word) => has(spoken, word)).length;
  if (named === 0 || (named < 2 && named * 2 < head.length)) return false;
  const rest = spoken.filter((word) => !has(things, word));
  // The verb comes first: "members cancel a booking" cancels nothing in the plan.
  if (how === 'remove' && rest.length === 1 && DROP.has(rest[0]!)) return spoken[0] === rest[0];
  return LEFT[how].has([...rest].sort().join(' '));
};

/**
 * Whether these words ask for something to go, to wait or to matter less. A statement that says
 * anything else besides, such as where, for whom or when, asks for something else.
 */
export const asksFor = (text: string, item: string, how: Weakening, asked = false): boolean =>
  statementsIn(text)
    .filter((statement) => asked || !isQuestion(statement))
    .flatMap((statement) => [statement, ...statement.split(/,\s+|\s+(?:and|y)\s+/iu)])
    .some((part) => weakens(part, item, how));
