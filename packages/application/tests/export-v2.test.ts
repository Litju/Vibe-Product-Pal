import { describe, expect, it } from 'vitest';
import { ExportService, sha256FileContent } from '../src';
import {
  createBrainstormArtifact,
  createDesignSceneArtifact,
  createProductPrototypeArtifact,
  createSystemGraphArtifact,
  validateExportPackage,
  type JsonValue,
} from '@vibeproductpal/domain';

const projectId = 'project-1';

/** A product whose source tree is not the 11-file V1 bundle. */
const productWithFiles = (
  extra: readonly { path: string; content: string }[],
  drop: readonly string[] = [],
) => {
  const product = createProductPrototypeArtifact(projectId, 'snapshot-d') as unknown as {
    source: { files: { path: string; language: string; content: string; origin: string }[] };
  };
  const files = product.source.files
    .filter((file) => !drop.includes(file.path))
    .concat(
      extra.map((file) => ({
        path: file.path,
        language: file.path.endsWith('.tsx') ? 'tsx' : 'text',
        content: file.content,
        origin: 'product-pal-approved',
      })),
    );
  return { ...product, source: { ...product.source, files } };
};

const inputsWith = (product: unknown) => [
  {
    id: 'snapshot-b',
    projectId,
    arena: 'brainstorm' as const,
    payload: createBrainstormArtifact(projectId, 'Idea') as unknown as JsonValue,
    sourceRevision: 1,
  },
  {
    id: 'snapshot-s',
    projectId,
    arena: 'system' as const,
    payload: createSystemGraphArtifact(projectId, 'snapshot-b') as unknown as JsonValue,
    sourceRevision: 1,
  },
  {
    id: 'snapshot-d',
    projectId,
    arena: 'design' as const,
    payload: createDesignSceneArtifact(projectId, 'snapshot-s') as unknown as JsonValue,
    sourceRevision: 1,
  },
  {
    id: 'snapshot-p',
    projectId,
    arena: 'product' as const,
    payload: product as unknown as JsonValue,
    sourceRevision: 1,
  },
];

const nested = productWithFiles([
  { path: 'src/features/cart/Cart.tsx', content: 'export const Cart = () => null;\n' },
  { path: 'db/schema.sql', content: 'create table cart (id integer primary key);\n' },
  { path: 'config/app.yaml', content: 'name: shop\n' },
]);

describe('regression: export of a source tree outside the V1 18-path plan', () => {
  it('produces a V2 package instead of rejecting the tree', () => {
    const result = new ExportService().create(projectId, inputsWith(nested));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.artifact).toMatchObject({
      format: 'vpp-export-package.v2',
      materializationProfile: 'complete-project',
    });
    const plan = result.data.artifact.filePlan;
    expect(plan).toContain('src/features/cart/Cart.tsx');
    expect(plan).toContain('db/schema.sql');
    expect(plan).toContain('.vpp/SHA256SUMS.txt');
    expect([...plan].sort()).toEqual(plan);
    expect(new Set(plan).size).toBe(plan.length);
    expect(validateExportPackage(result.data.artifact, projectId)).toMatchObject({ ok: true });
  });

  it('keeps clean-source free of every .vpp file and complete-project carries them all', () => {
    const clean = new ExportService().create(projectId, inputsWith(nested), true, 'clean-source');
    expect(clean.ok).toBe(true);
    if (!clean.ok) return;
    expect(clean.data.files.some((file) => file.path.startsWith('.vpp/'))).toBe(false);
    expect(clean.data.files.map((file) => file.path)).toContain('src/features/cart/Cart.tsx');

    const complete = new ExportService().create(projectId, inputsWith(nested));
    if (!complete.ok) throw new Error('complete export failed');
    const metadata = complete.data.files
      .map((file) => file.path)
      .filter((path) => path.startsWith('.vpp/'));
    expect(metadata.sort()).toEqual(
      [
        '.vpp/brainstorm.json',
        '.vpp/design.json',
        '.vpp/product.json',
        '.vpp/provenance.json',
        '.vpp/manifest.json',
        '.vpp/SHA256SUMS.txt',
        '.vpp/system.json',
      ].sort(),
    );
  });

  it('writes a manifest with per-file sha256 and byte counts, the fingerprint and the scripts', () => {
    const result = new ExportService().create(projectId, inputsWith(nested));
    if (!result.ok) throw new Error('export failed');
    const manifest = result.data.manifest as {
      format: string;
      sourceFingerprint: string;
      scripts: Record<string, string>;
      files: { path: string; sha256: string; bytes: number }[];
    };
    expect(manifest.format).toBe('vpp-export-manifest.v2');
    expect(manifest.sourceFingerprint).toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(manifest.scripts.typecheck).toBe('tsc --noEmit');
    const cart = manifest.files.find((file) => file.path === 'src/features/cart/Cart.tsx');
    const content = 'export const Cart = () => null;\n';
    expect(cart).toEqual({
      path: 'src/features/cart/Cart.tsx',
      sha256: sha256FileContent(content),
      bytes: new TextEncoder().encode(content).length,
    });
    const checksums = result.data.files.find((file) => file.path === '.vpp/SHA256SUMS.txt');
    expect(checksums?.content).toContain(
      `${sha256FileContent(content)}  src/features/cart/Cart.tsx`,
    );
    expect(checksums?.content).not.toContain('SHA256SUMS.txt\n');
  });

  it('is deterministic: two exports of the same input are byte-identical', () => {
    const first = new ExportService().create(projectId, inputsWith(nested));
    const second = new ExportService().create(projectId, inputsWith(nested));
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first.ok && first.data.files.map((file) => [file.path, file.sha256])).toEqual(
      second.ok && second.data.files.map((file) => [file.path, file.sha256]),
    );
  });

  it('rejects a source tree that carries an environment file or an unsupported type', () => {
    const withEnv = new ExportService().create(
      projectId,
      inputsWith(productWithFiles([{ path: '.env', content: 'TOKEN=1' }])),
    );
    expect(withEnv).toMatchObject({ ok: false, error: { code: 'INVALID_SNAPSHOT' } });
    const withImage = new ExportService().create(
      projectId,
      inputsWith(productWithFiles([{ path: 'public/logo.png', content: 'x' }])),
    );
    expect(withImage).toMatchObject({ ok: false, error: { code: 'INVALID_SNAPSHOT' } });
  });

  it('rejects a V2 source whose entrypoint is missing', () => {
    const missing = productWithFiles([], ['src/main.tsx']);
    expect(new ExportService().create(projectId, inputsWith(missing))).toMatchObject({
      ok: false,
      error: { code: 'INVALID_SNAPSHOT' },
    });
  });
});
