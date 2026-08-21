import { isJsonValue, type JsonValue } from './model';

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
export type DesignLayoutMode = 'free' | 'row' | 'column';
export type DesignTextAlign = 'left' | 'center' | 'right';
export type DesignNodeActionV1 =
  | { readonly type: 'navigate'; readonly targetScreenId: string }
  | { readonly type: 'setState'; readonly key: string; readonly value: JsonValue }
  | { readonly type: 'submitInput'; readonly key: string }
  | { readonly type: 'noop' };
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
  readonly textAlign?: DesignTextAlign;
  readonly opacity?: number;
  readonly borderRadius?: number;
  readonly layout?: DesignLayoutMode;
  readonly gap?: number;
  readonly padding?: number;
  readonly componentKey?: string;
  readonly locked?: boolean;
  readonly visible?: boolean;
  readonly action?: DesignNodeActionV1;
  readonly label?: string;
}
export interface DesignSceneArtifactV1 {
  readonly projectId: string;
  readonly upstreamSystemSnapshotId: string;
  readonly screens: readonly DesignSceneScreenV1[];
  readonly nodes: readonly DesignSceneNodeV1[];
}
export interface DesignSceneError {
  readonly code:
    | 'PROJECT_MISMATCH'
    | 'INVALID_VALUE'
    | 'DUPLICATE_ID'
    | 'DANGLING_REFERENCE'
    | 'CYCLIC_HIERARCHY';
  readonly path: string;
  readonly message: string;
}
export type DesignSceneResult =
  | { readonly ok: true; readonly value: DesignSceneArtifactV1 }
  | { readonly ok: false; readonly error: DesignSceneError };
const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const text = (value: unknown): value is string => typeof value === 'string';
const num = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const validAction = (value: unknown): value is DesignNodeActionV1 => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const action = value as Record<string, unknown>;
  if (action.type === 'noop') return Object.keys(action).every((key) => key === 'type');
  if (action.type === 'navigate')
    return (
      Object.keys(action).every((key) => ['type', 'targetScreenId'].includes(key)) &&
      id(action.targetScreenId)
    );
  if (action.type === 'setState')
    return (
      Object.keys(action).every((key) => ['type', 'key', 'value'].includes(key)) &&
      text(action.key) &&
      action.key.trim() !== '' &&
      isJsonValue(action.value)
    );
  if (action.type === 'submitInput')
    return (
      Object.keys(action).every((key) => ['type', 'key'].includes(key)) &&
      text(action.key) &&
      action.key.trim() !== ''
    );
  return false;
};
const fail = (
  code: DesignSceneError['code'],
  path: string,
  message: string,
): DesignSceneResult => ({ ok: false, error: { code, path, message } });
/**
 * The design a person starts from.
 *
 * It is a layout scaffold, not a draft of their product. Every word in it
 * either comes from what they accepted upstream or reads plainly as a
 * placeholder they are meant to replace. VibeProductPal never writes its own
 * purpose, vocabulary or brand into someone else's design.
 */
export const createDesignSceneArtifact = (
  projectId: string,
  upstreamSystemSnapshotId: string,
  context: {
    readonly productName?: string;
    readonly capabilitySummary?: string;
    /** What the product is for, in the person's own words. */
    readonly headline?: string;
    /** The first thing someone would do on this screen. */
    readonly primaryAction?: string;
  } = {},
): DesignSceneArtifactV1 => {
  // Each frame below is sized for the text it holds. A limit per field keeps a
  // long accepted value from overflowing the box it lands in, which reads as a
  // broken screen rather than as a starting point.
  const placeholder = (value: string | undefined, fallback: string, limit: number): string => {
    const trimmed = value?.trim();
    if (trimmed === undefined || trimmed === '') return fallback;
    return trimmed.length > limit ? `${trimmed.slice(0, limit - 1)}…` : trimmed;
  };
  const screenId = 'screen-home';
  const rootNodeId = 'node-home-root';
  return Object.freeze({
    projectId,
    upstreamSystemSnapshotId,
    screens: Object.freeze([{ id: screenId, name: 'Home', route: '/', rootNodeId }]),
    nodes: Object.freeze([
      {
        id: rootNodeId,
        screenId,
        parentId: null,
        order: 0,
        kind: 'Screen',
        x: 0,
        y: 0,
        width: 1024,
        height: 768,
        label: 'Home screen',
        backgroundColor: '#0d0f11',
        layout: 'free',
      },
      {
        id: 'node-navigation',
        screenId,
        parentId: rootNodeId,
        order: 1,
        kind: 'Navigation',
        x: 24,
        y: 24,
        width: 224,
        height: 720,
        label: 'Project navigation',
        backgroundColor: '#121417',
        borderRadius: 10,
        padding: 20,
      },
      {
        id: 'node-brand',
        screenId,
        parentId: 'node-navigation',
        order: 2,
        kind: 'Text',
        x: 22,
        y: 28,
        width: 176,
        height: 56,
        label: 'Product name',
        text: placeholder(context.productName, 'Product name', 44),
        color: '#e7e9ea',
        fontSize: 15,
        fontWeight: 600,
      },
      {
        id: 'node-nav-label',
        screenId,
        parentId: 'node-navigation',
        order: 3,
        kind: 'Text',
        x: 22,
        y: 96,
        width: 176,
        height: 28,
        label: 'Navigation item',
        text: 'Workspace',
        color: '#a6abb2',
        fontSize: 13,
      },
      {
        id: 'node-content',
        screenId,
        parentId: rootNodeId,
        order: 4,
        kind: 'Container',
        x: 272,
        y: 24,
        width: 728,
        height: 720,
        label: 'Main content',
        backgroundColor: '#121417',
        borderRadius: 10,
        padding: 48,
      },
      {
        id: 'node-eyebrow',
        screenId,
        parentId: 'node-content',
        order: 5,
        kind: 'Text',
        x: 48,
        y: 46,
        width: 420,
        height: 24,
        label: 'Eyebrow',
        text: 'OVERVIEW',
        color: '#8b8b93',
        fontSize: 11,
        fontWeight: 600,
      },
      {
        id: 'node-heading',
        screenId,
        parentId: 'node-content',
        order: 6,
        kind: 'Text',
        x: 48,
        y: 86,
        width: 560,
        height: 116,
        label: 'Heading',
        text: placeholder(context.headline, 'Headline goes here.', 72),
        color: '#e7e9ea',
        fontSize: 38,
        fontWeight: 600,
      },
      {
        id: 'node-summary',
        screenId,
        parentId: 'node-content',
        order: 7,
        kind: 'Text',
        x: 48,
        y: 220,
        width: 540,
        height: 64,
        label: 'Summary',
        text: placeholder(context.capabilitySummary, 'One line about what this screen does.', 96),
        color: '#a6abb2',
        fontSize: 16,
      },
      {
        id: 'node-primary-action',
        screenId,
        parentId: 'node-content',
        order: 8,
        kind: 'Button',
        x: 48,
        y: 312,
        width: 164,
        height: 44,
        label: 'Primary action',
        text: placeholder(context.primaryAction, 'Primary action', 24),
        color: '#0d0f11',
        backgroundColor: '#f5f5f6',
        borderRadius: 8,
        fontSize: 14,
        fontWeight: 600,
        action: { type: 'noop' },
      },
      {
        id: 'node-status-card',
        screenId,
        parentId: 'node-content',
        order: 9,
        kind: 'Card',
        x: 48,
        y: 404,
        width: 620,
        height: 220,
        label: 'Status card',
        backgroundColor: '#171a1e',
        borderRadius: 10,
        padding: 24,
      },
      {
        id: 'node-status-title',
        screenId,
        parentId: 'node-status-card',
        order: 10,
        kind: 'Text',
        x: 24,
        y: 24,
        width: 420,
        height: 32,
        label: 'Card title',
        text: 'Card title',
        color: '#e7e9ea',
        fontSize: 18,
        fontWeight: 600,
      },
      {
        id: 'node-status-copy',
        screenId,
        parentId: 'node-status-card',
        order: 11,
        kind: 'Text',
        x: 24,
        y: 72,
        width: 520,
        height: 72,
        label: 'Card copy',
        text: 'Supporting detail goes here.',
        color: '#a6abb2',
        fontSize: 14,
      },
    ]),
  } as DesignSceneArtifactV1);
};
export const createDesignSceneFromSystem = createDesignSceneArtifact;
export const validateDesignScene = (
  value: unknown,
  expectedProjectId?: string,
): DesignSceneResult => {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return fail('INVALID_VALUE', '$', 'Design scene must be a plain object.');
  const scene = value as Partial<DesignSceneArtifactV1>;
  if (
    !id(scene.projectId) ||
    !id(scene.upstreamSystemSnapshotId) ||
    !Array.isArray(scene.screens) ||
    !Array.isArray(scene.nodes)
  )
    return fail('INVALID_VALUE', '$', 'Design scene identity and collections are invalid.');
  if (expectedProjectId !== undefined && scene.projectId !== expectedProjectId)
    return fail('PROJECT_MISMATCH', 'projectId', 'The scene belongs to another project.');
  const screens = new Set<string>();
  for (const [index, screen] of scene.screens.entries()) {
    if (!id(screen?.id) || !text(screen.name) || !text(screen.route) || !id(screen.rootNodeId))
      return fail('INVALID_VALUE', `screens[${index}]`, 'Screen is invalid.');
    if (screens.has(screen.id))
      return fail('DUPLICATE_ID', `screens[${index}].id`, 'Screen IDs must be unique.');
    screens.add(screen.id);
  }
  const nodes = new Map<string, DesignSceneNodeV1>();
  for (const [index, node] of scene.nodes.entries()) {
    if (
      !id(node?.id) ||
      !id(node.screenId) ||
      (node.parentId !== null && !id(node.parentId)) ||
      !Number.isSafeInteger(node.order) ||
      node.order < 0 ||
      !DESIGN_NODE_KINDS.includes(node.kind) ||
      !num(node.x) ||
      !num(node.y) ||
      !num(node.width) ||
      !num(node.height) ||
      node.width < 0 ||
      node.height < 0 ||
      ('text' in node && !text(node.text)) ||
      ('color' in node && !text(node.color)) ||
      ('backgroundColor' in node && !text(node.backgroundColor)) ||
      ('label' in node && !text(node.label)) ||
      ('fontSize' in node && (!num(node.fontSize) || node.fontSize < 0)) ||
      ('fontWeight' in node &&
        (!num(node.fontWeight) || node.fontWeight < 100 || node.fontWeight > 900)) ||
      ('textAlign' in node && !['left', 'center', 'right'].includes(String(node.textAlign))) ||
      ('opacity' in node && (!num(node.opacity) || node.opacity < 0 || node.opacity > 1)) ||
      ('borderRadius' in node && (!num(node.borderRadius) || node.borderRadius < 0)) ||
      ('layout' in node && !['free', 'row', 'column'].includes(String(node.layout))) ||
      ('gap' in node && (!num(node.gap) || node.gap < 0)) ||
      ('padding' in node && (!num(node.padding) || node.padding < 0)) ||
      ('componentKey' in node && !text(node.componentKey)) ||
      ('locked' in node && typeof node.locked !== 'boolean') ||
      ('visible' in node && typeof node.visible !== 'boolean') ||
      ('action' in node && !validAction(node.action))
    )
      return fail('INVALID_VALUE', `nodes[${index}]`, 'Scene node is invalid.');
    if (!screens.has(node.screenId))
      return fail(
        'DANGLING_REFERENCE',
        `nodes[${index}].screenId`,
        'Screen reference does not resolve.',
      );
    if (nodes.has(node.id))
      return fail('DUPLICATE_ID', `nodes[${index}].id`, 'Node IDs must be unique.');
    nodes.set(node.id, node as DesignSceneNodeV1);
  }
  for (const screen of scene.screens) {
    const root = nodes.get(screen.rootNodeId);
    if (root === undefined || root.screenId !== screen.id || root.parentId !== null)
      return fail(
        'DANGLING_REFERENCE',
        `screens.${screen.id}.rootNodeId`,
        'Root node does not resolve.',
      );
  }
  for (const node of nodes.values()) {
    if (node.parentId !== null) {
      const parent = nodes.get(node.parentId);
      if (parent === undefined || parent.screenId !== node.screenId)
        return fail(
          'DANGLING_REFERENCE',
          `nodes.${node.id}.parentId`,
          'Parent node does not resolve.',
        );
    }
    if (node.action?.type === 'navigate' && !screens.has(node.action.targetScreenId))
      return fail(
        'DANGLING_REFERENCE',
        `nodes.${node.id}.action`,
        'Navigation target does not resolve.',
      );
    let current: DesignSceneNodeV1 | undefined = node;
    const visited = new Set<string>();
    while (current?.parentId !== null && current?.parentId !== undefined) {
      if (visited.has(current.id))
        return fail('CYCLIC_HIERARCHY', `nodes.${node.id}`, 'Scene hierarchy must be acyclic.');
      visited.add(current.id);
      current = nodes.get(current.parentId);
    }
  }
  return { ok: true, value: scene as DesignSceneArtifactV1 };
};
export type DesignSceneMutation =
  | {
      readonly type: 'add-screen';
      readonly screen: DesignSceneScreenV1;
      readonly rootNode: DesignSceneNodeV1;
    }
  | {
      readonly type: 'update-screen';
      readonly screenId: string;
      readonly patch: Partial<Omit<DesignSceneScreenV1, 'id' | 'rootNodeId'>>;
    }
  | { readonly type: 'add-node'; readonly node: DesignSceneNodeV1 }
  | {
      readonly type: 'update-node';
      readonly nodeId: string;
      readonly patch: Partial<Omit<DesignSceneNodeV1, 'id'>>;
    }
  | { readonly type: 'remove-node'; readonly nodeId: string }
  | { readonly type: 'move-node'; readonly nodeId: string; readonly x: number; readonly y: number }
  | {
      readonly type: 'resize-node';
      readonly nodeId: string;
      readonly width: number;
      readonly height: number;
    };
export const applyDesignSceneMutation = (
  scene: DesignSceneArtifactV1,
  mutation: DesignSceneMutation,
): DesignSceneResult => {
  if (
    mutation.type === 'update-screen' &&
    !scene.screens.some(({ id }) => id === mutation.screenId)
  )
    return fail('INVALID_VALUE', 'mutation.screenId', 'The target screen does not exist.');
  if (
    (mutation.type === 'update-node' ||
      mutation.type === 'remove-node' ||
      mutation.type === 'move-node' ||
      mutation.type === 'resize-node') &&
    !scene.nodes.some(({ id }) => id === mutation.nodeId)
  )
    return fail('INVALID_VALUE', 'mutation.nodeId', 'The target node does not exist.');
  if (
    (mutation.type === 'update-node' ||
      mutation.type === 'remove-node' ||
      mutation.type === 'move-node' ||
      mutation.type === 'resize-node') &&
    scene.nodes.find(({ id }) => id === mutation.nodeId)?.locked === true &&
    !(mutation.type === 'update-node' && mutation.patch.locked === false)
  )
    return fail('INVALID_VALUE', 'mutation.nodeId', 'Unlock the node before changing it.');
  let next = scene;
  if (mutation.type === 'add-screen')
    next = {
      ...scene,
      screens: [...scene.screens, mutation.screen],
      nodes: [...scene.nodes, mutation.rootNode],
    };
  else if (mutation.type === 'update-screen')
    next = {
      ...scene,
      screens: scene.screens.map((screen) =>
        screen.id === mutation.screenId
          ? { ...screen, ...mutation.patch, id: screen.id, rootNodeId: screen.rootNodeId }
          : screen,
      ),
    };
  else if (mutation.type === 'add-node')
    next = { ...scene, nodes: [...scene.nodes, mutation.node] };
  else if (mutation.type === 'update-node')
    next = {
      ...scene,
      nodes: scene.nodes.map((node) =>
        node.id === mutation.nodeId ? { ...node, ...mutation.patch, id: node.id } : node,
      ),
    };
  else if (mutation.type === 'remove-node') {
    const removed = new Set([mutation.nodeId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const node of scene.nodes)
        if (node.parentId !== null && removed.has(node.parentId) && !removed.has(node.id)) {
          removed.add(node.id);
          changed = true;
        }
    }
    next = {
      ...scene,
      nodes: scene.nodes.filter((node) => !removed.has(node.id)),
    };
  } else if (mutation.type === 'move-node')
    next = {
      ...scene,
      nodes: scene.nodes.map((node) =>
        node.id === mutation.nodeId ? { ...node, x: mutation.x, y: mutation.y } : node,
      ),
    };
  else
    next = {
      ...scene,
      nodes: scene.nodes.map((node) =>
        node.id === mutation.nodeId
          ? { ...node, width: mutation.width, height: mutation.height }
          : node,
      ),
    };
  return validateDesignScene(next, scene.projectId);
};
export const designSceneArtifactAsJson = (value: DesignSceneArtifactV1): JsonValue =>
  value as unknown as JsonValue;
