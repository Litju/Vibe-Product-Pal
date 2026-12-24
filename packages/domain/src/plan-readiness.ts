import { BRIEF_LINE_IDS } from './brainstorm';
import {
  activeDiscoveryItems,
  discoveryAuthorityOf,
  parseProductDiscovery,
  type DiscoveryItem,
  type DiscoveryResult,
  type ProductDiscovery,
} from './product-discovery';

export type PlanFindingCode =
  | 'INCOMPLETE_BRIEF'
  | 'INVALID_DISCOVERY'
  | 'CONTRADICTION_UNRESOLVED'
  | 'EMPTY_MVP'
  | 'MVP_WITHOUT_CRITERIA'
  | 'QUESTION_BLOCKS_REQUIREMENT'
  | 'QUESTION_OPEN'
  | 'REQUIREMENT_WITHOUT_NEED'
  | 'ASSUMPTION_AS_FACT'
  | 'ORPHANED_CRITERION'
  | 'NOT_CONFIRMED_BY_PERSON'
  | 'LINE_NOT_SETTLED'
  | 'REQUEST_LEFT_OUT';

export interface PlanFinding {
  readonly code: PlanFindingCode;
  /** A blocker makes the plan unusable. Everything else is only told, and carried along. */
  readonly severity: 'blocker' | 'warning';
  readonly message: string;
  readonly ids: readonly string[];
}

export interface PlanReadiness {
  readonly ready: boolean;
  readonly findings: readonly PlanFinding[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const linesOf = (payload: unknown): readonly Record<string, unknown>[] =>
  isRecord(payload) && Array.isArray(payload.decisions) ? payload.decisions.filter(isRecord) : [];

/** Every id a discovery link may use for a brief line: its id, and its category in the V1 shape. */
export const briefLineIds = (payload: unknown): readonly string[] => [
  ...new Set([
    ...BRIEF_LINE_IDS,
    ...linesOf(payload)
      .flatMap(({ id, category }) => [id, category])
      .filter((id): id is string => typeof id === 'string'),
  ]),
];

/** The discovery part of a Brainstorm payload. A plan saved before it existed has none. */
export const readPlanDiscovery = (
  payload: unknown,
): DiscoveryResult<ProductDiscovery | undefined> =>
  isRecord(payload) && payload.discovery !== undefined
    ? parseProductDiscovery(payload.discovery, briefLineIds(payload))
    : { ok: true, value: undefined };

export const isDiscoverySettled = (item: DiscoveryItem): boolean =>
  item.content.resolution !== undefined;

const quoted = (item: DiscoveryItem): string => `"${item.content.text}" (${item.id})`;

/**
 * Whether a plan can be approved, and what is weak in it.
 *
 * Pure, so the server, the workspace and Product Pal all say the same thing. A plan without
 * discovery items keeps the rule it was written under: all eight lines, confirmed. With them,
 * only an unsettled contradiction or an empty first version stops approval. The person can
 * accept everything else as an unknown, and it stays on the record.
 */
export const planReadiness = (payload: unknown): PlanReadiness => {
  const findings: PlanFinding[] = [];
  const add = (
    severity: PlanFinding['severity'],
    code: PlanFindingCode,
    message: string,
    ids: readonly string[],
  ) => findings.push({ code, severity, message, ids });
  const done = (): PlanReadiness => ({
    ready: findings.every(({ severity }) => severity !== 'blocker'),
    findings,
  });

  const lines = linesOf(payload);
  const unsettled = BRIEF_LINE_IDS.filter(
    (id) =>
      !lines.some(
        (line) =>
          line.id === id &&
          typeof line.value === 'string' &&
          line.value.trim() !== '' &&
          typeof line.status === 'string' &&
          line.status.toLowerCase() === 'confirmed',
      ),
  );
  const read = readPlanDiscovery(payload);
  if (!read.ok) {
    add('blocker', 'INVALID_DISCOVERY', read.error.message, []);
    return done();
  }
  const discovery = read.value;
  if (discovery === undefined || discovery.items.length === 0) {
    if (unsettled.length > 0)
      add(
        'blocker',
        'INCOMPLETE_BRIEF',
        'Finish and confirm all eight Product Brief lines before starting Structure.',
        unsettled,
      );
    return done();
  }

  const active = activeDiscoveryItems(discovery);
  const byId = new Map(active.map((item) => [item.id, item]));
  const of = (kind: DiscoveryItem['kind']) => active.filter((item) => item.kind === kind);
  const every = new Map(discovery.items.map((item) => [item.id, item]));
  /** An item in its own words, or a brief line by its plain name. */
  const named = (id: string): string => {
    const item = every.get(id);
    return item === undefined ? id.replace(/-/gu, ' ') : quoted(item);
  };
  const requirements = of('requirement');
  const mvp = requirements.filter(({ content }) => content.scope === 'mvp');
  const criteria = of('criterion');

  for (const item of of('contradiction'))
    if (!isDiscoverySettled(item))
      add(
        'blocker',
        'CONTRADICTION_UNRESOLVED',
        `Settle the contradiction ${quoted(item)} between ${(item.content.links ?? []).map(named).join(' and ')}.`,
        [item.id, ...(item.content.links ?? [])],
      );
  // Eight confirmed lines were always enough on their own, and still are.
  if (mvp.length === 0 && (requirements.length > 0 || unsettled.length > 0))
    add(
      'blocker',
      'EMPTY_MVP',
      'Nothing is in the first version yet. At least one requirement must be.',
      requirements.map(({ id }) => id),
    );

  for (const item of mvp)
    if (!criteria.some(({ content }) => content.links?.includes(item.id)))
      add(
        'warning',
        'MVP_WITHOUT_CRITERIA',
        `${quoted(item)} is in the first version, but nothing says how to tell that it works.`,
        [item.id],
      );
  for (const item of of('question')) {
    if (isDiscoverySettled(item)) continue;
    const blocked = (item.content.links ?? []).filter(
      (id) => byId.get(id)?.kind === 'requirement' && byId.get(id)?.content.scope === 'mvp',
    );
    if (blocked.length > 0)
      add(
        'warning',
        'QUESTION_BLOCKS_REQUIREMENT',
        `The open question ${quoted(item)} holds up ${blocked.join(', ')}.`,
        [item.id, ...blocked],
      );
    else add('warning', 'QUESTION_OPEN', `Still open: ${quoted(item)}.`, [item.id]);
  }
  for (const item of requirements) {
    const because = (item.content.links ?? []).some((id) =>
      ['person', 'need'].includes(byId.get(id)?.kind ?? ''),
    );
    if (item.content.scope !== 'out' && !because)
      add(
        'warning',
        'REQUIREMENT_WITHOUT_NEED',
        `${quoted(item)} does not say who needs it or why.`,
        [item.id],
      );
  }

  const assumptions = of('assumption').filter(
    (item) => !isDiscoverySettled(item) && discoveryAuthorityOf(item) !== 'user',
  );
  for (const item of active) {
    const stated =
      item.kind === 'decision' ||
      (item.kind === 'requirement' && item.content.scope === 'mvp') ||
      (item.kind === 'evidence' && item.content.strength !== 'guess');
    if (!stated) continue;
    const authority = discoveryAuthorityOf(item);
    const under = assumptions.filter(({ content }) => content.links?.includes(item.id));
    if (authority === 'assumption' || (item.kind === 'evidence' && authority !== 'user'))
      add(
        'warning',
        'ASSUMPTION_AS_FACT',
        `${quoted(item)} is written as a fact, but nobody has said it is true.`,
        [item.id],
      );
    else if (under.length > 0)
      add(
        'warning',
        'ASSUMPTION_AS_FACT',
        `${quoted(item)} rests on something nobody has confirmed: ${under.map(quoted).join('; ')}.`,
        [item.id, ...under.map(({ id }) => id)],
      );
    else if (authority !== 'user')
      add(
        'warning',
        'NOT_CONFIRMED_BY_PERSON',
        `${quoted(item)} is Product Pal's proposal. Nobody has confirmed it.`,
        [item.id],
      );
  }
  for (const item of criteria) {
    const target = item.content.links?.[0] ?? '';
    if (!byId.has(target))
      add(
        'warning',
        'ORPHANED_CRITERION',
        `The check ${quoted(item)} belongs to ${target}, which was removed.`,
        [item.id],
      );
  }
  // Product Pal made these changes on the strength of a quote, so both are shown once more.
  for (const item of discovery.items) {
    const by = item.retired ?? (item.content.scope === 'mvp' ? undefined : item.stamp);
    const asked = [...item.history, item].some(
      (version) => discoveryAuthorityOf(version) === 'user',
    );
    if (item.kind === 'requirement' && asked && by?.quote !== undefined)
      add(
        'warning',
        'REQUEST_LEFT_OUT',
        `${quoted(item)} ${item.retired !== undefined ? 'was removed' : 'is not in the first version'}, on the words "${by.quote}".`,
        [item.id],
      );
  }
  if (unsettled.length > 0)
    add(
      'warning',
      'LINE_NOT_SETTLED',
      `These brief lines are not confirmed: ${unsettled.map(named).join(', ')}.`,
      unsettled,
    );
  return done();
};
