import { describe, expect, it } from 'vitest';
import { isArtifactRepositoryFailure } from '@vibeproductpal/application';
import { ARTIFACT_ARENAS, type ArtifactCodec, type JsonValue } from '@vibeproductpal/contracts';
import {
  canonicalJsonStringify,
  sha256CanonicalJson,
  validateArtifactReferences,
} from '@vibeproductpal/domain';
import { FixedClock, SequenceIdGenerator, sampleWorkingPayload } from '@vibeproductpal/testkit';

const deterministicCodec: ArtifactCodec<JsonValue> = {
  artifactType: 'testkit.artifact',
  arena: 'export',
  schemaVersion: 1,
  decode: (value) => ({ ok: true, value: value as JsonValue }),
  encode: (value) => value,
};

describe('VPP-B10-01 deterministic testkit boundary', () => {
  it('exposes public deterministic clocks, IDs, and all V2 arenas', () => {
    const clock = new FixedClock('2026-08-04T00:00:00.000Z');
    const ids = new SequenceIdGenerator();
    expect(clock.now()).toBe('2026-08-04T00:00:00.000Z');
    expect(ids.next('project')).toBe('project-1');
    expect(sampleWorkingPayload('Export')).toMatchObject({ arena: 'Export' });
    expect(ARTIFACT_ARENAS).toEqual(['brainstorm', 'system', 'design', 'product', 'export']);
    expect(deterministicCodec.arena).toBe('export');
  });

  it('repeats canonical bytes and lowercase hashes identically at least twenty times', () => {
    const input = { z: 'é', a: [2, 1] };
    const expectedCanonical = '{"a":[2,1],"z":"é"}';
    const expectedHash = '9e5bce4df644abba8f41fa80ec66c7e1439ebbd4fd0f559148e3af9dc9afe9ef';
    for (let run = 0; run < 20; run += 1) {
      expect(canonicalJsonStringify(input)).toEqual({ ok: true, value: expectedCanonical });
      expect(sha256CanonicalJson(input)).toEqual({ ok: true, value: expectedHash });
    }
  });

  it('keeps deterministic failures typed and verifies stable same-project references', () => {
    const failure = {
      code: 'STORAGE_FAILURE',
      message: 'bounded fixture failure',
      operation: 'save',
      retryable: true,
    } as const;
    expect(isArtifactRepositoryFailure(failure)).toBe(true);
    expect(isArtifactRepositoryFailure('STORAGE_FAILURE')).toBe(false);
    expect(
      validateArtifactReferences(
        [
          {
            projectId: 'project-1',
            arena: 'export',
            artifactId: 'artifact-1',
            snapshotId: 'snapshot-1',
          },
        ],
        'project-1',
        { knownSnapshotIds: ['snapshot-1'] },
      ),
    ).toMatchObject({ ok: true });
  });
});
