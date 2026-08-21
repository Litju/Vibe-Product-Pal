import { describe, expect, it } from 'vitest';
import { V1_EXPORT_FILE_PLAN, createExportPackageArtifact, validateExportPackage } from '../src';

describe('export-package.v1 domain', () => {
  const snapshots = {
    brainstorm: 'snapshot-b',
    system: 'snapshot-s',
    design: 'snapshot-d',
    product: 'snapshot-p',
  };

  it('creates and validates the fixed package plan', () => {
    const artifact = createExportPackageArtifact('project-1', snapshots);
    expect(artifact.filePlan).toEqual(V1_EXPORT_FILE_PLAN);
    expect(validateExportPackage(artifact, 'project-1')).toMatchObject({ ok: true });
  });

  it('rejects project mismatch, missing predecessor IDs, and traversal paths', () => {
    const artifact = createExportPackageArtifact('project-1', snapshots);
    expect(validateExportPackage(artifact, 'project-2')).toMatchObject({
      ok: false,
      error: { code: 'PROJECT_MISMATCH' },
    });
    expect(
      validateExportPackage(
        { ...artifact, acceptedSnapshots: { ...snapshots, product: '' } },
        'project-1',
      ),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
    expect(
      validateExportPackage(
        { ...artifact, filePlan: [['..', 'escape'].join('/'), ...V1_EXPORT_FILE_PLAN.slice(1)] },
        'project-1',
      ),
    ).toMatchObject({ ok: false, error: { code: 'UNSAFE_PATH' } });
  });
});
