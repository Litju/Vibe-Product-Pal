import { describe, expect, it } from 'vitest';
import { parseDesignSceneArtifact } from '../src/design-scene';

const scene = (nodes: unknown[]) => ({
  projectId: 'project-1',
  upstreamSystemSnapshotId: 'system-1',
  screens: [{ id: 'screen-home', name: 'Home', route: '/', rootNodeId: 'root' }],
  nodes: [
    {
      id: 'root',
      screenId: 'screen-home',
      parentId: null,
      order: 0,
      kind: 'Screen',
      x: 0,
      y: 0,
      width: 1024,
      height: 768,
    },
    ...nodes,
  ],
});

const child = (id: string, kind: string, parentId: string, extra: Record<string, unknown>) => ({
  id,
  screenId: 'screen-home',
  parentId,
  order: 1,
  kind,
  x: 0,
  y: 0,
  width: 100,
  height: 40,
  ...extra,
});

describe('design-scene.v1 bindings', () => {
  it('parses a V1 scene with no bindings exactly as before', () => {
    const parsed = parseDesignSceneArtifact(scene([child('text', 'Text', 'root', { text: 'Hi' })]));
    expect(parsed).toMatchObject({ ok: true });
  });

  it('accepts a bound collection with a bound text column inside it', () => {
    const parsed = parseDesignSceneArtifact(
      scene([
        child('list', 'Container', 'root', {
          binding: { kind: 'collection', entity: 'room_booking' },
        }),
        child('column', 'Text', 'list', { binding: { kind: 'field', field: 'title' } }),
      ]),
    );
    expect(parsed.ok).toBe(true);
  });

  it('rejects a binding with a malformed shape, naming the node', () => {
    const parsed = parseDesignSceneArtifact(
      scene([
        child('metric', 'Text', 'root', { binding: { kind: 'metric', entity: 'room', op: 'sum' } }),
      ]),
    );
    expect(parsed).toMatchObject({
      ok: false,
      error: { code: 'INVALID_VALUE', path: 'nodes[1].binding' },
    });
  });

  it('rejects a binding on a node kind that cannot carry it', () => {
    const parsed = parseDesignSceneArtifact(
      scene([child('input', 'Input', 'root', { binding: { kind: 'field', field: 'title' } })]),
    );
    expect(parsed).toMatchObject({
      ok: false,
      error: { code: 'INVALID_VALUE', path: 'nodes[1].binding' },
    });
  });

  it('rejects a field binding with no suitable ancestor', () => {
    const parsed = parseDesignSceneArtifact(
      scene([child('input', 'Input', 'root', { binding: { kind: 'field', field: 'title' } })]),
    );
    expect(parsed.ok).toBe(false);
  });
});
