import type {
  DesignSceneNodeV1,
  DesignSceneScreenV1,
  DesignSceneArtifactV1,
} from '../design-scene';
import type { ImplementationGap, ImplementationSpecV1 } from '../implementation-spec';
import type { SystemEntity } from '../system-data-model';
import { ACCESS_ROUTE_PREFIX } from './access-client';
import { apiKey, componentPrefix, entityModulePath, type EntityUsage } from './client-entity';
import { entityModule } from './client-entity-module';
import {
  ensureContrast,
  escapeHtml,
  kebabCase,
  literal,
  mixRgb,
  mostFrequent,
  nodeClass,
  parseHex,
  pascalCase,
  relativeLuminance,
  toHex,
  uniqueName,
  type Rgb,
} from './client-util';

type Node = DesignSceneNodeV1;

/** Collects gaps in the order they are found, so ids are deterministic. */
export class GapLog {
  readonly gaps: ImplementationGap[] = [];

  add(source: ImplementationGap['source'], sourceId: string, reason: string): void {
    if (
      this.gaps.some(
        (gap) => gap.source === source && gap.sourceId === sourceId && gap.reason === reason,
      )
    )
      return;
    this.gaps.push({ id: 'design-gap-' + (this.gaps.length + 1), source, sourceId, reason });
  }
}

export interface ClientFileText {
  readonly path: string;
  readonly content: string;
}

export interface ScreenCompilation {
  readonly files: readonly ClientFileText[];
  readonly nodeCss: string;
  readonly tokensCss: string;
  readonly routes: readonly {
    readonly path: string;
    readonly title: string;
    readonly component: string;
    readonly file: string;
  }[];
  readonly management: readonly { readonly path: string; readonly label: string }[];
}

const isBound = (node: Node): boolean =>
  node.binding?.kind === 'collection' ||
  node.binding?.kind === 'form' ||
  node.binding?.kind === 'detail';

const normaliseRoute = (route: string): string => {
  const trimmed = '/' + route.replace(/^\/+/, '').replace(/\/+$/, '');
  return trimmed === '/' ? '/' : trimmed;
};

const sortNodes = (nodes: readonly Node[]): Node[] =>
  // Position decides the flow; creation order only breaks ties.
  [...nodes].sort((a, b) => a.y - b.y || a.x - b.x || a.order - b.order || (a.id < b.id ? -1 : 1));

/**
 * Turns a design into screens, the node CSS that places them, and the design
 * tokens. Every decision that cannot be honoured is recorded in `gaps`.
 */
export const compileScreens = (
  spec: ImplementationSpecV1,
  design: DesignSceneArtifactV1,
  gaps: GapLog,
): ScreenCompilation => {
  const model = spec.dataModel;
  const entities = new Map<string, SystemEntity>(
    model.entities.map((entity) => [entity.name, entity]),
  );
  const fieldNames = (entity: SystemEntity) => new Set(entity.fields.map((field) => field.name));

  // References to entities that do not exist cannot load their choices.
  for (const entity of model.entities)
    for (const field of entity.fields)
      if (
        field.type === 'reference' &&
        (field.references === undefined || !entities.has(field.references))
      )
        gaps.add(
          'system',
          entity.name + '.' + field.name,
          'The reference does not name an entity in the data model, so its choices cannot load.',
        );

  // Screens and nodes, then one generated management screen per entity no design screen covers.
  const screens: DesignSceneScreenV1[] = [...design.screens];
  const nodes: Node[] = [...design.nodes];
  const usedRoutes = new Set<string>();
  const routeOf = new Map<string, string>();
  const routes: { path: string; title: string; component: string; file: string }[] = [];
  const usedNames = new Set<string>();
  const usedFiles = new Set<string>();

  const boundEntities = new Set<string>();
  for (const node of nodes)
    if (
      node.visible !== false &&
      isBound(node) &&
      node.binding !== undefined &&
      'entity' in node.binding
    )
      boundEntities.add(node.binding.entity);
  const uncovered = model.entities.filter((entity) => !boundEntities.has(entity.name));
  const management: { path: string; label: string }[] = [];
  const screenRouteNames = screens.map((screen) => ({
    screen,
    route: normaliseRoute(screen.route),
  }));
  const managedScreens: DesignSceneScreenV1[] = [];
  for (const entity of uncovered) {
    const plural = kebabCase(entity.plural);
    let route = '/' + plural;
    if (screenRouteNames.some((item) => item.route === route)) route = '/manage/' + plural;
    const screenId = 'manage-' + plural;
    const rootId = screenId + '-root';
    managedScreens.push({ id: screenId, name: entity.label, route, rootNodeId: rootId });
    screenRouteNames.push({ screen: managedScreens[managedScreens.length - 1]!, route });
    management.push({ path: route, label: entity.label });
    gaps.add(
      'design',
      entity.name,
      'No design screen binds "' +
        entity.label +
        '", so a generated management screen was added at ' +
        route +
        '.',
    );
    const synthetic = (id: string, patch: Partial<Node> & Pick<Node, 'kind'>): Node => ({
      id,
      screenId,
      parentId: null,
      order: 0,
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      ...patch,
    });
    nodes.push(
      synthetic(rootId, {
        kind: 'Screen',
        label: entity.label,
        layout: 'column',
        padding: 24,
        gap: 16,
      }),
      synthetic(screenId + '-heading', {
        kind: 'Text',
        parentId: rootId,
        order: 0,
        text: entity.label,
        fontSize: 30,
        fontWeight: 600,
        width: 560,
        height: 44,
      }),
      synthetic(screenId + '-list', {
        kind: 'Container',
        parentId: rootId,
        order: 1,
        label: entity.label + ' list',
        binding: { kind: 'collection', entity: entity.name },
        width: 640,
        height: 400,
      }),
      synthetic(screenId + '-form', {
        kind: 'Container',
        parentId: rootId,
        order: 2,
        label: 'New ' + entity.label,
        binding: { kind: 'form', entity: entity.name, mode: 'create' },
        width: 640,
        height: 400,
      }),
    );
  }
  screens.push(...managedScreens);
  // Management screens link to the designed screens, so they are reachable from the header.
  for (const managed of managedScreens) {
    const navId = managed.id + '-nav';
    nodes.push({
      id: navId,
      screenId: managed.id,
      parentId: managed.rootNodeId,
      order: 0,
      kind: 'Navigation',
      x: 0,
      y: 0,
      width: 224,
      height: 0,
      label: 'Screens',
      layout: 'column',
    });
    design.screens.forEach((screen, index) => {
      nodes.push({
        id: navId + '-' + index,
        screenId: managed.id,
        parentId: navId,
        order: index,
        kind: 'Button',
        x: 0,
        y: index * 40,
        width: 200,
        height: 40,
        text: screen.name,
        label: 'Go to ' + screen.name,
        action: { type: 'navigate', targetScreenId: screen.id },
      });
    });
  }

  const nodeById = new Map(nodes.map((node) => [node.id, node] as const));
  const childrenOf = new Map<string, Node[]>();
  for (const node of nodes) {
    if (node.parentId === null) continue;
    const list = childrenOf.get(node.parentId) ?? [];
    list.push(node);
    childrenOf.set(node.parentId, list);
  }
  for (const [parent, list] of childrenOf) childrenOf.set(parent, sortNodes(list));

  // Routes: first screen wins a duplicate; a root route always exists.
  for (const screen of screens) {
    const route = normaliseRoute(screen.route);
    if (usedRoutes.has(route)) {
      gaps.add(
        'design',
        screen.id,
        'The route ' + route + ' is used by an earlier screen, so this screen is not reachable.',
      );
      continue;
    }
    usedRoutes.add(route);
    routeOf.set(screen.id, route);
    const component = uniqueName(pascalCase(screen.name) + 'Screen', usedNames);
    const file = uniqueName(pascalCase(screen.name), usedFiles);
    routes.push({
      path: route,
      title: screen.name,
      component,
      file: 'src/screens/' + file + '.tsx',
    });
  }
  if (model.access !== undefined)
    for (const { path, title } of routes)
      if (path.startsWith(ACCESS_ROUTE_PREFIX))
        gaps.add(
          'design',
          path,
          'Addresses under ' +
            ACCESS_ROUTE_PREFIX +
            ' belong to the account pages, so "' +
            title +
            '" may be hidden by one of them.',
        );
  if (!usedRoutes.has('/') && routes.length > 0) {
    const first = routes[0]!;
    gaps.add(
      'design',
      first.path,
      'No screen is designed at /, so the start page shows ' + first.title + '.',
    );
    routes.unshift({ ...first, path: '/' });
  }

  // A designed screen that no button leads to is linked from the header, or nobody could find it.
  const startId = screens.find((screen) => routeOf.get(screen.id) === '/')?.id ?? screens[0]?.id;
  const reached = new Set<string>(startId === undefined ? [] : [startId]);
  for (const id of reached)
    for (const node of nodes)
      if (node.screenId === id && node.visible !== false && node.action?.type === 'navigate')
        reached.add(node.action.targetScreenId);
  for (const screen of design.screens) {
    const path = routeOf.get(screen.id);
    // The start page shows the first screen at '/'. Its own address still needs a link.
    const linkedOwnAddress =
      reached.has(screen.id) &&
      (screen.id !== startId ||
        path === '/' ||
        nodes.some(
          (node) =>
            reached.has(node.screenId) &&
            node.visible !== false &&
            node.action?.type === 'navigate' &&
            node.action.targetScreenId === screen.id,
        ));
    if (path !== undefined && !linkedOwnAddress) management.push({ path, label: screen.name });
  }

  // Usage per entity, which decides which components each entity module exports to use.
  const usage = new Map<string, { viewable: boolean; filterFields: string[] }>();
  for (const entity of model.entities)
    usage.set(entity.name, { viewable: false, filterFields: [] });
  for (const node of nodes) {
    if (node.visible === false || node.binding === undefined) continue;
    const bound = node.binding;
    if (!('entity' in bound)) continue;
    if (!entities.has(bound.entity)) {
      gaps.add(
        'design',
        node.id,
        'Entity "' +
          bound.entity +
          '" is not in the data model, so this ' +
          bound.kind +
          ' binding is not generated.',
      );
      continue;
    }
    if (bound.kind === 'detail') usage.get(bound.entity)!.viewable = true;
    if (bound.kind === 'filter') {
      const list = usage.get(bound.entity)!.filterFields;
      if (!fieldNames(entities.get(bound.entity)!).has(bound.field)) {
        gaps.add(
          'design',
          node.id,
          'Field "' +
            bound.field +
            '" is not on ' +
            bound.entity +
            ', so this filter is not generated.',
        );
      } else if (!list.includes(bound.field)) list.push(bound.field);
    }
  }
  const entityUsage = (name: string): EntityUsage => {
    const found = usage.get(name);
    return { viewable: found?.viewable ?? false, filterFields: found?.filterFields ?? [] };
  };

  // Field bindings, and which bound container each one belongs to.
  const boundAncestor = (node: Node): Node | undefined => {
    let parent = node.parentId === null ? undefined : nodeById.get(node.parentId);
    while (parent !== undefined) {
      if (isBound(parent)) return parent;
      parent = parent.parentId === null ? undefined : nodeById.get(parent.parentId);
    }
    return undefined;
  };
  const scopeOf = new Map<string, Node>();
  for (const node of nodes) {
    if (node.visible === false) continue;
    const isField = node.binding?.kind === 'field';
    const isSubmit = node.kind === 'Button' && node.action?.type === 'submitInput';
    if (!isField && !isSubmit) continue;
    const scope = boundAncestor(node);
    if (scope === undefined) continue;
    if (isSubmit && scope.binding?.kind !== 'form') continue;
    scopeOf.set(node.id, scope);
  }
  const consumed = new Set(scopeOf.keys());

  // Colours: the design's own palette, with each pair corrected to WCAG AA where it fails.
  const hexOf = (node: Node, value: string | undefined, label: string): Rgb | undefined => {
    if (value === undefined) return undefined;
    const parsed = parseHex(value);
    if (parsed === undefined)
      gaps.add(
        'design',
        node.id,
        'The colour ' +
          value +
          ' is not a hex value, so the design token is used and no contrast was measured for it.',
      );
    return parsed;
  };
  const screenRoots = design.screens
    .map((screen) => nodeById.get(screen.rootNodeId))
    .filter((node): node is Node => node !== undefined);
  const rootBg = hexOf(
    screenRoots[0] ?? design.nodes[0]!,
    screenRoots[0]?.backgroundColor,
    'background',
  ) ?? { r: 255, g: 255, b: 255 };
  const allNonRoot = nodes.filter((node) => node.kind !== 'Screen' && node.visible !== false);
  const surfaceRaw =
    mostFrequent(
      allNonRoot
        .filter(
          (node) =>
            node.kind !== 'Button' &&
            node.backgroundColor !== undefined &&
            parseHex(node.backgroundColor) !== undefined,
        )
        .map((node) => node.backgroundColor!.toLowerCase()),
    ) ?? toHex(rootBg);
  const textColours = allNonRoot
    .filter(
      (node) =>
        node.kind === 'Text' && node.color !== undefined && parseHex(node.color) !== undefined,
    )
    .map((node) => node.color!.toLowerCase());
  const distinctText = [...new Set(textColours)];
  const surface = parseHex(surfaceRaw) ?? rootBg;
  const lightBg = relativeLuminance(rootBg) > 0.4;
  const textRaw =
    parseHex(distinctText[0]) ?? (lightBg ? { r: 27, g: 31, b: 35 } : { r: 242, g: 244, b: 245 });
  const mutedRaw = parseHex(distinctText[1]) ?? mixRgb(textRaw, rootBg, 0.35);
  const accentRaw = parseHex(
    mostFrequent(
      allNonRoot
        .filter((node) => node.kind === 'Button' && parseHex(node.backgroundColor) !== undefined)
        .map((node) => node.backgroundColor!.toLowerCase()),
    ),
  ) ?? { r: 59, g: 91, b: 219 };
  const accentTextRaw = parseHex(
    mostFrequent(
      allNonRoot
        .filter((node) => node.kind === 'Button' && parseHex(node.color) !== undefined)
        .map((node) => node.color!.toLowerCase()),
    ),
  ) ?? { r: 255, g: 255, b: 255 };
  const tokenText = ensureContrast(textRaw, surface, 4.5);
  const tokenMuted = ensureContrast(mutedRaw, surface, 4.5);
  const tokenAccent = accentRaw;
  const tokenAccentText = ensureContrast(accentTextRaw, tokenAccent, 4.5);
  const tokenBorder = ensureContrast(mixRgb(surface, tokenText, 0.35), surface, 3);
  const tokenFocus = ensureContrast(tokenAccent, rootBg, 3);
  const tokenDanger = ensureContrast({ r: 180, g: 35, b: 24 }, surface, 4.5);
  const tokens = {
    bg: rootBg,
    surface,
    text: tokenText,
    muted: tokenMuted,
    accent: tokenAccent,
    accentText: tokenAccentText,
    border: tokenBorder,
    focus: tokenFocus,
    danger: tokenDanger,
  };
  const tokensCss =
    ':root {\n' +
    '  color-scheme: ' +
    (lightBg ? 'light' : 'dark') +
    ';\n' +
    '  --vpp-bg: ' +
    toHex(tokens.bg) +
    ';\n' +
    '  --vpp-surface: ' +
    toHex(tokens.surface) +
    ';\n' +
    '  --vpp-text: ' +
    toHex(tokens.text) +
    ';\n' +
    '  --vpp-muted: ' +
    toHex(tokens.muted) +
    ';\n' +
    '  --vpp-accent: ' +
    toHex(tokens.accent) +
    ';\n' +
    '  --vpp-accent-text: ' +
    toHex(tokens.accentText) +
    ';\n' +
    '  --vpp-border: ' +
    toHex(tokens.border) +
    ';\n' +
    '  --vpp-focus: ' +
    toHex(tokens.focus) +
    ';\n' +
    '  --vpp-danger: ' +
    toHex(tokens.danger) +
    ';\n' +
    '  --vpp-gap: 16px;\n' +
    '  --vpp-radius: 10px;\n' +
    '}\n';

  const backgroundOf = (node: Node): Rgb => {
    let current: Node | undefined = node;
    while (current !== undefined) {
      const hex = parseHex(current.backgroundColor);
      if (hex !== undefined) return hex;
      current = current.parentId === null ? undefined : nodeById.get(current.parentId);
    }
    return tokens.surface;
  };

  // Pre-pass: the form id for each entity on each screen, and the field list each form renders.
  const formIdByScreen = new Map<string, Map<string, string>>();
  const formFields = new Map<string, readonly string[]>();
  const fieldsUnder = (node: Node, entity: SystemEntity) => {
    const names = [...consumed]
      .map((id) => nodeById.get(id)!)
      .filter(
        (candidate) =>
          scopeOf.get(candidate.id)?.id === node.id && candidate.binding?.kind === 'field',
      )
      .sort((a, b) => a.y - b.y || a.x - b.x || a.order - b.order)
      .map((candidate) => (candidate.binding?.kind === 'field' ? candidate.binding.field : ''));
    const valid = names.filter(
      (name, index) => fieldNames(entity).has(name) && names.indexOf(name) === index,
    );
    for (const name of names)
      if (!fieldNames(entity).has(name))
        gaps.add(
          'design',
          node.id,
          'Field "' + name + '" is not on ' + entity.name + ', so it is left out.',
        );
    return valid;
  };
  for (const screen of screens) {
    const ids = new Map<string, string>();
    for (const node of nodes) {
      if (node.screenId !== screen.id || node.visible === false || node.binding?.kind !== 'form')
        continue;
      const entity = entities.get(node.binding.entity);
      if (entity === undefined) continue;
      const declared = fieldsUnder(node, entity);
      // A form that leaves out a required field could never be submitted.
      const missing =
        node.binding.mode === 'create' && declared.length > 0
          ? entity.fields.filter(
              ({ name, required, defaultValue }) =>
                required && defaultValue === undefined && !declared.includes(name),
            )
          : [];
      if (missing.length > 0)
        gaps.add(
          'design',
          node.id,
          'The form leaves out ' +
            missing.map(({ label }) => label).join(', ') +
            ', which ' +
            entity.label +
            ' requires, so it was added.',
        );
      formFields.set(
        node.id,
        declared.length > 0
          ? [...declared, ...missing.map(({ name }) => name)]
          : entity.fields.map((field) => field.name),
      );
      if (!ids.has(entity.name))
        ids.set(entity.name, 'form-' + node.id.replace(/[^A-Za-z0-9_-]/g, '-'));
    }
    formIdByScreen.set(screen.id, ids);
  }

  // Entity modules: always generated, so a screen can use any entity.
  const files: ClientFileText[] = [];
  for (const entity of model.entities)
    files.push({
      path: entityModulePath(entity),
      content: entityModule(entity, model, entityUsage(entity.name)),
    });

  // Screens.
  const cssParts: string[] = [];
  const flowMode = new Map<string, 'single' | 'multi'>();

  const screenFile = new Map<string, { readonly component: string; readonly file: string }>();
  for (const route of routes) {
    const screen = screens.find(
      (candidate) =>
        normaliseRoute(candidate.route) === route.path && routeOf.get(candidate.id) === route.path,
    );
    if (screen !== undefined)
      screenFile.set(screen.id, { component: route.component, file: route.file });
  }
  for (const screen of screens) {
    const target = screenFile.get(screen.id);
    if (target === undefined) continue;
    files.push({
      path: target.file,
      content: renderScreen(screen).replace('__COMPONENT__', target.component),
    });
  }

  // CSS for every node: its place in the flow and its own look.
  for (const node of nodes) {
    const decl: string[] = ['box-sizing: border-box', 'min-width: 0', 'max-width: 100%'];
    const mode = flowMode.get(node.id);
    const w = Math.max(0, Math.round(node.width));
    if (mode === 'multi') decl.push(w > 0 ? 'flex: ' + w + ' 1 ' + w + 'px' : 'flex: 1 1 0');
    if (mode === 'single')
      decl.push('width: 100%', w > 0 ? 'max-width: ' + w + 'px' : 'max-width: 100%');
    if (
      node.kind === 'Screen' ||
      node.kind === 'Container' ||
      node.kind === 'Frame' ||
      node.kind === 'Card' ||
      node.kind === 'Navigation'
    ) {
      decl.push('display: flex', 'flex-direction: ' + (node.layout === 'row' ? 'row' : 'column'));
      if (node.layout === 'row') decl.push('flex-wrap: wrap');
      decl.push('gap: ' + (node.gap ?? (node.kind === 'Screen' ? 16 : 12)) + 'px');
      const pad =
        node.kind === 'Screen'
          ? (node.padding ?? 24)
          : (node.padding ?? (node.kind === 'Card' || node.kind === 'Navigation' ? 20 : 0));
      // Design padding is a ceiling: it shrinks with the viewport so narrow screens keep their content width.
      if (pad > 0)
        decl.push(
          pad >= 16 ? 'padding: clamp(12px, 4vw, ' + pad + 'px)' : 'padding: ' + pad + 'px',
        );
      const radius =
        node.borderRadius ?? (node.kind === 'Card' || node.kind === 'Navigation' ? 10 : undefined);
      if (radius !== undefined) decl.push('border-radius: ' + radius + 'px');
      const background =
        parseHex(node.backgroundColor) ??
        (node.kind === 'Card' || node.kind === 'Navigation' ? tokens.surface : undefined);
      if (node.backgroundColor !== undefined && parseHex(node.backgroundColor) === undefined)
        gaps.add(
          'design',
          node.id,
          'The background ' +
            node.backgroundColor +
            ' is not a hex value, so the design surface is used.',
        );
      if (background !== undefined) decl.push('background-color: ' + toHex(background));
      if (node.kind === 'Screen') decl.push('min-height: 100%');
    }
    if (node.kind === 'Text' || node.kind === 'Button') {
      const isButton = node.kind === 'Button';
      const base = isButton
        ? (parseHex(node.backgroundColor) ?? tokens.accent)
        : backgroundOf(node);
      const requested = parseHex(node.color) ?? (isButton ? tokens.accentText : tokens.text);
      if (node.color !== undefined && parseHex(node.color) === undefined)
        gaps.add(
          'design',
          node.id,
          'The colour ' +
            node.color +
            ' is not a hex value, so the design token is used and no contrast was measured for it.',
        );
      const size = node.fontSize ?? 16;
      const large = size >= 24 || (size >= 18.66 && (node.fontWeight ?? 400) >= 700);
      const color = ensureContrast(requested, base, large ? 3 : 4.5);
      decl.push('color: ' + toHex(color));
      if (isButton) decl.push('background-color: ' + toHex(base));
      decl.push('font-size: ' + (size >= 24 ? 'min(' + size + 'px, 2.25rem)' : size + 'px'));
      if (node.fontWeight !== undefined) decl.push('font-weight: ' + node.fontWeight);
      if (node.textAlign !== undefined) decl.push('text-align: ' + node.textAlign);
      if (!isButton) decl.push('margin: 0', 'line-height: 1.4', 'overflow-wrap: anywhere');
      if (node.borderRadius !== undefined) decl.push('border-radius: ' + node.borderRadius + 'px');
    }
    if (node.kind === 'Image') {
      decl.push(
        'background-color: ' + toHex(tokens.surface),
        'border-radius: ' + (node.borderRadius ?? 10) + 'px',
      );
      if (node.width > 0 && node.height > 0)
        decl.push('aspect-ratio: ' + Math.round(node.width) + ' / ' + Math.round(node.height));
    }
    if (node.opacity !== undefined) decl.push('opacity: ' + node.opacity);
    cssParts.push('.' + nodeClass(node.id) + ' {\n  ' + decl.join(';\n  ') + ';\n}\n');
  }
  return {
    files,
    nodeCss: cssParts.join('\n'),
    tokensCss,
    routes: routes.map((route) => ({
      path: route.path,
      title: route.title,
      component: route.component,
      file: route.file,
    })),
    management,
  };

  // The renderer is defined here so it can close over the compiled maps above.
  function renderScreen(screen: DesignSceneScreenV1): string {
    const state = {
      h1: false,
      needEdit: false,
      needView: false,
      needState: false,
      needLink: false,
      entityImports: new Map<string, Set<string>>(),
    };
    const importEntity = (entity: SystemEntity, name: string) => {
      const set = state.entityImports.get(entity.name) ?? new Set<string>();
      set.add(name);
      state.entityImports.set(entity.name, set);
    };
    const formIds = formIdByScreen.get(screen.id) ?? new Map<string, string>();
    const rootNode = nodeById.get(screen.rootNodeId);
    const pad = (depth: number) => '  '.repeat(depth);
    const attrs = (node: Node, extra = '') =>
      'className=' +
      literal(nodeClass(node.id) + (extra === '' ? '' : ' ' + extra)) +
      ' data-node=' +
      literal(node.id);
    const labelOf = (node: Node) => node.label ?? node.text ?? node.id;

    const flow = (parentId: string, depth: number): string[] => {
      const list = (childrenOf.get(parentId) ?? []).filter(
        (node) => node.visible !== false && !consumed.has(node.id),
      );
      const parent = nodeById.get(parentId);
      const rows: Node[][] = [];
      if (parent?.layout === 'row') {
        if (list.length > 0) rows.push(list);
      } else if (parent?.layout === 'column') {
        for (const node of list) rows.push([node]);
      } else {
        let bottom = -Infinity;
        for (const node of list) {
          const last = rows[rows.length - 1];
          if (last === undefined || node.y >= bottom) rows.push([node]);
          else last.push(node);
          bottom = Math.max(
            bottom === -Infinity ? node.y + node.height : bottom,
            node.y + node.height,
          );
        }
      }
      const lines: string[] = [];
      for (const row of rows) {
        for (const node of row) flowMode.set(node.id, row.length > 1 ? 'multi' : 'single');
        if (row.length === 1) lines.push(...renderNode(row[0]!, depth));
        else {
          lines.push(pad(depth) + '<div className="flow-row">');
          for (const node of row) lines.push(...renderNode(node, depth + 1));
          lines.push(pad(depth) + '</div>');
        }
      }
      return lines;
    };

    const element = (
      tag: string,
      node: Node,
      depth: number,
      children: string[],
      extra = '',
      open = '',
    ): string[] => {
      const head = pad(depth) + '<' + tag + ' ' + attrs(node) + extra + open + '>';
      if (children.length === 0 && open === '')
        return [pad(depth) + '<' + tag + ' ' + attrs(node) + extra + ' />'];
      return [head, ...children, pad(depth) + '</' + tag + '>'];
    };

    const renderNode = (node: Node, depth: number): string[] => {
      if (node.visible === false || consumed.has(node.id)) return [];
      const kind = node.kind;
      if (
        node.binding?.kind === 'collection' ||
        node.binding?.kind === 'form' ||
        node.binding?.kind === 'detail'
      ) {
        const entity = entities.get(node.binding.entity);
        if (entity === undefined) return element('div', node, depth, flow(node.id, depth + 1));
        const name = componentPrefix(entity);
        const fields = (fieldsFor: readonly string[]) =>
          '[' + fieldsFor.map(literal).join(', ') + ']';
        if (node.binding.kind === 'collection') {
          importEntity(entity, name + 'Table');
          const declared = fieldsUnder(node, entity);
          const columns = declared.length > 0 ? declared : entity.fields.map((field) => field.name);
          const children = [
            ...flow(node.id, depth + 1),
            pad(depth + 1) + '<' + name + 'Table columns={' + fields(columns) + '} />',
          ];
          if (entity.operations.includes('update')) {
            state.needEdit = true;
            importEntity(entity, name + 'Form');
            const editFields =
              formFieldsFromScreen(entity.name) ?? entity.fields.map((field) => field.name);
            children.push(
              pad(depth + 1) + '{editId !== undefined ? (',
              pad(depth + 2) +
                '<' +
                name +
                'Form mode="edit" id={editId} fields={' +
                fields(editFields) +
                '} formId={' +
                literal('edit-' + node.id.replace(/[^A-Za-z0-9_-]/g, '-')) +
                '} submitLabel="Save changes" />',
              pad(depth + 1) + ') : null}',
            );
          }
          return element('div', node, depth, children);
        }
        if (node.binding.kind === 'form') {
          importEntity(entity, name + 'Form');
          const fieldList = formFields.get(node.id) ?? entity.fields.map((field) => field.name);
          const submit = (childrenOf.get(node.id) ?? []).find(
            (child) => consumed.has(child.id) && child.kind === 'Button',
          );
          const submitLabel =
            submit === undefined ? 'Save' : (submit.text ?? submit.label ?? 'Save');
          const formId =
            formIds.get(entity.name) ?? 'form-' + node.id.replace(/[^A-Za-z0-9_-]/g, '-');
          const children = flow(node.id, depth + 1);
          if (node.binding.mode === 'create') {
            if (!entity.operations.includes('create')) {
              gaps.add(
                'design',
                node.id,
                entity.label +
                  ' has no create operation, so this form cannot submit and is replaced with a note.',
              );
              children.push(
                pad(depth + 1) +
                  '<p className="hint">' +
                  escapeHtml('Adding a ' + entity.label + ' is not part of this app.') +
                  '</p>',
              );
            } else
              children.push(
                pad(depth + 1) +
                  '<' +
                  name +
                  'Form mode="create" fields={' +
                  fields(fieldList) +
                  '} formId={' +
                  literal(formId) +
                  '} submitLabel={' +
                  literal(submitLabel) +
                  '} />',
              );
          } else {
            state.needEdit = true;
            if (!entity.operations.includes('update'))
              gaps.add(
                'design',
                node.id,
                entity.label + ' has no update operation, so the edit form is not available.',
              );
            else {
              importEntity(entity, name + 'Form');
              children.push(
                pad(depth + 1) + '{editId !== undefined ? (',
                pad(depth + 2) +
                  '<' +
                  name +
                  'Form mode="edit" id={editId} fields={' +
                  fields(fieldList) +
                  '} formId={' +
                  literal(formId) +
                  '} submitLabel={' +
                  literal(submitLabel) +
                  '} />',
                pad(depth + 1) + ') : null}',
              );
            }
          }
          return element('section', node, depth, children);
        }
        // detail
        importEntity(entity, name + 'Detail');
        state.needView = true;
        const declared = fieldsUnder(node, entity);
        const detailFields =
          declared.length > 0 ? declared : entity.fields.map((field) => field.name);
        if (!entity.operations.includes('read'))
          gaps.add(
            'design',
            node.id,
            entity.label + ' has no read operation, so the detail view cannot load.',
          );
        return element('section', node, depth, [
          ...flow(node.id, depth + 1),
          pad(depth + 1) +
            '{viewId !== undefined ? <' +
            name +
            'Detail id={viewId} fields={' +
            fields(detailFields) +
            '} /> : <p className="hint">Choose a row to see its details.</p>}',
        ]);
      }
      if (node.binding?.kind === 'filter') {
        const entity = entities.get(node.binding.entity);
        if (entity !== undefined && fieldNames(entity).has(node.binding.field)) {
          importEntity(entity, pascalCase(entity.name) + 'Filter');
          return element('div', node, depth, [
            pad(depth + 1) +
              '<' +
              pascalCase(entity.name) +
              'Filter field=' +
              literal(node.binding.field) +
              ' />',
          ]);
        }
        gaps.add(
          'design',
          node.id,
          'The filter binding does not name a field of its entity, so it is rendered as a plain control.',
        );
      }
      if (kind === 'Navigation')
        return element(
          'nav',
          node,
          depth,
          flow(node.id, depth + 1),
          ' aria-label={' + literal(labelOf(node)) + '}',
        );
      if (kind === 'Text') {
        const size = node.fontSize ?? 16;
        const weight = node.fontWeight ?? 400;
        let tag: 'h1' | 'h2' | 'h3' | 'p';
        if (size >= 28 && !state.h1) {
          tag = 'h1';
          state.h1 = true;
        } else if (size >= 20) tag = 'h2';
        else if (size >= 16 && weight >= 600) tag = 'h3';
        else tag = 'p';
        if (node.binding?.kind === 'metric') {
          const entity = entities.get(node.binding.entity);
          if (entity === undefined) {
            gaps.add(
              'design',
              node.id,
              'Entity "' +
                node.binding.entity +
                '" is not in the data model, so this metric shows its design text.',
            );
            return [
              pad(depth) +
                '<' +
                tag +
                ' ' +
                attrs(node) +
                '>{' +
                literal(node.text ?? '') +
                '}</' +
                tag +
                '>',
            ];
          }
          importEntity(entity, pascalCase(entity.name) + 'Metric');
          let op: 'count' | 'sum' | 'avg' = node.binding.op;
          let field = node.binding.op === 'count' ? undefined : node.binding.field;
          if (
            op !== 'count' &&
            (field === undefined ||
              !entity.fields.some(
                (item) =>
                  item.name === field && (item.type === 'integer' || item.type === 'number'),
              ))
          ) {
            gaps.add(
              'design',
              node.id,
              'The ' +
                op +
                ' metric needs an integer or number field; the count of ' +
                entity.label +
                ' is shown instead.',
            );
            op = 'count';
            field = undefined;
          }
          const props =
            ' op=' + literal(op) + (field === undefined ? '' : ' field=' + literal(field));
          return [
            pad(depth) + '<' + tag + ' ' + attrs(node) + '>',
            pad(depth + 1) + '<' + pascalCase(entity.name) + 'Metric' + props + ' />',
            pad(depth) + '</' + tag + '>',
          ];
        }
        return [
          pad(depth) +
            '<' +
            tag +
            ' ' +
            attrs(node) +
            '>{' +
            literal(node.text ?? '') +
            '}</' +
            tag +
            '>',
        ];
      }
      if (kind === 'Button') {
        const label = node.text ?? node.label ?? '';
        const action = node.action;
        if (action?.type === 'navigate') {
          const target = routeOf.get(action.targetScreenId);
          if (target === undefined) {
            gaps.add(
              'design',
              node.id,
              'The button navigates to a screen that is not reachable, so it is disabled.',
            );
            return [
              pad(depth) +
                '<button type="button" className=' +
                literal('button ' + nodeClass(node.id)) +
                ' data-node=' +
                literal(node.id) +
                ' disabled>' +
                escapeHtml(label) +
                '</button>',
            ];
          }
          state.needLink = true;
          return [
            pad(depth) +
              '<AppLink to={' +
              literal(target) +
              '} className=' +
              literal('button ' + nodeClass(node.id)) +
              ' dataNode=' +
              literal(node.id) +
              '>{' +
              literal(label) +
              '}</AppLink>',
          ];
        }
        if (action?.type === 'submitInput') {
          const key = action.key;
          const formId =
            formIds.get(key) ?? (formIds.size > 0 ? [...formIds.values()][0] : undefined);
          if (formId === undefined) {
            gaps.add(
              'design',
              node.id,
              'The button submits "' +
                key +
                '", but no form on this screen can be submitted, so it does nothing.',
            );
            return [
              pad(depth) +
                '<button type="button" className=' +
                literal('button ' + nodeClass(node.id)) +
                ' data-node=' +
                literal(node.id) +
                ' disabled>{' +
                literal(label) +
                '}</button>',
            ];
          }
          return [
            pad(depth) +
              '<button type="button" className=' +
              literal('button ' + nodeClass(node.id)) +
              ' data-node=' +
              literal(node.id) +
              ' onClick={() => document.querySelector<HTMLFormElement>(' +
              literal('form[data-form="' + formId + '"]') +
              ')?.requestSubmit()}>{' +
              literal(label) +
              '}</button>',
          ];
        }
        if (action?.type === 'setState') {
          state.needState = true;
          return [
            pad(depth) +
              '<button type="button" className=' +
              literal('button ' + nodeClass(node.id)) +
              ' data-node=' +
              literal(node.id) +
              ' onClick={() => setVppState((previous) => ({ ...previous, [' +
              literal(action.key) +
              ']: ' +
              literal(action.value) +
              ' }))}>{' +
              literal(label) +
              '}</button>',
          ];
        }
        return [
          pad(depth) +
            '<button type="button" className=' +
            literal('button ' + nodeClass(node.id)) +
            ' data-node=' +
            literal(node.id) +
            '>{' +
            literal(label) +
            '}</button>',
        ];
      }
      if (kind === 'Input') {
        const id = 'input-' + node.id.replace(/[^A-Za-z0-9_-]/g, '-');
        gaps.add(
          'design',
          node.id,
          'The input is not bound to data, so it is a plain control that keeps no value.',
        );
        return [
          pad(depth) + '<div className="field" ' + 'data-node=' + literal(node.id) + '>',
          pad(depth + 1) +
            '<label htmlFor=' +
            literal(id) +
            '>{' +
            literal(labelOf(node)) +
            '}</label>',
          pad(depth + 1) + '<input id=' + literal(id) + ' className="input" />',
          pad(depth) + '</div>',
        ];
      }
      if (kind === 'Image')
        return [
          pad(depth) +
            '<div ' +
            attrs(node) +
            ' role="img" aria-label={' +
            literal(labelOf(node)) +
            '} />',
        ];
      // Screen, Frame, Container, Card: plain layout, with a metric on a card when bound.
      const children = flow(node.id, depth + 1);
      if (node.binding?.kind === 'metric') {
        const entity = entities.get(node.binding.entity);
        if (entity !== undefined) {
          importEntity(entity, pascalCase(entity.name) + 'Metric');
          children.push(
            pad(depth + 1) +
              '<' +
              pascalCase(entity.name) +
              'Metric op=' +
              literal(node.binding.op === 'count' ? 'count' : 'count') +
              ' />',
          );
          gaps.add(
            'design',
            node.id,
            'A metric on a container is shown as a count; bind a Text node to show a sum or average.',
          );
        }
      }
      return element('div', node, depth, children);
    };

    // Field lists that a screen's edit form inherits from the create form for the same entity.
    const formFieldsFromScreen = (entityName: string): readonly string[] | undefined => {
      for (const node of nodes)
        if (
          node.screenId === screen.id &&
          node.visible !== false &&
          node.binding?.kind === 'form' &&
          node.binding.entity === entityName &&
          node.binding.mode === 'create'
        )
          return formFields.get(node.id);
      return undefined;
    };

    const bodyLines = rootNode === undefined ? [] : flow(rootNode.id, 2);
    const hooks: string[] = [];
    const imports: string[] = [];
    if (state.needLink) imports.push("import { AppLink } from '../components/AppLink';");
    if (state.needState)
      hooks.push('  const [vppState, setVppState] = useState<Record<string, unknown>>({});');
    if (state.needEdit)
      hooks.push(
        "  const [editParam] = useSearchParam('edit');",
        '  const editId = /^[0-9]+$/.test(editParam) ? Number(editParam) : undefined;',
      );
    if (state.needView)
      hooks.push(
        "  const [viewParam] = useSearchParam('view');",
        '  const viewId = /^[0-9]+$/.test(viewParam) ? Number(viewParam) : undefined;',
      );
    const entityNames = [...state.entityImports.keys()].sort();
    for (const entityName of entityNames) {
      const entity = entities.get(entityName)!;
      const names = [...state.entityImports.get(entityName)!].sort();
      imports.push(
        'import { ' + names.join(', ') + " } from '../entities/" + kebabCase(entity.plural) + "';",
      );
    }
    if (state.needEdit || state.needView)
      imports.push("import { useSearchParam } from '../router';");
    if (state.needState) imports.unshift("import { useState } from 'react';");
    const screenLines = [
      ...imports,
      '',
      'export function __COMPONENT__() {',
      ...hooks,
      '  return (',
      '    <main id="main" tabIndex={-1} className=' +
        literal(nodeClass(screen.rootNodeId) + ' screen') +
        ' data-node=' +
        literal(screen.rootNodeId) +
        ' data-screen=' +
        literal(screen.id) +
        (state.needState ? ' data-state={JSON.stringify(vppState)}' : '') +
        '>',
      ...bodyLines,
      '    </main>',
      '  );',
      '}',
      '',
    ];
    return screenLines.join('\n');
  }
};
