import { isJsonValue, type JsonValue } from './model';

export const SYSTEM_NODE_KINDS = [
  'Client',
  'Service',
  'API',
  'Database',
  'Auth',
  'Worker',
  'Storage',
  'ExternalService',
] as const;
export type SystemNodeKind = (typeof SYSTEM_NODE_KINDS)[number];
export const SYSTEM_EDGE_KINDS = ['request', 'data', 'event', 'dependency'] as const;
export type SystemEdgeKind = (typeof SYSTEM_EDGE_KINDS)[number];
export interface SystemGraphNodeV1 {
  readonly id: string;
  readonly kind: SystemNodeKind;
  readonly title: string;
  readonly description: string;
  readonly technology: string;
  readonly configuration: Readonly<Record<string, JsonValue>>;
  readonly x: number;
  readonly y: number;
}
export interface SystemGraphEdgeV1 {
  readonly id: string;
  readonly sourceNodeId: string;
  readonly targetNodeId: string;
  readonly kind: SystemEdgeKind;
  readonly label: string;
}
export interface SystemGraphArtifactV1 {
  readonly projectId: string;
  readonly upstreamBrainstormSnapshotId: string;
  readonly nodes: readonly SystemGraphNodeV1[];
  readonly edges: readonly SystemGraphEdgeV1[];
  readonly notes: readonly string[];
}
export interface SystemGraphError {
  readonly code: 'PROJECT_MISMATCH' | 'INVALID_VALUE' | 'DUPLICATE_ID' | 'DANGLING_REFERENCE';
  readonly path: string;
  readonly message: string;
}
export type SystemGraphResult =
  | { readonly ok: true; readonly value: SystemGraphArtifactV1 }
  | { readonly ok: false; readonly error: SystemGraphError };
const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const text = (value: unknown): value is string => typeof value === 'string';
const num = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const fail = (
  code: SystemGraphError['code'],
  path: string,
  message: string,
): SystemGraphResult => ({ ok: false, error: { code, path, message } });

export const createSystemGraphArtifact = (
  projectId: string,
  upstreamBrainstormSnapshotId: string,
): SystemGraphArtifactV1 =>
  Object.freeze({
    projectId,
    upstreamBrainstormSnapshotId,
    nodes: Object.freeze([]),
    edges: Object.freeze([]),
    notes: Object.freeze([]),
  });
export const createSystemGraphFromBrainstorm = createSystemGraphArtifact;
export const validateSystemGraph = (
  value: unknown,
  expectedProjectId?: string,
): SystemGraphResult => {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return fail('INVALID_VALUE', '$', 'System graph must be a plain object.');
  const graph = value as Partial<SystemGraphArtifactV1>;
  if (!id(graph.projectId) || !id(graph.upstreamBrainstormSnapshotId))
    return fail('INVALID_VALUE', '$', 'System graph identity is invalid.');
  if (expectedProjectId !== undefined && graph.projectId !== expectedProjectId)
    return fail('PROJECT_MISMATCH', 'projectId', 'The graph belongs to another project.');
  if (
    !Array.isArray(graph.nodes) ||
    !Array.isArray(graph.edges) ||
    !Array.isArray(graph.notes) ||
    !graph.notes.every(text)
  )
    return fail('INVALID_VALUE', '$', 'System graph collections are invalid.');
  const nodes = new Set<string>();
  for (const [index, node] of graph.nodes.entries()) {
    if (
      !id(node?.id) ||
      !SYSTEM_NODE_KINDS.includes(node.kind) ||
      !text(node.title) ||
      !text(node.description) ||
      !text(node.technology) ||
      node.configuration === null ||
      typeof node.configuration !== 'object' ||
      Array.isArray(node.configuration) ||
      !isJsonValue(node.configuration) ||
      !num(node.x) ||
      !num(node.y)
    )
      return fail('INVALID_VALUE', `nodes[${index}]`, 'System node is invalid.');
    if (nodes.has(node.id))
      return fail('DUPLICATE_ID', `nodes[${index}].id`, 'Node IDs must be unique.');
    nodes.add(node.id);
  }
  const edges = new Set<string>();
  for (const [index, edge] of graph.edges.entries()) {
    if (
      !id(edge?.id) ||
      !id(edge.sourceNodeId) ||
      !id(edge.targetNodeId) ||
      !SYSTEM_EDGE_KINDS.includes(edge.kind) ||
      !text(edge.label)
    )
      return fail('INVALID_VALUE', `edges[${index}]`, 'System edge is invalid.');
    if (edges.has(edge.id))
      return fail('DUPLICATE_ID', `edges[${index}].id`, 'Edge IDs must be unique.');
    if (nodes.has(edge.id))
      return fail(
        'DUPLICATE_ID',
        `edges[${index}].id`,
        'Node and edge IDs must be globally unique.',
      );
    if (!nodes.has(edge.sourceNodeId) || !nodes.has(edge.targetNodeId))
      return fail('DANGLING_REFERENCE', `edges[${index}]`, 'Edge endpoints must resolve.');
    edges.add(edge.id);
  }
  return { ok: true, value: graph as SystemGraphArtifactV1 };
};

export type SystemGraphMutation =
  | { readonly type: 'create-node'; readonly node: SystemGraphNodeV1 }
  | {
      readonly type: 'update-node';
      readonly nodeId: string;
      readonly patch: Partial<Omit<SystemGraphNodeV1, 'id'>>;
    }
  | { readonly type: 'move-node'; readonly nodeId: string; readonly x: number; readonly y: number }
  | { readonly type: 'remove-node'; readonly nodeId: string }
  | { readonly type: 'create-edge'; readonly edge: SystemGraphEdgeV1 }
  | { readonly type: 'remove-edge'; readonly edgeId: string };
export const applySystemGraphMutation = (
  graph: SystemGraphArtifactV1,
  mutation: SystemGraphMutation,
): SystemGraphResult => {
  let next: SystemGraphArtifactV1 = graph;
  if (mutation.type === 'create-node') next = { ...graph, nodes: [...graph.nodes, mutation.node] };
  else if (mutation.type === 'update-node')
    next = {
      ...graph,
      nodes: graph.nodes.map((node) =>
        node.id === mutation.nodeId ? { ...node, ...mutation.patch, id: node.id } : node,
      ),
    };
  else if (mutation.type === 'move-node')
    next = {
      ...graph,
      nodes: graph.nodes.map((node) =>
        node.id === mutation.nodeId ? { ...node, x: mutation.x, y: mutation.y } : node,
      ),
    };
  else if (mutation.type === 'remove-node')
    next = {
      ...graph,
      nodes: graph.nodes.filter((node) => node.id !== mutation.nodeId),
      edges: graph.edges.filter(
        (edge) => edge.sourceNodeId !== mutation.nodeId && edge.targetNodeId !== mutation.nodeId,
      ),
    };
  else if (mutation.type === 'create-edge')
    next = { ...graph, edges: [...graph.edges, mutation.edge] };
  else next = { ...graph, edges: graph.edges.filter((edge) => edge.id !== mutation.edgeId) };
  return validateSystemGraph(next, graph.projectId);
};
export const systemGraphArtifactAsJson = (value: SystemGraphArtifactV1): JsonValue =>
  value as unknown as JsonValue;
