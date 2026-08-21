import {
  canonicalJsonStringify,
  createProductSourceBundle,
  validateExportPackage,
  type JsonValue,
} from '@vibeproductpal/domain';
import {
  V1_EXPORT_FILE_PLAN,
  type ExportPackageArtifactV1,
  type ExportSnapshotMapV1,
} from '@vibeproductpal/domain';
import {
  parseBrainstormArtifact,
  parseDesignSceneArtifact,
  parseProductPrototypeArtifact,
  parseSystemGraphArtifact,
  type ProductPrototypeArtifactV1,
} from '@vibeproductpal/contracts';

const SHA256_ROUND_CONSTANTS = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const;
const rotateRight = (value: number, amount: number): number =>
  (value >>> amount) | (value << (32 - amount));

/** SHA-256 over the exact UTF-8 bytes that will be written to an export file. */
export const sha256FileContent = (value: string): string => {
  const input = new TextEncoder().encode(value);
  const bitLength = input.length * 8;
  const paddedLength = Math.ceil((input.length + 9) / 64) * 64;
  const message = new Uint8Array(paddedLength);
  message.set(input);
  message[input.length] = 0x80;
  const highLength = Math.floor(bitLength / 0x100000000);
  const lowLength = bitLength >>> 0;
  const lengthOffset = paddedLength - 8;
  message[lengthOffset] = highLength >>> 24;
  message[lengthOffset + 1] = highLength >>> 16;
  message[lengthOffset + 2] = highLength >>> 8;
  message[lengthOffset + 3] = highLength;
  message[lengthOffset + 4] = lowLength >>> 24;
  message[lengthOffset + 5] = lowLength >>> 16;
  message[lengthOffset + 6] = lowLength >>> 8;
  message[lengthOffset + 7] = lowLength;
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  for (let offset = 0; offset < paddedLength; offset += 64) {
    const words = new Uint32Array(64);
    for (let index = 0; index < 16; index += 1) {
      const byteOffset = offset + index * 4;
      words[index] =
        (message[byteOffset]! << 24) |
        (message[byteOffset + 1]! << 16) |
        (message[byteOffset + 2]! << 8) |
        message[byteOffset + 3]!;
    }
    for (let index = 16; index < 64; index += 1) {
      const previous = words[index - 15]!;
      const secondPrevious = words[index - 2]!;
      const sigma0 = rotateRight(previous, 7) ^ rotateRight(previous, 18) ^ (previous >>> 3);
      const sigma1 =
        rotateRight(secondPrevious, 17) ^ rotateRight(secondPrevious, 19) ^ (secondPrevious >>> 10);
      words[index] = (words[index - 16]! + sigma0 + words[index - 7]! + sigma1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let index = 0; index < 64; index += 1) {
      const sigma1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const choose = (e & f) ^ (~e & g);
      const temp1 = (h + sigma1 + choose + SHA256_ROUND_CONSTANTS[index]! + words[index]!) >>> 0;
      const sigma0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (sigma0 + majority) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, '0'))
    .join('');
};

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
  readonly artifact: ExportPackageArtifactV1;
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
}

export const createExportPackage = (
  projectId: string,
  inputs: readonly ExportSnapshotInput[],
  includeRuntime = true,
): ExportServiceResult => new ExportService().create(projectId, inputs, includeRuntime);
