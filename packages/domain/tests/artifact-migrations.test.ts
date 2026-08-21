import { describe, expect, it } from 'vitest';
import {
  ArtifactSchemaRegistry,
  applyArtifactMigration,
  canonicalJsonStringify,
  previewArtifactMigration,
  type ArtifactMigration,
  type JsonValue,
} from '@vibeproductpal/domain';

type V1Payload = Readonly<Record<string, JsonValue>> & {
  readonly title: string;
  readonly legacy: string;
};
type V2Payload = Readonly<Record<string, JsonValue>> & {
  readonly title: string;
  readonly description: string;
};

const source: V1Payload = { title: 'Keep this title', legacy: 'mapped-not-dropped' };
const migration: ArtifactMigration<V1Payload, V2Payload> = {
  artifactType: 'synthetic.artifact',
  fromVersion: 1,
  toVersion: 2,
  preservedFields: ['title'],
  fieldMap: { title: 'title' },
  migrate: (value) => ({ title: value.title, description: value.legacy }),
};

describe('VPP-B10-01 pure artifact migrations', () => {
  it('previews and explicitly applies a deterministic v1-to-v2 migration without mutating source', () => {
    const registry = new ArtifactSchemaRegistry();
    registry.register(migration);
    const before = canonicalJsonStringify(source);
    for (let run = 0; run < 20; run += 1) {
      const preview = previewArtifactMigration(registry, 'synthetic.artifact', 1, 2, source);
      expect(preview).toMatchObject({
        ok: true,
        value: { title: source.title, description: source.legacy },
      });
      if (preview.ok) {
        expect(preview.record).toMatchObject({
          artifactType: 'synthetic.artifact',
          fromVersion: 1,
          toVersion: 2,
          preservedFields: ['title'],
          sourceIdentity: { schemaVersion: 1 },
        });
        expect(preview.value).not.toBe(source);
      }
      expect(canonicalJsonStringify(source)).toEqual(before);
    }
    const applied = applyArtifactMigration(registry, 'synthetic.artifact', 1, 2, source);
    expect(applied).toMatchObject({
      ok: true,
      value: { title: source.title, description: source.legacy },
    });
    expect(registry.getSupportedVersions('synthetic.artifact')).toEqual([1, 2]);
  });

  it('rejects missing, failing, and forward-unknown migrations with typed results', () => {
    const missing = new ArtifactSchemaRegistry();
    expect(missing.preview('synthetic.artifact', 1, 2, source)).toMatchObject({
      ok: false,
      error: { code: 'MIGRATION_FAILED', fromVersion: 1, toVersion: 2 },
    });
    const failing = new ArtifactSchemaRegistry();
    failing.register({
      ...migration,
      migrate: () => ({ ok: false as const, reason: 'fixture failure' }),
    });
    expect(failing.apply('synthetic.artifact', 1, 2, source)).toMatchObject({
      ok: false,
      error: { code: 'MIGRATION_FAILED', reason: 'fixture failure' },
    });
    const throwing = new ArtifactSchemaRegistry();
    throwing.register({
      ...migration,
      migrate: () => {
        throw new Error('deterministic throw');
      },
    });
    expect(throwing.preview('synthetic.artifact', 1, 2, source)).toMatchObject({
      ok: false,
      error: { code: 'MIGRATION_FAILED', reason: 'deterministic throw' },
    });
    expect(missing.preview('synthetic.artifact', 3, 2, source)).toMatchObject({
      ok: false,
      error: { code: 'UNSUPPORTED_SCHEMA_VERSION' },
    });
  });

  it('fails when explicitly mapped fields are not preserved and prevents duplicate registration', () => {
    const registry = new ArtifactSchemaRegistry();
    registry.register({
      ...migration,
      migrate: () => ({ title: 'reinterpreted', description: 'changed' }),
    });
    expect(registry.preview('synthetic.artifact', 1, 2, source)).toMatchObject({
      ok: false,
      error: { code: 'MIGRATION_FAILED' },
    });
    expect(() => registry.register(migration)).toThrow();
  });
});
