import {
  EXPORT_PACKAGE_V2_FORMAT,
  V1_EXPORT_FILE_PLAN,
  validateExportPackage,
  type ExportPackageArtifactV2,
} from '@vibeproductpal/domain';
import type {
  ArtifactCodec,
  ArtifactCodecError,
  ArtifactCodecResult,
  JsonValue,
} from './artifacts';

export const EXPORT_PACKAGE_ARTIFACT_TYPE = 'export-package.v1' as const;
export const EXPORT_PACKAGE_SCHEMA_VERSION = 1 as const;
/** The export file plan has exactly one authority: the domain. */
export const EXPORT_PACKAGE_FILE_PLAN = V1_EXPORT_FILE_PLAN;
export type ExportSnapshotMapV1 = Readonly<{
  brainstorm: string;
  system: string;
  design: string;
  product: string;
}>;
export interface ExportPackageArtifactV1 {
  readonly projectId: string;
  readonly acceptedSnapshots: ExportSnapshotMapV1;
  readonly filePlan: readonly string[];
  readonly includeRuntime: boolean;
  readonly manifestHash: string;
  readonly materializationProfile: 'complete-project' | 'clean-source';
}
export type { ExportPackageArtifactV2 };
export type ExportPackageArtifact = ExportPackageArtifactV1 | ExportPackageArtifactV2;

type R = Record<string, unknown>;
type V1Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ArtifactCodecError };
const rec = (v: unknown): v is R => v !== null && typeof v === 'object' && !Array.isArray(v);
const exact = (v: R, keys: readonly string[]) =>
  Object.getOwnPropertySymbols(v).length === 0 && Object.keys(v).every((key) => keys.includes(key));
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const id = (v: unknown): v is string =>
  nonEmpty(v) && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const safePath = (v: unknown): v is string =>
  nonEmpty(v) &&
  !v.startsWith('/') &&
  !/^[A-Za-z]:[\\/]/.test(v) &&
  v.split(/[\\/]/).every((part) => part !== '..' && part !== '');
const failure = (
  code:
    | 'UNKNOWN_FIELD'
    | 'INVALID_VALUE'
    | 'CROSS_PROJECT_REFERENCE'
    | 'UNSUPPORTED_SCHEMA_VERSION',
  path: string,
  message: string,
): V1Result<never> => ({ ok: false, error: { code, path, message } });

const V2_KEYS = [
  'format',
  'projectId',
  'acceptedSnapshots',
  'filePlan',
  'includeRuntime',
  'manifestHash',
  'materializationProfile',
];

/** Accepts the exact V1 package, or a V2 package whose dynamic plan the domain validates. */
export const parseExportPackageArtifact = (v: unknown): V1Result<ExportPackageArtifact> => {
  if (rec(v) && v.format === EXPORT_PACKAGE_V2_FORMAT) {
    if (!exact(v, V2_KEYS))
      return failure('UNKNOWN_FIELD', '$', 'Export package fields are not exact.');
    const checked = validateExportPackage(v);
    if (!checked.ok) return failure('INVALID_VALUE', checked.error.path, checked.error.message);
    return { ok: true, value: checked.value };
  }
  if (
    !rec(v) ||
    !exact(v, [
      'projectId',
      'acceptedSnapshots',
      'filePlan',
      'includeRuntime',
      'manifestHash',
      'materializationProfile',
    ])
  )
    return failure('UNKNOWN_FIELD', '$', 'Export package fields are not exact.');
  const snapshots = v.acceptedSnapshots;
  if (
    !id(v.projectId) ||
    !rec(snapshots) ||
    !exact(snapshots, ['brainstorm', 'system', 'design', 'product']) ||
    !['brainstorm', 'system', 'design', 'product'].every((key) => id(snapshots[key])) ||
    !Array.isArray(v.filePlan) ||
    !v.filePlan.every(safePath) ||
    typeof v.includeRuntime !== 'boolean' ||
    !['complete-project', 'clean-source'].includes(v.materializationProfile as string) ||
    typeof v.manifestHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(v.manifestHash)
  )
    return failure('INVALID_VALUE', '$', 'Export package identity or plan is invalid.');
  const plan = v.filePlan as string[];
  if (plan.length !== new Set(plan).size)
    return failure('INVALID_VALUE', 'filePlan', 'Export paths must be unique.');
  if (
    plan.length !== EXPORT_PACKAGE_FILE_PLAN.length ||
    plan.some((path, index) => path !== EXPORT_PACKAGE_FILE_PLAN[index])
  )
    return failure(
      'INVALID_VALUE',
      'filePlan',
      'Export paths must match the deterministic V1 plan.',
    );
  return {
    ok: true,
    value: {
      projectId: v.projectId,
      acceptedSnapshots: snapshots as ExportSnapshotMapV1,
      filePlan: plan,
      includeRuntime: v.includeRuntime,
      manifestHash: v.manifestHash,
      materializationProfile: v.materializationProfile as 'complete-project' | 'clean-source',
    },
  };
};

export const exportPackageArtifactCodec: ArtifactCodec<JsonValue> = Object.freeze({
  artifactType: EXPORT_PACKAGE_ARTIFACT_TYPE,
  arena: 'export',
  schemaVersion: EXPORT_PACKAGE_SCHEMA_VERSION,
  decode: (value: unknown) =>
    parseExportPackageArtifact(value) as unknown as ArtifactCodecResult<JsonValue>,
  encode: (value: JsonValue) => value,
});
export const exportPackageCodec = exportPackageArtifactCodec;
