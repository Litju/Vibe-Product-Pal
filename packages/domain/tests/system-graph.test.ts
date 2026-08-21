import { describe, expect, it } from 'vitest';
import { applySystemGraphMutation, createSystemGraphArtifact, validateSystemGraph } from '../src';

const node = (id: string) => ({
  id,
  kind: 'Service' as const,
  title: id,
  description: '',
  technology: 'TypeScript',
  configuration: {},
  x: 0,
  y: 0,
});

describe('system-graph.v1 domain', () => {
  it('supports node and edge CRUD while preserving reference closure', () => {
    let graph = createSystemGraphArtifact('project-1', 'snapshot-brainstorm-1');
    const created = applySystemGraphMutation(graph, {
      type: 'create-node',
      node: node('service-1'),
    });
    expect(created.ok).toBe(true);
    graph = created.ok ? created.value : graph;
    const edge = applySystemGraphMutation(graph, {
      type: 'create-edge',
      edge: {
        id: 'edge-1',
        sourceNodeId: 'service-1',
        targetNodeId: 'service-1',
        kind: 'dependency',
        label: 'self',
      },
    });
    expect(edge.ok).toBe(true);
    const moved = applySystemGraphMutation(graph, {
      type: 'move-node',
      nodeId: 'service-1',
      x: 40,
      y: 80,
    });
    expect(moved).toMatchObject({ ok: true, value: { nodes: [{ x: 40, y: 80 }] } });
  });

  it('rejects dangling edges, duplicate nodes, and project mismatch', () => {
    const graph = createSystemGraphArtifact('project-1', 'snapshot-brainstorm-1');
    expect(
      applySystemGraphMutation(graph, {
        type: 'create-edge',
        edge: {
          id: 'edge-1',
          sourceNodeId: 'missing',
          targetNodeId: 'missing',
          kind: 'data',
          label: '',
        },
      }),
    ).toMatchObject({ ok: false, error: { code: 'DANGLING_REFERENCE' } });
    const duplicate = { ...graph, nodes: [node('service-1'), node('service-1')] };
    expect(validateSystemGraph(duplicate, 'project-1')).toMatchObject({
      ok: false,
      error: { code: 'DUPLICATE_ID' },
    });
    expect(validateSystemGraph(graph, 'project-2')).toMatchObject({
      ok: false,
      error: { code: 'PROJECT_MISMATCH' },
    });
  });
});
