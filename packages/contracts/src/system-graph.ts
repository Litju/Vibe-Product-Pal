import type {
  ArtifactCodec,
  ArtifactCodecError,
  ArtifactCodecResult,
  JsonValue,
} from './artifacts';

export const SYSTEM_GRAPH_ARTIFACT_TYPE = 'system-graph.v1' as const;
export const SYSTEM_GRAPH_SCHEMA_VERSION = 1 as const;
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

type R = Record<string, unknown>;
type V1Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ArtifactCodecError };
const record = (v: unknown): v is R => v !== null && typeof v === 'object' && !Array.isArray(v);
const exact = (v: R, keys: readonly string[]) =>
  Object.getOwnPropertySymbols(v).length === 0 && Object.keys(v).every((key) => keys.includes(key));
const text = (v: unknown): v is string => typeof v === 'string';
const nonEmpty = (v: unknown): v is string => text(v) && v.trim() !== '';
const id = (v: unknown): v is string =>
  nonEmpty(v) && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const json = (v: unknown, seen = new WeakSet<object>()): v is JsonValue => {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v !== 'object' || seen.has(v)) return false;
  seen.add(v);
  return Array.isArray(v)
    ? v.every((item) => json(item, seen))
    : Object.getPrototypeOf(v) === Object.prototype &&
        Object.values(v).every((item) => json(item, seen));
};
const failure = (
  code:
    | 'UNKNOWN_FIELD'
    | 'INVALID_VALUE'
    | 'CROSS_PROJECT_REFERENCE'
    | 'UNSUPPORTED_SCHEMA_VERSION',
  path: string,
  message: string,
): V1Result<never> => ({ ok: false, error: { code, path, message } });

const parseNode = (v: unknown, path: string): SystemGraphNodeV1 | V1Result<never> => {
  if (
    !record(v) ||
    !exact(v, ['id', 'kind', 'title', 'description', 'technology', 'configuration', 'x', 'y'])
  )
    return failure('UNKNOWN_FIELD', path, 'System node fields are not exact.');
  if (
    !id(v.id) ||
    !SYSTEM_NODE_KINDS.includes(v.kind as SystemNodeKind) ||
    !nonEmpty(v.title) ||
    !text(v.description) ||
    !text(v.technology) ||
    !record(v.configuration) ||
    !json(v.configuration) ||
    !num(v.x) ||
    !num(v.y)
  )
    return failure('INVALID_VALUE', path, 'System node values are invalid.');
  return v as unknown as SystemGraphNodeV1;
};
const parseEdge = (v: unknown, path: string): SystemGraphEdgeV1 | V1Result<never> => {
  if (!record(v) || !exact(v, ['id', 'sourceNodeId', 'targetNodeId', 'kind', 'label']))
    return failure('UNKNOWN_FIELD', path, 'System edge fields are not exact.');
  if (
    !id(v.id) ||
    !id(v.sourceNodeId) ||
    !id(v.targetNodeId) ||
    !SYSTEM_EDGE_KINDS.includes(v.kind as SystemEdgeKind) ||
    !text(v.label)
  )
    return failure('INVALID_VALUE', path, 'System edge values are invalid.');
  return v as unknown as SystemGraphEdgeV1;
};

export const parseSystemGraphArtifact = (v: unknown): V1Result<SystemGraphArtifactV1> => {
  if (
    !record(v) ||
    !exact(v, ['projectId', 'upstreamBrainstormSnapshotId', 'nodes', 'edges', 'notes'])
  )
    return failure('UNKNOWN_FIELD', '$', 'System graph fields are not exact.');
  if (
    !id(v.projectId) ||
    !id(v.upstreamBrainstormSnapshotId) ||
    !Array.isArray(v.nodes) ||
    !Array.isArray(v.edges) ||
    !Array.isArray(v.notes) ||
    !v.notes.every(text)
  )
    return failure('INVALID_VALUE', '$', 'System graph identity and collections are invalid.');
  const nodes: SystemGraphNodeV1[] = [];
  const nodeIds = new Set<string>();
  for (const [index, item] of v.nodes.entries()) {
    const parsed = parseNode(item, `nodes[${index}]`);
    if (!('id' in parsed)) return parsed;
    if (nodeIds.has(parsed.id))
      return failure('INVALID_VALUE', `nodes[${index}].id`, 'Node IDs must be unique.');
    nodeIds.add(parsed.id);
    nodes.push(parsed);
  }
  const edges: SystemGraphEdgeV1[] = [];
  const edgeIds = new Set<string>();
  for (const [index, item] of v.edges.entries()) {
    const parsed = parseEdge(item, `edges[${index}]`);
    if (!('id' in parsed)) return parsed;
    if (edgeIds.has(parsed.id))
      return failure('INVALID_VALUE', `edges[${index}].id`, 'Edge IDs must be unique.');
    if (nodeIds.has(parsed.id))
      return failure(
        'INVALID_VALUE',
        `edges[${index}].id`,
        'Node and edge IDs must be globally unique.',
      );
    if (!nodeIds.has(parsed.sourceNodeId) || !nodeIds.has(parsed.targetNodeId))
      return failure('INVALID_VALUE', `edges[${index}]`, 'Edge endpoints must resolve to nodes.');
    edgeIds.add(parsed.id);
    edges.push(parsed);
  }
  return {
    ok: true,
    value: {
      projectId: v.projectId,
      upstreamBrainstormSnapshotId: v.upstreamBrainstormSnapshotId,
      nodes,
      edges,
      notes: v.notes,
    },
  };
};

export const systemGraphArtifactCodec: ArtifactCodec<JsonValue> = Object.freeze({
  artifactType: SYSTEM_GRAPH_ARTIFACT_TYPE,
  arena: 'system',
  schemaVersion: SYSTEM_GRAPH_SCHEMA_VERSION,
  decode: (value: unknown) =>
    parseSystemGraphArtifact(value) as unknown as ArtifactCodecResult<JsonValue>,
  encode: (value: JsonValue) => value,
});
export const systemGraphCodec = systemGraphArtifactCodec;
