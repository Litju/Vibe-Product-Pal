import { describe, expect, it } from 'vitest';
import { parseDesignSceneArtifact } from '../src';

const scene = () => ({
  projectId: 'project-1',
  upstreamSystemSnapshotId: 'snapshot-system-1',
  screens: [{ id: 'screen-home', name: 'Home', route: '/', rootNodeId: 'node-root' }],
  nodes: [
    {
      id: 'node-root',
      screenId: 'screen-home',
      parentId: null,
      order: 0,
      kind: 'Screen' as const,
      x: 0,
      y: 0,
      width: 800,
      height: 600,
      label: 'Home',
    },
    {
      id: 'node-button',
      screenId: 'screen-home',
      parentId: 'node-root',
      order: 1,
      kind: 'Button' as const,
      x: 20,
      y: 20,
      width: 140,
      height: 48,
      label: 'Continue',
      action: { type: 'noop' as const },
    },
  ],
});

describe('design-scene.v1 contract', () => {
  it('accepts parent-closed scene hierarchy and optional style fields', () => {
    expect(parseDesignSceneArtifact(scene())).toMatchObject({
      ok: true,
      value: { screens: [{ rootNodeId: 'node-root' }] },
    });
  });

  it('rejects dangling parents, wrong screen roots, and cycles', () => {
    expect(
      parseDesignSceneArtifact({
        ...scene(),
        nodes: [scene().nodes[0], { ...scene().nodes[1], parentId: 'missing' }],
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
    expect(
      parseDesignSceneArtifact({
        ...scene(),
        screens: [{ ...scene().screens[0], rootNodeId: 'node-button' }],
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
    expect(
      parseDesignSceneArtifact({
        ...scene(),
        nodes: [{ ...scene().nodes[0] }, { ...scene().nodes[1], parentId: 'node-button' }],
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
  });

  it('rejects unknown node keys', () => {
    expect(
      parseDesignSceneArtifact({
        ...scene(),
        nodes: [{ ...scene().nodes[0], privateStyle: 'secret' }, scene().nodes[1]],
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNKNOWN_FIELD' } });
  });
});
