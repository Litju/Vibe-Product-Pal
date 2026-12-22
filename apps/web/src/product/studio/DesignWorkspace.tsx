import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type PointerEvent,
  type KeyboardEvent,
} from 'react';
import {
  DESIGN_NODE_KINDS,
  type DesignBindingV1,
  type DesignNodeKind,
  type DesignSceneNodeV1,
  type SystemComponentKind,
} from '@vibeproductpal/domain';
import type { DesignArenaSession } from './arena-sessions';
import { Popover } from '@base-ui/react/popover';
import {
  AlignCenterVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  AppWindow,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Eye,
  EyeOff,
  Frame,
  Image,
  LayoutPanelTop,
  Lock,
  LockOpen,
  PanelTop,
  Plus,
  RectangleHorizontal,
  Search,
  ServerCog,
  Square,
  SquareStack,
  TextCursorInput,
  Trash2,
  Type,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  acceptedRevisionLabel,
  at,
  Segmented,
  StageActions,
  StageLine,
  StageStatus,
  stageStatusFrom,
} from '../components/atelier/Atelier';
import { KIND_ICONS, ToolButton } from './SystemGraphWorkspace';

const SCALE = 0.62;
const SNAP = 8;
/* The artboard sits in the well with room for its caption above and the
   palette below (design/redesign board 61). */
const ARTBOARD_SIDE = 28;
const ARTBOARD_TOP = 58;
const ARTBOARD_BOTTOM = 92;
const INSPECTOR_WIDTH = 276;

const snap = (value: number) => Math.round(value / SNAP) * SNAP;

export const DESIGN_ICONS: Readonly<Record<DesignNodeKind, LucideIcon>> = {
  Screen: AppWindow,
  Frame,
  Container: LayoutPanelTop,
  Text: Type,
  Button: RectangleHorizontal,
  Input: TextCursorInput,
  Image,
  Card: SquareStack,
  Navigation: PanelTop,
};

/** A labelled number in a shallow: "X  320". */
/**
 * A field that is edited as text and saved once: on Enter or when focus
 * leaves. Saving every keystroke made a multi-digit value race its own
 * intermediate saves ("2", "20", "200"); Escape puts the saved value back.
 */
const useDraftField = <T,>(
  value: T,
  format: (value: T) => string,
  parse: (text: string) => T | null,
  commit: (value: T) => void,
) => {
  const [text, setText] = useState(format(value));
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setText(format(value));
  }, [format, value]);
  const save = () => {
    editing.current = false;
    const parsed = parse(text);
    if (parsed === null) {
      setText(format(value));
      return;
    }
    if (format(parsed) !== format(value)) commit(parsed);
  };
  return {
    value: text,
    onFocus: () => {
      editing.current = true;
    },
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      editing.current = true;
      setText(event.target.value);
    },
    onBlur: save,
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        save();
      } else if (event.key === 'Escape') {
        editing.current = false;
        setText(format(value));
      }
    },
  };
};

const formatNumber = (value: number) => String(value);

const NumberField = ({
  label,
  value,
  onChange,
  min,
  max,
  step,
  format = formatNumber,
}: {
  readonly label: string;
  readonly value: number;
  readonly onChange: (value: number) => void;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly format?: (value: number) => string;
}) => {
  const field = useDraftField(
    value,
    format,
    (text) => {
      const parsed = Number(text);
      if (text.trim() === '' || !Number.isFinite(parsed)) return null;
      return Math.min(max ?? Infinity, Math.max(min ?? -Infinity, parsed));
    },
    onChange,
  );
  return (
    <label className="num-field">
      <span>{label}</span>
      <input type="number" min={min} max={max} step={step} {...field} />
    </label>
  );
};

const formatColor = (value: string) => value;
const parseColor = (text: string) => {
  const trimmed = text.trim();
  return trimmed === '' || CSS.supports('color', trimmed) ? trimmed : null;
};

const ColorField = ({
  label,
  value,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) => {
  const field = useDraftField(value, formatColor, parseColor, onChange);
  return (
    <label className="num-field color-field">
      <span
        className="color-swatch"
        style={{ background: value || 'transparent' }}
        aria-hidden="true"
      />
      <span>{label}</span>
      <input {...field} />
    </label>
  );
};

/** A plain description of what a node is connected to in the System data model. */
const describeBinding = (binding: DesignBindingV1 | undefined): string => {
  if (binding === undefined)
    return 'Not bound to data. Product Pal can connect it to an entity from the accepted System.';
  switch (binding.kind) {
    case 'collection':
      return 'A list of ' + binding.entity + ' rows.';
    case 'form':
      return binding.mode === 'create'
        ? 'A form that creates a ' + binding.entity + '.'
        : 'A form that edits a ' + binding.entity + '.';
    case 'field':
      return 'Shows or edits the field ' + binding.field + '.';
    case 'detail':
      return 'A read-only view of one ' + binding.entity + '.';
    case 'metric':
      return binding.op === 'count'
        ? 'The number of ' + binding.entity + ' rows.'
        : 'The ' + binding.op + ' of ' + binding.field + ' across ' + binding.entity + ' rows.';
    case 'filter':
      return 'Filters ' + binding.entity + ' rows by ' + binding.field + '.';
  }
};

export const DesignWorkspace = ({
  session,
  onSelectionChange,
}: {
  readonly session: DesignArenaSession;
  /** The selected item, so Product Pal's context line can name it. */
  readonly onSelectionChange?: (
    selection: { readonly name: string; readonly detail: string } | null,
  ) => void;
}) => {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    id: string;
    startX: number;
    startY: number;
    x: number;
    y: number;
    resize: boolean;
  } | null>(null);
  const pendingCreation = useRef<{
    readonly type: 'screen' | 'node';
    readonly count: number;
  } | null>(null);
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [activeScreenId, setActiveScreenId] = useState<string | null>(null);
  const [layerQuery, setLayerQuery] = useState('');
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [zoom, setZoom] = useState(1);
  const [frame, setFrame] = useState({ width: 0, height: 0 });
  useEffect(() => headingRef.current?.focus(), []);
  const artifact = state.artifact;
  const activeScreen =
    artifact?.screens.find((screen) => screen.id === activeScreenId) ??
    artifact?.screens[0] ??
    null;
  const nodes = useMemo(
    () => artifact?.nodes.filter((node) => node.screenId === activeScreen?.id) ?? [],
    [artifact, activeScreen],
  );
  const nodesById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const selectedNodes = nodes.filter((node) => selectedIds.includes(node.id));
  const selected = selectedNodes.at(-1) ?? null;
  const selectionName =
    selectedNodes.length > 1
      ? `${String(selectedNodes.length)} items`
      : selected === null
        ? null
        : (selected.label ?? selected.kind);
  const selectionDetail = selectedNodes.length > 1 ? 'selected' : (selected?.kind ?? '');
  useEffect(() => {
    onSelectionChange?.(
      selectionName === null ? null : { name: selectionName, detail: selectionDetail },
    );
  }, [onSelectionChange, selectionDetail, selectionName]);
  useEffect(() => () => onSelectionChange?.(null), [onSelectionChange]);
  const status = stageStatusFrom(state.lastOutcome, state.lastError);
  const errorText = state.lastError?.replace(/^[A-Z0-9_]+:\s*/u, '') ?? null;
  const workingRevision = state.project.arenas?.Design?.workingRevision;

  useEffect(() => {
    const pending = pendingCreation.current;
    if (artifact === null || pending === null) return;
    if (pending.type === 'screen' && artifact.screens.length > pending.count) {
      const created = artifact.screens.at(-1);
      if (created !== undefined) {
        setActiveScreenId(created.id);
        setSelectedIds([created.rootNodeId]);
        pendingCreation.current = null;
      }
    }
    if (pending.type === 'node' && nodes.length > pending.count) {
      const created = nodes.at(-1);
      if (created !== undefined) {
        setSelectedIds([created.id]);
        pendingCreation.current = null;
      }
    }
  }, [artifact, nodes]);

  useEffect(() => {
    const node = canvasRef.current;
    if (node === null) return;
    const measure = () => setFrame({ width: node.clientWidth, height: node.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [artifact === null]);

  // Several items at once are arranged from the toolbar; the inspector edits one.
  const showInspector = selected !== null && selectedNodes.length === 1 && inspectorOpen;
  const areaWidth = frame.width - (showInspector ? INSPECTOR_WIDTH + 32 : 0);
  const planeWidth = 1024 * SCALE;
  const planeHeight = 768 * SCALE;
  const fit =
    frame.width === 0 || frame.height === 0
      ? 1
      : Math.max(
          0.1,
          Math.min(
            (areaWidth - ARTBOARD_SIDE * 2) / planeWidth,
            (frame.height - ARTBOARD_TOP - ARTBOARD_BOTTOM) / planeHeight,
          ),
        );
  const shown = fit * zoom;
  const offsetX = Math.max(
    8,
    ARTBOARD_SIDE + (areaWidth - ARTBOARD_SIDE * 2 - planeWidth * shown) / 2,
  );
  const offsetY = Math.max(
    8,
    ARTBOARD_TOP + (frame.height - ARTBOARD_TOP - ARTBOARD_BOTTOM - planeHeight * shown) / 2,
  );
  const percent = Math.round(SCALE * shown * 100);

  /* The first parts of the saved structure — what the screens are laid out from. */
  const savedParts = (() => {
    const system = state.project.arenas?.System;
    const snapshot = system?.acceptedSnapshots.find(
      (item) => item.id === system.currentAcceptedSnapshotId,
    );
    const payload = snapshot?.payload as { readonly components?: unknown } | undefined;
    const components = Array.isArray(payload?.components) ? payload.components : [];
    return components
      .filter(
        (item): item is { name: string; kind?: string; technology?: string } =>
          typeof (item as { name?: unknown })?.name === 'string',
      )
      .slice(0, 2)
      .map((item) => ({
        name: item.name,
        kind: item.kind ?? 'Service',
        technology: typeof item.technology === 'string' ? item.technology : '',
      }));
  })();

  if (artifact === null || activeScreen === null)
    return (
      <div className="design-workspace canvas-arena arena-fallback">
        <header className="arena-header canvas-arena-header">
          <p className="overline">Step III of V · Design</p>
          <p className="arena-title">Design the screens</p>
          <p className="arena-subtitle">Nothing laid out yet — your saved structure is the input</p>
        </header>
        <section className="canvas-well-shell" aria-labelledby="design-empty-title">
          <div className="well well-dots-fine canvas-empty design-empty-state" role="alert">
            {savedParts.map((part, index) => {
              const Icon = KIND_ICONS[part.kind as SystemComponentKind] ?? ServerCog;
              return (
                /* The saved part as it looks on the Structure canvas, at 72%. */
                <span
                  key={part.name + index}
                  className="mini-node"
                  aria-hidden="true"
                  style={at(-330, 96 + index * 79.2)}
                >
                  <span className="system-component-node">
                    <span className="react-flow__handle react-flow__handle-left" />
                    <span className="system-node-glyph">
                      <Icon />
                    </span>
                    <span className="system-node-kicker overline">
                      {part.kind === 'ExternalService' ? 'External' : part.kind}
                    </span>
                    <strong>{part.name}</strong>
                    <span className="system-node-foot">
                      <span className="system-node-detail mono">{part.technology}</span>
                    </span>
                    <span className="react-flow__handle react-flow__handle-right" />
                  </span>
                </span>
              );
            })}
            <span
              className="derivation-arrow"
              aria-hidden="true"
              style={at(-170, 160, { width: 80 })}
            />
            <span className="ghost-screen" aria-hidden="true" style={at(-60, 80)}>
              <span />
              <span />
              <span />
            </span>
            <p
              className="derivation-caption design-derivation-caption"
              aria-hidden="true"
              style={at(-60, 257)}
            >
              Home · /
            </p>
            <h1
              id="design-empty-title"
              ref={headingRef}
              tabIndex={-1}
              className="empty-title"
              style={at(-300, 311.4, { width: 600 })}
            >
              Lay out the screens.
            </h1>
            <p className="empty-body" style={at(-235, 355.9, { width: 470 })}>
              Starting lays out a first Home screen from your saved structure. Move, resize and
              restyle anything — every change is saved as you go.
            </p>
            {artifact === null && (
              <div
                className="empty-actions empty-actions-single"
                style={at(-300, 450, { width: 600 })}
              >
                <button
                  type="button"
                  className="button button-accent button-lg"
                  onClick={() => session.initialize()}
                >
                  <Frame aria-hidden="true" />
                  Start Design
                </button>
              </div>
            )}
          </div>
        </section>
        <StageStatus>
          <StageLine
            mark="open"
            text={`Structure saved${acceptedRevisionLabel(state.project, 'System') === null ? '' : ` · ${acceptedRevisionLabel(state.project, 'System')}`} — design not started`}
          />
        </StageStatus>
      </div>
    );

  const absolutePosition = (node: DesignSceneNodeV1) => {
    let x = node.x;
    let y = node.y;
    let parent = node.parentId === null ? undefined : nodesById.get(node.parentId);
    const seen = new Set<string>();
    while (parent !== undefined && !seen.has(parent.id)) {
      seen.add(parent.id);
      x += parent.x;
      y += parent.y;
      parent = parent.parentId === null ? undefined : nodesById.get(parent.parentId);
    }
    return { x, y };
  };

  const select = (event: MouseEvent, id: string) => {
    event.stopPropagation();
    setInspectorOpen(true);
    if (event.metaKey || event.ctrlKey || event.shiftKey)
      setSelectedIds((current) =>
        current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
      );
    else setSelectedIds([id]);
  };

  const addNode = (kind: DesignNodeKind) => {
    const parent =
      selected?.kind === 'Container' || selected?.kind === 'Card' || selected?.kind === 'Frame'
        ? selected
        : nodesById.get(activeScreen.rootNodeId);
    const id = `node-${kind.toLowerCase()}-${Date.now().toString(36)}`;
    const node: DesignSceneNodeV1 = {
      id,
      screenId: activeScreen.id,
      parentId: parent?.id ?? activeScreen.rootNodeId,
      order: nodes.length,
      kind,
      x: 48,
      y: 48 + (nodes.length % 7) * 40,
      width: kind === 'Text' ? 280 : kind === 'Button' || kind === 'Input' ? 180 : 240,
      height: kind === 'Text' ? 48 : kind === 'Button' || kind === 'Input' ? 44 : 140,
      label: kind,
      ...(['Text', 'Button'].includes(kind)
        ? { text: kind === 'Text' ? 'New text' : 'Continue' }
        : {}),
      color: '#e7e9ea',
      backgroundColor: ['Text', 'Image'].includes(kind) ? 'transparent' : '#171a1e',
      borderRadius: kind === 'Button' ? 8 : 10,
      fontSize: kind === 'Text' ? 18 : 14,
      visible: true,
    };
    if (session.apply({ type: 'add-node', node }).ok)
      pendingCreation.current = { type: 'node', count: nodes.length };
  };

  const addScreen = () => {
    const count = artifact.screens.length + 1;
    const id = `screen-${count}`;
    const rootNodeId = `node-${id}-root`;
    const result = session.apply({
      type: 'add-screen',
      screen: { id, name: `Screen ${count}`, route: `/screen-${count}`, rootNodeId },
      rootNode: {
        id: rootNodeId,
        screenId: id,
        parentId: null,
        order: 0,
        kind: 'Screen',
        x: 0,
        y: 0,
        width: 1024,
        height: 768,
        label: `Screen ${count}`,
        backgroundColor: '#0d0f11',
        layout: 'free',
      },
    });
    if (result.ok) {
      pendingCreation.current = { type: 'screen', count: artifact.screens.length };
    }
  };

  const startPointer = (
    event: PointerEvent<HTMLElement>,
    node: DesignSceneNodeV1,
    resize: boolean,
  ) => {
    if (node.locked) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      id: node.id,
      startX: event.clientX,
      startY: event.clientY,
      x: node.x,
      y: node.y,
      resize,
    };
  };

  const finishPointer = (event: PointerEvent<HTMLElement>, node: DesignSceneNodeV1) => {
    const active = drag.current;
    drag.current = null;
    if (active?.id !== node.id) return;
    const dx = (event.clientX - active.startX) / (SCALE * zoom * fit);
    const dy = (event.clientY - active.startY) / (SCALE * zoom * fit);
    if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
    if (active.resize)
      session.apply({
        type: 'resize-node',
        nodeId: node.id,
        width: Math.max(24, snap(node.width + dx)),
        height: Math.max(24, snap(node.height + dy)),
      });
    else
      session.apply({
        type: 'move-node',
        nodeId: node.id,
        x: snap(active.x + dx),
        y: snap(active.y + dy),
      });
  };

  const handleObjectKey = (event: KeyboardEvent<HTMLElement>, node: DesignSceneNodeV1) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setSelectedIds([node.id]);
      setInspectorOpen(true);
      return;
    }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) || node.locked)
      return;
    event.preventDefault();
    const amount = event.shiftKey ? SNAP : 1;
    const dx = event.key === 'ArrowLeft' ? -amount : event.key === 'ArrowRight' ? amount : 0;
    const dy = event.key === 'ArrowUp' ? -amount : event.key === 'ArrowDown' ? amount : 0;
    if (event.altKey)
      session.apply({
        type: 'resize-node',
        nodeId: node.id,
        width: Math.max(24, node.width + dx),
        height: Math.max(24, node.height + dy),
      });
    else
      session.apply({
        type: 'move-node',
        nodeId: node.id,
        x: node.x + dx,
        y: node.y + dy,
      });
  };

  const updateSelected = (patch: Partial<Omit<DesignSceneNodeV1, 'id'>>) =>
    selectedNodes.forEach((node) => session.apply({ type: 'update-node', nodeId: node.id, patch }));
  const align = (axis: 'left' | 'top' | 'center') => {
    if (selectedNodes.length < 2) return;
    const anchor = selectedNodes[0];
    if (anchor === undefined) return;
    selectedNodes.slice(1).forEach((node) =>
      session.apply({
        type: 'move-node',
        nodeId: node.id,
        x:
          axis === 'left'
            ? anchor.x
            : axis === 'center'
              ? snap(anchor.x + (anchor.width - node.width) / 2)
              : node.x,
        y: axis === 'top' ? anchor.y : node.y,
      }),
    );
  };

  const depthOf = (node: DesignSceneNodeV1): number => {
    let depth = 0;
    let parentId = node.parentId;
    while (parentId !== null && depth < 6) {
      depth += 1;
      parentId = nodesById.get(parentId)?.parentId ?? null;
    }
    return depth;
  };
  const hiddenByCollapse = (node: DesignSceneNodeV1): boolean => {
    let parentId = node.parentId;
    const seen = new Set<string>();
    while (parentId !== null && !seen.has(parentId)) {
      if (collapsed.has(parentId)) return true;
      seen.add(parentId);
      parentId = nodesById.get(parentId)?.parentId ?? null;
    }
    return false;
  };
  const hasChildren = (node: DesignSceneNodeV1) =>
    nodes.some((candidate) => candidate.parentId === node.id);
  const orderedLayers = [...nodes].sort((a, b) => a.order - b.order);
  const visibleLayers = orderedLayers.filter(
    (node) =>
      `${node.label ?? ''} ${node.kind}`.toLowerCase().includes(layerQuery.toLowerCase()) &&
      (layerQuery.trim() !== '' || !hiddenByCollapse(node)),
  );
  const kinds = DESIGN_NODE_KINDS.filter((kind) => !['Screen', 'Navigation'].includes(kind));

  return (
    <div className="design-workspace design-editor-v1 canvas-arena">
      <header className="arena-header canvas-arena-header">
        <p className="overline">Step III of V · Design</p>
        <h1 ref={headingRef} tabIndex={-1} className="arena-title">
          Design the screens
        </h1>
        <p className="arena-subtitle">
          {selectedNodes.length > 1
            ? `${selectedNodes.length} selected · shift-click to add to the selection`
            : `${artifact.screens.length} screen${artifact.screens.length === 1 ? '' : 's'} · ${artifact.nodes.length} items · arrange the experience, then make it real`}
        </p>
      </header>
      {errorText && (
        <div className="alert canvas-alert" role="alert">
          <CircleAlert aria-hidden="true" />
          <div>
            <strong>Change not saved</strong>
            <span>{errorText}</span>
          </div>
        </div>
      )}
      <p className="sr-announcement" role="status" aria-live="polite">
        {state.lastOutcome}
      </p>
      <div className="design-editor-layout">
        <aside
          className="design-layers side-panel panel-plane"
          aria-labelledby="design-layers-title"
        >
          <div className="side-panel-heading">
            <p className="overline">Screens · {artifact.screens.length}</p>
            <button
              type="button"
              className="icon-button icon-button-sm"
              onClick={addScreen}
              aria-label="Add screen"
            >
              <Plus aria-hidden="true" />
            </button>
          </div>
          <ul className="design-screen-tabs" aria-label="Screens">
            {artifact.screens.map((screen) => (
              <li key={screen.id}>
                <button
                  type="button"
                  className={screen.id === activeScreen.id ? 'is-active' : ''}
                  aria-current={screen.id === activeScreen.id ? 'true' : undefined}
                  onClick={() => {
                    setActiveScreenId(screen.id);
                    setSelectedIds([]);
                    setInspectorOpen(false);
                  }}
                >
                  <AppWindow aria-hidden="true" />
                  <span className="design-screen-name">{screen.name}</span>
                  <small>{screen.route}</small>
                </button>
              </li>
            ))}
          </ul>
          <div className="side-panel-rule" />
          <p className="overline design-layers-title" id="design-layers-title">
            Layers · {activeScreen.name}
          </p>
          <label className="panel-search input-with-icon">
            <span className="screen-reader-only">Search items</span>
            <Search aria-hidden="true" />
            <input
              className="input"
              type="search"
              value={layerQuery}
              onChange={(event) => setLayerQuery(event.target.value)}
              placeholder="Find an item"
            />
          </label>
          <ol className="design-layer-tree">
            {visibleLayers.map((node) => {
              const depth = depthOf(node);
              const Icon = DESIGN_ICONS[node.kind] ?? Square;
              const expandable = hasChildren(node);
              const isCollapsed = collapsed.has(node.id);
              const isSelected = selectedIds.includes(node.id);
              return (
                <li key={node.id} style={{ '--depth': depth } as React.CSSProperties}>
                  {expandable ? (
                    <button
                      type="button"
                      className="layer-disclosure"
                      aria-label={`${isCollapsed ? 'Expand' : 'Collapse'} ${node.label ?? node.kind}`}
                      aria-expanded={!isCollapsed}
                      onClick={() =>
                        setCollapsed((current) => {
                          const next = new Set(current);
                          if (next.has(node.id)) next.delete(node.id);
                          else next.add(node.id);
                          return next;
                        })
                      }
                    >
                      {isCollapsed ? (
                        <ChevronRight aria-hidden="true" />
                      ) : (
                        <ChevronDown aria-hidden="true" />
                      )}
                    </button>
                  ) : null}
                  <button
                    className={`layer-row ${isSelected ? 'layer-row-selected' : ''}`}
                    type="button"
                    aria-pressed={isSelected}
                    data-hidden={node.visible === false}
                    onClick={(event) => select(event, node.id)}
                    onKeyDown={(event) => handleObjectKey(event, node)}
                  >
                    <Icon className="layer-kind" aria-hidden="true" />
                    <span className="layer-name">{node.label ?? node.kind}</span>
                    <span className="screen-reader-only">
                      {node.kind}
                      {node.locked ? ', locked' : ''}
                      {node.visible === false ? ', hidden' : ''}
                    </span>
                    {node.visible === false ? (
                      <EyeOff className="layer-flag" aria-hidden="true" />
                    ) : null}
                    {node.locked ? <Lock className="layer-flag" aria-hidden="true" /> : null}
                  </button>
                </li>
              );
            })}
          </ol>
        </aside>

        <section className="design-editor-card" aria-label="Design canvas">
          <div
            className="design-canvas well well-dots-fine"
            ref={canvasRef}
            aria-label="Design canvas"
            onClick={() => {
              setSelectedIds([]);
              setInspectorOpen(false);
            }}
          >
            <div
              className="artboard-caption"
              style={{ left: offsetX, top: offsetY - 24, width: planeWidth * shown }}
              aria-hidden="true"
            >
              <span>{activeScreen.name}</span>
              <span className="mono">1024 × 768 · {percent}%</span>
            </div>
            <div
              className="design-canvas-plane"
              style={{
                width: 1024 * SCALE,
                height: 768 * SCALE,
                transform: `scale(${shown})`,
                left: offsetX,
                top: offsetY,
              }}
            >
              <div
                className="artboard-surface"
                style={{
                  background: nodesById.get(activeScreen.rootNodeId)?.backgroundColor ?? '#0d0f11',
                }}
              />
              {nodes
                .filter((node) => node.kind !== 'Screen' && node.visible !== false)
                .sort((a, b) => a.order - b.order)
                .map((node) => {
                  const position = absolutePosition(node);
                  const isSelected = selectedIds.includes(node.id);
                  return (
                    <div
                      className={`design-object design-object-${node.kind.toLowerCase()} ${isSelected ? 'is-selected' : ''}`}
                      key={node.id}
                      role="button"
                      tabIndex={0}
                      aria-label={node.label ?? node.kind}
                      aria-pressed={isSelected}
                      style={
                        {
                          left: position.x * SCALE,
                          top: position.y * SCALE,
                          width: node.width * SCALE,
                          height: node.height * SCALE,
                          color: node.color,
                          background: node.backgroundColor,
                          borderRadius: (node.borderRadius ?? 0) * SCALE,
                          opacity: node.opacity ?? 1,
                          fontSize: (node.fontSize ?? 14) * SCALE,
                          fontWeight: node.fontWeight,
                          textAlign: node.textAlign,
                          padding: (node.padding ?? 0) * SCALE,
                          display:
                            node.layout === 'row' || node.layout === 'column' ? 'flex' : undefined,
                          flexDirection: node.layout === 'column' ? 'column' : undefined,
                          gap: (node.gap ?? 0) * SCALE,
                          '--selection-scale': 1 / shown,
                        } as React.CSSProperties
                      }
                      onClick={(event) => select(event, node.id)}
                      onPointerDown={(event) => startPointer(event, node, false)}
                      onPointerUp={(event) => finishPointer(event, node)}
                      onKeyDown={(event) => handleObjectKey(event, node)}
                    >
                      {node.kind === 'Input' ? (
                        <span className="design-input-preview">{node.text || 'Input value'}</span>
                      ) : node.kind === 'Image' ? (
                        <span className="design-image-preview">Image</span>
                      ) : (
                        node.text
                      )}
                      {isSelected && selectedNodes.length === 1 ? (
                        <span className="design-selection" aria-hidden="true">
                          <i data-handle="nw" />
                          <i data-handle="n" />
                          <i data-handle="ne" />
                          <i data-handle="w" />
                          <i data-handle="e" />
                          <i data-handle="sw" />
                          <i data-handle="s" />
                          <span className="design-size-tag">
                            {node.width} × {node.height}
                          </span>
                        </span>
                      ) : isSelected ? (
                        <span
                          className="design-selection design-selection-member"
                          aria-hidden="true"
                        />
                      ) : null}
                      {isSelected && selectedNodes.length === 1 && !node.locked && (
                        <span
                          className="design-resize-handle"
                          onPointerDown={(event) => startPointer(event, node, true)}
                          onPointerUp={(event) => finishPointer(event, node)}
                        />
                      )}
                    </div>
                  );
                })}
            </div>
            {selectedNodes.length > 1 ? (
              /* Beside the selection, at the top of its bounds. */
              <span
                className="chip chip-solid design-selection-count"
                aria-live="polite"
                style={(() => {
                  const boxes = selectedNodes.map((node) => ({
                    ...absolutePosition(node),
                    width: node.width,
                  }));
                  const right = Math.max(...boxes.map((box) => box.x + box.width));
                  const top = Math.min(...boxes.map((box) => box.y));
                  return {
                    left: offsetX + right * SCALE * shown + 8,
                    top: offsetY + top * SCALE * shown,
                  };
                })()}
              >
                {selectedNodes.length} selected
              </span>
            ) : null}

            <div
              className="design-toolbar floating-toolbar"
              role="toolbar"
              aria-label="Design tools"
              style={{ left: areaWidth / 2 }}
              onClick={(event) => event.stopPropagation()}
            >
              <span className="overline">Add</span>
              {kinds.map((kind) => {
                const Icon = DESIGN_ICONS[kind];
                return (
                  <ToolButton key={kind} label={`Add ${kind}`} onClick={() => addNode(kind)}>
                    <Icon aria-hidden="true" />
                  </ToolButton>
                );
              })}
              <span className="toolbar-separator" aria-hidden="true" />
              <ToolButton
                label="Align left"
                disabled={selectedNodes.length < 2}
                onClick={() => align('left')}
              >
                <AlignStartVertical aria-hidden="true" />
              </ToolButton>
              <ToolButton
                label="Align center"
                disabled={selectedNodes.length < 2}
                onClick={() => align('center')}
              >
                <AlignCenterVertical aria-hidden="true" />
              </ToolButton>
              <ToolButton
                label="Align top"
                disabled={selectedNodes.length < 2}
                onClick={() => align('top')}
              >
                <AlignStartHorizontal aria-hidden="true" />
              </ToolButton>
              <span className="toolbar-separator" aria-hidden="true" />
              <Popover.Root>
                <Popover.Trigger className="toolbar-text" aria-label={`Zoom, ${percent}%`}>
                  {percent}%
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Positioner side="top" sideOffset={10} className="menu-positioner">
                    <Popover.Popup className="menu-popup zoom-popup">
                      <label className="slider-field">
                        <span>Zoom</span>
                        <span className="mono">{Math.round(zoom * 100)}%</span>
                        <input
                          type="range"
                          min="0.7"
                          max="1.25"
                          step="0.05"
                          value={zoom}
                          style={
                            { '--fill': `${((zoom - 0.7) / 0.55) * 100}%` } as React.CSSProperties
                          }
                          onChange={(event) => setZoom(Number(event.target.value))}
                        />
                      </label>
                    </Popover.Popup>
                  </Popover.Positioner>
                </Popover.Portal>
              </Popover.Root>
            </div>

            {showInspector ? (
              <aside
                className="design-inspector inspector-panel"
                aria-label="Edit item"
                onClick={(event) => event.stopPropagation()}
              >
                <header className="inspector-panel-heading">
                  <p className="overline">
                    {selected.kind} · {selectedNodes.length} selected
                  </p>
                  <input
                    key={`${selected.id}-label`}
                    className="inspector-title-input"
                    aria-label="Name"
                    defaultValue={selected.label ?? ''}
                    onBlur={(event) => updateSelected({ label: event.target.value })}
                  />
                  <div className="inspector-heading-actions">
                    <button
                      type="button"
                      className="icon-button icon-button-sm"
                      aria-label="Visible"
                      aria-pressed={selected.visible ?? true}
                      title={(selected.visible ?? true) ? 'Hide item' : 'Show item'}
                      onClick={() => updateSelected({ visible: !(selected.visible ?? true) })}
                    >
                      {(selected.visible ?? true) ? (
                        <Eye aria-hidden="true" />
                      ) : (
                        <EyeOff aria-hidden="true" />
                      )}
                    </button>
                    <button
                      type="button"
                      className="icon-button icon-button-sm"
                      aria-label="Locked"
                      aria-pressed={selected.locked ?? false}
                      title={selected.locked ? 'Unlock item' : 'Lock item'}
                      onClick={() => updateSelected({ locked: !(selected.locked ?? false) })}
                    >
                      {selected.locked ? (
                        <Lock aria-hidden="true" />
                      ) : (
                        <LockOpen aria-hidden="true" />
                      )}
                    </button>
                    <button
                      type="button"
                      className="icon-button icon-button-sm"
                      aria-label="Close the inspector"
                      onClick={() => setInspectorOpen(false)}
                    >
                      <X aria-hidden="true" />
                    </button>
                  </div>
                </header>
                <div className="inspector-body">
                  <section className="inspector-group">
                    <p className="overline">Position &amp; size</p>
                    <div className="inspector-grid">
                      <NumberField
                        label="X"
                        value={absolutePosition(selected).x}
                        onChange={(x) =>
                          updateSelected({ x: selected.x + x - absolutePosition(selected).x })
                        }
                      />
                      <NumberField
                        label="Y"
                        value={absolutePosition(selected).y}
                        onChange={(y) =>
                          updateSelected({ y: selected.y + y - absolutePosition(selected).y })
                        }
                      />
                      <NumberField
                        label="W"
                        value={selected.width}
                        onChange={(width) => updateSelected({ width: Math.max(0, width) })}
                      />
                      <NumberField
                        label="H"
                        value={selected.height}
                        onChange={(height) => updateSelected({ height: Math.max(0, height) })}
                      />
                    </div>
                  </section>
                  <section className="inspector-group">
                    <p className="overline">Content</p>
                    <label className="screen-reader-only" htmlFor={`${selected.id}-text`}>
                      Text
                    </label>
                    <textarea
                      id={`${selected.id}-text`}
                      key={`${selected.id}-text`}
                      className="input inspector-text-input"
                      rows={1}
                      defaultValue={selected.text ?? ''}
                      onBlur={(event) => updateSelected({ text: event.target.value })}
                    />
                    <div className="inspector-grid">
                      <NumberField
                        label="Size"
                        value={selected.fontSize ?? 14}
                        onChange={(fontSize) => updateSelected({ fontSize })}
                      />
                      <label className="num-field">
                        <span>Weight</span>
                        <select
                          value={selected.fontWeight ?? 400}
                          onChange={(event) =>
                            updateSelected({ fontWeight: Number(event.target.value) })
                          }
                        >
                          <option>400</option>
                          <option>500</option>
                          <option>600</option>
                          <option>700</option>
                        </select>
                      </label>
                    </div>
                  </section>
                  <section className="inspector-group">
                    <p className="overline">Appearance</p>
                    <div className="inspector-grid">
                      <ColorField
                        label="Text"
                        value={selected.color ?? ''}
                        onChange={(color) => updateSelected({ color })}
                      />
                      <ColorField
                        label="Fill"
                        value={selected.backgroundColor ?? ''}
                        onChange={(backgroundColor) => updateSelected({ backgroundColor })}
                      />
                      <NumberField
                        label="Radius"
                        value={selected.borderRadius ?? 0}
                        onChange={(borderRadius) => updateSelected({ borderRadius })}
                      />
                      <NumberField
                        label="Opacity"
                        format={(value) => value.toFixed(2)}
                        value={selected.opacity ?? 1}
                        min={0}
                        max={1}
                        step={0.05}
                        onChange={(opacity) => updateSelected({ opacity })}
                      />
                    </div>
                  </section>
                  <details className="inspector-group inspector-collapsible">
                    <summary className="overline">
                      Layout · {selected.layout ?? 'free'}
                      <ChevronDown aria-hidden="true" />
                    </summary>
                    <label className="num-field">
                      <span>Flow</span>
                      <select
                        value={selected.layout ?? 'free'}
                        onChange={(event) =>
                          updateSelected({
                            layout: event.target.value as 'free' | 'row' | 'column',
                          })
                        }
                      >
                        <option value="free">Free</option>
                        <option value="row">Row</option>
                        <option value="column">Column</option>
                      </select>
                    </label>
                    <div className="inspector-grid">
                      <NumberField
                        label="Gap"
                        value={selected.gap ?? 0}
                        onChange={(gap) => updateSelected({ gap })}
                      />
                      <NumberField
                        label="Padding"
                        value={selected.padding ?? 0}
                        onChange={(padding) => updateSelected({ padding })}
                      />
                    </div>
                  </details>
                  <section className="inspector-group">
                    <p className="overline">Interaction</p>
                    <Segmented
                      label="Action"
                      className="segmented-block"
                      value={selected.action?.type === 'navigate' ? 'navigate' : 'noop'}
                      items={[
                        { value: 'noop', label: 'None' },
                        { value: 'navigate', label: 'Navigate' },
                      ]}
                      onChange={(value) =>
                        updateSelected({
                          action:
                            value === 'navigate'
                              ? {
                                  type: 'navigate',
                                  targetScreenId:
                                    artifact.screens.find((screen) => screen.id !== activeScreen.id)
                                      ?.id ?? activeScreen.id,
                                }
                              : { type: 'noop' },
                        })
                      }
                    />
                    {selected.action?.type === 'navigate' && (
                      <label className="field">
                        <span className="screen-reader-only">Target</span>
                        <span className="input-with-icon">
                          <ArrowUpRight aria-hidden="true" />
                          <select
                            value={selected.action.targetScreenId}
                            onChange={(event) =>
                              updateSelected({
                                action: { type: 'navigate', targetScreenId: event.target.value },
                              })
                            }
                          >
                            {artifact.screens.map((screen) => (
                              <option key={screen.id} value={screen.id}>
                                {screen.name}
                              </option>
                            ))}
                          </select>
                        </span>
                      </label>
                    )}
                  </section>
                  <section className="inspector-group">
                    <p className="overline">Data</p>
                    <p className="inspector-note" data-testid="node-binding">
                      {describeBinding(selected.binding)}
                    </p>
                  </section>
                </div>
                {selected.kind !== 'Screen' && (
                  <footer className="inspector-footer">
                    <button
                      type="button"
                      className="button button-danger button-sm danger-quiet-button"
                      onClick={() => {
                        session.apply({ type: 'remove-node', nodeId: selected.id });
                        setSelectedIds([]);
                      }}
                    >
                      <Trash2 aria-hidden="true" />
                      Delete item
                    </button>
                  </footer>
                )}
              </aside>
            ) : null}
          </div>
        </section>
      </div>
      <StageStatus>
        <StageLine
          mark={status.mark}
          text={status.mark === 'spinner' ? 'Saving…' : status.text}
          {...(workingRevision === undefined ? {} : { revision: `working r${workingRevision}` })}
        />
      </StageStatus>
      <StageActions>
        <button className="button" type="button" onClick={() => session.acceptSnapshot()}>
          <Check aria-hidden="true" />
          Save design
        </button>
      </StageActions>
    </div>
  );
};
