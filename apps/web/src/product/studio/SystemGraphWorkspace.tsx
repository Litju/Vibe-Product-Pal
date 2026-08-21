import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  type Connection,
  type Edge,
  type Node,
  type NodeChange,
  type NodeProps,
} from '@xyflow/react';
import {
  SYSTEM_COMPONENT_KINDS,
  makeSystemReference,
  type SystemComponent,
  type SystemComponentKind,
  type SystemRelationship,
} from '@vibeproductpal/domain';
import type { SystemArenaSession } from './arena-sessions';

const componentKind = (component: SystemComponent): SystemComponentKind =>
  component.kind ?? 'Service';

const positionFor = (component: SystemComponent, index: number) => ({
  x: component.x ?? 24 + (index % 2) * 272,
  y: component.y ?? 24 + Math.floor(index / 2) * 166,
});

const nextId = (kind: SystemComponentKind, components: readonly SystemComponent[]) => {
  const stem = kind.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
  let index = 1;
  while (components.some((component) => component.id === `${stem}-${index}`)) index += 1;
  return `${stem}-${index}`;
};

type ComponentNodeData = {
  readonly kind: SystemComponentKind;
  readonly name: string;
  readonly detail: string;
  readonly dimmed: boolean;
};

/** VPP owns how a part looks; React Flow owns where it is and how it connects. */
const ComponentNode = ({ data, selected }: NodeProps<Node<ComponentNodeData>>) => (
  <div
    className={`system-component-node kind-${data.kind.toLowerCase()}${selected === true ? ' is-selected' : ''}${data.dimmed ? ' is-dimmed' : ''}`}
  >
    <Handle type="target" position={Position.Left} />
    <span className="system-node-kicker">{data.kind}</span>
    <strong>{data.name}</strong>
    <span>{data.detail}</span>
    <Handle type="source" position={Position.Right} />
  </div>
);

const nodeTypes = { systemComponent: ComponentNode };

const SystemGraphCanvas = ({ session }: { readonly session: SystemArenaSession }) => {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const errorText = state.lastError?.replace(/^[A-Z0-9_]+:\s*/u, '') ?? null;
  const payload = state.payload;
  const components = useMemo(() => payload?.components ?? [], [payload]);
  const relationships = useMemo(() => payload?.relationships ?? [], [payload]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const selected = components.find((component) => component.id === selectedId) ?? null;
  const componentById = useMemo(
    () => new Map(components.map((component) => [component.id, component])),
    [components],
  );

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
            dimmed: !matches || (selected !== null && !connectedIds.has(component.id)),
          },
        };
      }),
    [components, connectedIds, query, selected, selectedId],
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
        return [
          {
            id: relationship.id,
            source: relationship.from.id,
            target: relationship.to.id,
            label: relationship.relationshipType,
            className: focused ? 'system-edge' : 'system-edge is-dimmed',
          },
        ];
      }),
    [componentById, relationships, selected],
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

  return (
    <div className="system-graph-workspace system-editor-v1">
      <header className="system-editor-header">
        <div>
          <h1 ref={headingRef} tabIndex={-1}>
            Product structure
          </h1>
          <p>
            {components.length} parts · {relationships.length} connections · built from your saved
            plan
          </p>
        </div>
        <label className="graph-search">
          <span className="screen-reader-only">Find a part</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Find part…"
          />
        </label>
      </header>

      <div className="system-editor-layout">
        {/* The canvas is the artifact. Everything else is subordinate to it. */}
        <section className="system-canvas-shell" aria-label="Product structure canvas">
          <div
            className="graph-canvas system-architecture-canvas"
            data-empty={components.length === 0}
          >
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              onNodesChange={onNodesChange}
              onConnect={onConnect}
              onPaneClick={() => setSelectedId(null)}
              fitView
              minZoom={0.3}
              maxZoom={1.8}
              nodesDraggable
              nodesConnectable
            >
              <Background variant={BackgroundVariant.Dots} gap={22} size={1} />
              {/* No minimap: React Flow draws no node marks for these custom
                  parts, so it rendered as an empty box over the canvas. An
                  overview that shows nothing is worse than no overview. */}
              <Controls showInteractive={false} />
            </ReactFlow>
          </div>
          <div className="graph-toolbar" aria-label="Add a part">
            <span className="eyebrow">Add</span>
            {SYSTEM_COMPONENT_KINDS.map((kind) => (
              <button key={kind} type="button" onClick={() => addComponent(kind)}>
                <span
                  className={`system-kind-mark kind-${kind.toLowerCase()}`}
                  aria-hidden="true"
                />
                {kind.replace(/([a-z])([A-Z])/g, '$1 $2')}
              </button>
            ))}
          </div>
        </section>

        <aside className="system-inspector inspector-panel" aria-label="Edit product part">
          <div className="inspector-panel-heading">
            <p className="eyebrow">Selected part</p>
            <span className="inspector-state">
              {selected === null ? 'None' : componentKind(selected)}
            </span>
          </div>
          {selected === null ? (
            <div className="inspector-empty">
              <p>Select a part on the canvas to edit what it does and how it connects.</p>
            </div>
          ) : (
            <>
              <label>
                Name
                <input
                  value={selected.name}
                  onChange={(event) => updateComponent({ ...selected, name: event.target.value })}
                />
              </label>
              <label>
                Type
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
                    <option key={kind}>{kind}</option>
                  ))}
                </select>
              </label>
              <label>
                Technology
                <input
                  value={selected.technology ?? ''}
                  placeholder="Optional"
                  onChange={(event) =>
                    updateComponent({ ...selected, technology: event.target.value })
                  }
                />
              </label>
              <label>
                What it does
                <textarea
                  value={selected.boundary}
                  rows={4}
                  onChange={(event) =>
                    updateComponent({ ...selected, boundary: event.target.value })
                  }
                />
              </label>
              <label>
                Actions
                <textarea
                  value={(selected.endpoints ?? []).join('\n')}
                  rows={3}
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
                <p className="eyebrow">Links</p>
                {relationships
                  .filter(
                    (relationship) =>
                      relationship.from.id === selected.id || relationship.to.id === selected.id,
                  )
                  .map((relationship) => (
                    // A link is something this part has, not something to do:
                    // it reads as a row rather than offering an action that
                    // was never behind it.
                    <div className="relationship-row" key={relationship.id}>
                      <span>{relationship.relationshipType}</span>
                      <strong>{relationship.name}</strong>
                    </div>
                  ))}
              </section>
              <button
                type="button"
                className="danger-quiet-button"
                onClick={() => {
                  session.applyManual({
                    type: 'remove-system-element',
                    collection: 'components',
                    elementId: selected.id,
                  });
                  setSelectedId(null);
                }}
              >
                Remove part
              </button>
            </>
          )}
        </aside>
      </div>

      <footer className="system-editor-footer">
        <p className={errorText === null ? '' : 'error-text'}>{errorText ?? state.lastOutcome}</p>
      </footer>
    </div>
  );
};

export const SystemGraphWorkspace = ({
  session,
  onReopenBrainstorm,
}: {
  readonly session: SystemArenaSession;
  readonly onReopenBrainstorm: () => void;
}) => {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const emptyHeadingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (state.payload === null) emptyHeadingRef.current?.focus();
  }, [state.payload]);

  if (state.payload === null)
    return (
      <div className="arena-fallback">
        <section className="system-empty-state" aria-labelledby="system-empty-title">
          <p className="eyebrow">Not started</p>
          <h1 id="system-empty-title" ref={emptyHeadingRef} tabIndex={-1}>
            Build the product structure.
          </h1>
          <p>
            Your saved plan is the input. Starting the structure derives the first parts and
            connections from it — nothing is created until you ask for it.
          </p>
          <div className="workspace-actions">
            <button
              type="button"
              className="button button-accent"
              onClick={() => session.initialize()}
            >
              Start Structure
            </button>
            <button type="button" className="button button-quiet" onClick={onReopenBrainstorm}>
              Back to plan
            </button>
          </div>
        </section>
      </div>
    );

  return (
    <ReactFlowProvider>
      <SystemGraphCanvas session={session} />
    </ReactFlowProvider>
  );
};
