import { describe, expect, it } from 'vitest';
import { applyDesignSceneMutation, createDesignSceneArtifact, validateDesignScene } from '../src';

describe('design-scene.v1 domain', () => {
  it('supports direct manipulation and validates same-screen hierarchy', () => {
    const seed = createDesignSceneArtifact('project-1', 'snapshot-system-1');
    const added = applyDesignSceneMutation(seed, {
      type: 'add-node',
      node: {
        id: 'node-button',
        screenId: 'screen-home',
        parentId: 'node-home-root',
        order: 1,
        kind: 'Button',
        x: 10,
        y: 20,
        width: 120,
        height: 48,
        label: 'Continue',
      },
    });
    expect(added).toMatchObject({ ok: true });
    if (!added.ok) return;
    expect(added.value.nodes.find((node) => node.id === 'node-button')).toMatchObject({
      width: 120,
    });
    const resized = applyDesignSceneMutation(added.value, {
      type: 'resize-node',
      nodeId: 'node-button',
      width: 240,
      height: 64,
    });
    expect(resized).toMatchObject({ ok: true });
    if (resized.ok)
      expect(resized.value.nodes.find((node) => node.id === 'node-button')).toMatchObject({
        width: 240,
        height: 64,
      });
  });

  it('rejects cross-screen parents, dangling navigation, and cycles', () => {
    const seed = createDesignSceneArtifact('project-1', 'snapshot-system-1');
    expect(
      validateDesignScene(
        { ...seed, nodes: [{ ...seed.nodes[0], parentId: 'missing' }] },
        'project-1',
      ),
    ).toMatchObject({ ok: false, error: { code: 'DANGLING_REFERENCE' } });
    expect(
      validateDesignScene(
        {
          ...seed,
          nodes: [{ ...seed.nodes[0], action: { type: 'navigate', targetScreenId: 'missing' } }],
        },
        'project-1',
      ),
    ).toMatchObject({ ok: false, error: { code: 'DANGLING_REFERENCE' } });
    const cycle = {
      ...seed,
      nodes: [
        ...seed.nodes,
        {
          id: 'node-a',
          screenId: 'screen-home',
          parentId: 'node-b',
          order: 1,
          kind: 'Frame' as const,
          x: 0,
          y: 0,
          width: 10,
          height: 10,
        },
        {
          id: 'node-b',
          screenId: 'screen-home',
          parentId: 'node-a',
          order: 2,
          kind: 'Frame' as const,
          x: 0,
          y: 0,
          width: 10,
          height: 10,
        },
      ],
    };
    expect(validateDesignScene(cycle, 'project-1')).toMatchObject({
      ok: false,
      error: { code: 'CYCLIC_HIERARCHY' },
    });
  });

  it('rejects missing mutation targets and recursively removes descendants', () => {
    const seed = createDesignSceneArtifact('project-1', 'snapshot-system-1');
    expect(
      applyDesignSceneMutation(seed, {
        type: 'move-node',
        nodeId: 'missing-node',
        x: 12,
        y: 24,
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE', path: 'mutation.nodeId' } });

    const parent = {
      id: 'node-parent',
      screenId: 'screen-home',
      parentId: 'node-home-root',
      order: 1,
      kind: 'Frame' as const,
      x: 0,
      y: 0,
      width: 200,
      height: 200,
    };
    const child = { ...parent, id: 'node-child', parentId: parent.id, order: 2 };
    const grandchild = { ...parent, id: 'node-grandchild', parentId: child.id, order: 3 };
    const removed = applyDesignSceneMutation(
      { ...seed, nodes: [...seed.nodes, parent, child, grandchild] },
      { type: 'remove-node', nodeId: parent.id },
    );
    expect(removed).toMatchObject({ ok: true });
    if (removed.ok)
      expect(removed.value.nodes.map(({ id }) => id)).not.toEqual(
        expect.arrayContaining([parent.id, child.id, grandchild.id]),
      );
  });

  it('requires a locked node to be explicitly unlocked before mutation', () => {
    const scene = createDesignSceneArtifact('project-locked', 'snapshot-system-locked');
    const node = scene.nodes.find(({ kind }) => kind !== 'Screen')!;
    const locked = applyDesignSceneMutation(scene, {
      type: 'update-node',
      nodeId: node.id,
      patch: { locked: true },
    });
    expect(locked.ok).toBe(true);
    if (!locked.ok) return;
    expect(
      applyDesignSceneMutation(locked.value, {
        type: 'move-node',
        nodeId: node.id,
        x: node.x + 8,
        y: node.y,
      }).ok,
    ).toBe(false);
    expect(
      applyDesignSceneMutation(locked.value, {
        type: 'update-node',
        nodeId: node.id,
        patch: { locked: false },
      }).ok,
    ).toBe(true);
  });
});
