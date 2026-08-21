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
  type DesignNodeKind,
  type DesignSceneNodeV1,
} from '@vibeproductpal/domain';
import type { DesignArenaSession } from './arena-sessions';
import { Collapsible } from '@base-ui/react/collapsible';
import { PanelRightClose, SlidersHorizontal } from 'lucide-react';

const SCALE = 0.62;
/** The authority artboard occupies roughly three quarters of the canvas width. */
const ARTBOARD_CANVAS_RATIO = 0.9;
const SNAP = 8;

const snap = (value: number) => Math.round(value / SNAP) * SNAP;

export const DesignWorkspace = ({ session }: { readonly session: DesignArenaSession }) => {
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
  const errorText = state.lastError?.replace(/^[A-Z0-9_]+:\s*/u, '') ?? null;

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
  }, []);

  const planeWidth = 1024 * SCALE;
  const planeHeight = 768 * SCALE;
  const fit =
    frame.width === 0 || frame.height === 0
      ? 1
      : Math.min(
          (frame.width * ARTBOARD_CANVAS_RATIO) / planeWidth,
          (frame.height * ARTBOARD_CANVAS_RATIO) / planeHeight,
        );
  const offsetX = Math.max(8, (frame.width - planeWidth * fit * zoom) / 2);
  const offsetY = Math.max(8, (frame.height - planeHeight * fit * zoom) / 2);

  if (artifact === null || activeScreen === null)
    return (
      <div className="arena-fallback">
        <section className="placeholder-card" role="alert">
          <h1 ref={headingRef}>Design is not ready yet.</h1>
          <p>Save the structure first, then lay out the screens.</p>
          {artifact === null && (
            <div className="workspace-actions">
              <button type="button" className="primary-button" onClick={() => session.initialize()}>
                Start design
              </button>
            </div>
          )}
        </section>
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

  return (
    <div className="design-workspace design-editor-v1">
      <header className="design-v1-header">
        <div>
          <h1 ref={headingRef} tabIndex={-1}>
            Design the screens.
          </h1>
          <p>Arrange the experience, then make it real.</p>
          <p>
            {artifact.screens.length} screens · {artifact.nodes.length} items
          </p>
        </div>
      </header>
      {errorText && (
        <div className="brainstorm-alert" role="alert">
          <strong>Change not saved</strong>
          <span>{errorText}</span>
        </div>
      )}
      <p className="sr-announcement" role="status" aria-live="polite">
        {state.lastOutcome}
      </p>
      <div className="design-editor-layout">
        <aside className="design-layers side-panel" aria-labelledby="design-layers-title">
          <div className="side-panel-heading">
            <div>
              <p className="eyebrow">Items</p>
              <h2 id="design-layers-title">{activeScreen.name}</h2>
            </div>
            <button
              type="button"
              className="panel-icon-button"
              onClick={addScreen}
              aria-label="Add screen"
            >
              ＋
            </button>
          </div>
          <label className="panel-search">
            <span className="screen-reader-only">Search items</span>
            <input
              type="search"
              value={layerQuery}
              onChange={(event) => setLayerQuery(event.target.value)}
              placeholder="Find an item"
            />
          </label>
          <ol className="design-layer-tree">
            {nodes
              .filter((node) =>
                `${node.label ?? ''} ${node.kind}`.toLowerCase().includes(layerQuery.toLowerCase()),
              )
              .sort((a, b) => a.order - b.order)
              .map((node) => {
                let depth = 0;
                let parentId = node.parentId;
                while (parentId !== null && depth < 4) {
                  depth += 1;
                  parentId = nodesById.get(parentId)?.parentId ?? null;
                }
                return (
                  <li key={node.id}>
                    <button
                      className={`layer-row ${selectedIds.includes(node.id) ? 'layer-row-selected' : ''}`}
                      style={{ paddingLeft: 8 + depth * 13 }}
                      type="button"
                      aria-pressed={selectedIds.includes(node.id)}
                      onClick={(event) => select(event, node.id)}
                      onKeyDown={(event) => handleObjectKey(event, node)}
                    >
                      <span className="layer-kind">
                        {node.visible === false ? '○' : node.kind.slice(0, 1)}
                      </span>
                      <span>
                        <strong>{node.label ?? node.kind}</strong>
                        <small>
                          {node.kind}
                          {node.locked ? ' · locked' : ''}
                        </small>
                      </span>
                    </button>
                  </li>
                );
              })}
          </ol>
        </aside>

        <section className="design-editor-card" aria-label="Design canvas">
          <div className="design-screen-tabs">
            {artifact.screens.map((screen) => (
              <button
                key={screen.id}
                type="button"
                className={screen.id === activeScreen.id ? 'is-active' : ''}
                onClick={() => {
                  setActiveScreenId(screen.id);
                  setSelectedIds([]);
                  setInspectorOpen(false);
                }}
              >
                {screen.name}
                <small>{screen.route}</small>
              </button>
            ))}
            <button type="button" onClick={addScreen}>
              ＋ Screen
            </button>
          </div>
          <div className="design-toolbar">
            <span className="design-toolbar-label">Add</span>
            {DESIGN_NODE_KINDS.filter((kind) => !['Screen', 'Navigation'].includes(kind)).map(
              (kind) => (
                <button
                  key={kind}
                  type="button"
                  aria-label={`Add ${kind}`}
                  onClick={() => addNode(kind)}
                >
                  {kind}
                </button>
              ),
            )}
            <span className="toolbar-separator" />
            <button type="button" disabled={selectedNodes.length < 2} onClick={() => align('left')}>
              Align left
            </button>
            <button
              type="button"
              disabled={selectedNodes.length < 2}
              onClick={() => align('center')}
            >
              Align center
            </button>
            <button type="button" disabled={selectedNodes.length < 2} onClick={() => align('top')}>
              Align top
            </button>
            <label>
              Zoom{' '}
              <input
                type="range"
                min="0.7"
                max="1.25"
                step="0.05"
                value={zoom}
                onChange={(event) => setZoom(Number(event.target.value))}
              />
            </label>
          </div>
          <div
            className="design-canvas"
            ref={canvasRef}
            aria-label="Design canvas"
            onClick={() => {
              setSelectedIds([]);
              setInspectorOpen(false);
            }}
          >
            <div
              className="design-canvas-plane"
              style={{
                width: 1024 * SCALE,
                height: 768 * SCALE,
                transform: `scale(${zoom * fit})`,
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
                  return (
                    <div
                      className={`design-object design-object-${node.kind.toLowerCase()} ${selectedIds.includes(node.id) ? 'is-selected' : ''}`}
                      key={node.id}
                      role="button"
                      tabIndex={0}
                      aria-label={node.label ?? node.kind}
                      aria-pressed={selectedIds.includes(node.id)}
                      style={{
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
                      }}
                      onClick={(event) => select(event, node.id)}
                      onPointerDown={(event) => startPointer(event, node, false)}
                      onPointerUp={(event) => finishPointer(event, node)}
                    >
                      {node.kind === 'Input' ? (
                        <span className="design-input-preview">{node.text || 'Input value'}</span>
                      ) : node.kind === 'Image' ? (
                        <span className="design-image-preview">Image</span>
                      ) : (
                        node.text
                      )}
                      {selectedIds.includes(node.id) && !node.locked && (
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
          </div>
        </section>

        <Collapsible.Root
          className="design-inspector-shell"
          open={selected !== null && inspectorOpen}
          onOpenChange={setInspectorOpen}
          disabled={selected === null}
        >
          <Collapsible.Trigger
            className="design-inspector-trigger"
            aria-label={inspectorOpen ? 'Hide design inspector' : 'Show design inspector'}
          >
            <SlidersHorizontal size={15} aria-hidden="true" />
            <span>{selected === null ? 'Select an item' : 'Edit item'}</span>
            <PanelRightClose size={15} aria-hidden="true" />
          </Collapsible.Trigger>
          <Collapsible.Panel className="design-inspector-panel">
            <aside className="design-inspector inspector-panel" aria-label="Edit item" tabIndex={0}>
              <div className="inspector-panel-heading">
                <p className="eyebrow">Edit</p>
                <span className="inspector-state">
                  {selectedNodes.length === 0 ? 'No selection' : `${selectedNodes.length} selected`}
                </span>
              </div>
              {selected === null ? (
                <p className="inspector-empty">Select something to change it.</p>
              ) : (
                <>
                  <label>
                    Name
                    <input
                      key={`${selected.id}-label`}
                      defaultValue={selected.label ?? ''}
                      onBlur={(event) => updateSelected({ label: event.target.value })}
                    />
                  </label>
                  <div className="inspector-grid four">
                    <label>
                      X
                      <input
                        type="number"
                        value={selected.x}
                        onChange={(event) => updateSelected({ x: Number(event.target.value) })}
                      />
                    </label>
                    <label>
                      Y
                      <input
                        type="number"
                        value={selected.y}
                        onChange={(event) => updateSelected({ y: Number(event.target.value) })}
                      />
                    </label>
                    <label>
                      W
                      <input
                        type="number"
                        value={selected.width}
                        onChange={(event) =>
                          updateSelected({ width: Math.max(0, Number(event.target.value)) })
                        }
                      />
                    </label>
                    <label>
                      H
                      <input
                        type="number"
                        value={selected.height}
                        onChange={(event) =>
                          updateSelected({ height: Math.max(0, Number(event.target.value)) })
                        }
                      />
                    </label>
                  </div>
                  <section className="inspector-group">
                    <p className="eyebrow">Content</p>
                    <label>
                      Text
                      <textarea
                        key={`${selected.id}-text`}
                        rows={3}
                        defaultValue={selected.text ?? ''}
                        onBlur={(event) => updateSelected({ text: event.target.value })}
                      />
                    </label>
                    <div className="inspector-grid">
                      <label>
                        Size
                        <input
                          type="number"
                          value={selected.fontSize ?? 14}
                          onChange={(event) =>
                            updateSelected({ fontSize: Number(event.target.value) })
                          }
                        />
                      </label>
                      <label>
                        Weight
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
                    <p className="eyebrow">Appearance</p>
                    <label>
                      Text color
                      <input
                        value={selected.color ?? ''}
                        onChange={(event) => updateSelected({ color: event.target.value })}
                      />
                    </label>
                    <label>
                      Fill
                      <input
                        value={selected.backgroundColor ?? ''}
                        onChange={(event) =>
                          updateSelected({ backgroundColor: event.target.value })
                        }
                      />
                    </label>
                    <div className="inspector-grid">
                      <label>
                        Radius
                        <input
                          type="number"
                          value={selected.borderRadius ?? 0}
                          onChange={(event) =>
                            updateSelected({ borderRadius: Number(event.target.value) })
                          }
                        />
                      </label>
                      <label>
                        Opacity
                        <input
                          type="number"
                          min="0"
                          max="1"
                          step="0.05"
                          value={selected.opacity ?? 1}
                          onChange={(event) =>
                            updateSelected({ opacity: Number(event.target.value) })
                          }
                        />
                      </label>
                    </div>
                  </section>
                  <section className="inspector-group">
                    <p className="eyebrow">Layout</p>
                    <label>
                      Flow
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
                      <label>
                        Gap
                        <input
                          type="number"
                          value={selected.gap ?? 0}
                          onChange={(event) => updateSelected({ gap: Number(event.target.value) })}
                        />
                      </label>
                      <label>
                        Padding
                        <input
                          type="number"
                          value={selected.padding ?? 0}
                          onChange={(event) =>
                            updateSelected({ padding: Number(event.target.value) })
                          }
                        />
                      </label>
                    </div>
                  </section>
                  <section className="inspector-group">
                    <p className="eyebrow">Interaction</p>
                    <label>
                      Action
                      <select
                        value={selected.action?.type ?? 'noop'}
                        onChange={(event) =>
                          updateSelected({
                            action:
                              event.target.value === 'navigate'
                                ? {
                                    type: 'navigate',
                                    targetScreenId:
                                      artifact.screens.find(
                                        (screen) => screen.id !== activeScreen.id,
                                      )?.id ?? activeScreen.id,
                                  }
                                : { type: 'noop' },
                          })
                        }
                      >
                        <option value="noop">None</option>
                        <option value="navigate">Navigate</option>
                      </select>
                    </label>
                    {selected.action?.type === 'navigate' && (
                      <label>
                        Target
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
                      </label>
                    )}
                  </section>
                  <div className="inspector-toggle-row">
                    <label>
                      <input
                        type="checkbox"
                        checked={selected.locked ?? false}
                        onChange={(event) => updateSelected({ locked: event.target.checked })}
                      />{' '}
                      Locked
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={selected.visible ?? true}
                        onChange={(event) => updateSelected({ visible: event.target.checked })}
                      />{' '}
                      Visible
                    </label>
                  </div>
                  {selected.kind !== 'Screen' && (
                    <button
                      type="button"
                      className="danger-quiet-button"
                      onClick={() => {
                        session.apply({ type: 'remove-node', nodeId: selected.id });
                        setSelectedIds([]);
                      }}
                    >
                      Delete item
                    </button>
                  )}
                </>
              )}
            </aside>
          </Collapsible.Panel>
        </Collapsible.Root>
      </div>
      <footer className="design-v1-footer">
        <p>{state.lastOutcome}</p>
        <div className="workspace-actions">
          <button className="quiet-button" type="button" onClick={() => session.acceptSnapshot()}>
            Save design
          </button>
        </div>
      </footer>
    </div>
  );
};
