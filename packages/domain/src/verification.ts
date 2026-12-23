import type { ImplementationSpecV1 } from './implementation-spec';

/**
 * What is known about the plan's requirements, and who says so.
 *
 * The generated app cannot vouch for itself. Its test output is text it controls, so it is only
 * ever a claim. A requirement counts as proved when the evaluator, outside the app, observed the
 * behaviour itself in a finished run against exactly this source and this plan.
 */
type SpecPredicates = Pick<ImplementationSpecV1, 'predicates' | 'specFingerprint'>;

/** `proved` and `failed` are observations. `not-observed` says nothing either way. */
export type ObservationStatus = 'proved' | 'failed' | 'not-observed';

/** One predicate, as the evaluator found it. */
export interface PredicateObservation {
  readonly predicateId: string;
  readonly status: ObservationStatus;
  /** What was seen, or why nothing could be, in words for a person. */
  readonly detail: string;
}

/** One evaluation, bound to everything it is evidence about. */
export interface AcceptanceEvidence {
  readonly format: 'vpp-acceptance.v1';
  /** Where the app ran while it was observed. */
  readonly environment: string;
  readonly sourceFingerprint: string;
  readonly specFingerprint: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  /** False when the run ended early. Then nothing in it counts as proved. */
  readonly complete: boolean;
  readonly observations: readonly PredicateObservation[];
}

/** How much of what the plan asks for is proved. */
export interface RequirementCoverage {
  readonly total: number;
  readonly passed: number;
  /** What is not proved, in the plan's own words. */
  readonly unproven: readonly string[];
  /**
   * `evaluator` for evidence. Anything else, including results stored before this field
   * existed, is what the app's own tests said.
   */
  readonly basis?: 'evaluator' | 'app-claim';
}

const coverage = (
  predicates: SpecPredicates['predicates'],
  counted: ReadonlySet<unknown>,
  basis: 'evaluator' | 'app-claim',
): RequirementCoverage => {
  const unproven = predicates.filter(({ id }) => !counted.has(id));
  return {
    total: predicates.length,
    passed: predicates.length - unproven.length,
    unproven: unproven.map(({ statement }) => statement),
    basis,
  };
};

/** The last line of the generated test script: which predicates the app says its tests cover. */
export const claimedCoverageFrom = (
  predicates: SpecPredicates['predicates'],
  output: string,
): RequirementCoverage => {
  const line = output
    .split(/\r?\n/u)
    .reverse()
    .find((candidate) => candidate.includes('Requirement results: '));
  let claimed: ReadonlySet<unknown> = new Set();
  try {
    const parsed = JSON.parse(line?.slice(line.indexOf('{')) ?? '{}') as { passed?: unknown };
    if (Array.isArray(parsed.passed)) claimed = new Set(parsed.passed);
  } catch {
    // An unreadable line claims nothing.
  }
  return coverage(predicates, claimed, 'app-claim');
};

/**
 * What the evidence proves about this plan and this source. Evidence for other source, another
 * plan or an unfinished run proves nothing. A predicate needs an observation of its own, and one
 * failed observation outweighs any other.
 */
export const provenCoverageFrom = (
  spec: SpecPredicates,
  evidence: AcceptanceEvidence,
  sourceFingerprint: string,
): RequirementCoverage => {
  const usable =
    evidence.format === 'vpp-acceptance.v1' &&
    evidence.complete &&
    evidence.sourceFingerprint === sourceFingerprint &&
    evidence.specFingerprint === spec.specFingerprint;
  const status = new Map<string, ObservationStatus>();
  for (const observation of usable ? evidence.observations : [])
    if (status.get(observation.predicateId) !== 'failed')
      status.set(observation.predicateId, observation.status);
  return coverage(
    spec.predicates,
    new Set([...status].filter(([, value]) => value === 'proved').map(([id]) => id)),
    'evaluator',
  );
};
