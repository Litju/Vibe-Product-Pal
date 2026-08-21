import { describe, expect, it } from 'vitest';
import { parseArtifactPatch, type ArtifactPatch } from '@vibeproductpal/contracts';

const patch = (overrides: Record<string, unknown> = {}): ArtifactPatch => ({
  patchId: 'patch-1',
  idempotencyKey: 'idem-1',
  projectId: 'project-1',
  arena: 'brainstorm',
  artifactId: 'artifact-1',
  artifactType: 'test.artifact',
  schemaVersion: 1,
  expectedWorkingRevision: 0,
  target: { projectId: 'project-1', arena: 'brainstorm', artifactId: 'artifact-1' },
  references: [],
  origin: { kind: 'manual' },
  operations: [{ type: 'set', path: [{ type: 'key', key: 'title' }], value: 'Updated' }],
  ...overrides,
});

describe('VPP-B10-02 exact artifact patch contract', () => {
  it('parses the complete envelope and all three closed origins', () => {
    for (const origin of [
      { kind: 'manual' },
      { kind: 'user-directed-agent', sourceUserInstructionId: 'instruction-1' },
      { kind: 'approved-agent', suggestionId: 'suggestion-1' },
    ]) {
      const result = parseArtifactPatch(patch({ origin }));
      expect(result).toMatchObject({ ok: true, value: { origin } });
    }
    expect(
      parseArtifactPatch(
        patch({
          references: [
            {
              projectId: 'project-1',
              arena: 'system',
              artifactId: 'system-1',
              elementId: 'node-1',
              snapshotId: 'snapshot-1',
            },
          ],
          operations: [
            { type: 'set', path: [], value: { nested: ['safe', 1] } },
            { type: 'remove', path: [{ type: 'key', key: 'nested' }] },
            { type: 'insert', path: [], index: 0, value: 'first' },
          ],
        }),
      ),
    ).toMatchObject({ ok: true });
  });

  it('rejects unknown fields before interpretation and rejects unsafe values', () => {
    expect(parseArtifactPatch({ ...patch(), unknown: true })).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_FIELD' },
    });
    expect(
      parseArtifactPatch({ ...patch(), operations: [{ type: 'set', path: [], value: undefined }] }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
    expect(
      parseArtifactPatch({
        ...patch(),
        operations: [{ type: 'replace', path: [], value: 'nope' }],
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNSUPPORTED_OPERATION' } });
    expect(
      parseArtifactPatch({
        ...patch(),
        origin: { kind: 'manual', sourceUserInstructionId: 'unexpected' },
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNKNOWN_FIELD' } });
  });

  it('rejects invalid path tokens, target shape, and cross-project references', () => {
    expect(
      parseArtifactPatch({
        ...patch(),
        operations: [{ type: 'set', path: [{ type: 'wildcard' }], value: 'nope' }],
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNSUPPORTED_OPERATION' } });
    expect(
      parseArtifactPatch({
        ...patch(),
        target: {
          projectId: 'project-1',
          arena: 'brainstorm',
          artifactId: 'artifact-1',
          elementId: 'node-1',
        },
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNKNOWN_FIELD' } });
    expect(
      parseArtifactPatch({
        ...patch(),
        references: [{ projectId: 'project-2', arena: 'system', artifactId: 'other-1' }],
      }),
    ).toMatchObject({
      ok: false,
      error: { code: 'INVALID_VALUE', path: 'references[0].projectId' },
    });
  });
});
