import {
  canonicalJsonStringify,
  createProductSourceBundle,
  sha256Text,
  validateExportPackage,
  type JsonValue,
} from '@vibeproductpal/domain';
import {
  EXPORT_PACKAGE_V2_FORMAT,
  V1_EXPORT_FILE_PLAN,
  validateWorkspaceTree,
  type ExportPackageArtifact,
  type ExportPackageArtifactV1,
  type ExportSnapshotMapV1,
  type ExportPackageArtifactV2,
} from '@vibeproductpal/domain';
import {
  parseBrainstormArtifact,
  parseDesignSceneArtifact,
  parseProductPrototypeArtifact,
  parseSystemGraphArtifact,
  type ProductPrototypeArtifactV1,
} from '@vibeproductpal/contracts';

/** SHA-256 over the exact UTF-8 bytes that will be written to an export file. */
export const sha256FileContent = (value: string): string => sha256Text(value);

export interface ExportSnapshotInput {
  readonly id: string;
  readonly projectId: string;
  readonly arena: 'brainstorm' | 'system' | 'design' | 'product';
  readonly payload: JsonValue;
  readonly sourceRevision: number;
}
export interface ExportFile {
  readonly path: string;
  readonly content: string;
  readonly sha256: string;
}
export interface ExportPackage {
  readonly artifact: ExportPackageArtifact;
  readonly files: readonly ExportFile[];
  readonly manifest: JsonValue;
  readonly checksums: string;
}
export type ExportErrorCode =
  | 'MISSING_SNAPSHOT'
  | 'PROJECT_MISMATCH'
  | 'INVALID_SNAPSHOT'
  | 'HASH_FAILURE';
export type ExportServiceResult =
  | { readonly ok: true; readonly data: ExportPackage }
  | {
      readonly ok: false;
      readonly error: { readonly code: ExportErrorCode; readonly message: string };
    };
const fail = (code: ExportErrorCode, message: string): ExportServiceResult => ({
  ok: false,
  error: { code, message },
});
const stringify = (value: JsonValue): string => {
  const result = canonicalJsonStringify(value);
  if (!result.ok) throw new Error(result.error.path);
  return result.value;
};
const hash = (content: string): string => {
  return sha256FileContent(content);
};
const V1_SOURCE_PATHS = V1_EXPORT_FILE_PLAN.filter((path) => !path.startsWith('.vpp/'));
const sameSourcePaths = (paths: readonly string[]): boolean =>
  paths.length === V1_SOURCE_PATHS.length && V1_SOURCE_PATHS.every((path) => paths.includes(path));
const utf8Length = (value: string): number => new TextEncoder().encode(value).length;
const byPath = (left: { readonly path: string }, right: { readonly path: string }): number =>
  left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
const expectedArenas = ['brainstorm', 'system', 'design', 'product'] as const;
type ExpectedArena = (typeof expectedArenas)[number];
const isExpectedArena = (value: unknown): value is ExpectedArena =>
  typeof value === 'string' && expectedArenas.includes(value as ExpectedArena);
const parsedPayload = (arena: ExpectedArena, value: unknown): JsonValue | undefined => {
  const parsed =
    arena === 'brainstorm'
      ? parseBrainstormArtifact(value)
      : arena === 'system'
        ? parseSystemGraphArtifact(value)
        : arena === 'design'
          ? parseDesignSceneArtifact(value)
          : parseProductPrototypeArtifact(value);
  return parsed.ok ? (parsed.value as unknown as JsonValue) : undefined;
};

export class ExportService {
  public create(
    projectId: string,
    inputs: readonly ExportSnapshotInput[],
    includeRuntime = true,
    materializationProfile: 'complete-project' | 'clean-source' = 'complete-project',
  ): ExportServiceResult {
    if (
      typeof projectId !== 'string' ||
      projectId.trim() === '' ||
      !Array.isArray(inputs) ||
      typeof includeRuntime !== 'boolean' ||
      !['complete-project', 'clean-source'].includes(materializationProfile)
    )
      return fail('INVALID_SNAPSHOT', 'The export request is not valid bounded data.');
    const byArena = new Map<ExpectedArena, ExportSnapshotInput>();
    for (const candidate of inputs as readonly unknown[]) {
      if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate))
        return fail('INVALID_SNAPSHOT', 'Accepted snapshot records must be plain objects.');
      const input = candidate as Partial<ExportSnapshotInput>;
      if (
        !isExpectedArena(input.arena) ||
        typeof input.id !== 'string' ||
        input.id.trim() === '' ||
        typeof input.projectId !== 'string' ||
        typeof input.sourceRevision !== 'number' ||
        !Number.isSafeInteger(input.sourceRevision) ||
        input.sourceRevision < 1
      )
        return fail('INVALID_SNAPSHOT', 'Accepted snapshot identity or revision is invalid.');
      if (byArena.has(input.arena))
        return fail('INVALID_SNAPSHOT', `Accepted ${input.arena} snapshot was duplicated.`);
      if (input.projectId !== projectId)
        return fail(
          'PROJECT_MISMATCH',
          'All accepted snapshots must belong to the active project.',
        );
      const payload = parsedPayload(input.arena, input.payload);
      if (payload === undefined)
        return fail('INVALID_SNAPSHOT', `Accepted ${input.arena} snapshot payload is invalid.`);
      if (
        payload === null ||
        typeof payload !== 'object' ||
        Array.isArray(payload) ||
        !('projectId' in payload) ||
        payload.projectId !== projectId
      )
        return fail(
          'PROJECT_MISMATCH',
          `Accepted ${input.arena} snapshot payload belongs to another project.`,
        );
      byArena.set(input.arena, { ...input, payload } as ExportSnapshotInput);
    }
    for (const arena of expectedArenas)
      if (!byArena.has(arena))
        return fail('MISSING_SNAPSHOT', `Accepted ${arena} snapshot is required.`);
    try {
      const ids = {
        brainstorm: byArena.get('brainstorm')!.id,
        system: byArena.get('system')!.id,
        design: byArena.get('design')!.id,
        product: byArena.get('product')!.id,
      };
      const payloadFor = (arena: ExpectedArena): JsonValue => byArena.get(arena)!.payload;
      const product = payloadFor('product') as unknown as ProductPrototypeArtifactV1;
      const source = product.source ?? createProductSourceBundle(projectId);
      const sourceFiles = source.files.map((file) => ({ path: file.path, content: file.content }));
      const provenance: JsonValue = {
        format: 'vpp-provenance.v1',
        projectId,
        acceptedSnapshots: { ...ids },
        sourceRevision: source.revision,
        generatedBy: 'VibeProductPal',
        standalone: true,
      };
      if (!sameSourcePaths(sourceFiles.map((file) => file.path)))
        return this.createV2({
          projectId,
          ids,
          payloadFor,
          source,
          includeRuntime,
          materializationProfile,
        });
      const base: readonly { readonly path: string; readonly content: string }[] = [
        ...sourceFiles,
        { path: '.vpp/brainstorm.json', content: stringify(payloadFor('brainstorm')) },
        { path: '.vpp/system.json', content: stringify(payloadFor('system')) },
        { path: '.vpp/design.json', content: stringify(payloadFor('design')) },
        { path: '.vpp/product.json', content: stringify(payloadFor('product')) },
        { path: '.vpp/provenance.json', content: stringify(provenance) },
      ];
      const actualPaths = new Set(base.map((file) => file.path));
      const requiredBeforeManifest = V1_EXPORT_FILE_PLAN.filter(
        (path) => !['.vpp/manifest.json', '.vpp/SHA256SUMS.txt'].includes(path),
      );
      if (
        requiredBeforeManifest.some((path) => !actualPaths.has(path)) ||
        actualPaths.size !== requiredBeforeManifest.length
      )
        return fail(
          'INVALID_SNAPSHOT',
          'Product source does not match the standalone V1 file plan.',
        );
      const listed = base.map((file) => ({ path: file.path, sha256: hash(file.content) }));
      const manifest: JsonValue = {
        format: 'vpp-export-manifest.v1',
        projectId,
        acceptedSnapshots: { ...ids },
        includeRuntime,
        materializationProfile,
        entrypoint: source.entrypoint,
        scripts: source.scripts,
        files: listed,
      };
      const manifestContent = stringify(manifest);
      const manifestHash = hash(manifestContent);
      const withoutChecksums = [
        ...base,
        { path: '.vpp/manifest.json', content: manifestContent },
      ].sort(
        (left, right) =>
          V1_EXPORT_FILE_PLAN.indexOf(left.path) - V1_EXPORT_FILE_PLAN.indexOf(right.path),
      );
      const checksums =
        withoutChecksums.map((file) => `${hash(file.content)}  ${file.path}`).join('\n') + '\n';
      const all = [...withoutChecksums, { path: '.vpp/SHA256SUMS.txt', content: checksums }].sort(
        (left, right) =>
          V1_EXPORT_FILE_PLAN.indexOf(left.path) - V1_EXPORT_FILE_PLAN.indexOf(right.path),
      );
      const artifact: ExportPackageArtifactV1 = {
        projectId,
        acceptedSnapshots: ids as ExportSnapshotMapV1,
        filePlan: V1_EXPORT_FILE_PLAN,
        includeRuntime,
        manifestHash,
        materializationProfile,
      };
      const validArtifact = validateExportPackage(artifact, projectId);
      if (!validArtifact.ok) return fail('INVALID_SNAPSHOT', validArtifact.error.message);
      const files = all.map((file) => ({ ...file, sha256: hash(file.content) }));
      return { ok: true, data: { artifact, files, manifest, checksums } };
    } catch {
      return fail('HASH_FAILURE', 'The export package could not be serialized or hashed.');
    }
  }

  /**
   * V2 is the package for any other source tree: a dynamic, sorted file plan
   * validated by the workspace path rules. Output has no timestamps, so two
   * exports of the same input are byte-identical.
   */
  private createV2(input: {
    readonly projectId: string;
    readonly ids: ExportSnapshotMapV1;
    readonly payloadFor: (arena: ExpectedArena) => JsonValue;
    readonly source: {
      readonly entrypoint: string;
      readonly revision: number;
      readonly scripts: Readonly<Record<string, string>>;
      readonly files: readonly { readonly path: string; readonly content: string }[];
    };
    readonly includeRuntime: boolean;
    readonly materializationProfile: 'complete-project' | 'clean-source';
  }): ExportServiceResult {
    const { projectId, ids, payloadFor, source, includeRuntime, materializationProfile } = input;
    const sourceFiles = source.files
      .map((file) => ({ path: file.path, content: file.content }))
      .sort(byPath);
    const tree = validateWorkspaceTree(sourceFiles);
    if (!tree.ok)
      return fail('INVALID_SNAPSHOT', `Product source cannot be exported: ${tree.error.message}`);
    if (!sourceFiles.some((file) => file.path === source.entrypoint))
      return fail('INVALID_SNAPSHOT', 'Product source entrypoint is missing from the source tree.');
    const sourceFingerprint = `sha256:${hash(
      sourceFiles
        .map(({ path, content }) => `${path}\0${content}`)
        .sort()
        .join('\n'),
    )}`;
    const metadata: { readonly path: string; readonly content: string }[] = [
      { path: '.vpp/brainstorm.json', content: stringify(payloadFor('brainstorm')) },
      { path: '.vpp/system.json', content: stringify(payloadFor('system')) },
      { path: '.vpp/design.json', content: stringify(payloadFor('design')) },
      { path: '.vpp/product.json', content: stringify(payloadFor('product')) },
      {
        path: '.vpp/provenance.json',
        content: stringify({
          format: 'vpp-provenance.v2',
          projectId,
          acceptedSnapshots: { ...ids },
          sourceRevision: source.revision,
          sourceFingerprint,
          generatedBy: 'VibeProductPal',
          standalone: true,
        }),
      },
    ];
    const complete = materializationProfile === 'complete-project';
    const described = complete ? [...sourceFiles, ...metadata] : sourceFiles;
    const manifest: JsonValue = {
      format: 'vpp-export-manifest.v2',
      projectId,
      acceptedSnapshots: { ...ids },
      includeRuntime,
      materializationProfile,
      entrypoint: source.entrypoint,
      scripts: { ...source.scripts },
      sourceFingerprint,
      files: [...described].sort(byPath).map((file) => ({
        path: file.path,
        sha256: hash(file.content),
        bytes: utf8Length(file.content),
      })),
    };
    const manifestContent = stringify(manifest);
    const manifestHash = hash(manifestContent);
    const withManifest = complete
      ? [...described, { path: '.vpp/manifest.json', content: manifestContent }].sort(byPath)
      : described;
    const checksums =
      withManifest.map((file) => `${hash(file.content)}  ${file.path}`).join('\n') + '\n';
    const all = (
      complete
        ? [...withManifest, { path: '.vpp/SHA256SUMS.txt', content: checksums }]
        : withManifest
    ).sort(byPath);
    const filePlan = all.map((file) => file.path);
    const artifact: ExportPackageArtifactV2 = {
      format: EXPORT_PACKAGE_V2_FORMAT,
      projectId,
      acceptedSnapshots: ids,
      filePlan,
      includeRuntime,
      manifestHash,
      materializationProfile,
    };
    const valid = validateExportPackage(artifact, projectId);
    if (!valid.ok) return fail('INVALID_SNAPSHOT', valid.error.message);
    const files = all.map((file) => ({ ...file, sha256: hash(file.content) }));
    return { ok: true, data: { artifact, files, manifest, checksums } };
  }
}

export const createExportPackage = (
  projectId: string,
  inputs: readonly ExportSnapshotInput[],
  includeRuntime = true,
): ExportServiceResult => new ExportService().create(projectId, inputs, includeRuntime);
