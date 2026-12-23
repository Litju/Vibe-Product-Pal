import { isDiscoverySettled, readPlanDiscovery } from './plan-readiness';
import {
  activeDiscoveryItems,
  discoveryAuthorityOf,
  type DiscoveryItem,
} from './product-discovery';
import type { AcceptedDecision, BrainstormAuthorityTransfer } from './system';

/** What the accepted discovery items hand to the later steps. */
export interface AcceptedDiscovery {
  readonly decisions: readonly AcceptedDecision[];
  readonly deferred: NonNullable<BrainstormAuthorityTransfer['deferredRequirements']>;
  readonly unresolved: readonly { readonly summary: string; readonly refs: readonly string[] }[];
}

const shorten = (text: string, limit: number): string => {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit - 1);
  const space = cut.lastIndexOf(' ');
  return `${space > limit / 2 ? cut.slice(0, space) : cut}…`;
};

/**
 * Reads an accepted Brainstorm payload. Only requirements for the first version become
 * accepted decisions; what is for later or ruled out is listed apart, and what nobody knows
 * yet stays unresolved. Null for a plan without discovery items.
 */
export const acceptedDiscovery = (payload: unknown): AcceptedDiscovery | null => {
  const read = readPlanDiscovery(payload);
  if (!read.ok || read.value === undefined || read.value.items.length === 0) return null;
  const active = activeDiscoveryItems(read.value);
  const of = (kind: DiscoveryItem['kind']) => active.filter((item) => item.kind === kind);
  const requirements = of('requirement');
  const isMvp = ({ content }: DiscoveryItem) => content.scope === 'mvp';
  const said = (item: DiscoveryItem) => discoveryAuthorityOf(item) === 'user';

  const decisions: AcceptedDecision[] = [
    ...requirements.filter(isMvp).map(
      (item): AcceptedDecision => ({
        id: item.id,
        label: shorten(item.content.text, 80),
        value: item.content.text,
        status: 'Confirmed',
        requirement: {
          version: item.version,
          type: item.content.type ?? 'functional',
          priority: item.content.priority ?? 'should',
          authority: discoveryAuthorityOf(item),
          criteria: of('criterion')
            .filter(({ content }) => content.links?.includes(item.id))
            .map(({ id, version, content }) => ({
              id,
              version,
              text: content.text,
              priority: content.priority ?? 'must',
            })),
        },
      }),
    ),
    ...of('decision')
      .filter(said)
      .map(
        (item): AcceptedDecision => ({
          id: item.id,
          label: shorten(item.content.text, 80),
          value: item.content.text,
          status: 'Confirmed',
        }),
      ),
  ];
  const accepted = new Set(decisions.map(({ id }) => id));
  const open = (prefix: string, items: readonly DiscoveryItem[]) =>
    items.map(({ content }) => ({
      summary: shorten(`${prefix}${content.text}`, 500),
      refs: (content.links ?? []).filter((id) => accepted.has(id)),
    }));
  return {
    decisions,
    deferred: requirements
      .filter((item) => !isMvp(item))
      .map(({ id, version, content }) => ({
        id,
        version,
        text: content.text,
        scope: content.scope === 'out' ? 'out' : 'later',
      })),
    unresolved: [
      ...open(
        '',
        of('question').filter((item) => !isDiscoverySettled(item)),
      ),
      ...open(
        'Assumed, not confirmed: ',
        of('assumption').filter((item) => !isDiscoverySettled(item) && !said(item)),
      ),
      ...open(
        'Proposed, not confirmed: ',
        of('decision').filter((item) => !said(item)),
      ),
    ],
  };
};

export interface DecisionChange {
  readonly id: string;
  readonly change: 'revised' | 'removed';
}

/**
 * Which accepted decisions no longer say what they said. The wording of a brief line, and the
 * versions of a requirement and its criteria, are what later work was built on; who confirmed
 * them is not.
 */
export const changedDecisions = (
  before: readonly AcceptedDecision[],
  after: readonly AcceptedDecision[],
): readonly DecisionChange[] => {
  const meaning = ({ value, requirement }: AcceptedDecision) =>
    JSON.stringify([
      value,
      requirement?.version,
      requirement?.criteria.map(({ id, version }) => `${id}@${version}`).sort(),
    ]);
  const now = new Map(after.map((decision) => [decision.id, meaning(decision)]));
  return before.flatMap((decision): DecisionChange[] => {
    const next = now.get(decision.id);
    if (next === undefined) return [{ id: decision.id, change: 'removed' }];
    return next === meaning(decision) ? [] : [{ id: decision.id, change: 'revised' }];
  });
};
