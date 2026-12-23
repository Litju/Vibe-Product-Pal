import { describe, expect, it } from 'vitest';
import { V2_METADATA_FILE_PLAN, V1_EXPORT_FILE_PLAN, validateExportPackage } from '../src';

const hash = 'a'.repeat(64);
const snapshots = { brainstorm: 'b-1', system: 's-1', design: 'd-1', product: 'p-1' };
const v2 = (overrides: Record<string, unknown> = {}) => ({
  format: 'vpp-export-package.v2',
  projectId: 'project-1',
  acceptedSnapshots: snapshots,
  filePlan: ['README.md', 'src/features/cart/Cart.tsx', ...V2_METADATA_FILE_PLAN].sort(),
  includeRuntime: true,
  manifestHash: hash,
  materializationProfile: 'complete-project',
  ...overrides,
});

describe('export package validation', () => {
  it('accepts the exact V1 plan and nothing else without a format', () => {
    const v1 = {
      projectId: 'project-1',
      acceptedSnapshots: snapshots,
      filePlan: [...V1_EXPORT_FILE_PLAN],
      includeRuntime: true,
      manifestHash: hash,
      materializationProfile: 'complete-project',
    };
    expect(validateExportPackage(v1, 'project-1')).toMatchObject({ ok: true });
    expect(
      validateExportPackage(
        { ...v1, filePlan: [...V1_EXPORT_FILE_PLAN, 'src/extra.ts'] },
        'project-1',
      ),
    ).toMatchObject({ ok: false });
  });

  it('accepts a sorted V2 plan with nested paths and the known metadata names', () => {
    expect(validateExportPackage(v2(), 'project-1')).toMatchObject({ ok: true });
  });

  it('rejects an unsorted or duplicated V2 plan', () => {
    expect(
      validateExportPackage(v2({ filePlan: ['src/b.ts', 'src/a.ts', ...V2_METADATA_FILE_PLAN] })),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
    expect(
      validateExportPackage(v2({ filePlan: ['src/a.ts', 'src/a.ts', ...V2_METADATA_FILE_PLAN] })),
    ).toMatchObject({ ok: false });
  });

  it('allows .vpp only for the known metadata names', () => {
    expect(
      validateExportPackage(v2({ filePlan: [...V2_METADATA_FILE_PLAN, '.vpp/notes.json'].sort() })),
    ).toMatchObject({ ok: false, error: { code: 'UNSAFE_PATH' } });
  });

  it('rejects clean-source packages that carry .vpp files and complete packages that omit them', () => {
    expect(validateExportPackage(v2({ materializationProfile: 'clean-source' }))).toMatchObject({
      ok: false,
    });
    expect(
      validateExportPackage(v2({ filePlan: ['README.md', 'src/a.ts', '.vpp/brainstorm.json'] })),
    ).toMatchObject({ ok: false });
    expect(
      validateExportPackage(
        v2({ materializationProfile: 'clean-source', filePlan: ['README.md', 'src/a.ts'] }),
      ),
    ).toMatchObject({ ok: true });
  });

  it('rejects traversal, absolute paths and an unknown format', () => {
    expect(
      validateExportPackage(v2({ filePlan: ['../x.ts', ...V2_METADATA_FILE_PLAN] })),
    ).toMatchObject({
      ok: false,
      error: { code: 'UNSAFE_PATH' },
    });
    expect(
      validateExportPackage(v2({ filePlan: ['/x.ts', ...V2_METADATA_FILE_PLAN] })),
    ).toMatchObject({
      ok: false,
    });
    expect(validateExportPackage(v2({ format: 'vpp-export-package.v3' }))).toMatchObject({
      ok: false,
    });
  });

  it('rejects a V2 package for another project', () => {
    expect(validateExportPackage(v2(), 'project-2')).toMatchObject({
      ok: false,
      error: { code: 'PROJECT_MISMATCH' },
    });
  });
});
