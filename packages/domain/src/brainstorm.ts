import type { JsonValue } from './model';
import { parseProductDiscovery, type ProductDiscovery } from './product-discovery';

/** The eight lines of the brief, in the order the plan shows them. */
export const BRIEF_LINE_IDS = [
  'product-direction',
  'primary-user',
  'problem',
  'value-proposition',
  'core-use-cases',
  'constraints-and-boundaries',
  'success-signals',
  'open-decisions',
] as const;

export type BrainstormDecisionStatus = 'unresolved' | 'exploring' | 'confirmed' | 'rejected';
export interface BrainstormDecisionV1 {
  readonly id: string;
  readonly category: string;
  readonly title: string;
  readonly value: string;
  readonly status: BrainstormDecisionStatus;
  readonly rationale: string;
  readonly priority: number;
}
export interface BrainstormDirectionV1 {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
}
export interface BrainstormAlternativeV1 {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly tradeoff: string;
}
export interface BrainstormArtifactV1 {
  readonly projectId: string;
  readonly decisions: readonly BrainstormDecisionV1[];
  readonly directions: readonly BrainstormDirectionV1[];
  readonly alternatives: readonly BrainstormAlternativeV1[];
  readonly unresolvedItems: readonly string[];
  readonly contradictions: readonly string[];
  readonly notes: readonly string[];
  /** Requirements and everything behind them. Absent in plans saved before it existed. */
  readonly discovery?: ProductDiscovery;
}

export interface BrainstormValidationError {
  readonly code: 'PROJECT_MISMATCH' | 'INVALID_VALUE' | 'DUPLICATE_ID';
  readonly path: string;
  readonly message: string;
}
export type BrainstormValidationResult =
  | { readonly ok: true; readonly value: BrainstormArtifactV1 }
  | { readonly ok: false; readonly error: BrainstormValidationError };
const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const text = (value: unknown): value is string => typeof value === 'string';
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const fail = (
  code: BrainstormValidationError['code'],
  path: string,
  message: string,
): BrainstormValidationResult => ({ ok: false, error: { code, path, message } });

export const createBrainstormArtifact = (projectId: string, idea = ''): BrainstormArtifactV1 =>
  Object.freeze({
    projectId,
    decisions: Object.freeze([
      {
        id: 'product-direction',
        category: 'direction',
        title: 'Product direction',
        value: idea,
        status: idea ? 'exploring' : 'unresolved',
        rationale: '',
        priority: 1,
      },
    ]),
    directions: Object.freeze([]),
    alternatives: Object.freeze([]),
    unresolvedItems: Object.freeze(idea ? [] : ['Describe the first product outcome.']),
    contradictions: Object.freeze([]),
    notes: Object.freeze([]),
  } as BrainstormArtifactV1);

export const validateBrainstormArtifact = (
  value: unknown,
  expectedProjectId?: string,
): BrainstormValidationResult => {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return fail('INVALID_VALUE', '$', 'Brainstorm artifact must be a plain object.');
  const artifact = value as Partial<BrainstormArtifactV1>;
  if (!id(artifact.projectId)) return fail('INVALID_VALUE', 'projectId', 'Project ID is invalid.');
  if (expectedProjectId !== undefined && artifact.projectId !== expectedProjectId)
    return fail('PROJECT_MISMATCH', 'projectId', 'The artifact belongs to another project.');
  if (
    !Array.isArray(artifact.decisions) ||
    !Array.isArray(artifact.directions) ||
    !Array.isArray(artifact.alternatives) ||
    !Array.isArray(artifact.unresolvedItems) ||
    !Array.isArray(artifact.contradictions) ||
    !Array.isArray(artifact.notes)
  )
    return fail('INVALID_VALUE', '$', 'Brainstorm collections are invalid.');
  const ids = new Set<string>();
  for (const [index, decision] of artifact.decisions.entries()) {
    if (
      !id(decision?.id) ||
      !text(decision.category) ||
      !text(decision.title) ||
      !text(decision.value) ||
      !['unresolved', 'exploring', 'confirmed', 'rejected'].includes(decision.status) ||
      !text(decision.rationale) ||
      !finite(decision.priority) ||
      decision.priority < 0
    )
      return fail('INVALID_VALUE', `decisions[${index}]`, 'Decision is invalid.');
    if (ids.has(decision.id))
      return fail('DUPLICATE_ID', `decisions[${index}].id`, 'Stable IDs must be unique.');
    ids.add(decision.id);
  }
  for (const [index, direction] of artifact.directions.entries()) {
    if (!id(direction?.id) || !text(direction.title) || !text(direction.summary))
      return fail('INVALID_VALUE', `directions[${index}]`, 'Direction is invalid.');
    if (ids.has(direction.id))
      return fail('DUPLICATE_ID', `directions[${index}].id`, 'Stable IDs must be unique.');
    ids.add(direction.id);
  }
  for (const [index, alternative] of artifact.alternatives.entries()) {
    if (
      !id(alternative?.id) ||
      !text(alternative.title) ||
      !text(alternative.summary) ||
      !text(alternative.tradeoff)
    )
      return fail('INVALID_VALUE', `alternatives[${index}]`, 'Alternative is invalid.');
    if (ids.has(alternative.id))
      return fail('DUPLICATE_ID', `alternatives[${index}].id`, 'Stable IDs must be unique.');
    ids.add(alternative.id);
  }
  if (
    !artifact.unresolvedItems.every(text) ||
    !artifact.contradictions.every(text) ||
    !artifact.notes.every(text)
  )
    return fail('INVALID_VALUE', 'notes', 'Supporting text must be strings.');
  if (artifact.discovery !== undefined) {
    const discovery = parseProductDiscovery(artifact.discovery, [
      ...artifact.decisions.flatMap((decision) => [decision.id, decision.category]),
      ...BRIEF_LINE_IDS,
    ]);
    if (!discovery.ok) return fail('INVALID_VALUE', discovery.error.path, discovery.error.message);
  }
  return { ok: true, value: artifact as BrainstormArtifactV1 };
};

export type BrainstormMutation =
  | {
      readonly type: 'set-decision';
      readonly decisionId: string;
      readonly value: string;
      readonly status: BrainstormDecisionStatus;
      readonly rationale?: string;
    }
  | { readonly type: 'add-direction'; readonly direction: BrainstormDirectionV1 }
  | { readonly type: 'add-alternative'; readonly alternative: BrainstormAlternativeV1 }
  | { readonly type: 'set-notes'; readonly notes: readonly string[] };
export const applyBrainstormMutation = (
  artifact: BrainstormArtifactV1,
  mutation: BrainstormMutation,
): BrainstormValidationResult => {
  const next: BrainstormArtifactV1 =
    mutation.type === 'set-decision'
      ? {
          ...artifact,
          decisions: artifact.decisions.map((decision) =>
            decision.id === mutation.decisionId
              ? {
                  ...decision,
                  value: mutation.value,
                  status: mutation.status,
                  ...(mutation.rationale === undefined ? {} : { rationale: mutation.rationale }),
                }
              : decision,
          ),
        }
      : mutation.type === 'add-direction'
        ? { ...artifact, directions: [...artifact.directions, mutation.direction] }
        : mutation.type === 'add-alternative'
          ? { ...artifact, alternatives: [...artifact.alternatives, mutation.alternative] }
          : { ...artifact, notes: [...mutation.notes] };
  return validateBrainstormArtifact(next, artifact.projectId);
};

export const brainstormArtifactAsJson = (value: BrainstormArtifactV1): JsonValue =>
  value as unknown as JsonValue;
