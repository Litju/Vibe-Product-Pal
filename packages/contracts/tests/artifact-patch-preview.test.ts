import { describe, expect, it } from 'vitest';
import {
  isArtifactPatchPreviewRequest,
  type ArtifactPatchPreviewRequest,
} from '@vibeproductpal/contracts';

describe('VPP-B10-03 preview contract', () => {
  it('accepts the exact request shape and rejects extra fields', () => {
    const request: ArtifactPatchPreviewRequest<{ readonly title: string }> = {
      current: {
        artifactId: 'artifact-1',
        projectId: 'project-1',
        arena: 'brainstorm',
        artifactType: 'test.artifact',
        schemaVersion: 1,
        workingRevision: 0,
        payload: { title: 'Original' },
        upstreamSnapshotIds: [],
        lineage: [],
        unresolvedItems: [],
        validation: {
          status: 'valid',
          blockingIssueIds: [],
          warningIssueIds: [],
          policyVersion: 'test-policy-1',
        },
        createdAt: '2026-08-04T00:00:00.000Z',
        updatedAt: '2026-08-04T00:00:00.000Z',
      },
      patch: {},
    };
    expect(isArtifactPatchPreviewRequest(request)).toBe(true);
    expect(isArtifactPatchPreviewRequest({ ...request, extra: true })).toBe(false);

    const nonEnumerable = { ...request } as Record<string, unknown>;
    Object.defineProperty(nonEnumerable, 'hidden', { value: true, enumerable: false });
    expect(isArtifactPatchPreviewRequest(nonEnumerable)).toBe(false);

    const customPrototype = Object.create({ inherited: true }) as Record<string, unknown>;
    customPrototype.current = request.current;
    customPrototype.patch = request.patch;
    expect(isArtifactPatchPreviewRequest(customPrototype)).toBe(false);
    expect(isArtifactPatchPreviewRequest(null)).toBe(false);
    expect(isArtifactPatchPreviewRequest([])).toBe(false);

    const withSymbol = { ...request } as Record<string | symbol, unknown>;
    withSymbol[Symbol('extra')] = true;
    expect(isArtifactPatchPreviewRequest(withSymbol)).toBe(false);

    const withAccessor = { current: request.current } as Record<string, unknown>;
    Object.defineProperty(withAccessor, 'patch', { get: () => request.patch, enumerable: true });
    expect(isArtifactPatchPreviewRequest(withAccessor)).toBe(false);
  });
});
