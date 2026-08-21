import { describe, expect, it } from 'vitest';
import { ExportService, sha256FileContent } from '../src';
import {
  createBrainstormArtifact,
  createDesignSceneArtifact,
  createProductPrototypeArtifact,
  createSystemGraphArtifact,
  V1_EXPORT_FILE_PLAN,
  type JsonValue,
} from '@vibeproductpal/domain';

const inputs = () => [
  {
    id: 'snapshot-b',
    projectId: 'project-1',
    arena: 'brainstorm' as const,
    payload: createBrainstormArtifact('project-1', 'Idea') as unknown as JsonValue,
    sourceRevision: 1,
  },
  {
    id: 'snapshot-s',
    projectId: 'project-1',
    arena: 'system' as const,
    payload: createSystemGraphArtifact('project-1', 'snapshot-b') as unknown as JsonValue,
    sourceRevision: 1,
  },
  {
    id: 'snapshot-d',
    projectId: 'project-1',
    arena: 'design' as const,
    payload: createDesignSceneArtifact('project-1', 'snapshot-s') as unknown as JsonValue,
    sourceRevision: 1,
  },
  {
    id: 'snapshot-p',
    projectId: 'project-1',
    arena: 'product' as const,
    payload: createProductPrototypeArtifact('project-1', 'snapshot-d') as unknown as JsonValue,
    sourceRevision: 1,
  },
];

describe('ExportService', () => {
  it('creates byte-stable package files, manifest, and checksums', () => {
    const service = new ExportService();
    const first = service.create('project-1', inputs());
    const second = service.create('project-1', inputs());
    expect(first).toMatchObject({ ok: true });
    if (!first.ok || !second.ok) return;
    expect(first.data.files).toEqual(second.data.files);
    expect(first.data.files.map((file) => file.path)).toEqual(V1_EXPORT_FILE_PLAN);
    expect(first.data.checksums).not.toContain('SHA256SUMS.txt');
    expect(first.data.manifest).toMatchObject({
      projectId: 'project-1',
      acceptedSnapshots: { brainstorm: 'snapshot-b' },
      materializationProfile: 'complete-project',
    });
    expect(first.data.artifact.materializationProfile).toBe('complete-project');
    expect(sha256FileContent('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    const readme = first.data.files.find((file) => file.path === 'README.md');
    expect(readme?.content).toContain('standalone React + TypeScript application');
    expect(readme?.sha256).toBe(sha256FileContent(readme?.content ?? ''));
  });

  it('records a clean-source materialization profile in canonical export authority', () => {
    const result = new ExportService().create('project-1', inputs(), true, 'clean-source');
    expect(result).toMatchObject({
      ok: true,
      data: {
        artifact: { materializationProfile: 'clean-source' },
        manifest: { materializationProfile: 'clean-source' },
      },
    });
  });

  it('fails closed for missing, foreign, and invalid accepted snapshots', () => {
    const service = new ExportService();
    expect(service.create('project-1', inputs().slice(0, 3))).toMatchObject({
      ok: false,
      error: { code: 'MISSING_SNAPSHOT' },
    });
    expect(
      service.create(
        'project-1',
        inputs().map((input, index) =>
          index === 2 ? { ...input, projectId: 'project-2' } : input,
        ),
      ),
    ).toMatchObject({ ok: false, error: { code: 'PROJECT_MISMATCH' } });
    expect(
      service.create(
        'project-1',
        inputs().map((input, index) => (index === 0 ? { ...input, sourceRevision: 0 } : input)),
      ),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_SNAPSHOT' } });
    expect(service.create('project-1', [...inputs(), inputs()[0]!])).toMatchObject({
      ok: false,
      error: { code: 'INVALID_SNAPSHOT' },
    });
    expect(() =>
      service.create(
        'project-1',
        inputs().map((input, index) =>
          index === 1 ? { ...input, payload: undefined } : input,
        ) as never,
      ),
    ).not.toThrow();
    expect(
      service.create(
        'project-1',
        inputs().map((input, index) =>
          index === 1 ? { ...input, payload: undefined } : input,
        ) as never,
      ),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_SNAPSHOT' } });
  });
});
