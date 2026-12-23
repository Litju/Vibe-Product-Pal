import {
  designBindingProblem,
  designBindingShapeProblem,
  type DesignBindingV1,
} from '@vibeproductpal/domain';
import type {
  ArtifactCodec,
  ArtifactCodecError,
  ArtifactCodecResult,
  JsonValue,
} from './artifacts';

export const DESIGN_SCENE_ARTIFACT_TYPE = 'design-scene.v1' as const;
export const DESIGN_SCENE_SCHEMA_VERSION = 1 as const;
export const DESIGN_NODE_KINDS = [
  'Screen',
  'Frame',
  'Container',
  'Text',
  'Button',
  'Input',
  'Image',
  'Card',
  'Navigation',
] as const;
export type DesignNodeKind = (typeof DESIGN_NODE_KINDS)[number];

export interface DesignSceneScreenV1 {
  readonly id: string;
  readonly name: string;
  readonly route: string;
  readonly rootNodeId: string;
}
export interface DesignSceneNodeV1 {
  readonly id: string;
  readonly screenId: string;
  readonly parentId: string | null;
  readonly order: number;
  readonly kind: DesignNodeKind;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly text?: string;
  readonly color?: string;
  readonly backgroundColor?: string;
  readonly fontSize?: number;
  readonly fontWeight?: number;
  readonly textAlign?: 'left' | 'center' | 'right';
  readonly opacity?: number;
  readonly borderRadius?: number;
  readonly layout?: 'free' | 'row' | 'column';
  readonly gap?: number;
  readonly padding?: number;
  readonly componentKey?: string;
  readonly locked?: boolean;
  readonly visible?: boolean;
  readonly action?: DesignNodeActionV1;
  readonly label?: string;
  readonly binding?: DesignBindingV1;
}
export type DesignNodeActionV1 =
  | { readonly type: 'navigate'; readonly targetScreenId: string }
  | { readonly type: 'setState'; readonly key: string; readonly value: JsonValue }
  | { readonly type: 'submitInput'; readonly key: string }
  | { readonly type: 'noop' };
export interface DesignSceneArtifactV1 {
  readonly projectId: string;
  readonly upstreamSystemSnapshotId: string;
  readonly screens: readonly DesignSceneScreenV1[];
  readonly nodes: readonly DesignSceneNodeV1[];
}

type R = Record<string, unknown>;
type V1Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ArtifactCodecError };
const rec = (v: unknown): v is R => v !== null && typeof v === 'object' && !Array.isArray(v);
const exact = (v: R, keys: readonly string[]) =>
  Object.getOwnPropertySymbols(v).length === 0 && Object.keys(v).every((key) => keys.includes(key));
const str = (v: unknown): v is string => typeof v === 'string';
const nonEmpty = (v: unknown): v is string => str(v) && v.trim() !== '';
const id = (v: unknown): v is string =>
  nonEmpty(v) && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const jsonValue = (v: unknown, seen = new WeakSet<object>()): v is JsonValue => {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v !== 'object' || seen.has(v) || Object.getOwnPropertySymbols(v).length > 0)
    return false;
  seen.add(v);
  return Array.isArray(v)
    ? v.every((item) => jsonValue(item, seen))
    : Object.getPrototypeOf(v) === Object.prototype &&
        Object.values(v).every((item) => jsonValue(item, seen));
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
const parseAction = (v: unknown, path: string): DesignNodeActionV1 | V1Result<never> => {
  if (!rec(v) || typeof v.type !== 'string')
    return failure('INVALID_VALUE', path, 'Action is invalid.');
  if (v.type === 'noop' && exact(v, ['type'])) return { type: 'noop' };
  if (v.type === 'navigate' && exact(v, ['type', 'targetScreenId']) && id(v.targetScreenId))
    return { type: 'navigate', targetScreenId: v.targetScreenId };
  if (
    v.type === 'setState' &&
    exact(v, ['type', 'key', 'value']) &&
    nonEmpty(v.key) &&
    jsonValue(v.value)
  )
    return { type: 'setState', key: v.key, value: v.value as JsonValue };
  if (v.type === 'submitInput' && exact(v, ['type', 'key']) && nonEmpty(v.key))
    return { type: 'submitInput', key: v.key };
  return failure(
    exact(v, ['type', 'targetScreenId', 'key', 'value']) ? 'INVALID_VALUE' : 'UNKNOWN_FIELD',
    path,
    'Action fields are not exact or supported.',
  );
};
const parseScreen = (v: unknown, path: string): DesignSceneScreenV1 | V1Result<never> => {
  if (!rec(v) || !exact(v, ['id', 'name', 'route', 'rootNodeId']))
    return failure('UNKNOWN_FIELD', path, 'Screen fields are not exact.');
  if (!id(v.id) || !nonEmpty(v.name) || !str(v.route) || !id(v.rootNodeId))
    return failure('INVALID_VALUE', path, 'Screen values are invalid.');
  return v as unknown as DesignSceneScreenV1;
};
const parseNode = (v: unknown, path: string): DesignSceneNodeV1 | V1Result<never> => {
  const keys = [
    'id',
    'screenId',
    'parentId',
    'order',
    'kind',
    'x',
    'y',
    'width',
    'height',
    'text',
    'color',
    'backgroundColor',
    'fontSize',
    'fontWeight',
    'textAlign',
    'opacity',
    'borderRadius',
    'layout',
    'gap',
    'padding',
    'componentKey',
    'locked',
    'visible',
    'action',
    'label',
    'binding',
  ];
  if (!rec(v) || !exact(v, keys))
    return failure('UNKNOWN_FIELD', path, 'Design node fields are not exact.');
  if (
    !id(v.id) ||
    !id(v.screenId) ||
    (v.parentId !== null && !id(v.parentId)) ||
    !Number.isSafeInteger(v.order) ||
    (v.order as number) < 0 ||
    !DESIGN_NODE_KINDS.includes(v.kind as DesignNodeKind) ||
    !finite(v.x) ||
    !finite(v.y) ||
    !finite(v.width) ||
    !finite(v.height) ||
    (v.width as number) < 0 ||
    (v.height as number) < 0
  )
    return failure('INVALID_VALUE', path, 'Design node values are invalid.');
  for (const key of ['text', 'color', 'backgroundColor', 'label'] as const)
    if (key in v && !str(v[key]))
      return failure('INVALID_VALUE', `${path}.${key}`, 'Optional text values must be strings.');
  if ('fontSize' in v && (!finite(v.fontSize) || (v.fontSize as number) < 0))
    return failure(
      'INVALID_VALUE',
      `${path}.fontSize`,
      'Font size must be finite and non-negative.',
    );
  if (
    'fontWeight' in v &&
    (!finite(v.fontWeight) || (v.fontWeight as number) < 100 || (v.fontWeight as number) > 900)
  )
    return failure(
      'INVALID_VALUE',
      `${path}.fontWeight`,
      'Font weight must be between 100 and 900.',
    );
  if ('textAlign' in v && !['left', 'center', 'right'].includes(String(v.textAlign)))
    return failure('INVALID_VALUE', `${path}.textAlign`, 'Text alignment is invalid.');
  if (
    'opacity' in v &&
    (!finite(v.opacity) || (v.opacity as number) < 0 || (v.opacity as number) > 1)
  )
    return failure('INVALID_VALUE', `${path}.opacity`, 'Opacity must be between zero and one.');
  for (const key of ['borderRadius', 'gap', 'padding'] as const)
    if (key in v && (!finite(v[key]) || (v[key] as number) < 0))
      return failure(
        'INVALID_VALUE',
        `${path}.${key}`,
        'Layout value must be finite and non-negative.',
      );
  if ('layout' in v && !['free', 'row', 'column'].includes(String(v.layout)))
    return failure('INVALID_VALUE', `${path}.layout`, 'Layout mode is invalid.');
  if ('componentKey' in v && !str(v.componentKey))
    return failure('INVALID_VALUE', `${path}.componentKey`, 'Component key must be text.');
  if ('locked' in v && typeof v.locked !== 'boolean')
    return failure('INVALID_VALUE', `${path}.locked`, 'Locked must be boolean.');
  if ('visible' in v && typeof v.visible !== 'boolean')
    return failure('INVALID_VALUE', `${path}.visible`, 'Visible must be boolean.');
  if ('binding' in v) {
    const problem = designBindingShapeProblem(v.binding);
    if (problem !== undefined) return failure('INVALID_VALUE', `${path}.binding`, problem);
  }
  if ('action' in v) {
    const action = parseAction(v.action, `${path}.action`);
    if (!('type' in action)) return action;
    return { ...v, action } as DesignSceneNodeV1;
  }
  return v as unknown as DesignSceneNodeV1;
};

export const parseDesignSceneArtifact = (v: unknown): V1Result<DesignSceneArtifactV1> => {
  if (!rec(v) || !exact(v, ['projectId', 'upstreamSystemSnapshotId', 'screens', 'nodes']))
    return failure('UNKNOWN_FIELD', '$', 'Design scene fields are not exact.');
  if (
    !id(v.projectId) ||
    !id(v.upstreamSystemSnapshotId) ||
    !Array.isArray(v.screens) ||
    !Array.isArray(v.nodes)
  )
    return failure('INVALID_VALUE', '$', 'Design scene identity and collections are invalid.');
  const screens: DesignSceneScreenV1[] = [];
  const screenIds = new Set<string>();
  for (const [index, item] of v.screens.entries()) {
    const parsed = parseScreen(item, `screens[${index}]`);
    if (!('id' in parsed)) return parsed;
    if (screenIds.has(parsed.id))
      return failure('INVALID_VALUE', `screens[${index}].id`, 'Screen IDs must be unique.');
    screenIds.add(parsed.id);
    screens.push(parsed);
  }
  const nodes: DesignSceneNodeV1[] = [];
  const nodeIds = new Set<string>();
  for (const [index, item] of v.nodes.entries()) {
    const parsed = parseNode(item, `nodes[${index}]`);
    if (!('id' in parsed)) return parsed;
    if (nodeIds.has(parsed.id))
      return failure('INVALID_VALUE', `nodes[${index}].id`, 'Node IDs must be unique.');
    if (!screenIds.has(parsed.screenId))
      return failure(
        'INVALID_VALUE',
        `nodes[${index}].screenId`,
        'Screen reference does not resolve.',
      );
    nodeIds.add(parsed.id);
    nodes.push(parsed);
  }
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const bindingProblem = designBindingProblem(nodes);
  if (bindingProblem !== undefined)
    return failure(
      'INVALID_VALUE',
      `nodes[${bindingProblem.index}].binding`,
      bindingProblem.message,
    );
  for (const screen of screens) {
    const root = nodeById.get(screen.rootNodeId);
    if (root === undefined || root.screenId !== screen.id || root.parentId !== null)
      return failure(
        'INVALID_VALUE',
        `screens.${screen.id}.rootNodeId`,
        'Screen root must resolve to a root node.',
      );
  }
  for (const node of nodes) {
    if (node.parentId !== null) {
      const parent = nodeById.get(node.parentId);
      if (parent === undefined || parent.screenId !== node.screenId)
        return failure(
          'INVALID_VALUE',
          `nodes.${node.id}.parentId`,
          'Parent reference does not resolve in the same screen.',
        );
    }
    if (node.action?.type === 'navigate' && !screenIds.has(node.action.targetScreenId))
      return failure(
        'INVALID_VALUE',
        `nodes.${node.id}.action`,
        'Navigation target does not resolve.',
      );
  }
  for (const node of nodes) {
    const visited = new Set<string>();
    let current: DesignSceneNodeV1 | undefined = node;
    while (current?.parentId !== null && current?.parentId !== undefined) {
      if (visited.has(current.id))
        return failure(
          'INVALID_VALUE',
          `nodes.${node.id}.parentId`,
          'Scene hierarchy must be acyclic.',
        );
      visited.add(current.id);
      current = nodeById.get(current.parentId);
    }
  }
  return {
    ok: true,
    value: {
      projectId: v.projectId,
      upstreamSystemSnapshotId: v.upstreamSystemSnapshotId,
      screens,
      nodes,
    },
  };
};

export const designSceneArtifactCodec: ArtifactCodec<JsonValue> = Object.freeze({
  artifactType: DESIGN_SCENE_ARTIFACT_TYPE,
  arena: 'design',
  schemaVersion: DESIGN_SCENE_SCHEMA_VERSION,
  decode: (value: unknown) =>
    parseDesignSceneArtifact(value) as unknown as ArtifactCodecResult<JsonValue>,
  encode: (value: JsonValue) => value,
});
export const designSceneCodec = designSceneArtifactCodec;
