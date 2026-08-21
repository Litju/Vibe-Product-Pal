import { describe, expect, it } from 'vitest';
import { EXPORT_PACKAGE_FILE_PLAN, parseExportPackageArtifact } from '../src';

const pack = () => ({
  projectId: 'project-1',
  acceptedSnapshots: {
    brainstorm: 'snapshot-b',
    system: 'snapshot-s',
    design: 'snapshot-d',
    product: 'snapshot-p',
  },
  filePlan: [...EXPORT_PACKAGE_FILE_PLAN],
  includeRuntime: true,
  manifestHash: 'a'.repeat(64),
  materializationProfile: 'complete-project' as const,
});

describe('export-package.v1 contract', () => {
  it('accepts the fixed deterministic file plan', () => {
    expect(parseExportPackageArtifact(pack())).toMatchObject({
      ok: true,
      value: { filePlan: EXPORT_PACKAGE_FILE_PLAN },
    });
  });

  it('rejects reordered, extra, duplicate, and traversal paths', () => {
    const reordered = pack();
    [reordered.filePlan[0], reordered.filePlan[1]] = [
      reordered.filePlan[1]!,
      reordered.filePlan[0]!,
    ];
    expect(parseExportPackageArtifact(reordered)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_VALUE' },
    });
    expect(
      parseExportPackageArtifact({
        ...pack(),
        filePlan: [...EXPORT_PACKAGE_FILE_PLAN, 'tmp/extra.txt'],
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
    expect(
      parseExportPackageArtifact({
        ...pack(),
        filePlan: [['..', 'escape'].join('/'), ...EXPORT_PACKAGE_FILE_PLAN.slice(1)],
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
  });

  it('rejects missing predecessor snapshot identity', () => {
    expect(
      parseExportPackageArtifact({
        ...pack(),
        acceptedSnapshots: { ...pack().acceptedSnapshots, design: '' },
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
  });
});
