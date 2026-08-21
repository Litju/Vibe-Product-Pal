import type { JsonValue } from './model';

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
export interface ExportPackageError {
  readonly code: 'PROJECT_MISMATCH' | 'INVALID_VALUE' | 'MISSING_SNAPSHOT' | 'UNSAFE_PATH';
  readonly path: string;
  readonly message: string;
}
export type ExportPackageResult =
  | { readonly ok: true; readonly value: ExportPackageArtifactV1 }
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
export const validateExportPackage = (
  value: unknown,
  expectedProjectId?: string,
): ExportPackageResult => {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return fail('INVALID_VALUE', '$', 'Export package must be a plain object.');
  const pack = value as Partial<ExportPackageArtifactV1>;
  if (
    !id(pack.projectId) ||
    pack.acceptedSnapshots === undefined ||
    !id(pack.acceptedSnapshots.brainstorm) ||
    !id(pack.acceptedSnapshots.system) ||
    !id(pack.acceptedSnapshots.design) ||
    !id(pack.acceptedSnapshots.product) ||
    !Array.isArray(pack.filePlan) ||
    typeof pack.includeRuntime !== 'boolean' ||
    typeof pack.manifestHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(pack.manifestHash) ||
    !['complete-project', 'clean-source'].includes(String(pack.materializationProfile))
  )
    return fail('INVALID_VALUE', '$', 'Export package values are invalid.');
  const plan = pack.filePlan as readonly string[];
  if (plan.some((path) => !safePath(path)))
    return fail('UNSAFE_PATH', 'filePlan', 'Export paths must remain relative and traversal-free.');
  if (expectedProjectId !== undefined && pack.projectId !== expectedProjectId)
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
  return { ok: true, value: pack as ExportPackageArtifactV1 };
};
export const exportPackageArtifactAsJson = (value: ExportPackageArtifactV1): JsonValue =>
  value as unknown as JsonValue;
