import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  Background,
  BackgroundVariant,
  Handle,
  MarkerType,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeChange,
  type NodeProps,
} from '@xyflow/react';
import { Tooltip } from '@base-ui/react/tooltip';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleAlert,
  Cpu,
  Database,
  GitCompare,
  Globe,
  HardDrive,
  KeyRound,
  ListOrdered,
  MonitorSmartphone,
  Minus,
  Plug,
  Plus,
  Scan,
  Search,
  ServerCog,
  SquareDashed,
  Trash2,
  Workflow,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  SYSTEM_COMPONENT_KINDS,
  makeSystemReference,
  type SystemComponent,
  type SystemComponentKind,
  type SystemRelationship,
} from '@vibeproductpal/domain';
import type { SystemArenaSession } from './arena-sessions';
import {
  acceptedRevisionLabel,
  at,
  Rosette,
  StageLine,
  StageStatus,
  stageStatusFrom,
} from '../components/atelier/Atelier';

const SEALED = Array.from({ length: 8 }, () => 'confirmed' as const);
import { useSystemProposal, type SystemProposalView } from './system-proposal-context';
import { proseRulesOf } from './app-status';
import { DataModelView } from './DataModelView';

const componentKind = (component: SystemComponent): SystemComponentKind =>
  component.kind ?? 'Service';

const positionFor = (component: { readonly x?: number; readonly y?: number }, index: number) => ({
  x: component.x ?? 24 + (index % 2) * 272,
  y: component.y ?? 24 + Math.floor(index / 2) * 166,
});

const NODE_WIDTH = 196;

/**
 * Which sides a connection leaves and enters by. Parts side by side connect
 * across; parts stacked one above the other connect straight down (or up),
 * as the boards draw them.
 */
const routeHandles = (
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
): { readonly sourceHandle: string; readonly targetHandle: string } => {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= NODE_WIDTH || Math.abs(dx) >= Math.abs(dy))
    return dx >= 0
      ? { sourceHandle: 'right', targetHandle: 'left' }
      : { sourceHandle: 'left-out', targetHandle: 'right-in' };
  return dy >= 0
    ? { sourceHandle: 'bottom-out', targetHandle: 'top-in' }
    : { sourceHandle: 'top-out', targetHandle: 'bottom-in' };
};

const nextId = (kind: SystemComponentKind, components: readonly SystemComponent[]) => {
  const stem = kind.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
  let index = 1;
  while (components.some((component) => component.id === `${stem}-${index}`)) index += 1;
  return `${stem}-${index}`;
};

/** One glyph per kind of part. */
export const KIND_ICONS: Readonly<Record<SystemComponentKind, LucideIcon>> = {
  Client: MonitorSmartphone,
  Service: ServerCog,
  API: Plug,
  Database,
  Auth: KeyRound,
  Worker: Cpu,
  Queue: ListOrdered,
  Storage: HardDrive,
  ExternalService: Globe,
  Boundary: SquareDashed,
};

const ADD_LABELS: Readonly<Record<SystemComponentKind, string>> = {
  Client: 'Add a client',
  Service: 'Add a service',
  API: 'Add an API',
  Database: 'Add a database',
  Auth: 'Add an auth part',
  Worker: 'Add a worker',
  Queue: 'Add a queue',
  Storage: 'Add storage',
  ExternalService: 'Add an external service',
  Boundary: 'Add a boundary',
};

const kindName = (kind: string): string =>
  kind === 'ExternalService' ? 'External' : kind.replace(/([a-z])([A-Z])/g, '$1 $2');

type ComponentNodeData = {
  readonly kind: SystemComponentKind;
  readonly name: string;
  readonly detail: string;
  readonly mono: boolean;
  readonly links: number;
  readonly dimmed: boolean;
  readonly proposed: boolean;
};

/** VPP owns how a part looks; React Flow owns where it is and how it connects. */
const ComponentNode = ({ data, selected }: NodeProps<Node<ComponentNodeData>>) => {
  const Icon = KIND_ICONS[data.kind] ?? ServerCog;
  return (
    <div
      className={`system-component-node kind-${data.kind.toLowerCase()}${selected === true ? ' is-selected' : ''}${data.dimmed ? ' is-dimmed' : ''}${data.proposed ? ' is-proposed' : ''}`}
    >
      <Handle type="target" position={Position.Left} id="left" />
      {/* Routing-only sides: connections are drawn from the visible handles. */}
      <Handle
        type="target"
        position={Position.Right}
        id="right-in"
        className="route-handle"
        isConnectable={false}
      />
      <Handle
        type="target"
        position={Position.Top}
        id="top-in"
        className="route-handle"
        isConnectable={false}
      />
      <Handle
        type="target"
        position={Position.Bottom}
        id="bottom-in"
        className="route-handle"
        isConnectable={false}
      />
      <Handle
        type="source"
        position={Position.Left}
        id="left-out"
        className="route-handle"
        isConnectable={false}
      />
      <Handle
        type="source"
        position={Position.Top}
        id="top-out"
        className="route-handle"
        isConnectable={false}
      />
      <Handle
        type="source"
        position={Position.Bottom}
        id="bottom-out"
        className="route-handle"
        isConnectable={false}
      />
      <span className="system-node-glyph" aria-hidden="true">
        <Icon />
      </span>
      <span className="system-node-kicker overline">{kindName(data.kind)}</span>
      <strong>{data.name}</strong>
      <span className="system-node-foot">
        <span className={data.mono ? 'system-node-detail mono' : 'system-node-detail'}>
          {data.detail}
        </span>
        {data.links > 0 ? (
          <span className="system-node-links">
            {data.links} link{data.links === 1 ? '' : 's'}
          </span>
        ) : null}
      </span>
      <Handle type="source" position={Position.Right} id="right" />
    </div>
  );
};

const nodeTypes = { systemComponent: ComponentNode };

const edgeStyle = (active: boolean, dimmed: boolean, proposed: boolean) => ({
  className: `system-edge${dimmed ? ' is-dimmed' : ''}${active ? ' is-active' : ''}${proposed ? ' is-proposed' : ''}`,
  markerEnd: {
    type: MarkerType.Arrow,
    width: 14,
    height: 14,
    color: active ? '#bfb7ab' : '#9d958a',
    strokeWidth: 1.2,
  },
  labelStyle: { fill: '#bfb7ab', fontFamily: 'var(--font-mono-stack)', fontSize: 10 },
  labelBgStyle: { fill: '#1d1b19', stroke: 'rgba(236,228,216,0.13)', strokeWidth: 1 },
  labelBgPadding: [7, 4] as [number, number],
  labelBgBorderRadius: 10,
});

/** Vertical zoom stack, bottom-left of the canvas well. */
const ZoomControls = ({
  position = 'bottom-left',
}: {
  readonly position?: 'bottom-left' | 'bottom-right';
}) => {
  const flow = useReactFlow();
  return (
    <Panel position={position} className="canvas-zoom">
      <button
        type="button"
        className="icon-button"
        aria-label="Zoom in"
        onClick={() => void flow.zoomIn()}
      >
        <Plus aria-hidden="true" />
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label="Zoom out"
        onClick={() => void flow.zoomOut()}
      >
        <Minus aria-hidden="true" />
      </button>
      <span className="canvas-zoom-rule" aria-hidden="true" />
      <button
        type="button"
        className="icon-button"
        aria-label="Fit to screen"
        onClick={() => void flow.fitView({ duration: 240 })}
      >
        <Scan aria-hidden="true" />
      </button>
    </Panel>
  );
};

/** A toolbar button whose name lives in a tooltip. */
export const ToolButton = ({
  label,
  onClick,
  children,
  pressed,
  disabled,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
  readonly pressed?: boolean;
  readonly disabled?: boolean;
}) => (
  <Tooltip.Root>
    <Tooltip.Trigger
      render={
        <button
          type="button"
          className="icon-button tool-button"
          aria-label={label}
          aria-pressed={pressed}
          disabled={disabled}
          onClick={onClick}
        />
      }
    >
      {children}
    </Tooltip.Trigger>
    <Tooltip.Portal>
      <Tooltip.Positioner side="top" sideOffset={13} className="tooltip-positioner">
        <Tooltip.Popup className="tooltip">
          {label}
          <Tooltip.Arrow className="tooltip-arrow" />
        </Tooltip.Popup>
      </Tooltip.Positioner>
    </Tooltip.Portal>
  </Tooltip.Root>
);

const ArenaHeader = ({
  headingRef,
  subtitle,
  search,
}: {
  readonly headingRef: React.RefObject<HTMLHeadingElement | null>;
  readonly subtitle: ReactNode;
  readonly search?: ReactNode;
}) => (
  <header className="arena-header canvas-arena-header">
    <p className="overline">Step II of V · Structure</p>
    <h1 ref={headingRef} tabIndex={-1} className="arena-title">
      Compose the structure
    </h1>
    <p className="arena-subtitle">{subtitle}</p>
    {search}
  </header>
);

/** The proposal, docked inside the well while its parts are ghosted beside it. */
const ProposalSheet = ({ proposal }: { readonly proposal: SystemProposalView }) => (
  <section className="system-architecture-proposal" aria-label="Suggested structure">
    <header className="proposal-sheet-header">
      <p className="proposal-sheet-kicker">
        <GitCompare aria-hidden="true" />
        <span className="overline">Proposed by Product Pal</span>
      </p>
      <h2>Review the structure</h2>
      <p>
        Built from your plan. Ghosted parts on the canvas are the proposal — nothing is real until
        you save it.
      </p>
    </header>
    {proposal.error !== null && (
      <div className="alert" role="alert">
        <span>{proposal.error}</span>
      </div>
    )}
    <div className="system-proposal-sections">
      {proposal.sections.map((section, index) => (
        <details
          key={section.collection}
          open={index === 0}
          aria-label={`Proposed ${section.heading}`}
        >
          <summary>
            <ChevronRight aria-hidden="true" />
            <span>{section.heading}</span>
            <span className="chip">+{section.elements.length}</span>
          </summary>
          <ul className="system-proposal-list">
            {section.elements.map((element) => {
              const Icon =
                element.kind !== null && element.kind in KIND_ICONS
                  ? KIND_ICONS[element.kind as SystemComponentKind]
                  : null;
              return (
                <li key={element.id} title={element.detail ?? undefined}>
                  {Icon === null ? (
                    <span className="proposal-dot" aria-hidden="true" />
                  ) : (
                    <Icon aria-hidden="true" />
                  )}
                  <strong>{element.name}</strong>
                  {element.kind !== null && (
                    <span className="decision-status">{kindName(element.kind)}</span>
                  )}
                  {element.technology !== null && (
                    <small className="screen-reader-only"> · {element.technology}</small>
                  )}
                </li>
              );
            })}
          </ul>
        </details>
      ))}
      {proposal.dataModel ? (
        <DataModelView
          model={proposal.dataModel}
          heading="Data model"
          {...(proposal.prose === undefined ? {} : { prose: proposal.prose })}
        />
      ) : null}
    </div>
    <footer className="proposal-sheet-actions">
      <button
        className="button button-accent"
        type="button"
        disabled={proposal.busy}
        onClick={proposal.apply}
      >
        <Check aria-hidden="true" />
        {proposal.busy ? 'Saving…' : 'Save structure'}
      </button>
      <button
        className="button button-quiet"
        type="button"
        disabled={proposal.busy}
        onClick={proposal.dismiss}
      >
        Dismiss
      </button>
    </footer>
  </section>
);

/** Ghosted parts and connections: what applying the proposal would produce. */
const ProposalCanvas = ({ proposal }: { readonly proposal: SystemProposalView }) => {
  const components =
    proposal.sections.find((section) => section.collection === 'components')?.elements ?? [];
  const relationships =
    proposal.sections.find((section) => section.collection === 'relationships')?.elements ?? [];
  const ids = new Set(components.map((component) => component.id));
  const componentIndex = (id: string) => components.findIndex((component) => component.id === id);
  const nodes: Node<ComponentNodeData>[] = components.map((component, index) => ({
    id: component.id,
    type: 'systemComponent',
    position: positionFor(component, index),
    draggable: false,
    selectable: false,
    connectable: false,
    data: {
      kind: (component.kind ?? 'Service') as SystemComponentKind,
      name: component.name,
      detail: component.technology ?? component.detail ?? '',
      mono: component.technology !== null,
      links: relationships.filter(
        (relationship) => relationship.from === component.id || relationship.to === component.id,
      ).length,
      dimmed: false,
      proposed: true,
    },
  }));
  const edges: Edge[] = relationships.flatMap((relationship) =>
    relationship.from === undefined ||
    relationship.to === undefined ||
    !ids.has(relationship.from) ||
    !ids.has(relationship.to)
      ? []
      : [
          {
            id: relationship.id,
            source: relationship.from,
            target: relationship.to,
            ...routeHandles(
              positionFor(
                components[componentIndex(relationship.from)] ?? {},
                componentIndex(relationship.from),
              ),
              positionFor(
                components[componentIndex(relationship.to)] ?? {},
                componentIndex(relationship.to),
              ),
            ),
            label: relationship.name,
            ...edgeStyle(false, false, true),
          },
        ],
  );
  return (
    <div className="proposal-canvas">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={{ padding: 0.08, maxZoom: 1 }}
        minZoom={0.3}
        maxZoom={1.8}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        proOptions={{ hideAttribution: true }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={22}
          size={1.8}
          color="rgba(238,232,222,0.11)"
        />
        <ZoomControls position="bottom-right" />
      </ReactFlow>
    </div>
  );
};

type SelectionListener = (
  selection: { readonly name: string; readonly detail: string } | null,
) => void;

const SystemGraphCanvas = ({
  session,
  proposal,
  onSelectionChange,
}: {
  readonly session: SystemArenaSession;
  readonly proposal: SystemProposalView | null;
  readonly onSelectionChange?: SelectionListener | undefined;
}) => {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const payload = state.payload;
  const components = useMemo(() => payload?.components ?? [], [payload]);
  const relationships = useMemo(() => payload?.relationships ?? [], [payload]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const selected = components.find((component) => component.id === selectedId) ?? null;
  const selectedName = selected?.name ?? null;
  useEffect(() => {
    onSelectionChange?.(selectedName === null ? null : { name: selectedName, detail: 'selected' });
  }, [onSelectionChange, selectedName]);
  useEffect(() => () => onSelectionChange?.(null), [onSelectionChange]);
  const componentById = useMemo(
    () => new Map(components.map((component) => [component.id, component])),
    [components],
  );
  const status = stageStatusFrom(state.lastOutcome, state.lastError);
  const workingRevision = state.project.arenas?.System?.workingRevision;

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const connectedIds = useMemo(() => {
    if (selected === null) return new Set<string>();
    const result = new Set([selected.id]);
    relationships.forEach((relationship) => {
      if (relationship.from.id === selected.id) result.add(relationship.to.id);
      if (relationship.to.id === selected.id) result.add(relationship.from.id);
    });
    return result;
  }, [relationships, selected]);

  const updateComponent = useCallback(
    (component: SystemComponent) =>
      session.applyManual({
        type: 'update-system-element',
        collection: 'components',
        elementId: component.id,
        element: component,
      }),
    [session],
  );

  const nodes = useMemo<Node<ComponentNodeData>[]>(
    () =>
      components.map((component, index) => {
        const matches =
          query.trim() === '' ||
          `${component.name} ${component.id} ${component.technology ?? ''}`
            .toLowerCase()
            .includes(query.toLowerCase());
        return {
          id: component.id,
          type: 'systemComponent',
          position: positionFor(component, index),
          selected: component.id === selectedId,
          data: {
            kind: componentKind(component),
            name: component.name,
            detail: component.technology || component.boundary,
            mono: Boolean(component.technology),
            links: relationships.filter(
              (relationship) =>
                relationship.from.id === component.id || relationship.to.id === component.id,
            ).length,
            dimmed: !matches || (selected !== null && !connectedIds.has(component.id)),
            proposed: false,
          },
        };
      }),
    [components, connectedIds, query, relationships, selected, selectedId],
  );

  const edges = useMemo<Edge[]>(
    () =>
      relationships.flatMap((relationship) => {
        if (!componentById.has(relationship.from.id) || !componentById.has(relationship.to.id))
          return [];
        const focused =
          selected === null ||
          relationship.from.id === selected.id ||
          relationship.to.id === selected.id;
        const fromIndex = components.findIndex(({ id }) => id === relationship.from.id);
        const toIndex = components.findIndex(({ id }) => id === relationship.to.id);
        return [
          {
            id: relationship.id,
            source: relationship.from.id,
            target: relationship.to.id,
            ...routeHandles(
              positionFor(components[fromIndex] ?? {}, fromIndex),
              positionFor(components[toIndex] ?? {}, toIndex),
            ),
            label: relationship.name || relationship.relationshipType,
            ...edgeStyle(selected !== null && focused, !focused, false),
          },
        ];
      }),
    [componentById, components, relationships, selected],
  );

  /* Dragging a part is a real product edit: the drop position is written back
     to the component, so the layout survives a reload. */
  const onNodesChange = useCallback(
    (changes: NodeChange<Node<ComponentNodeData>>[]) => {
      changes.forEach((change) => {
        if (change.type === 'position' && change.dragging === false) {
          const component = componentById.get(change.id);
          const position = change.position;
          if (component === undefined || position === undefined) return;
          const x = Math.round(position.x);
          const y = Math.round(position.y);
          if (component.x !== x || component.y !== y) updateComponent({ ...component, x, y });
        }
        if (change.type === 'select' && change.selected) setSelectedId(change.id);
      });
    },
    [componentById, updateComponent],
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      if (payload === null) return;
      const source = componentById.get(connection.source);
      const target = componentById.get(connection.target);
      if (source === undefined || target === undefined || source.id === target.id) return;
      const relationship: SystemRelationship = {
        id: `relationship-${source.id}-${target.id}`.slice(0, 64),
        name: `${source.name} to ${target.name}`,
        relationshipType: 'request',
        from: makeSystemReference(state.project.projectId, 'component', source.id),
        to: makeSystemReference(state.project.projectId, 'component', target.id),
        description: 'Describe the protocol, data, and failure behavior for this connection.',
        brainstormRefs: payload.brainstormAuthority.acceptedDecisions
          .slice(0, 1)
          .map((decision) => decision.id),
      };
      session.applyManual({ type: 'relate-system-elements', relationship });
    },
    [componentById, payload, session, state.project.projectId],
  );

  const addComponent = (kind: SystemComponentKind) => {
    if (payload === null) return;
    const id = nextId(kind, components);
    const component: SystemComponent = {
      id,
      name: kind === 'ExternalService' ? 'External service' : `New ${kind.toLowerCase()}`,
      boundary: 'Define the responsibility and trust boundary for this component.',
      kind,
      technology: '',
      x: 90 + (components.length % 4) * 250,
      y: 70 + (components.length % 3) * 150,
      endpoints: [],
      capabilityRefs: payload.capabilities
        .slice(0, 1)
        .map((capability) =>
          makeSystemReference(state.project.projectId, 'capability', capability.id),
        ),
      brainstormRefs: payload.brainstormAuthority.acceptedDecisions
        .slice(0, 1)
        .map((decision) => decision.id),
    };
    const result = session.applyManual({
      type: 'create-system-element',
      collection: 'components',
      element: component,
    });
    if (result.ok) setSelectedId(id);
  };

  if (payload === null) return null;

  const stale = [...new Set((payload.staleParts ?? []).map(({ partId }) => partId))].map(
    (partId) => {
      const entries = payload.staleParts!.filter((part) => part.partId === partId);
      return {
        partId,
        partName: entries[0]!.partName,
        reasons: entries.map(({ requirementId, change }) => `${requirementId} was ${change}`),
      };
    },
  );
  const links =
    selected === null
      ? []
      : relationships.filter(
          (relationship) =>
            relationship.from.id === selected.id || relationship.to.id === selected.id,
        );

  return (
    <div className="system-graph-workspace canvas-arena">
      <ArenaHeader
        headingRef={headingRef}
        subtitle={
          proposal !== null ? (
            'A proposal is waiting for your review — nothing has changed yet'
          ) : (
            <>
              {components.length} parts · {relationships.length} connections
              <span className="copy-wide"> · built from your saved plan</span>
            </>
          )
        }
        search={
          proposal !== null ? null : (
            <label className="graph-search input-with-icon">
              <span className="screen-reader-only">Find a part</span>
              <Search aria-hidden="true" />
              <input
                className="input"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Find a part"
              />
            </label>
          )
        }
      />

      {proposal === null && stale.length > 0 ? (
        <div className="alert alert-notice stale-parts" role="status">
          <CircleAlert aria-hidden="true" />
          <div>
            <strong>The plan changed under these parts</strong>
            <ul>
              {stale.map(({ partId, partName, reasons }) => (
                <li key={partId}>
                  <span>
                    {partName} · {reasons.join(', ')}
                  </span>
                  <button
                    type="button"
                    className="button button-quiet button-sm"
                    onClick={() => session.keepParts([partId])}
                  >
                    Still fits
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      {/* The canvas is the artifact. Everything else is subordinate to it. */}
      <section
        className="system-canvas-shell canvas-well-shell"
        aria-label="Product structure canvas"
      >
        <div
          className="graph-canvas system-architecture-canvas well well-dots"
          data-empty={components.length === 0}
          data-proposal={proposal !== null}
          data-inspector={selected !== null && proposal === null}
        >
          {proposal !== null ? (
            <>
              <ProposalCanvas proposal={proposal} />
              <ProposalSheet proposal={proposal} />
            </>
          ) : (
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              onNodesChange={onNodesChange}
              onConnect={onConnect}
              onPaneClick={() => setSelectedId(null)}
              fitView
              fitViewOptions={{ padding: 0.3, maxZoom: 1 }}
              minZoom={0.3}
              maxZoom={1.8}
              nodesDraggable
              nodesConnectable
              proOptions={{ hideAttribution: true }}
            >
              <Background
                variant={BackgroundVariant.Dots}
                gap={22}
                size={1.8}
                color="rgba(238,232,222,0.11)"
              />
              {/* No minimap: React Flow draws no node marks for these custom
                  parts, so it rendered as an empty box over the canvas. An
                  overview that shows nothing is worse than no overview. */}
              <ZoomControls />
              <Panel
                position="bottom-center"
                className="graph-toolbar floating-toolbar"
                aria-label="Add a part"
              >
                <span className="overline">Add part</span>
                {SYSTEM_COMPONENT_KINDS.map((kind) => {
                  const Icon = KIND_ICONS[kind];
                  return (
                    <ToolButton
                      key={kind}
                      label={ADD_LABELS[kind]}
                      onClick={() => addComponent(kind)}
                    >
                      <Icon aria-hidden="true" />
                    </ToolButton>
                  );
                })}
              </Panel>
            </ReactFlow>
          )}

          {proposal === null && selected !== null ? (
            <aside className="system-inspector inspector-panel" aria-label="Edit product part">
              <header className="inspector-panel-heading">
                <p className="overline">Selected part · {kindName(componentKind(selected))}</p>
                <h2>{selected.name}</h2>
                <button
                  type="button"
                  className="icon-button icon-button-sm"
                  aria-label="Close the part inspector"
                  onClick={() => setSelectedId(null)}
                >
                  <X aria-hidden="true" />
                </button>
              </header>
              <div className="inspector-body">
                <label className="field">
                  Name
                  <input
                    value={selected.name}
                    onChange={(event) => updateComponent({ ...selected, name: event.target.value })}
                  />
                </label>
                <div className="inspector-grid">
                  <label className="field">
                    Kind
                    <select
                      value={componentKind(selected)}
                      onChange={(event) =>
                        updateComponent({
                          ...selected,
                          kind: event.target.value as SystemComponentKind,
                        })
                      }
                    >
                      {SYSTEM_COMPONENT_KINDS.map((kind) => (
                        <option key={kind} value={kind}>
                          {kindName(kind)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    Technology
                    <input
                      value={selected.technology ?? ''}
                      placeholder="Optional"
                      onChange={(event) =>
                        updateComponent({ ...selected, technology: event.target.value })
                      }
                    />
                  </label>
                </div>
                <label className="field">
                  What it does
                  <textarea
                    value={selected.boundary}
                    rows={2}
                    onChange={(event) =>
                      updateComponent({ ...selected, boundary: event.target.value })
                    }
                  />
                </label>
                <label className="field">
                  Actions
                  <textarea
                    value={(selected.endpoints ?? []).join('\n')}
                    rows={2}
                    placeholder="One action per line"
                    onChange={(event) =>
                      updateComponent({
                        ...selected,
                        endpoints: event.target.value
                          .split('\n')
                          .map((item) => item.trim())
                          .filter(Boolean),
                      })
                    }
                  />
                </label>
                <section className="inspector-group">
                  <p className="overline">Links · {links.length}</p>
                  {links.map((relationship) => {
                    const incoming = relationship.to.id === selected.id;
                    const other = componentById.get(
                      incoming ? relationship.from.id : relationship.to.id,
                    );
                    return (
                      // A link is something this part has, not something to do:
                      // it reads as a row rather than offering an action that
                      // was never behind it.
                      <div className="relationship-row" key={relationship.id}>
                        {incoming ? (
                          <ArrowRight aria-hidden="true" />
                        ) : (
                          <ArrowUpRight aria-hidden="true" />
                        )}
                        <span>
                          <strong className="mono">
                            {relationship.name || relationship.relationshipType}
                          </strong>
                          <small>
                            {incoming ? 'from' : 'to'} {other?.name ?? 'another part'}
                          </small>
                        </span>
                      </div>
                    );
                  })}
                </section>
              </div>
              <footer className="inspector-footer">
                <button
                  type="button"
                  className="button button-danger button-sm danger-quiet-button"
                  onClick={() => {
                    session.applyManual({
                      type: 'remove-system-element',
                      collection: 'components',
                      elementId: selected.id,
                    });
                    setSelectedId(null);
                  }}
                >
                  <Trash2 aria-hidden="true" />
                  Remove part
                </button>
              </footer>
            </aside>
          ) : null}
        </div>
      </section>

      {proposal === null && payload?.dataModel !== undefined ? (
        <DataModelView
          model={payload.dataModel}
          heading="Data model"
          prose={proseRulesOf(payload)}
        />
      ) : null}

      <StageStatus>
        {proposal !== null ? (
          <StageLine mark="unresolved" text="Proposal pending · review before saving" />
        ) : (
          <StageLine
            mark={status.mark}
            text={status.text}
            {...(workingRevision === undefined || status.mark === 'spinner'
              ? {}
              : { revision: `working r${workingRevision}` })}
          />
        )}
      </StageStatus>
    </div>
  );
};

export const SystemGraphWorkspace = ({
  session,
  onReopenBrainstorm,
  onSelectionChange,
}: {
  readonly session: SystemArenaSession;
  readonly onReopenBrainstorm: () => void;
  /** The selected part, so Product Pal's context line can name it. */
  readonly onSelectionChange?: SelectionListener;
}) => {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const proposal = useSystemProposal();
  const emptyHeadingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (state.payload === null) emptyHeadingRef.current?.focus();
  }, [state.payload]);

  if (state.payload === null) {
    const planRevision = acceptedRevisionLabel(state.project, 'Brainstorm');
    if (proposal !== null)
      return (
        <div className="system-graph-workspace canvas-arena">
          <ArenaHeader
            headingRef={emptyHeadingRef}
            subtitle="A proposal is waiting for your review — nothing has changed yet"
          />
          <section className="canvas-well-shell" aria-label="Product structure canvas">
            <div
              className="graph-canvas system-architecture-canvas well well-dots"
              data-proposal="true"
            >
              <ReactFlowProvider>
                <ProposalCanvas proposal={proposal} />
              </ReactFlowProvider>
              <ProposalSheet proposal={proposal} />
            </div>
          </section>
          <StageStatus>
            <StageLine mark="unresolved" text="Proposal pending · review before saving" />
          </StageStatus>
        </div>
      );
    return (
      <div className="system-graph-workspace canvas-arena arena-fallback">
        <header className="arena-header canvas-arena-header">
          <p className="overline">Step II of V · Structure</p>
          <p className="arena-title">Compose the structure</p>
          <p className="arena-subtitle">Nothing composed yet — your saved plan is the input</p>
        </header>
        <section className="canvas-well-shell" aria-labelledby="system-empty-title">
          <div className="well well-dots canvas-empty system-empty-state">
            {/* The derivation, drawn: the sealed plan becomes ghosted parts. */}
            <span aria-hidden="true" style={at(-252, 128)}>
              <Rosette states={SEALED} r={40} count={8} />
            </span>
            <p
              className="derivation-caption"
              style={at(-290, 225.7, { width: 160, textAlign: 'center' })}
            >
              Saved plan{planRevision === null ? '' : ` · ${planRevision}`}
            </p>
            <span
              className="derivation-arrow"
              aria-hidden="true"
              style={at(-150, 170, { width: 72 })}
            />
            <span className="ghost-rect" aria-hidden="true" style={at(-50, 110)} />
            <span className="ghost-rect" aria-hidden="true" style={at(110, 110)} />
            <span className="ghost-rect" aria-hidden="true" style={at(30, 200)} />
            <span className="ghost-link" aria-hidden="true" style={at(90, 134, { width: 20 })} />
            <span
              className="ghost-link ghost-link-diagonal"
              aria-hidden="true"
              style={at(20, 158, { width: 58 })}
            />
            <h1
              id="system-empty-title"
              ref={emptyHeadingRef}
              tabIndex={-1}
              className="empty-title"
              style={at(-300, 291.4, { width: 600 })}
            >
              Build the product structure.
            </h1>
            <p className="empty-body" style={at(-240, 335.9, { width: 480 })}>
              Starting derives the first parts and connections from your saved plan. Nothing is
              created until you ask for it — and you can change every part afterwards.
            </p>
            <div className="empty-actions" style={at(-300, 432, { width: 600 })}>
              <button
                type="button"
                className="button button-quiet button-lg"
                onClick={onReopenBrainstorm}
              >
                <ArrowLeft aria-hidden="true" />
                Back to plan
              </button>
              <button
                type="button"
                className="button button-accent button-lg"
                onClick={() => session.initialize()}
              >
                <Workflow aria-hidden="true" />
                Start Structure
              </button>
            </div>
          </div>
        </section>
        <StageStatus>
          <StageLine
            mark="open"
            text={`Plan saved${planRevision === null ? '' : ` · ${planRevision}`} — structure not started`}
          />
        </StageStatus>
      </div>
    );
  }

  return (
    <ReactFlowProvider>
      <SystemGraphCanvas
        session={session}
        proposal={proposal}
        onSelectionChange={onSelectionChange}
      />
    </ReactFlowProvider>
  );
};
