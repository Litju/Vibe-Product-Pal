import type { ImplementationSpecV1, PredicateObservation } from '@vibeproductpal/domain';

export declare const observeRequirements: (input: {
  readonly spec: ImplementationSpecV1;
  readonly target: { readonly url: string; restart(): Promise<string> };
}) => Promise<{
  readonly complete: boolean;
  readonly observations: readonly PredicateObservation[];
  /** Every step that failed, whether or not a predicate rests on it. */
  readonly failures: readonly string[];
}>;
