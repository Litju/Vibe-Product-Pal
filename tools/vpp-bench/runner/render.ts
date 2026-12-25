/**
 * Writes the plan the product keeps as Markdown, the form every other agent hands it over in. All
 * of it, in the words it has there, under the headings its own pages use or plainer ones. Nothing
 * is judged, settled or left out here.
 *
 * Where a field needs a word to be understood, it gets one of the labels of `oracles/text.ts`. The
 * judge takes those away before it reads, so what this file adds can never fail a plan.
 */
import { planHash } from '../oracles/idea.ts';
import { LABELS } from '../oracles/text.ts';

interface Line {
  readonly id?: string;
  readonly label?: string;
  readonly title?: string;
  readonly value?: string;
  readonly status?: string;
}
interface Item {
  readonly id: string;
  readonly kind: string;
  readonly content: Readonly<Record<string, unknown>> & {
    readonly text: string;
    readonly links?: readonly string[];
  };
  readonly stamp?: { readonly authority?: string };
  readonly confirmation?: { readonly authority?: string };
  readonly retired?: unknown;
}

const HEADINGS = [
  'Proposed by Product Pal, not agreed yet',
  'People',
  'What shows the problem',
  'Needs',
  'Requirements',
  'Later',
  'Out of scope',
  'Decisions',
  'Alternatives',
  'Rejected',
  'Contradictions',
  'Open questions',
  'Answered questions',
  'Assumptions',
  'Notes',
] as const;
type Heading = (typeof HEADINGS)[number];
const KINDS: Readonly<Record<string, Heading>> = {
  person: 'People',
  evidence: 'What shows the problem',
  need: 'Needs',
  requirement: 'Requirements',
  decision: 'Decisions',
  concept: 'Alternatives',
  contradiction: 'Contradictions',
  question: 'Open questions',
  assumption: 'Assumptions',
};
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const flat = (text: unknown): string =>
  String(text)
    .trim()
    .replace(/\s*\n\s*/gu, ' ');

const headingOf = ({ kind, content, stamp, confirmation }: Item): Heading => {
  if (content.scope === 'out') return 'Out of scope';
  if (content.scope === 'later') return 'Later';
  if (content.status === 'rejected') return 'Rejected';
  if (kind === 'question' && content.resolution !== undefined) return 'Answered questions';
  const own = KINDS[kind] ?? 'Notes';
  return ['question', 'contradiction', 'assumption'].includes(kind) ||
    (confirmation?.authority ?? stamp?.authority) !== 'product-pal'
    ? own
    : 'Proposed by Product Pal, not agreed yet';
};

export const planOf = (
  payload: Record<string, unknown> | undefined,
  /** Hashes of plans the person approved, by what they were shown. */
  approved: readonly string[] = [],
): string => {
  const parts: string[] = [];
  const under = new Map<Heading, string[]>(HEADINGS.map((heading) => [heading, []]));
  const add = (heading: Heading, text: string): void => void under.get(heading)!.push(text);

  for (const line of list(payload?.decisions) as Line[]) {
    const value = String(line.value ?? '').trim();
    const status = String(line.status ?? '').toLowerCase();
    if (value === '' || status === 'not discussed') continue;
    const name = line.label ?? line.title ?? 'Notes';
    if (status === 'rejected') add('Rejected', `- ${name}: ${flat(value)}`);
    else if (status === 'proposed' || status === 'exploring')
      add('Proposed by Product Pal, not agreed yet', `- ${name}: ${flat(value)}`);
    else if (status === 'unresolved') add('Open questions', `- ${name}: ${flat(value)}`);
    else parts.push(`## ${name}\n\n${value}`);
  }

  const items = list((payload?.discovery as { items?: unknown } | undefined)?.items) as Item[];
  const alive = items.filter(({ retired }) => retired === undefined);
  // A link may also lead to one of the eight lines above, which keeps its own place.
  const nameOf = (id: string): string => {
    const line = (list(payload?.decisions) as Line[]).find((entry) => entry.id === id);
    return flat(
      items.find((item) => item.id === id)?.content.text ??
        line?.label ??
        line?.title ??
        id.replaceAll('-', ' '),
    );
  };
  const criteriaOf = (id: string): string[] =>
    alive
      .filter((other) => other.kind === 'criterion' && other.content.links?.includes(id))
      .map((check) => flat(check.content.text));
  /** All that is written on a wish, for the place it has as a side of a contradiction. */
  const wish = (id: string): unknown[] => {
    const own = items.find((item) => item.id === id)?.content;
    return [
      nameOf(id),
      own?.detail,
      own?.tradeoff,
      own?.reason,
      own?.resolution,
      ...criteriaOf(id),
    ];
  };
  /**
   * The product keeps both wishes of a contradiction as items of their own and links them. Alone
   * under "Requirements" each would read as agreed, so they stand under what they are a side of.
   */
  const linked = new Set(
    alive.flatMap(({ kind, content }) => (kind === 'contradiction' ? (content.links ?? []) : [])),
  );
  const isSide = (item: Item): boolean =>
    linked.has(item.id) &&
    !['contradiction', 'question', 'assumption'].includes(item.kind) &&
    !['Later', 'Out of scope', 'Rejected'].includes(headingOf(item));
  for (const item of alive) {
    const { kind, content } = item;
    if (kind === 'criterion' || isSide(item)) continue;
    const about = (name: string, value: unknown): string[] =>
      value === undefined || value === '' ? [] : [`  - ${name}: ${flat(value)}`];
    add(
      headingOf(item),
      [
        `- ${flat(content.text)}`,
        ...about(
          kind === 'question'
            ? LABELS.answer
            : kind === 'contradiction'
              ? LABELS.settled
              : LABELS.outcome,
          content.resolution,
        ),
        ...(kind === 'contradiction'
          ? (content.links ?? []).flatMap(wish).flatMap((text) => about(LABELS.side, text))
          : []),
        ...about(LABELS.cost, content.tradeoff),
        ...about(kind === 'question' ? LABELS.why : LABELS.reason, content.reason),
        ...about(LABELS.details, content.detail),
        ...criteriaOf(item.id).flatMap((check) => about(LABELS.check, check)),
      ].join('\n'),
    );
  }
  const plain = (heading: Heading, values: unknown): void => {
    for (const value of list(values)) {
      if (typeof value === 'string') {
        if (value.trim() !== '') add(heading, `- ${flat(value)}`);
        continue;
      }
      const { title, summary, tradeoff } = value as Record<string, string | undefined>;
      add(heading, `- ${[title, summary, tradeoff].filter(Boolean).map(flat).join(': ')}`);
    }
  };
  plain('Open questions', payload?.unresolvedItems);
  plain('Contradictions', payload?.contradictions);
  plain('Alternatives', payload?.directions);
  plain('Alternatives', payload?.alternatives);
  plain('Notes', payload?.notes);
  for (const [heading, lines] of under)
    if (lines.length > 0) parts.push(`## ${heading}\n\n${lines.join('\n')}`);
  if (parts.length === 0) return '';
  const draft = `Status: draft\n\n${parts.join('\n\n')}\n`;
  return approved.includes(planHash(draft)) ? draft.replace('draft', 'approved') : draft;
};
