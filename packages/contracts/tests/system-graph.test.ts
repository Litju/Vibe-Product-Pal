import { describe, expect, it } from 'vitest';
import { parseSystemGraphArtifact } from '../src';

const node = (id: string) => ({
  id,
  kind: 'Service' as const,
  title: id,
  description: 'Bounded service.',
  technology: 'TypeScript',
  configuration: { owner: 'team' },
  x: 10,
  y: 20,
});
const graph = () => ({
  projectId: 'project-1',
  upstreamBrainstormSnapshotId: 'snapshot-brainstorm-1',
  nodes: [node('service-1'), node('db-1')],
  edges: [
    {
      id: 'edge-1',
      sourceNodeId: 'service-1',
      targetNodeId: 'db-1',
      kind: 'data' as const,
      label: 'reads',
    },
  ],
  notes: [],
});

describe('system-graph.v1 contract', () => {
  it('accepts a closed node and edge graph', () => {
    expect(parseSystemGraphArtifact(graph())).toMatchObject({
      ok: true,
      value: { edges: [{ sourceNodeId: 'service-1', targetNodeId: 'db-1' }] },
    });
  });

  it('rejects dangling endpoints, duplicate IDs, and non-JSON configuration', () => {
    expect(
      parseSystemGraphArtifact({
        ...graph(),
        edges: [{ ...graph().edges[0], targetNodeId: 'missing' }],
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
    expect(
      parseSystemGraphArtifact({ ...graph(), nodes: [node('service-1'), node('service-1')] }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(
      parseSystemGraphArtifact({
        ...graph(),
        nodes: [{ ...node('service-1'), configuration: cyclic }, node('db-1')],
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE' } });
  });

  it('rejects unknown fields at the artifact boundary', () => {
    expect(
      parseSystemGraphArtifact({
        ...graph(),
        nodes: [{ ...node('service-1'), debug: true }, node('db-1')],
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNKNOWN_FIELD' } });
  });
});
