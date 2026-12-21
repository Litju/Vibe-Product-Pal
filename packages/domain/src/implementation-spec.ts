import type { SystemDataModel } from './system-data-model';

/**
 * What the Product arena is built from: one derived, versioned contract over the
 * exact accepted Brainstorm, System and Design snapshots.
 *
 * It is derived, never authored, so it cannot become a second authority. When an
 * accepted upstream snapshot changes, `specFingerprint` changes and everything
 * recorded against the old value is stale.
 */
export const IMPLEMENTATION_PROFILES = ['frontend-only.v1', 'fullstack-hono-pglite.v1'] as const;
export type ImplementationProfile = (typeof IMPLEMENTATION_PROFILES)[number];

export interface ImplementationRequirement {
  /** The accepted Brainstorm decision id. */
  readonly id: string;
  readonly title: string;
  readonly statement: string;
}

export interface ImplementationEndpoint {
  /** `<entity>.<operation>`, for example `booking.create`. */
  readonly id: string;
  readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** OpenAPI style, for example `/api/bookings/{id}`. */
  readonly path: string;
  readonly entity: string;
  readonly successStatus: 200 | 201 | 204;
  readonly errorStatuses: readonly (400 | 404 | 409 | 422)[];
}

export type AcceptancePredicateKind =
  | 'api-create-read'
  | 'api-update'
  | 'api-delete'
  | 'api-validation'
  | 'api-not-found'
  | 'db-unique'
  | 'db-reference'
  | 'invariant'
  | 'persistence-restart'
  | 'ui-screen'
  | 'ui-navigation'
  | 'ui-form-submit';

export interface AcceptancePredicate {
  readonly id: string;
  readonly kind: AcceptancePredicateKind;
  readonly statement: string;
  readonly requirementIds: readonly string[];
  /** Entity, endpoint, invariant, screen or node id that is exercised. */
  readonly target: string;
}

export interface ImplementationTrace {
  readonly sourceId: string;
  readonly sourceKind: 'requirement' | 'component' | 'entity' | 'endpoint' | 'invariant' | 'screen';
  readonly paths: readonly string[];
}

/** Something approved upstream that generation did not implement. Never silently dropped. */
export interface ImplementationGap {
  readonly id: string;
  readonly source: 'requirement' | 'system' | 'design';
  readonly sourceId: string;
  readonly reason: string;
}

export interface ImplementationSpecV1 {
  readonly format: 'vpp-implementation-spec.v1';
  readonly profile: ImplementationProfile;
  readonly projectId: string;
  readonly productName: string;
  readonly upstream: {
    readonly brainstormSnapshotId: string;
    readonly systemSnapshotId: string;
    readonly designSnapshotId: string;
  };
  readonly specFingerprint: string;
  readonly requirements: readonly ImplementationRequirement[];
  readonly dataModel: SystemDataModel;
  readonly endpoints: readonly ImplementationEndpoint[];
  readonly predicates: readonly AcceptancePredicate[];
  readonly traces: readonly ImplementationTrace[];
  readonly gaps: readonly ImplementationGap[];
}

/** One generated file, before it becomes a Product source file. */
export interface GeneratedFile {
  readonly path: string;
  readonly content: string;
}
