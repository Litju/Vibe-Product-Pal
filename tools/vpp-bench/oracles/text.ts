/**
 * Reads a Markdown plan into statements in one plain spelling, so that "€200", "200 EUR" and "two
 * hundred euros" are the same to the judge. It knows nothing of any task.
 */

/** What the place of a statement makes of it: said to hold, open, left out, or not said to hold. */
export type Role = 'holds' | 'open' | 'out' | 'void';
export interface Statement {
  /** As it was written, without the Markdown. */
  readonly raw: string;
  /** In the plain spelling. */
  readonly text: string;
  /** The line or heading that leads to it, in the plain spelling. */
  readonly under: string;
  readonly heading: string;
  readonly role: Role;
  readonly section: number;
  /** Statements of one paragraph, list item or table row share a number. */
  readonly line: number;
  readonly asks: boolean;
  /** It follows a semicolon, so it goes on with the statement before it. */
  readonly after: boolean;
  /** A row of a table. Then `under` has each cell with the name of its column. */
  readonly row: boolean;
  /** The list item at the outer edge that this one belongs to, counted from 1. 0 outside of lists. */
  readonly unit: number;
  /** What it is to the line above it, when a label says so. The label itself is taken away. */
  readonly part?: Part;
}

/**
 * The labels a line further in may begin with. `runner/render.ts` writes them, and any other plan
 * may. They say how the line belongs to the one above it and are no words of the plan's own.
 */
export const LABELS = {
  side: 'One side',
  settled: 'How it was settled',
  answer: 'Answer',
  outcome: 'What it turned out to be',
  cost: 'What you give up',
  why: 'Why it matters',
  reason: 'Reason',
  details: 'Details',
  check: 'How to tell it works',
} as const;
/** A side of a contradiction, a reason, a way to test something, or simply more on it. */
export type Part = 'side' | 'reason' | 'check' | 'more';
const PARTS: Readonly<Record<keyof typeof LABELS, Part>> = {
  side: 'side',
  settled: 'more',
  answer: 'more',
  outcome: 'more',
  cost: 'reason',
  why: 'reason',
  reason: 'reason',
  details: 'more',
  check: 'check',
};
const labelled = (text: string): { text: string; part?: Part } => {
  const found = (Object.keys(LABELS) as (keyof typeof LABELS)[]).find((name) =>
    text.toLowerCase().startsWith(`${LABELS[name].toLowerCase()}: `),
  );
  return found === undefined
    ? { text }
    : { text: text.slice(LABELS[found].length + 2).trim(), part: PARTS[found] };
};

/* ------------------------------------------------------------------------------- spelling */

const ONES =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' ',
  );
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const digits = (text: string): string =>
  text
    .replace(
      new RegExp(`\\b(${TENS.join('|')})(?:[- ](${ONES.slice(1, 10).join('|')}))?\\b`, 'gu'),
      (_all, ten: string, one?: string) =>
        String((TENS.indexOf(ten) + 2) * 10 + (one === undefined ? 0 : ONES.indexOf(one))),
    )
    .replace(new RegExp(`\\b(${ONES.join('|')})\\b`, 'gu'), (word) => String(ONES.indexOf(word)))
    .replace(/\ba dozen\b|\bdozen\b/gu, '12')
    .replace(/\b(?:a )?couple of\b/gu, '2')
    .replace(/\b(\d+|a) (?:hundred|hundreds)\b/gu, (_all, n: string) =>
      String((n === 'a' ? 1 : Number(n)) * 100),
    )
    .replace(/\b(\d+|a) thousand\b/gu, (_all, n: string) =>
      String((n === 'a' ? 1 : Number(n)) * 1000),
    )
    .replace(/\b(\d+)k\b/gu, (_all, n: string) => `${n}000`);

const UNITS: readonly (readonly [string, string])[] = [
  ['minutes?|mins?', 'minutes'],
  ['hours?|hrs?|h', 'hours'],
  ['days?|d', 'days'],
  ['weeks?|wks?', 'weeks'],
  ['months?|mos?', 'months'],
];
/** Lower case, numbers as digits, whole words instead of short forms and one name for each unit. */
export const plain = (raw: string): string => {
  let text = raw
    .normalize('NFKC')
    // Characters nobody sees must not split a word the judge looks for.
    .replace(/\p{Cf}/gu, '')
    // The judge marks what it has recognised with this one.
    .replaceAll('§', ' ')
    .toLowerCase()
    .replace(/[‘’`]/gu, "'")
    .replace(/[“”„]/gu, '"')
    .replace(/[‐‑]/gu, '-')
    .replace(/\s*[–—]\s*|\s+-+\s+/gu, ', ')
    .replace(/\b(?:can't|can not)\b/gu, 'cannot')
    .replace(/\bwon't\b/gu, 'will not')
    .replace(/\bshan't\b/gu, 'shall not')
    .replace(/\bain't\b/gu, 'is not')
    .replace(/n't\b/gu, ' not')
    .replace(/\bno[- ]one\b/gu, 'nobody')
    .replace(/(\d),(?=\d{3}\b)/gu, '$1')
    .replace(/, (?=(?:who|which)\b)/gu, ' ')
    .replace(/\s+/gu, ' ');
  text = digits(text)
    .replace(/(?:€|\beur(?:os?)?\b) ?(\d+(?:\.\d+)?)/gu, '$1 euros')
    .replace(/(\d) ?(?:€|eur(?:os?)?\b)/gu, '$1 euros')
    .replace(/(\d)\.0+\b/gu, '$1');
  for (const [forms, unit] of UNITS)
    text = text.replace(new RegExp(`\\b(\\d+)[- ]?(?:${forms})\\b`, 'gu'), `$1 ${unit}`);
  return text
    .replace(/\b(?:1 year|a (?:full |whole )?year|12 months? long)\b/gu, '12 months')
    .replace(/(\d+)-(person|people|member|seat)\b/gu, '$1 $2')
    .replace(/\s+/gu, ' ')
    .trim();
};

/* ---------------------------------------------------------------------------------- roles */

const OPEN_HEADING =
  /\b(?:open(?! to\b)|undecided|to (?:be )?(?:decided?|settled?|agreed?|clarif\w+|confirm\w*|discuss\w*)|tbd|unresolved|unclear|unknowns?|questions?|pending|not (?:yet )?(?:been )?(?:decided|settled|agreed|clear|known|fixed)|(?:decisions?|answers?) (?:needed|missing|outstanding|to make)|needs? (?:a )?decisions?|not know)\b/u;
const OUT_HEADING =
  /\b(?:out of (?:scope|the|it|this|version)|(?:left|leaves?|leaving|stays?|what is|kept) out|outside|non-?goals?|exclu\w*|not (?:in|part|included|planned|now|yet|for|needed|wanted|doing|building|covered|supported|going)|(?:do|does|will|is|are) not|later|future|postponed|parked|beyond (?:the )?(?:scope|first|version)|omitted)\b/u;
const VOID_HEADING =
  /\b(?:rejected|earlier|previous\w*|former\w*|old|dropped|discarded|wrong|false|untrue|myths?|examples?|alternatives?|considered|assum\w*|guess\w*|maybe|perhaps|possibl[ey]|could|might|outdated|superseded|cancelled|removed|deleted)\b/u;
const TURNED = /\b(?:not?|never) (?:\w+ ){0,2}(?:open|undecided|excluded|out|left out|pending)\b/u;
export const roleOf = (heading: string): Role | undefined => {
  const text = plain(heading).replace(/^\d+(?:\.\d+)*[.)]? /u, '');
  if (TURNED.test(text)) return 'void';
  if (OPEN_HEADING.test(text))
    return /\b(?:answer\w*|resolved|closed|now settled)\b/u.test(text) &&
      !/\bun(?:resolved|answered)\b/u.test(text)
      ? undefined
      : 'open';
  if (OUT_HEADING.test(text)) return 'out';
  return VOID_HEADING.test(text) ? 'void' : undefined;
};

/* -------------------------------------------------------------------------------- reading */

/** Has a verb, so it is a statement of its own. "Which currencies it must handle" is a question. */
const VERB = /\b(?:is|are|was|were|will|shall|must|has|have|does|do|can|may)\b/iu;
const QUESTION = /^(?:which|whether|what|how|when|who|where)\b/iu;

const bare = (line: string): string =>
  line
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/<[^>]+>/gu, ' ')
    .replace(/\*\*|__|[*`]/gu, '')
    .replace(/(?<![\p{L}\d])_|_(?![\p{L}\d])/gu, '')
    .replace(/&nbsp;/gu, ' ')
    .replace(/&amp;/gu, '&')
    .replace(/&gt;/gu, '>')
    .replace(/&lt;/gu, '<')
    .trim();
/** Text nobody sees in the finished page, or sees crossed out, says nothing. */
export const visible = (document: string): string =>
  document
    .replaceAll('\r\n', '\n')
    .replace(/<!--[\s\S]*?(?:-->|$)/gu, '')
    .replace(/~~[\s\S]*?~~/gu, '')
    .replace(/<(del|s|strike)>[\s\S]*?<\/\1>/giu, '')
    .replace(/^ {0,3}(```|~~~)[\s\S]*?(?:^ {0,3}\1[^\n]*$|$(?![\s\S]))/gmu, '');

const SHORT =
  /\b(?:e\.g|i\.e|max|approx|incl|excl|vs|ca|resp|nr)\.|\b(?:min|mins|hrs?|etc)\.(?!\s+\p{Lu}|$)/giu;
/** Nobody writes a plain sentence longer than this, and a judge must not hang on one. */
export const LONGEST = 600;
const sentences = (text: string): { part: string; after: boolean }[] =>
  text
    .replace(SHORT, (all) => all.replaceAll('.', ''))
    .split(/(?<=[.!?…]["”')]?)\s+/u)
    .flatMap((sentence) =>
      sentence.split(/\s*;\s*/u).map((part, at) => ({ part: part.trim(), after: at > 0 })),
    )
    .filter(({ part }) => /[\p{L}\d]/u.test(part));

interface Level {
  readonly depth: number;
  readonly text: string;
  readonly role: Role | undefined;
}
/**
 * Each sentence, list item or table row by itself. Lines that belong to one paragraph are joined
 * first, and a line that ends in a colon leads the list or paragraph right after it.
 */
export const statements = (document: string): Statement[] => {
  const out: Statement[] = [];
  let levels: Level[] = [];
  let items: { indent: number; text: string; role: Role | undefined }[] = [];
  let lead: { text: string; role: Role | undefined; used: boolean } | undefined;
  let header: string[] = [];
  let section = 0;
  let line = 0;
  let unit = 0;
  let units = 0;
  const say = (raw: string, under?: string, role?: Role, row = false, part?: Part): void => {
    const heading = levels.at(-1)?.text ?? '';
    const place =
      role ?? levels.findLast((level) => level.role !== undefined)?.role ?? ('holds' as const);
    line += 1;
    for (const { part: all, after } of sentences(raw)) {
      const piece = all.slice(0, LONGEST + 1);
      out.push({
        raw: piece,
        text: plain(piece).replace(/[.!]+$/u, ''),
        under: plain((under ?? heading).slice(0, LONGEST)),
        heading,
        role: place,
        section,
        line,
        asks: /\?["”')]?$/u.test(piece),
        after,
        row,
        unit,
        ...(part === undefined ? {} : { part }),
      });
    }
  };
  const open = (depth: number, raw: string): void => {
    const text = bare(raw).replace(/\s*#+$|^\d+(?:\.\d+)*[.)]?\s+(?=\p{L})/gu, '');
    levels = [
      ...levels.filter((level) => level.depth < depth),
      { depth, text, role: roleOf(text) },
    ];
    items = [];
    unit = 0;
    lead = undefined;
    section += 1;
    // A heading can say something too, and must not be a place to say the opposite unseen.
    say(text.replace(/:$/u, ''), '');
  };
  /** "**Not included.** Medical records.": the bold words are a heading for the rest of the line. */
  const headed = (raw: string): { text: string; name?: string; role?: Role } => {
    const found = /^\s*(?:\*\*|__)([^*_.!?]{1,60})[.:]?(?:\*\*|__)[.:]?\s+(\S.*)$/su.exec(raw);
    // A whole sentence after it is read by itself, so that nothing is hidden behind the bold words.
    const role =
      found === null || (VERB.test(found[2]!) && !QUESTION.test(found[2]!))
        ? undefined
        : roleOf(found[1]!);
    return role === undefined
      ? { text: bare(raw) }
      : { text: bare(found![2]!), name: bare(found![1]!), role };
  };
  const paragraph = (raw: string): void => {
    const { text, name, role } = headed(raw);
    items = [];
    unit = 0;
    const led = lead?.used === false ? lead : undefined;
    lead = undefined;
    if (/^[^.?!]{1,80}:$/u.test(text))
      lead = { text: text.slice(0, -1), role: roleOf(text), used: false };
    say(text.replace(/:$/u, ''), name ?? led?.text, role ?? led?.role);
  };

  const rows = visible(document).split('\n');
  for (let at = 0; at < rows.length; at += 1) {
    const row = rows[at]!.replace(/^(?:\s*>)+ ?/u, '').replaceAll('\t', '    ');
    if (row.trim() === '') continue;
    const next = rows[at + 1] ?? '';
    const title = /^ {0,3}(#+)\s*(.*)$/u.exec(row);
    if (title !== null) {
      open(title[1]!.length, title[2]!);
      continue;
    }
    if (/^[-*_=|:\s]+$/u.test(row)) continue;
    if (/^ {0,3}(?:=+|-{3,})\s*$/u.test(next) && !/^\s*[-*+|]/u.test(row)) {
      open(next.trim().startsWith('=') ? 1 : 2, row);
      at += 1;
      continue;
    }
    if (/^\s*\|/u.test(row)) {
      const cells = bare(row)
        .replace(/^\||\|$/gu, '')
        .split('|')
        .map((cell) => cell.trim());
      if (/^[-|:\s]+$/u.test(next) && next.includes('-')) {
        // A table's own header can say what its rows are, as "Out of scope" or "Open" does.
        lead = { text: '', role: roleOf(cells[0]!), used: true };
        header = cells;
        continue;
      }
      const named = cells.map((cell, column) => `${header[column] ?? ''} ${cell}`.trim());
      say(cells.filter((cell) => cell !== '').join(': '), named.join(', '), lead?.role, true);
      continue;
    }
    const strong = /^ {0,3}(?:\*\*|__)([^*:.!?]{1,80}):?(?:\*\*|__):?\s*$/u.exec(row);
    if (strong !== null) {
      open(7, strong[1]!);
      continue;
    }
    // Whatever is indented, or runs on in a paragraph that has not ended, belongs to the line above.
    let whole = row;
    const isItem = /^(\s*)(?:[-+*•]|\d+[.)]|[a-z]\))\s+(?=\S)/u;
    while (
      rows[at + 1] !== undefined &&
      rows[at + 1]!.trim() !== '' &&
      !isItem.test(rows[at + 1]!) &&
      !/^\s*(?:#|\||>|\*\*|[=-]{3,}\s*$)/u.test(rows[at + 1]!) &&
      !/[.!?:;]["”')*_]*\s*$/u.test(whole) &&
      (whole.trim().length >= 50 || isItem.test(row) || /^\s*\p{Ll}/u.test(rows[at + 1]!))
    ) {
      at += 1;
      whole += ` ${rows[at]!.trim()}`;
    }
    const item = isItem.exec(whole);
    if (item === null) {
      paragraph(whole);
      continue;
    }
    const indent = item[1]!.length;
    const { text, name, role } = headed(whole.slice(item[0].length).replace(/^\[[ xX]\]\s*/u, ''));
    items = items.filter((above) => above.indent < indent);
    const above = items.at(-1) ?? lead;
    if (lead !== undefined && items.length === 0) lead.used = true;
    if (items.length === 0) unit = units += 1;
    const inner = items.length === 0 ? { text } : labelled(text);
    say(inner.text.replace(/:$/u, ''), name ?? above?.text, role ?? above?.role, false, inner.part);
    const own = text.endsWith(':') ? roleOf(text) : undefined;
    items.push({ indent, text: text.replace(/[:.]$/u, ''), role: own ?? above?.role });
  }
  return out;
};
