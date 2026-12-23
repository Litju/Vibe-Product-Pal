import type { JsonValue } from './model';
import { validateWorkspacePath } from './workspace-tree';

export interface ExportSnapshotMapV1 {
  readonly brainstorm: string;
  readonly system: string;
  readonly design: string;
  readonly product: string;
}
export interface ExportPackageArtifactV1 {
  readonly projectId: string;
  readonly acceptedSnapshots: ExportSnapshotMapV1;
  readonly filePlan: readonly string[];
  readonly includeRuntime: boolean;
  readonly manifestHash: string;
  readonly materializationProfile: 'complete-project' | 'clean-source';
}
/** V2 packages carry a dynamic, sorted file plan and name their format explicitly. */
export const EXPORT_PACKAGE_V2_FORMAT = 'vpp-export-package.v2' as const;
export interface ExportPackageArtifactV2 extends Omit<ExportPackageArtifactV1, 'filePlan'> {
  readonly format: typeof EXPORT_PACKAGE_V2_FORMAT;
  readonly filePlan: readonly string[];
}
export type ExportPackageArtifact = ExportPackageArtifactV1 | ExportPackageArtifactV2;
export const V1_EXPORT_FILE_PLAN = Object.freeze([
  '.gitignore',
  'README.md',
  'package.json',
  'index.html',
  'tsconfig.json',
  'vite.config.ts',
  'src/main.tsx',
  'src/App.tsx',
  'src/product.ts',
  'src/styles.css',
  'tests/product.test.ts',
  '.vpp/brainstorm.json',
  '.vpp/system.json',
  '.vpp/design.json',
  '.vpp/product.json',
  '.vpp/provenance.json',
  '.vpp/manifest.json',
  '.vpp/SHA256SUMS.txt',
]);
/** The only `.vpp/` names a V2 package may contain. */
export const V2_METADATA_FILE_PLAN = Object.freeze([
  '.vpp/brainstorm.json',
  '.vpp/system.json',
  '.vpp/design.json',
  '.vpp/product.json',
  '.vpp/provenance.json',
  '.vpp/manifest.json',
  '.vpp/SHA256SUMS.txt',
]);
export interface ExportPackageError {
  readonly code: 'PROJECT_MISMATCH' | 'INVALID_VALUE' | 'MISSING_SNAPSHOT' | 'UNSAFE_PATH';
  readonly path: string;
  readonly message: string;
}
export type ExportPackageResult =
  | { readonly ok: true; readonly value: ExportPackageArtifact }
  | { readonly ok: false; readonly error: ExportPackageError };
const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const safePath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  !value.startsWith('/') &&
  !/^[A-Za-z]:[\\/]/.test(value) &&
  value.split(/[\\/]/).every((part) => part !== '..' && part !== '');
const fail = (
  code: ExportPackageError['code'],
  path: string,
  message: string,
): ExportPackageResult => ({ ok: false, error: { code, path, message } });
export const createExportPackageArtifact = (
  projectId: string,
  acceptedSnapshots: ExportSnapshotMapV1,
  manifestHash = '0'.repeat(64),
): ExportPackageArtifactV1 => ({
  projectId,
  acceptedSnapshots,
  filePlan: V1_EXPORT_FILE_PLAN,
  includeRuntime: true,
  manifestHash,
  materializationProfile: 'complete-project',
});

/**
 * A V2 path is a workspace path, except that `.vpp/` is reserved for the known
 * metadata names. Anything else under `.vpp/` is rejected.
 */
const v2PathError = (path: string): string | null => {
  if (path.startsWith('.vpp/') || path === '.vpp')
    return (V2_METADATA_FILE_PLAN as readonly string[]).includes(path)
      ? null
      : 'Only the known .vpp metadata names are allowed.';
  const valid = validateWorkspacePath(path);
  return valid.ok ? null : valid.error.message;
};

const validateV2 = (
  pack: Record<string, unknown>,
  expectedProjectId?: string,
): ExportPackageResult => {
  const snapshots = pack.acceptedSnapshots as Partial<ExportSnapshotMapV1> | undefined;
  if (
    !id(pack.projectId) ||
    snapshots === null ||
    typeof snapshots !== 'object' ||
    !id(snapshots.brainstorm) ||
    !id(snapshots.system) ||
    !id(snapshots.design) ||
    !id(snapshots.product) ||
    !Array.isArray(pack.filePlan) ||
    typeof pack.includeRuntime !== 'boolean' ||
    typeof pack.manifestHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(pack.manifestHash) ||
    (pack.materializationProfile !== 'complete-project' &&
      pack.materializationProfile !== 'clean-source')
  )
    return fail('INVALID_VALUE', '$', 'Export package values are invalid.');
  const plan = pack.filePlan as unknown[];
  if (plan.some((path) => !safePath(path)))
    return fail('UNSAFE_PATH', 'filePlan', 'Export paths must remain relative and traversal-free.');
  const paths = plan as string[];
  for (const [index, path] of paths.entries()) {
    const error = v2PathError(path);
    if (error !== null) return fail('UNSAFE_PATH', `filePlan[${index}]`, error);
    if (index > 0 && !(paths[index - 1]! < path))
      return fail('INVALID_VALUE', 'filePlan', 'The V2 file plan must be sorted and unique.');
  }
  if (expectedProjectId !== undefined && pack.projectId !== expectedProjectId)
    return fail('PROJECT_MISMATCH', 'projectId', 'The export belongs to another project.');
  const metadata = paths.filter((path) => path.startsWith('.vpp/'));
  if (pack.materializationProfile === 'clean-source' && metadata.length > 0)
    return fail('INVALID_VALUE', 'filePlan', 'A clean-source export must contain no .vpp files.');
  if (
    pack.materializationProfile === 'complete-project' &&
    !V2_METADATA_FILE_PLAN.every((path) => paths.includes(path))
  )
    return fail(
      'INVALID_VALUE',
      'filePlan',
      'A complete-project export must carry every .vpp metadata file.',
    );
  return {
    ok: true,
    value: { ...pack, format: EXPORT_PACKAGE_V2_FORMAT } as unknown as ExportPackageArtifactV2,
  };
};

export const validateExportPackage = (
  value: unknown,
  expectedProjectId?: string,
): ExportPackageResult => {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return fail('INVALID_VALUE', '$', 'Export package must be a plain object.');
  const pack = value as Record<string, unknown>;
  if (pack.format === EXPORT_PACKAGE_V2_FORMAT) return validateV2(pack, expectedProjectId);
  if (pack.format !== undefined)
    return fail('INVALID_VALUE', 'format', 'Unsupported export package format.');
  const v1 = pack as Partial<ExportPackageArtifactV1>;
  if (
    !id(v1.projectId) ||
    v1.acceptedSnapshots === undefined ||
    !id(v1.acceptedSnapshots.brainstorm) ||
    !id(v1.acceptedSnapshots.system) ||
    !id(v1.acceptedSnapshots.design) ||
    !id(v1.acceptedSnapshots.product) ||
    !Array.isArray(v1.filePlan) ||
    typeof v1.includeRuntime !== 'boolean' ||
    typeof v1.manifestHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(v1.manifestHash) ||
    !['complete-project', 'clean-source'].includes(String(v1.materializationProfile))
  )
    return fail('INVALID_VALUE', '$', 'Export package values are invalid.');
  const plan = v1.filePlan as readonly string[];
  if (plan.some((path) => !safePath(path)))
    return fail('UNSAFE_PATH', 'filePlan', 'Export paths must remain relative and traversal-free.');
  if (expectedProjectId !== undefined && v1.projectId !== expectedProjectId)
    return fail('PROJECT_MISMATCH', 'projectId', 'The export belongs to another project.');
  if (
    plan.length !== V1_EXPORT_FILE_PLAN.length ||
    plan.some((path, index) => path !== V1_EXPORT_FILE_PLAN[index])
  )
    return fail(
      'INVALID_VALUE',
      'filePlan',
      'The package paths must match the deterministic V1 plan.',
    );
  if (new Set(plan).size !== plan.length)
    return fail('INVALID_VALUE', 'filePlan', 'Package paths must be unique.');
  return { ok: true, value: v1 as ExportPackageArtifactV1 };
};
export const exportPackageArtifactAsJson = (value: ExportPackageArtifact): JsonValue =>
  value as unknown as JsonValue;
