import {
  BRIEF_LINE_IDS,
  parseProductDiscovery,
  type ProductDiscovery,
} from '@vibeproductpal/domain';
import type { ArtifactCodec, ArtifactCodecError, ArtifactCodecResult } from './artifacts';

export const BRAINSTORM_ARTIFACT_TYPE = 'brainstorm.v1' as const;
export const BRAINSTORM_SCHEMA_VERSION = 1 as const;

export const BRAINSTORM_DECISION_STATUSES = [
  'unresolved',
  'exploring',
  'confirmed',
  'rejected',
] as const;
export type BrainstormDecisionStatus = (typeof BRAINSTORM_DECISION_STATUSES)[number];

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

type RecordValue = Record<string, unknown>;
type V1Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ArtifactCodecError };

const isRecord = (value: unknown): value is RecordValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value: RecordValue, keys: readonly string[]): boolean =>
  Object.getOwnPropertySymbols(value).length === 0 &&
  Object.keys(value).every((key) => keys.includes(key));
const nonEmpty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';
const validId = (value: unknown): value is string =>
  nonEmpty(value) && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const error = (
  code:
    | 'UNKNOWN_FIELD'
    | 'INVALID_VALUE'
    | 'CROSS_PROJECT_REFERENCE'
    | 'UNSUPPORTED_SCHEMA_VERSION',
  path: string,
  message: string,
): V1Result<never> => ({ ok: false, error: { code, path, message } });
const ok = (value: BrainstormArtifactV1): V1Result<BrainstormArtifactV1> => ({ ok: true, value });

const parseStringArray = (
  value: unknown,
  path: string,
):
  | { readonly ok: true; readonly value: readonly string[] }
  | { readonly ok: false; readonly error: ArtifactCodecError } => {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string'))
    return error('INVALID_VALUE', path, 'Expected strings.');
  return { ok: true, value };
};

const parseDecision = (value: unknown, path: string): BrainstormDecisionV1 | V1Result<never> => {
  if (
    !isRecord(value) ||
    !exact(value, ['id', 'category', 'title', 'value', 'status', 'rationale', 'priority'])
  )
    return error('UNKNOWN_FIELD', path, 'Decision fields are not exact.');
  if (
    !validId(value.id) ||
    !nonEmpty(value.category) ||
    !nonEmpty(value.title) ||
    typeof value.value !== 'string' ||
    !BRAINSTORM_DECISION_STATUSES.includes(value.status as BrainstormDecisionStatus) ||
    typeof value.rationale !== 'string' ||
    !finite(value.priority) ||
    value.priority < 0
  )
    return error('INVALID_VALUE', path, 'Decision values are invalid.');
  return value as unknown as BrainstormDecisionV1;
};

const parseDirection = (value: unknown, path: string): BrainstormDirectionV1 | V1Result<never> => {
  if (!isRecord(value) || !exact(value, ['id', 'title', 'summary']))
    return error('UNKNOWN_FIELD', path, 'Direction fields are not exact.');
  if (!validId(value.id) || !nonEmpty(value.title) || typeof value.summary !== 'string')
    return error('INVALID_VALUE', path, 'Direction values are invalid.');
  return value as unknown as BrainstormDirectionV1;
};

const parseAlternative = (
  value: unknown,
  path: string,
): BrainstormAlternativeV1 | V1Result<never> => {
  if (!isRecord(value) || !exact(value, ['id', 'title', 'summary', 'tradeoff']))
    return error('UNKNOWN_FIELD', path, 'Alternative fields are not exact.');
  if (
    !validId(value.id) ||
    !nonEmpty(value.title) ||
    typeof value.summary !== 'string' ||
    typeof value.tradeoff !== 'string'
  )
    return error('INVALID_VALUE', path, 'Alternative values are invalid.');
  return value as unknown as BrainstormAlternativeV1;
};

export const parseBrainstormArtifact = (value: unknown): V1Result<BrainstormArtifactV1> => {
  if (
    !isRecord(value) ||
    !exact(value, [
      'projectId',
      'decisions',
      'directions',
      'alternatives',
      'unresolvedItems',
      'contradictions',
      'notes',
      'discovery',
    ])
  )
    return error('UNKNOWN_FIELD', '$', 'Brainstorm artifact fields are not exact.');
  if (
    !validId(value.projectId) ||
    !Array.isArray(value.decisions) ||
    !Array.isArray(value.directions) ||
    !Array.isArray(value.alternatives)
  )
    return error('INVALID_VALUE', '$', 'Brainstorm identity and collections are invalid.');
  const decisions: BrainstormDecisionV1[] = [];
  const directions: BrainstormDirectionV1[] = [];
  const alternatives: BrainstormAlternativeV1[] = [];
  const ids = new Set<string>();
  for (const [index, item] of value.decisions.entries()) {
    const parsed = parseDecision(item, `decisions[${index}]`);
    if (!('id' in parsed)) return parsed;
    if (ids.has(parsed.id))
      return error('INVALID_VALUE', `decisions[${index}].id`, 'Stable IDs must be unique.');
    ids.add(parsed.id);
    decisions.push(parsed);
  }
  for (const [index, item] of value.directions.entries()) {
    const parsed = parseDirection(item, `directions[${index}]`);
    if (!('id' in parsed)) return parsed;
    if (ids.has(parsed.id))
      return error('INVALID_VALUE', `directions[${index}].id`, 'Stable IDs must be unique.');
    ids.add(parsed.id);
    directions.push(parsed);
  }
  for (const [index, item] of value.alternatives.entries()) {
    const parsed = parseAlternative(item, `alternatives[${index}]`);
    if (!('id' in parsed)) return parsed;
    if (ids.has(parsed.id))
      return error('INVALID_VALUE', `alternatives[${index}].id`, 'Stable IDs must be unique.');
    ids.add(parsed.id);
    alternatives.push(parsed);
  }
  const unresolvedItems = parseStringArray(value.unresolvedItems, 'unresolvedItems');
  if (!unresolvedItems.ok) return { ok: false, error: unresolvedItems.error };
  const contradictions = parseStringArray(value.contradictions, 'contradictions');
  if (!contradictions.ok) return { ok: false, error: contradictions.error };
  const notes = parseStringArray(value.notes, 'notes');
  if (!notes.ok) return { ok: false, error: notes.error };
  let discovery: ProductDiscovery | undefined;
  if (value.discovery !== undefined) {
    const parsed = parseProductDiscovery(value.discovery, [
      ...decisions.flatMap(({ id, category }) => [id, category]),
      ...BRIEF_LINE_IDS,
    ]);
    if (!parsed.ok) return error('INVALID_VALUE', parsed.error.path, parsed.error.message);
    discovery = parsed.value;
  }
  return ok({
    projectId: value.projectId,
    decisions,
    directions,
    alternatives,
    unresolvedItems: unresolvedItems.value,
    contradictions: contradictions.value,
    notes: notes.value,
    ...(discovery === undefined ? {} : { discovery }),
  });
};

export const brainstormArtifactCodec: ArtifactCodec<import('./artifacts').JsonValue> =
  Object.freeze({
    artifactType: BRAINSTORM_ARTIFACT_TYPE,
    arena: 'brainstorm',
    schemaVersion: BRAINSTORM_SCHEMA_VERSION,
    decode: (value: unknown) =>
      parseBrainstormArtifact(value) as unknown as ArtifactCodecResult<
        import('./artifacts').JsonValue
      >,
    encode: (value: import('./artifacts').JsonValue) => value,
  });

export const brainstormCodec = brainstormArtifactCodec;
