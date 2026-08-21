import { describe, expect, it } from 'vitest';
import {
  ArtifactPatchPreviewService,
  ArtifactPatchService,
  repositoryFailure,
  repositoryOk,
  type ArtifactPatchPorts,
  type ArtifactPatchPreviewPorts,
  type ArtifactRepository,
} from '@vibeproductpal/application';
import {
  createArtifactSchemaKey,
  type AcceptedArenaSnapshot,
  type ArtifactCodec,
  type ArtifactEnvelope,
  type ArtifactSchemaKey,
  type JsonValue,
  type WorkingArtifactDraft,
} from '@vibeproductpal/contracts';
import { canonicalJsonStringify } from '@vibeproductpal/domain';

type TestPayload = {
  readonly title: string;
  readonly items: readonly string[];
  readonly language?: string;
  readonly filePath?: string;
  readonly code?: string;
  readonly source?: string;
};

const codec: ArtifactCodec<TestPayload> = {
  artifactType: 'test.artifact',
  arena: 'brainstorm',
  schemaVersion: 1,
  decode: (value: unknown) => {
    if (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      typeof (value as { readonly title?: unknown }).title === 'string' &&
      Array.isArray((value as { readonly items?: unknown }).items) &&
      (value as { readonly items: unknown[] }).items.every((item) => typeof item === 'string')
    )
      return { ok: true, value: value as TestPayload };
    return {
      ok: false,
      error: { code: 'INVALID_VALUE' as const, path: '$', message: 'Payload rejected.' },
    };
  },
  encode: (value) => value,
};

const codeCodec: ArtifactCodec<TestPayload> = { ...codec, artifactType: 'code.module' };
const schemaKey = createArtifactSchemaKey(codec);
const codeSchemaKey = createArtifactSchemaKey(codeCodec);

const reference = (artifactId: string, snapshotId?: string) => ({
  projectId: 'project-1' as const,
  arena: 'system' as const,
  artifactId,
  ...(snapshotId === undefined ? {} : { snapshotId }),
});

const baseEnvelope = (
  overrides: Partial<ArtifactEnvelope<TestPayload>> = {},
): ArtifactEnvelope<TestPayload> => ({
  artifactId: 'artifact-1',
  projectId: 'project-1',
  arena: 'brainstorm',
  artifactType: codec.artifactType,
  schemaVersion: 1,
  workingRevision: 0,
  payload: { title: 'Original', items: ['one', 'three'] },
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
  ...overrides,
});

const patch = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  patchId: 'patch-1',
  idempotencyKey: 'preview-idem-1',
  projectId: 'project-1',
  arena: 'brainstorm',
  artifactId: 'artifact-1',
  artifactType: codec.artifactType,
  schemaVersion: 1,
  expectedWorkingRevision: 0,
  target: { projectId: 'project-1', arena: 'brainstorm', artifactId: 'artifact-1' },
  references: [],
  origin: { kind: 'manual' },
  operations: [{ type: 'set', path: [{ type: 'key', key: 'title' }], value: 'Updated' }],
  ...overrides,
});

const authority = {
  verifyUserDirected: () => ({ ok: true as const }),
  verifyApproved: () => ({ ok: true as const }),
};

const previewPorts = (
  key: ArtifactSchemaKey<TestPayload> = schemaKey,
  visualAuthority?: ArtifactPatchPreviewPorts<TestPayload>['visualAuthority'],
): ArtifactPatchPreviewPorts<TestPayload> => ({
  activeProjectId: 'project-1',
  schemaKey: key,
  authority,
  ...(visualAuthority === undefined ? {} : { visualAuthority }),
});

const preview = (
  current: ArtifactEnvelope<TestPayload> = baseEnvelope(),
  input: Record<string, unknown> = patch(),
  ports: ArtifactPatchPreviewPorts<TestPayload> = previewPorts(),
) => new ArtifactPatchPreviewService(ports).preview({ current, patch: input });

class Repository implements ArtifactRepository {
  public current: ArtifactEnvelope<TestPayload>;
  public saves = 0;

  public constructor(current = baseEnvelope()) {
    this.current = current;
  }

  public async getWorking<TPayload extends JsonValue>(
    _key: ArtifactSchemaKey<TPayload>,
    _projectId: string,
  ) {
    return repositoryOk(this.current as unknown as ArtifactEnvelope<TPayload>);
  }

  public async saveWorking<TPayload extends JsonValue>(
    _key: ArtifactSchemaKey<TPayload>,
    draft: WorkingArtifactDraft<TPayload>,
    expectedRevision: number,
  ) {
    if (expectedRevision !== this.current.workingRevision)
      return repositoryFailure({
        code: 'STALE_REVISION' as const,
        artifactId: this.current.artifactId,
        expectedRevision,
        currentRevision: this.current.workingRevision,
        message: 'Stale.',
      });
    this.saves += 1;
    const next = {
      ...draft,
      workingRevision: expectedRevision + 1,
    } as ArtifactEnvelope<TPayload>;
    this.current = next as unknown as ArtifactEnvelope<TestPayload>;
    return repositoryOk(next);
  }

  public async getSnapshot<TPayload extends JsonValue>(
    _key: ArtifactSchemaKey<TPayload>,
    _projectId: string,
    _snapshotId: string,
  ) {
    return repositoryFailure({
      code: 'NOT_FOUND' as const,
      entity: 'snapshot' as const,
      id: 'missing',
      message: 'Not found.',
    });
  }

  public async saveSnapshot<TPayload extends JsonValue>(
    _key: ArtifactSchemaKey<TPayload>,
    _snapshot: AcceptedArenaSnapshot<TPayload>,
  ) {
    return repositoryFailure({
      code: 'STORAGE_FAILURE' as const,
      operation: 'saveSnapshot',
      retryable: false,
      message: 'Unsupported.',
    });
  }
}

const applyResult = async (
  current: ArtifactEnvelope<TestPayload>,
  input: Record<string, unknown>,
) => {
  const repository = new Repository(current);
  const idempotency = new Map<string, { fingerprint: string; result: never }>();
  const ports: ArtifactPatchPorts<TestPayload> = {
    activeProjectId: 'project-1',
    schemaKey,
    repository,
    clock: { now: () => '2026-08-04T00:01:00.000Z' },
    ids: { next: (kind) => `${kind}-1` },
    idempotency: {
      get: (key) => idempotency.get(key),
      put: (key, record) => idempotency.set(key, record as never),
      delete: (key) => idempotency.delete(key),
    },
    authority,
  };
  return { result: await new ArtifactPatchService(ports).execute(input), repository };
};

describe('VPP-B10-03 deterministic artifact patch preview', () => {
  it('previews set, remove, and insert with object and array effects', () => {
    const result = preview(
      baseEnvelope(),
      patch({
        operations: [
          { type: 'set', path: [{ type: 'key', key: 'title' }], value: 'Updated' },
          { type: 'insert', path: [{ type: 'key', key: 'items' }], index: 1, value: 'two' },
          {
            type: 'remove',
            path: [
              { type: 'key', key: 'items' },
              { type: 'index', index: 1 },
            ],
          },
        ],
      }),
    );
    expect(result).toMatchObject({
      ok: true,
      data: {
        kind: 'artifact-patch-preview',
        fromRevision: 0,
        toRevision: 1,
        structural: {
          operations: [
            { change: { kind: 'replaced' } },
            { change: { kind: 'added' }, arrayEffect: { kind: 'insert', index: 1 } },
            { change: { kind: 'removed' }, arrayEffect: { kind: 'remove', index: 1 } },
          ],
        },
      },
    });
    if (!result.ok) throw new Error('Expected preview success.');
    expect(result.data.structural.operations[1]?.affectedPath).toEqual([
      { type: 'key', key: 'items' },
      { type: 'index', index: 1 },
    ]);
  });

  it('reports full presence values for root, object, and array-index changes', () => {
    const root = preview(
      baseEnvelope(),
      patch({
        operations: [
          {
            type: 'set',
            path: [],
            value: { title: 'Root', items: [] },
          },
        ],
      }),
    );
    expect(root).toMatchObject({
      ok: true,
      data: {
        structural: {
          operations: [
            {
              change: {
                kind: 'replaced',
                before: {
                  present: true,
                  kind: 'object',
                  value: { title: 'Original', items: ['one', 'three'] },
                },
                after: { present: true, kind: 'object', value: { title: 'Root', items: [] } },
              },
            },
          ],
        },
      },
    });
    const arrayIndex = preview(
      baseEnvelope(),
      patch({
        operations: [
          {
            type: 'set',
            path: [
              { type: 'key', key: 'items' },
              { type: 'index', index: 1 },
            ],
            value: 'TWO',
          },
        ],
      }),
    );
    expect(arrayIndex).toMatchObject({
      ok: true,
      data: {
        structural: {
          operations: [
            {
              change: {
                before: { present: true, value: 'three' },
                after: { present: true, value: 'TWO' },
              },
              arrayEffect: { kind: 'replace', beforeLength: 2, afterLength: 2 },
            },
          ],
        },
      },
    });
  });

  it('orders operation output and produces byte-equivalent repeated results', () => {
    const input = patch({
      operations: [
        {
          type: 'set',
          path: [
            { type: 'key', key: 'items' },
            { type: 'index', index: 0 },
          ],
          value: 'ONE',
        },
        { type: 'set', path: [{ type: 'key', key: 'title' }], value: 'Updated' },
      ],
    });
    const first = preview(baseEnvelope(), input);
    const second = preview(baseEnvelope(), input);
    expect(first).toEqual(second);
    const firstCanonical = canonicalJsonStringify(first);
    const secondCanonical = canonicalJsonStringify(second);
    if (!firstCanonical.ok || !secondCanonical.ok)
      throw new Error('Expected canonical preview output.');
    expect(firstCanonical.value).toBe(secondCanonical.value);
    if (!first.ok) throw new Error('Expected preview success.');
    expect(first.data.structural.operations.map((operation) => operation.operationIndex)).toEqual([
      0, 1,
    ]);
    expect(first.data.structural.affectedPaths[0]).toEqual([
      { type: 'key', key: 'items' },
      { type: 'index', index: 0 },
    ]);
  });

  it('reports reference additions, removals, and accepted snapshot constraints', () => {
    const oldReference = reference('old-artifact');
    const current = baseEnvelope({
      upstreamSnapshotIds: ['snapshot-1'],
      lineage: [
        {
          changeId: 'change-1',
          patchId: 'prior-patch',
          origin: 'user-manual',
          upstreamRefs: [oldReference],
          affectedRefs: [oldReference],
          at: '2026-08-04T00:00:00.000Z',
        },
      ],
    });
    const result = preview(
      current,
      patch({ references: [reference('new-artifact', 'snapshot-1')] }),
    );
    expect(result).toMatchObject({
      ok: true,
      data: {
        structural: {
          referenceEffects: {
            added: [reference('new-artifact', 'snapshot-1')],
            removed: [oldReference],
          },
        },
        consequences: [
          { kind: 'validation', status: 'accepted' },
          { kind: 'revision', status: 'advance' },
          { kind: 'conflict', status: 'none' },
          { kind: 'reference-effects', status: 'accepted' },
          {
            kind: 'accepted-snapshot-constraints',
            status: 'accepted',
            snapshotIds: ['snapshot-1'],
          },
        ],
      },
    });
    const reversed = preview(
      current,
      patch({
        references: [reference('z-artifact', 'snapshot-1'), reference('a-artifact', 'snapshot-1')],
      }),
    );
    if (!reversed.ok) throw new Error('Expected reference preview success.');
    expect(reversed.data.structural.referenceEffects.added.map((item) => item.artifactId)).toEqual([
      'a-artifact',
      'z-artifact',
    ]);
    expect(reversed.data.structural.referenceEffects.removed).toEqual([oldReference]);
  });

  it('reports exact consequence descriptors for rejected validation outcomes', () => {
    expect(preview(baseEnvelope(), patch({ expectedWorkingRevision: 1 }))).toMatchObject({
      ok: false,
      error: {
        code: 'STALE_REVISION',
        consequences: [{ kind: 'revision', status: 'stale', expected: 1, current: 0 }],
      },
    });
    expect(
      preview(
        baseEnvelope(),
        patch({ operations: [{ type: 'remove', path: [{ type: 'key', key: 'missing' }] }] }),
      ),
    ).toMatchObject({
      ok: false,
      error: {
        code: 'PATH_CONFLICT',
        consequences: [{ kind: 'conflict', status: 'rejected', code: 'PATH_CONFLICT' }],
      },
    });
    expect(
      preview(baseEnvelope(), patch({ references: [reference('missing', 'missing-snapshot')] })),
    ).toMatchObject({
      ok: false,
      error: {
        code: 'REFERENCE_INVALID',
        consequences: [
          { kind: 'reference-effects', status: 'rejected' },
          {
            kind: 'accepted-snapshot-constraints',
            status: 'rejected',
            snapshotIds: ['missing-snapshot'],
          },
        ],
      },
    });
    const success = preview();
    if (!success.ok) throw new Error('Expected preview success.');
    expect(success.data.consequences).toEqual(
      expect.arrayContaining([
        { kind: 'reference-effects', status: 'accepted', added: [], removed: [] },
        { kind: 'accepted-snapshot-constraints', status: 'not-applicable', snapshotIds: [] },
      ]),
    );
  });

  it('reports visual semantics only when visual authority supports them', () => {
    const visual = {
      describe: () => [
        {
          kind: 'visual-semantic' as const,
          operationIndex: 0,
          path: [{ type: 'key' as const, key: 'title' }],
          role: 'label' as const,
          semantics: ['content' as const],
        },
      ],
    };
    expect(preview(baseEnvelope(), patch(), previewPorts(schemaKey, visual))).toMatchObject({
      ok: true,
      data: { visual: { availability: 'available', descriptors: [{ role: 'label' }] } },
    });
    expect(preview()).toMatchObject({
      ok: true,
      data: { visual: { availability: 'unsupported', descriptors: [] } },
    });
  });

  it('orders multiple visual descriptors by operation and canonical path', () => {
    const result = preview(
      baseEnvelope(),
      patch({
        operations: [
          { type: 'set', path: [{ type: 'key', key: 'title' }], value: 'Updated' },
          { type: 'set', path: [{ type: 'key', key: 'items' }], value: ['only'] },
        ],
      }),
      previewPorts(schemaKey, {
        describe: () => [
          {
            kind: 'visual-semantic',
            operationIndex: 1,
            path: [{ type: 'key', key: 'items' }],
            role: 'collection',
            semantics: ['membership'],
          },
          {
            kind: 'visual-semantic',
            operationIndex: 0,
            path: [{ type: 'key', key: 'title' }],
            role: 'label',
            semantics: ['content'],
          },
        ],
      }),
    );
    if (!result.ok) throw new Error('Expected preview success.');
    expect(result.data.visual).toMatchObject({
      availability: 'available',
      descriptors: [
        { operationIndex: 0, path: [{ type: 'key', key: 'title' }] },
        { operationIndex: 1, path: [{ type: 'key', key: 'items' }] },
      ],
    });
  });

  it('normalizes visual semantics, handles empty output, and types authority throws', () => {
    const normalized = preview(
      baseEnvelope(),
      patch(),
      previewPorts(schemaKey, {
        describe: () => [
          {
            kind: 'visual-semantic',
            operationIndex: 0,
            path: [{ type: 'key', key: 'title' }],
            role: 'label',
            semantics: ['state', 'content', 'content'],
          },
        ],
      }),
    );
    expect(normalized).toMatchObject({
      ok: true,
      data: { visual: { descriptors: [{ semantics: ['content', 'state'] }] } },
    });
    expect(
      preview(baseEnvelope(), patch(), previewPorts(schemaKey, { describe: () => [] })),
    ).toMatchObject({ ok: true, data: { visual: { availability: 'available', descriptors: [] } } });
    expect(
      preview(
        baseEnvelope(),
        patch(),
        previewPorts(schemaKey, {
          describe: () => {
            throw new Error('boom');
          },
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: 'VISUAL_AUTHORITY_FAILURE' } });
  });

  it('isolates visual authority mutation attempts from preview inputs', () => {
    const current = baseEnvelope();
    const inputPatch = patch();
    const beforeCurrent = structuredClone(current);
    const beforePatch = structuredClone(inputPatch);
    const result = preview(
      current,
      inputPatch,
      previewPorts(schemaKey, {
        describe: (input) => {
          (input.current as unknown as { payload: { title: string } }).payload.title = 'mutated';
          (input.patch as unknown as { patchId: string }).patchId = 'mutated';
          (input.nextPayload as unknown as { title: string }).title = 'mutated';
          return [
            {
              kind: 'visual-semantic',
              operationIndex: 0,
              path: [{ type: 'key', key: 'title' }],
              role: 'label',
              semantics: ['content'],
            },
          ];
        },
      }),
    );
    expect(result).toMatchObject({ ok: true, data: { patchId: 'patch-1' } });
    expect(current).toEqual(beforeCurrent);
    expect(inputPatch).toEqual(beforePatch);
  });

  it('reports bounded code descriptors only for derivable code fields', () => {
    const current = baseEnvelope({
      artifactType: 'code.module',
      payload: {
        title: 'Code',
        items: [],
        language: 'ts',
        filePath: 'src/main.ts',
        code: 'return 1',
      },
    });
    const result = preview(
      current,
      patch({
        artifactType: 'code.module',
        operations: [{ type: 'set', path: [{ type: 'key', key: 'code' }], value: 'return 2' }],
      }),
      previewPorts(codeSchemaKey),
    );
    expect(result).toMatchObject({
      ok: true,
      data: {
        code: {
          availability: 'available',
          descriptors: [{ sourceField: 'code', language: 'ts', filePath: 'src/main.ts' }],
        },
      },
    });
    expect(preview()).toMatchObject({
      ok: true,
      data: { code: { availability: 'unsupported', descriptors: [] } },
    });
  });

  it('does not label a string-to-non-string source change as removal', () => {
    const current = baseEnvelope({
      artifactType: 'code.module',
      payload: { title: 'Code', items: [], code: 'return 1' },
    });
    expect(
      preview(
        current,
        patch({
          artifactType: 'code.module',
          operations: [{ type: 'set', path: [{ type: 'key', key: 'code' }], value: 42 }],
        }),
        previewPorts(codeSchemaKey),
      ),
    ).toMatchObject({ ok: true, data: { code: { availability: 'unsupported', descriptors: [] } } });
  });

  it('previews source removal and omits invalid bounded metadata', () => {
    const current = baseEnvelope({
      artifactType: 'code.module',
      payload: {
        title: 'Code',
        items: [],
        source: 'return 1',
        language: 'not a language',
        filePath: 'x'.repeat(257),
      },
    });
    expect(
      preview(
        current,
        patch({
          artifactType: 'code.module',
          operations: [{ type: 'remove', path: [{ type: 'key', key: 'source' }] }],
        }),
        previewPorts(codeSchemaKey),
      ),
    ).toMatchObject({
      ok: true,
      data: {
        code: {
          availability: 'available',
          descriptors: [{ sourceField: 'source', valueKind: 'missing' }],
        },
      },
    });
    const result = preview(
      current,
      patch({
        artifactType: 'code.module',
        operations: [{ type: 'remove', path: [{ type: 'key', key: 'source' }] }],
      }),
      previewPorts(codeSchemaKey),
    );
    if (!result.ok) throw new Error('Expected source preview success.');
    expect(result.data.code.descriptors[0]).not.toHaveProperty('language');
    expect(result.data.code.descriptors[0]).not.toHaveProperty('filePath');
  });

  it('isolates codec mutation attempts from the supplied current envelope', () => {
    const mutatingCodec: ArtifactCodec<TestPayload> = {
      ...codec,
      decode: (value) => {
        (value as { title: string }).title = 'codec-mutated';
        return codec.decode(value);
      },
    };
    const current = baseEnvelope();
    const before = structuredClone(current);
    const result = preview(current, patch(), previewPorts(createArtifactSchemaKey(mutatingCodec)));
    expect(result).toMatchObject({ ok: true });
    expect(current).toEqual(before);
  });

  it('redacts secret values and rejects oversized descriptor paths explicitly', () => {
    const redacted = preview(
      baseEnvelope(),
      patch({
        operations: [
          { type: 'set', path: [{ type: 'key', key: 'password' }], value: 'secret-value' },
        ],
      }),
    );
    expect(redacted).toMatchObject({
      ok: true,
      data: { structural: { operations: [{ change: { after: { redacted: true } } }] } },
    });
    if (!redacted.ok) throw new Error('Expected redacted preview success.');
    expect(redacted.data.structural.operations[0]?.change.after).not.toHaveProperty('value');

    const oversizedKey = 'x'.repeat(300);
    expect(
      preview(
        baseEnvelope(),
        patch({
          operations: [{ type: 'set', path: [{ type: 'key', key: oversizedKey }], value: 'safe' }],
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: 'PREVIEW_OUTPUT_BOUNDS' } });

    const nested = preview(
      baseEnvelope(),
      patch({
        operations: [
          {
            type: 'set',
            path: [{ type: 'key', key: 'metadata' }],
            value: { apiKey: 'nested-secret', content: 'safe' },
          },
        ],
      }),
    );
    expect(nested).toMatchObject({
      ok: true,
      data: { structural: { operations: [{ change: { after: { redacted: true } } }] } },
    });
  });

  it('bounds depth, collection size, string size, JSON bytes, and UTF-8 paths', () => {
    let deep: JsonValue = 'leaf';
    for (let index = 0; index < 7; index += 1) deep = { nested: deep };
    const wideArray = Array.from({ length: 33 }, () => 'item');
    const wideObject = Object.fromEntries(
      Array.from({ length: 33 }, (_, index) => [`k${index}`, index]),
    );
    const largeJson = Object.fromEntries(
      Array.from({ length: 10 }, (_, index) => [`k${index}`, 'x'.repeat(200)]),
    );
    for (const value of [deep, wideArray, wideObject, largeJson, 'x'.repeat(257)]) {
      const result = preview(
        baseEnvelope(),
        patch({ operations: [{ type: 'set', path: [{ type: 'key', key: 'metadata' }], value }] }),
      );
      expect(result).toMatchObject({
        ok: true,
        data: { structural: { operations: [{ change: { after: { redacted: true } } }] } },
      });
    }
    expect(
      preview(
        baseEnvelope(),
        patch({
          operations: [
            { type: 'set', path: [{ type: 'key', key: 'é'.repeat(130) }], value: 'safe' },
          ],
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: 'PREVIEW_OUTPUT_BOUNDS' } });
  });

  it('contains mutating authority callbacks within cloned validation inputs', () => {
    const current = baseEnvelope();
    const inputPatch = patch({
      origin: { kind: 'user-directed-agent', sourceUserInstructionId: 'instruction-1' },
    });
    const beforeCurrent = structuredClone(current);
    const beforePatch = structuredClone(inputPatch);
    const mutatingAuthority = {
      verifyUserDirected: ({
        patch: authorityPatch,
        current: authorityCurrent,
      }: {
        patch: unknown;
        current: unknown;
      }) => {
        (authorityPatch as { patchId: string }).patchId = 'mutated';
        (authorityCurrent as { payload: { title: string } }).payload.title = 'mutated';
        return { ok: true as const };
      },
      verifyApproved: () => ({ ok: true as const }),
    };
    const result = preview(current, inputPatch, {
      ...previewPorts(),
      authority: mutatingAuthority,
    });
    expect(result).toMatchObject({ ok: true, data: { patchId: 'patch-1' } });
    expect(current).toEqual(beforeCurrent);
    expect(inputPatch).toEqual(beforePatch);
  });

  it('turns invalid visual authority output into a typed non-mutating failure', () => {
    const result = preview(
      baseEnvelope(),
      patch(),
      previewPorts(schemaKey, {
        describe: () => [
          {
            kind: 'visual-semantic',
            operationIndex: 99,
            path: [{ type: 'key', key: 'title' }],
            role: 'label',
            semantics: ['content'],
          },
        ],
      }),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'VISUAL_AUTHORITY_FAILURE' } });
  });

  it.each([
    [
      'project',
      {
        projectId: 'project-2',
        target: { projectId: 'project-2', arena: 'brainstorm', artifactId: 'artifact-1' },
      },
      'PROJECT_MISMATCH',
    ],
    [
      'arena',
      {
        arena: 'system',
        target: { projectId: 'project-1', arena: 'system', artifactId: 'artifact-1' },
      },
      'ARENA_MISMATCH',
    ],
    ['artifact', { artifactId: 'other-artifact' }, 'ARTIFACT_MISMATCH'],
    ['type', { artifactType: 'other.artifact' }, 'ARTIFACT_TYPE_MISMATCH'],
    ['schema', { schemaVersion: 2 }, 'SCHEMA_VERSION_MISMATCH'],
    ['stale', { expectedWorkingRevision: 1 }, 'STALE_REVISION'],
    [
      'conflict',
      { target: { projectId: 'project-1', arena: 'brainstorm', artifactId: 'other' } },
      'TARGET_MISMATCH',
    ],
    ['reference', { references: [reference('missing', 'missing-snapshot')] }, 'REFERENCE_INVALID'],
    [
      'codec',
      { operations: [{ type: 'set', path: [{ type: 'key', key: 'title' }], value: 42 }] },
      'INVALID_PAYLOAD',
    ],
    [
      'path',
      { operations: [{ type: 'remove', path: [{ type: 'key', key: 'missing' }] }] },
      'PATH_CONFLICT',
    ],
  ] as const)('matches apply outcome for %s validation', async (_name, overrides, expectedCode) => {
    const current = baseEnvelope();
    const previewResult = preview(current, patch(overrides));
    const applied = await applyResult(current, patch(overrides));
    expect(previewResult).toMatchObject({ ok: false, error: { code: expectedCode } });
    expect(applied.result).toMatchObject({ ok: false, error: { code: expectedCode } });
    if (!previewResult.ok && !applied.result.ok) {
      expect(previewResult.error.path).toBe(applied.result.error.path);
      expect(previewResult.error.operationIndex).toBe(applied.result.error.operationIndex);
    }
  });

  it('maps a throwing codec to CODEC_FAILURE without mutation', () => {
    const current = baseEnvelope();
    const before = structuredClone(current);
    const throwingCodec: ArtifactCodec<TestPayload> = {
      ...codec,
      decode: () => {
        throw new Error('codec implementation failure');
      },
    };
    const result = preview(current, patch(), {
      ...previewPorts(createArtifactSchemaKey(throwingCodec)),
    });
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'CODEC_FAILURE',
        consequences: [{ kind: 'validation', status: 'rejected', code: 'CODEC_FAILURE' }],
      },
    });
    expect(current).toEqual(before);
  });

  it('does not let output bounds mask shared validation precedence', () => {
    const longPath = [{ type: 'key', key: 'x'.repeat(300) }];
    const result = preview(
      baseEnvelope(),
      patch({
        projectId: 'project-2',
        target: { projectId: 'project-2', arena: 'brainstorm', artifactId: 'artifact-1' },
        operations: [{ type: 'set', path: longPath, value: 'Updated' }],
      }),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'PROJECT_MISMATCH' } });
  });

  it('preserves preview request precedence for an invalid current envelope', () => {
    expect(
      new ArtifactPatchPreviewService(previewPorts()).preview({
        current: { ...baseEnvelope(), payload: undefined as never },
        patch: null,
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_CURRENT_ENVELOPE' } });
  });

  it('rejects malformed preview requests before patch interpretation', () => {
    const service = new ArtifactPatchPreviewService(previewPorts());
    expect(service.preview(null as never)).toMatchObject({
      ok: false,
      error: { code: 'MALFORMED_PREVIEW_REQUEST' },
    });
    expect(
      service.preview({ current: baseEnvelope(), patch: patch(), extra: true } as never),
    ).toMatchObject({ ok: false, error: { code: 'MALFORMED_PREVIEW_REQUEST' } });
    const accessor = { current: baseEnvelope() } as Record<string, unknown>;
    Object.defineProperty(accessor, 'patch', { get: () => patch(), enumerable: true });
    expect(service.preview(accessor as never)).toMatchObject({
      ok: false,
      error: { code: 'MALFORMED_PREVIEW_REQUEST' },
    });
  });

  it('distinguishes a missing object key set from a missing object key remove', () => {
    const added = preview(
      baseEnvelope(),
      patch({
        operations: [{ type: 'set', path: [{ type: 'key', key: 'subtitle' }], value: 'Added' }],
      }),
    );
    expect(added).toMatchObject({
      ok: true,
      data: {
        structural: {
          operations: [
            {
              change: {
                kind: 'added',
                before: { present: false },
                after: { present: true, value: 'Added' },
              },
            },
          ],
        },
      },
    });
    expect(
      preview(
        baseEnvelope(),
        patch({ operations: [{ type: 'remove', path: [{ type: 'key', key: 'subtitle' }] }] }),
      ),
    ).toMatchObject({
      ok: false,
      error: { code: 'PATH_CONFLICT', path: '$.subtitle', operationIndex: 0 },
    });
  });

  it('returns the typed origin authority failure without mutation', () => {
    const current = baseEnvelope();
    const before = structuredClone(current);
    const deniedPorts = {
      ...previewPorts(),
      authority: {
        verifyUserDirected: () => ({
          ok: false as const,
          error: { code: 'ORIGIN_NOT_AUTHORIZED' as const, message: 'Denied.' },
        }),
        verifyApproved: () => ({ ok: true as const }),
      },
    } satisfies ArtifactPatchPreviewPorts<TestPayload>;
    const result = preview(
      current,
      patch({ origin: { kind: 'user-directed-agent', sourceUserInstructionId: 'instruction-1' } }),
      deniedPorts,
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'ORIGIN_NOT_AUTHORIZED' } });
    expect(current).toEqual(before);
  });

  it('keeps boundary and visual failures non-mutating without forbidden capabilities', () => {
    const current = baseEnvelope();
    const inputPatch = patch();
    const beforeCurrent = structuredClone(current);
    const beforePatch = structuredClone(inputPatch);
    const forbiddenReads = {
      repository: 0,
      idempotency: 0,
      suggestion: 0,
      runtime: 0,
      filesystem: 0,
    };
    const forbidden = {
      ...previewPorts(schemaKey, {
        describe: () => {
          throw new Error('visual failure');
        },
      }),
    } as ArtifactPatchPreviewPorts<TestPayload> & Record<string, unknown>;
    for (const name of [
      'repository',
      'idempotency',
      'suggestion',
      'runtime',
      'filesystem',
    ] as const)
      Object.defineProperty(forbidden, name, {
        get: () => {
          forbiddenReads[name] += 1;
          return undefined;
        },
      });
    const service = new ArtifactPatchPreviewService(forbidden);
    expect(service.preview(null as never)).toMatchObject({
      ok: false,
      error: { code: 'MALFORMED_PREVIEW_REQUEST' },
    });
    expect(
      service.preview({ current: { ...current, payload: undefined as never }, patch: inputPatch }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_CURRENT_ENVELOPE' } });
    expect(service.preview({ current, patch: inputPatch })).toMatchObject({
      ok: false,
      error: { code: 'VISUAL_AUTHORITY_FAILURE' },
    });
    expect(forbiddenReads).toEqual({
      repository: 0,
      idempotency: 0,
      suggestion: 0,
      runtime: 0,
      filesystem: 0,
    });
    expect(current).toEqual(beforeCurrent);
    expect(inputPatch).toEqual(beforePatch);
  });

  it('does not mutate artifact, revision, lineage, idempotency, suggestion, runtime, or file state', () => {
    const current = baseEnvelope();
    const state = {
      artifact: structuredClone(current),
      revision: current.workingRevision,
      lineage: structuredClone(current.lineage),
      idempotency: [['existing', 'record']],
      suggestion: { id: 'suggestion-1', state: 'edited' },
      runtimeCalls: 0,
      fileWrites: 0,
    };
    const before = structuredClone(state);
    const forbiddenReads = {
      repository: 0,
      idempotency: 0,
      suggestion: 0,
      runtime: 0,
      filesystem: 0,
    };
    const forbidden = { ...previewPorts() } as ArtifactPatchPreviewPorts<TestPayload> & {
      repository?: unknown;
      idempotency?: unknown;
      suggestion?: unknown;
      runtime?: unknown;
      filesystem?: unknown;
    };
    for (const name of [
      'repository',
      'idempotency',
      'suggestion',
      'runtime',
      'filesystem',
    ] as const)
      Object.defineProperty(forbidden, name, {
        get: () => {
          forbiddenReads[name] += 1;
          return undefined;
        },
      });
    const service = new ArtifactPatchPreviewService(forbidden);
    const success = service.preview({ current, patch: patch() });
    const failure = service.preview({
      current,
      patch: patch({ operations: [{ type: 'remove', path: [{ type: 'key', key: 'missing' }] }] }),
    });
    for (const input of [
      patch({
        projectId: 'project-2',
        target: { projectId: 'project-2', arena: 'brainstorm', artifactId: 'artifact-1' },
      }),
      patch({ expectedWorkingRevision: 1 }),
      patch({ references: [reference('missing', 'missing-snapshot')] }),
      patch({ operations: [{ type: 'set', path: [{ type: 'key', key: 'title' }], value: 42 }] }),
    ])
      service.preview({ current, patch: input });
    expect(success).toMatchObject({ ok: true });
    expect(failure).toMatchObject({ ok: false, error: { code: 'PATH_CONFLICT' } });
    expect(forbiddenReads).toEqual({
      repository: 0,
      idempotency: 0,
      suggestion: 0,
      runtime: 0,
      filesystem: 0,
    });
    expect(state).toEqual(before);
    expect(current).toEqual(before.artifact);
  });
});
