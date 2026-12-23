import type { SystemDataModel } from './system-data-model';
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
/**
 * Connects a Design node to the System data model so a generator can make it
 * behave. Optional: a V1 scene without bindings is unchanged. Entity and field
 * names are checked against the model at compile time, not here, so a
 * reference to something that no longer exists becomes a reported gap.
 */
export const DESIGN_BINDING_KINDS = [
  'collection',
  'form',
  'field',
  'detail',
  'metric',
  'filter',
] as const;
export type DesignBindingKind = (typeof DESIGN_BINDING_KINDS)[number];
export type DesignBindingV1 =
  | { readonly kind: 'collection'; readonly entity: string }
  | { readonly kind: 'form'; readonly entity: string; readonly mode: 'create' | 'edit' }
  | { readonly kind: 'field'; readonly field: string }
  | { readonly kind: 'detail'; readonly entity: string }
  | {
      readonly kind: 'metric';
      readonly entity: string;
      readonly op: 'count' | 'sum' | 'avg';
      readonly field?: string;
    }
  | { readonly kind: 'filter'; readonly entity: string; readonly field: string };

/** Which node kinds may carry each binding kind. */
export const DESIGN_BINDING_NODE_KINDS: Readonly<
  Record<DesignBindingKind, readonly DesignNodeKind[]>
> = Object.freeze({
  collection: ['Frame', 'Container', 'Card'],
  form: ['Frame', 'Container', 'Card'],
  detail: ['Frame', 'Container', 'Card'],
  field: ['Input', 'Text'],
  metric: ['Text', 'Card'],
  filter: ['Input'],
});

const bindingName = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z][a-z0-9_]{0,62}$/.test(value);

/**
 * Shape of one binding, without looking at the rest of the scene. Returns the
 * reason it is invalid, or undefined when it is well formed.
 */
export const designBindingShapeProblem = (value: unknown): string | undefined => {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return 'Binding must be a plain object.';
  const binding = value as Record<string, unknown>;
  const allowed: Readonly<Record<string, readonly string[]>> = {
    collection: ['kind', 'entity'],
    form: ['kind', 'entity', 'mode'],
    field: ['kind', 'field'],
    detail: ['kind', 'entity'],
    metric: ['kind', 'entity', 'op', 'field'],
    filter: ['kind', 'entity', 'field'],
  };
  const keys = typeof binding.kind === 'string' ? allowed[binding.kind] : undefined;
  if (keys === undefined) return 'Binding kind is not supported.';
  if (!Object.keys(binding).every((key) => keys.includes(key)))
    return 'Binding has fields its kind does not allow.';
  if ('entity' in binding && !bindingName(binding.entity))
    return 'Binding entity must be a snake_case name.';
  if ('field' in binding && binding.kind !== 'metric' && !bindingName(binding.field))
    return 'Binding field must be a snake_case name.';
  if (binding.kind === 'form' && !['create', 'edit'].includes(String(binding.mode)))
    return 'Form binding mode must be create or edit.';
  if (binding.kind === 'metric') {
    if (!['count', 'sum', 'avg'].includes(String(binding.op)))
      return 'Metric operation must be count, sum or avg.';
    if ('field' in binding && !bindingName(binding.field))
      return 'Metric field must be a snake_case name.';
    if (binding.op !== 'count' && !('field' in binding))
      return 'Sum and average metrics need a field.';
  }
  return undefined;
};

/**
 * Checks each bound node against its kind and its ancestors. A field binding
 * on an Input needs the nearest bound ancestor to be a form; on a Text it needs
 * a collection or a detail. Returns the first problem as an index into `nodes`.
 */
export const designBindingProblem = (
  nodes: readonly Pick<DesignSceneNodeV1, 'id' | 'kind' | 'parentId' | 'binding'>[],
): { readonly index: number; readonly message: string } | undefined => {
  const byId = new Map(nodes.map((node) => [node.id, node] as const));
  for (const [index, node] of nodes.entries()) {
    if (node.binding === undefined) continue;
    const kinds = DESIGN_BINDING_NODE_KINDS[node.binding.kind];
    if (!kinds.includes(node.kind))
      return {
        index,
        message: `A ${node.binding.kind} binding cannot be applied to a ${node.kind} node.`,
      };
    if (node.binding.kind !== 'field') continue;
    let ancestor = node.parentId === null ? undefined : byId.get(node.parentId);
    const seen = new Set<string>([node.id]);
    while (
      ancestor !== undefined &&
      ancestor.binding?.kind !== 'form' &&
      ancestor.binding?.kind !== 'collection' &&
      ancestor.binding?.kind !== 'detail'
    ) {
      if (seen.has(ancestor.id)) break;
      seen.add(ancestor.id);
      ancestor = ancestor.parentId === null ? undefined : byId.get(ancestor.parentId);
    }
    const wanted = node.kind === 'Input' ? 'form' : ['collection', 'detail'];
    const actual = ancestor?.binding?.kind;
    const ok = Array.isArray(wanted)
      ? actual !== undefined && wanted.includes(actual)
      : actual === wanted;
    if (!ok)
      return {
        index,
        message:
          node.kind === 'Input'
            ? 'A field bound to an Input needs a form ancestor.'
            : 'A field bound to a Text needs a collection or detail ancestor.',
      };
  }
  return undefined;
};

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
  readonly binding?: DesignBindingV1;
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
const sceneSlug = (value: string): string => value.replace(/[^A-Za-z0-9-]/g, '-');

/**
 * Reads the optional data model off a System payload. Lenient on purpose: the
 * System payload carries it as an optional field, and anything that does not
 * have the shape a scaffold needs is treated as absent rather than as an error.
 */
export const dataModelFromSystemPayload = (payload: unknown): SystemDataModel | undefined => {
  if (payload === null || typeof payload !== 'object') return undefined;
  const model = (payload as { readonly dataModel?: unknown }).dataModel;
  if (
    model === null ||
    typeof model !== 'object' ||
    !Array.isArray((model as { entities?: unknown }).entities)
  )
    return undefined;
  const entities = (model as SystemDataModel).entities.filter(
    (entity): entity is SystemDataModel['entities'][number] =>
      entity !== null &&
      typeof entity === 'object' &&
      typeof entity.name === 'string' &&
      typeof entity.plural === 'string' &&
      typeof entity.label === 'string' &&
      Array.isArray(entity.fields) &&
      entity.fields.every(
        (field) =>
          field !== null &&
          typeof field === 'object' &&
          typeof field.name === 'string' &&
          typeof field.label === 'string' &&
          typeof field.type === 'string',
      ),
  );
  return entities.length === 0 ? undefined : { entities };
};

/**
 * The opening scaffold when the System has a data model: an overview with one
 * count per entity and a navigation rail, then one screen per entity with a
 * bound collection and a bound create form. Every word is an entity label,
 * a field label, or a structural word such as "Overview".
 */
const createBoundDesignScene = (
  projectId: string,
  upstreamSystemSnapshotId: string,
  context: {
    readonly productName?: string;
    readonly capabilitySummary?: string;
    readonly headline?: string;
    readonly primaryAction?: string;
    readonly dataModel?: SystemDataModel;
  },
): DesignSceneArtifactV1 => {
  const model = context.dataModel as SystemDataModel;
  const placeholder = (value: string | undefined, fallback: string, limit: number): string => {
    const trimmed = value?.trim();
    if (trimmed === undefined || trimmed === '') return fallback;
    return trimmed.length > limit ? `${trimmed.slice(0, limit - 1)}…` : trimmed;
  };
  const used = new Set<string>(['overview']);
  const entityScreens = model.entities.map((entity, index) => {
    let part = sceneSlug(entity.plural || entity.name);
    if (part === '' || used.has(part)) part = `${part || 'entity'}-${index}`;
    used.add(part);
    return { entity, part };
  });
  const screens: DesignSceneScreenV1[] = [];
  const nodes: DesignSceneNodeV1[] = [];
  const navItems = [
    { screenId: 'screen-overview', label: 'Overview' },
    ...entityScreens.map(({ entity, part }) => ({
      screenId: `screen-${part}`,
      label: entity.label,
    })),
  ];
  const buildScreen = (
    screenId: string,
    name: string,
    route: string,
    body: (rootId: string) => void,
  ) => {
    const rootNodeId = `node-${screenId.slice('screen-'.length)}-root`;
    screens.push({ id: screenId, name, route, rootNodeId });
    nodes.push({
      id: rootNodeId,
      screenId,
      parentId: null,
      order: 0,
      kind: 'Screen',
      x: 0,
      y: 0,
      width: 1024,
      height: 768,
      label: name,
      backgroundColor: '#0d0f11',
      layout: 'free',
    });
    body(rootNodeId);
  };
  const add = (node: DesignSceneNodeV1) => {
    nodes.push(node);
  };
  const orderOf = (parentId: string) => nodes.filter((node) => node.parentId === parentId).length;
  const addNavigation = (screenId: string, rootId: string, active: string) => {
    const navId = `${screenId}-nav`;
    add({
      id: navId,
      screenId,
      parentId: rootId,
      order: orderOf(rootId),
      kind: 'Navigation',
      x: 24,
      y: 24,
      width: 224,
      height: 720,
      label: 'Project navigation',
      backgroundColor: '#121417',
      borderRadius: 10,
      padding: 20,
    });
    add({
      id: `${screenId}-brand`,
      screenId,
      parentId: navId,
      order: 0,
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
    });
    navItems.forEach((item, index) => {
      add({
        id: `${screenId}-nav-${index}`,
        screenId,
        parentId: navId,
        order: index + 1,
        kind: 'Button',
        x: 16,
        y: 96 + index * 48,
        width: 192,
        height: 40,
        label: `Go to ${item.label}`,
        text: item.label,
        color: item.screenId === active ? '#0d0f11' : '#e7e9ea',
        backgroundColor: item.screenId === active ? '#f5f5f6' : '#121417',
        borderRadius: 8,
        fontSize: 14,
        fontWeight: 500,
        action: { type: 'navigate', targetScreenId: item.screenId },
      });
    });
  };
  const addContent = (screenId: string, rootId: string, id: string) => {
    const contentId = `${id}-content`;
    add({
      id: contentId,
      screenId,
      parentId: rootId,
      order: orderOf(rootId),
      kind: 'Container',
      x: 272,
      y: 24,
      width: 728,
      height: 720,
      label: 'Main content',
      backgroundColor: '#121417',
      borderRadius: 10,
      padding: 48,
    });
    return contentId;
  };

  // Overview: headline, a primary action into the first entity, and one count per entity.
  buildScreen('screen-overview', 'Overview', '/', (rootId) => {
    addNavigation('screen-overview', rootId, 'screen-overview');
    const contentId = addContent('screen-overview', rootId, 'overview');
    add({
      id: 'overview-eyebrow',
      screenId: 'screen-overview',
      parentId: contentId,
      order: 0,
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
    });
    add({
      id: 'overview-heading',
      screenId: 'screen-overview',
      parentId: contentId,
      order: 1,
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
    });
    add({
      id: 'overview-summary',
      screenId: 'screen-overview',
      parentId: contentId,
      order: 2,
      kind: 'Text',
      x: 48,
      y: 220,
      width: 540,
      height: 64,
      label: 'Summary',
      text: placeholder(context.capabilitySummary, 'One line about what this screen does.', 96),
      color: '#a6abb2',
      fontSize: 16,
    });
    if (entityScreens.length > 0)
      add({
        id: 'overview-primary-action',
        screenId: 'screen-overview',
        parentId: contentId,
        order: 3,
        kind: 'Button',
        x: 48,
        y: 300,
        width: 164,
        height: 44,
        label: 'Primary action',
        text: placeholder(context.primaryAction, entityScreens[0]!.entity.label, 24),
        color: '#0d0f11',
        backgroundColor: '#f5f5f6',
        borderRadius: 8,
        fontSize: 14,
        fontWeight: 600,
        action: { type: 'navigate', targetScreenId: `screen-${entityScreens[0]!.part}` },
      });
    entityScreens.forEach(({ entity }, index) => {
      const cardId = `overview-card-${index}`;
      const column = index % 3;
      const row = Math.floor(index / 3);
      add({
        id: cardId,
        screenId: 'screen-overview',
        parentId: contentId,
        order: 4 + index,
        kind: 'Card',
        x: 48 + column * 200,
        y: 372 + row * 128,
        width: 184,
        height: 112,
        label: `${entity.label} count`,
        backgroundColor: '#171a1e',
        borderRadius: 10,
        padding: 16,
      });
      add({
        id: `${cardId}-label`,
        screenId: 'screen-overview',
        parentId: cardId,
        order: 0,
        kind: 'Text',
        x: 16,
        y: 16,
        width: 152,
        height: 24,
        label: `${entity.label} label`,
        text: entity.label,
        color: '#a6abb2',
        fontSize: 13,
      });
      add({
        id: `${cardId}-value`,
        screenId: 'screen-overview',
        parentId: cardId,
        order: 1,
        kind: 'Text',
        x: 16,
        y: 52,
        width: 152,
        height: 40,
        label: `${entity.label} total`,
        text: '0',
        color: '#e7e9ea',
        fontSize: 30,
        fontWeight: 600,
        binding: { kind: 'metric', entity: entity.name, op: 'count' },
      });
    });
  });

  // One screen per entity: a bound collection of rows and a bound create form.
  entityScreens.forEach(({ entity, part }) => {
    const screenId = `screen-${part}`;
    buildScreen(screenId, entity.label, `/${part}`, (rootId) => {
      addNavigation(screenId, rootId, screenId);
      const contentId = addContent(screenId, rootId, part);
      add({
        id: `${part}-heading`,
        screenId,
        parentId: contentId,
        order: 0,
        kind: 'Text',
        x: 0,
        y: 0,
        width: 632,
        height: 44,
        label: 'Title',
        text: entity.label,
        color: '#e7e9ea',
        fontSize: 30,
        fontWeight: 600,
      });
      const listed = entity.fields.slice(0, 4);
      add({
        id: `${part}-list`,
        screenId,
        parentId: contentId,
        order: 1,
        kind: 'Card',
        x: 0,
        y: 72,
        width: 632,
        height: 280,
        label: `${entity.label} list`,
        backgroundColor: '#171a1e',
        borderRadius: 10,
        padding: 24,
        binding: { kind: 'collection', entity: entity.name },
      });
      listed.forEach((field, index) => {
        add({
          id: `${part}-list-${index}`,
          screenId,
          parentId: `${part}-list`,
          order: index,
          kind: 'Text',
          x: index * 140,
          y: 0,
          width: 128,
          height: 24,
          label: `${field.label} column`,
          text: field.label,
          color: '#a6abb2',
          fontSize: 13,
          fontWeight: 600,
          binding: { kind: 'field', field: field.name },
        });
      });
      add({
        id: `${part}-form`,
        screenId,
        parentId: contentId,
        order: 2,
        kind: 'Card',
        x: 0,
        y: 380,
        width: 632,
        height: 320,
        label: `New ${entity.label}`,
        backgroundColor: '#171a1e',
        borderRadius: 10,
        padding: 24,
        binding: { kind: 'form', entity: entity.name, mode: 'create' },
      });
      entity.fields.forEach((field, index) => {
        add({
          id: `${part}-form-${index}`,
          screenId,
          parentId: `${part}-form`,
          order: index,
          kind: 'Input',
          x: 0,
          y: index * 56,
          width: 560,
          height: 48,
          label: field.label,
          borderRadius: 8,
          binding: { kind: 'field', field: field.name },
        });
      });
      add({
        id: `${part}-submit`,
        screenId,
        parentId: `${part}-form`,
        order: entity.fields.length,
        kind: 'Button',
        x: 0,
        y: entity.fields.length * 56,
        width: 164,
        height: 44,
        label: 'Save',
        text: 'Save',
        color: '#0d0f11',
        backgroundColor: '#f5f5f6',
        borderRadius: 8,
        fontSize: 14,
        fontWeight: 600,
        action: { type: 'submitInput', key: entity.name },
      });
    });
  });

  return Object.freeze({
    projectId,
    upstreamSystemSnapshotId,
    screens: Object.freeze(screens),
    nodes: Object.freeze(nodes),
  } as DesignSceneArtifactV1);
};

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
    /** The accepted data model. When present, the scaffold is bound to it. */
    readonly dataModel?: SystemDataModel;
  } = {},
): DesignSceneArtifactV1 => {
  if (context.dataModel !== undefined && context.dataModel.entities.length > 0)
    return createBoundDesignScene(projectId, upstreamSystemSnapshotId, context);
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
      ('action' in node && !validAction(node.action)) ||
      ('binding' in node && designBindingShapeProblem(node.binding) !== undefined)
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
  const bindingProblem = designBindingProblem(scene.nodes);
  if (bindingProblem !== undefined)
    return fail('INVALID_VALUE', `nodes[${bindingProblem.index}].binding`, bindingProblem.message);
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
