import { describe, expect, it } from 'vitest';
import { parseExportPackageArtifact } from '../src/export-package';
import { V2_METADATA_FILE_PLAN } from '@vibeproductpal/domain';

const v2 = {
  format: 'vpp-export-package.v2',
  projectId: 'project-1',
  acceptedSnapshots: { brainstorm: 'b-1', system: 's-1', design: 'd-1', product: 'p-1' },
  filePlan: ['README.md', 'src/features/cart/Cart.tsx', ...V2_METADATA_FILE_PLAN].sort(),
  includeRuntime: true,
  manifestHash: 'b'.repeat(64),
  materializationProfile: 'complete-project',
};

describe('export package contract accepts V2 and keeps V1', () => {
  it('parses a valid V2 package', () => {
    expect(parseExportPackageArtifact(v2)).toMatchObject({
      ok: true,
      value: { format: 'vpp-export-package.v2' },
    });
  });

  it('rejects a V2 package with an unknown field or a bad plan', () => {
    expect(parseExportPackageArtifact({ ...v2, extra: 1 })).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_FIELD' },
    });
    expect(
      parseExportPackageArtifact({ ...v2, filePlan: ['b.ts', 'a.ts', ...V2_METADATA_FILE_PLAN] }),
    ).toMatchObject({ ok: false });
  });

  it('still rejects a V1-shaped package that is not the exact plan', () => {
    const { format: _format, ...v1 } = v2;
    expect(parseExportPackageArtifact({ ...v1, filePlan: ['README.md'] })).toMatchObject({
      ok: false,
    });
  });
});
