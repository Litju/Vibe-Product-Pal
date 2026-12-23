'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { Group as PanelGroup, Panel, Separator, useGroupRef } from 'react-resizable-panels';
import { toast, Toaster } from 'sonner';
import type { ProductPalRecordTurnRequest } from '@vibeproductpal/contracts';
import type { ProductPalConversationTurnV1 } from '@vibeproductpal/contracts';
import { ArenaWorkspace } from '../product/components/ArenaWorkspace';
import {
  ArenaIconRail,
  arenaLabel,
  PRODUCT_PAL_WIDTH_BOUNDS,
  type PresentationArena,
} from '../product/components/JourneyRail';
import { useNarrowLayout, useWideLayout } from '../product/components/use-wide-layout';
import { BrandMark, Orbit, Rosette } from '../product/components/atelier/Atelier';
import { CircleCheck, LayoutGrid, RotateCw } from 'lucide-react';
import { ProductPalRail } from '../product/components/ProductPalRail';
import { StudioHeader } from '../product/components/StudioHeader';
import type { ProductPalRuntimeHarness } from '../product/product-pal-runtime';
import { BrowserEveProductPalSessionAdapter } from './eve-product-pal-session';
import { SystemArchitectureProposalPanel } from './SystemArchitectureProposalPanel';
import { BrowserVisualContextAdapter } from './browser-visual-context';
import { makeWebSessions, WebWorkspaceController } from './web-sessions';
import { canonicalRequestHeaders } from '../product/platform/canonical-request';

const persistTurn = async (
  projectId: string,
  request: ProductPalRecordTurnRequest,
): Promise<boolean> => {
  const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/product-pal/turns`, {
    method: 'POST',
    headers: canonicalRequestHeaders(),
    body: JSON.stringify(request),
    redirect: 'error',
  });
  return response.ok;
};

/** A screenshot is advisory; it never delays a turn for long. */
const VISUAL_CAPTURE_TIMEOUT_MS = 3_000;
/**
 * A browser is started to look at the running app, which takes a few seconds. The rail gives
 * up on the whole message after 15, so this ends well before that.
 */
const APP_CAPTURE_TIMEOUT_MS = 10_000;

export const WebVppShell = ({
  projectId,
  projectName,
  onNewProject,
  onOpenProjects,
  accountActions,
}: {
  readonly projectId: string;
  readonly projectName: string;
  readonly onNewProject?: () => void | Promise<void>;
  readonly onOpenProjects?: () => void;
  readonly accountActions?: ReactNode;
}) => {
  const [controller] = useState(() => new WebWorkspaceController(projectId));
  const [sessions] = useState(() => makeWebSessions(controller));
  const [runtime] = useState(() => new BrowserEveProductPalSessionAdapter());
  const reducedMotion = useReducedMotion();
  const visual = useMemo(
    () =>
      new BrowserVisualContextAdapter(
        {
          read: async (_projectId, arena) => {
            const record = controller.get(arena);
            if (record === null) throw new Error('Your workspace is still loading.');
            return {
              canonicalRevision: record.canonicalRevision,
              workingRevision: record.workingRevision,
              workspaceFingerprint: record.workspaceFingerprint,
            };
          },
        },
        () => controller.observeRunningApp(),
      ),
    [controller],
  );
  const [activeArena, setActiveArena] = useState<PresentationArena>('Brainstorm');
  const [availableArena, setAvailableArena] = useState<PresentationArena>('Brainstorm');
  const [drawerOpen, setDrawerOpen] = useState(false);
  /* On a wide screen Product Pal can fold into a 56px margin tab. */
  const [palFolded, setPalFolded] = useState(false);
  const [unread, setUnread] = useState(false);
  /* Reviewing the plan gives the spread the room; Pal steps into the margin. */
  const [planReviewing, setPlanReviewing] = useState(false);
  const [planEditing, setPlanEditing] = useState<string | null>(null);
  const [selection, setSelection] = useState<{
    readonly name: string;
    readonly detail: string;
  } | null>(null);
  const [previewFocus, setPreviewFocus] = useState<{
    readonly view: 'preview' | 'source';
    readonly file: string;
  } | null>(null);
  const [ready, setReady] = useState(false);
  const [openFailure, setOpenFailure] = useState<string | null>(null);
  const [openAttempt, setOpenAttempt] = useState(0);
  const [initialConversation, setInitialConversation] = useState<
    readonly ProductPalConversationTurnV1[]
  >([]);
  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    setUnread(false);
  }, []);
  const wideLayout = useWideLayout();
  const narrowLayout = useNarrowLayout();
  const brainstormState = useSyncExternalStore(
    sessions.brainstorm.subscribe,
    sessions.brainstorm.getSnapshot,
    sessions.brainstorm.getSnapshot,
  );
  /* Raw ids are internal. The project answers to the direction the person
     actually wrote; until they write one it is honestly untitled. */
  const displayName = useMemo(() => {
    const direction = brainstormState.payload.decisions
      .find((decision) => decision.id === 'product-direction')
      ?.value.trim();
    if (direction !== undefined && direction !== '')
      return direction.length > 56 ? `${direction.slice(0, 55)}…` : direction;
    return projectName;
  }, [brainstormState, projectName]);

  useEffect(() => {
    void controller
      .load()
      .then(() => controller.loadConversation())
      .then((conversation) => {
        const project = controller.currentProject();
        if (project !== undefined) {
          setActiveArena(project.activeArena as PresentationArena);
          setAvailableArena(project.activeArena as PresentationArena);
        }
        setInitialConversation(conversation);
        setReady(true);
      })
      .catch((error: unknown) => {
        setReady(false);
        // Stranding someone on a spinner forever is not an honest failure.
        setOpenFailure(
          error instanceof Error && error.message.trim() !== ''
            ? error.message
            : 'Your workspace could not be opened.',
        );
      });
    let closed = false;
    const closeRuntimeSession = () => {
      if (closed) return;
      closed = true;
      void runtime.closeProjectSession(projectId);
    };
    window.addEventListener('pagehide', closeRuntimeSession);
    return () => {
      window.removeEventListener('pagehide', closeRuntimeSession);
      closeRuntimeSession();
    };
  }, [controller, projectId, runtime, openAttempt]);

  useEffect(() => {
    const refreshAvailability = () => {
      const project = controller.currentProject();
      if (project !== undefined) setAvailableArena(project.activeArena as PresentationArena);
    };
    const unsubscribe = controller.subscribe(refreshAvailability);
    refreshAvailability();
    return unsubscribe;
  }, [controller]);

  /* Each step has its own split (Plan's golden share, the margin after it).
     The group stays mounted so Product Pal keeps its conversation; only the
     layout is reset when the step, or the plan review, changes. */
  const panelGroupRef = useGroupRef();
  const splitArena: PresentationArena =
    activeArena === 'Brainstorm' && planReviewing ? 'System' : activeArena;
  useEffect(() => {
    const initial = PRODUCT_PAL_WIDTH_BOUNDS[splitArena].initial;
    // The panels take the step's new bounds on this render; the layout is set
    // once they have, so the previous step's bounds never clamp it.
    const frame = globalThis.requestAnimationFrame(() =>
      panelGroupRef.current?.setLayout({ artifact: 100 - initial, assistant: initial }),
    );
    return () => globalThis.cancelAnimationFrame(frame);
  }, [splitArena, panelGroupRef, wideLayout, palFolded]);

  useEffect(() => {
    const keepUnsavedSource = (event: BeforeUnloadEvent) => {
      if (!sessions.product.hasUnsavedSource()) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', keepUnsavedSource);
    return () => window.removeEventListener('beforeunload', keepUnsavedSource);
  }, [sessions]);

  const leaveProject = async (leave?: () => void | Promise<void>) => {
    if (leave === undefined) return;
    if (!sessions.product.hasUnsavedSource()) {
      await leave();
      return;
    }
    const saved = await sessions.product.flushSourceEdits();
    if (!saved || sessions.product.hasUnsavedSource()) {
      setActiveArena('Product');
      toast.error('App files are still unsaved.');
      return;
    }
    await leave();
  };
  const openProjects =
    onOpenProjects === undefined ? undefined : () => void leaveProject(onOpenProjects);

  const advanceCanonical = useCallback(
    async (
      arena: PresentationArena,
      next: PresentationArena,
      expected?: number,
    ): Promise<boolean> => {
      const current = controller.get(arena);
      if (current === null || current.project.activeArena !== arena) return false;
      if (arena === 'Product') {
        const product = current.project.arenas.Product;
        const accepted = product.acceptedSnapshots.find(
          (snapshot) => snapshot.id === product.currentAcceptedSnapshotId,
        );
        if (
          !sessions.product.canCheckpoint() ||
          accepted?.sourceWorkingRevision !== current.workingRevision
        )
          return false;
      }
      const revision = expected ?? current.workingRevision;
      const ok =
        arena === 'Product'
          ? await sessions.product.checkpointProduct(revision, true)
          : await controller.checkpoint(arena, true, 'accept', undefined, revision);
      if (!ok) return false;
      await controller.loadArena(next).catch(() => undefined);
      setActiveArena(next);
      return true;
    },
    [controller, sessions],
  );

  /** A step that cannot be opened yet says why. A button that does nothing looks broken. */
  const advanceOrExplain = useCallback(
    async (arena: PresentationArena, next: PresentationArena) => {
      if (await advanceCanonical(arena, next)) return;
      toast.error(
        arena === 'Product'
          ? 'Save the preview first, then prepare the export.'
          : `${arenaLabel(arena)} could not be saved, so ${arenaLabel(next)} was not opened.`,
      );
    },
    [advanceCanonical],
  );

  /* Once the furthest step is saved (and unchanged since), the next one is the
     frontier: it can be started from the journey as well as from the stage bar. */
  const availableRecord = brainstormState.project.arenas?.[availableArena];
  const nextStepReady =
    availableRecord?.currentAcceptedSnapshotId !== undefined &&
    availableRecord.acceptedSnapshots.some(
      (snapshot) =>
        snapshot.id === availableRecord.currentAcceptedSnapshotId &&
        snapshot.sourceWorkingRevision === availableRecord.workingRevision,
    );
  const frontierArena: PresentationArena = nextStepReady
    ? (ARENAS[ARENAS.indexOf(availableArena) + 1] ?? availableArena)
    : availableArena;

  const selectArena = useCallback(
    (arena: PresentationArena) => {
      if (ARENAS.indexOf(arena) <= ARENAS.indexOf(availableArena)) {
        setActiveArena(arena);
        if (arena !== activeArena) toast.success(`${arenaLabel(arena)} ready`, { duration: 1400 });
      } else if (arena === frontierArena) void advanceOrExplain(availableArena, arena);
    },
    [activeArena, availableArena, frontierArena, advanceOrExplain],
  );

  const navigateNext = useCallback(() => {
    const currentIndex = ARENAS.indexOf(activeArena);
    const next = ARENAS[currentIndex + 1];
    if (next === undefined) return;
    if (currentIndex < ARENAS.indexOf(availableArena)) {
      setActiveArena(next);
      return;
    }
    void advanceOrExplain(activeArena, next);
  }, [activeArena, availableArena, advanceOrExplain]);

  const beforeStartTurn = useCallback(
    async (arena: PresentationArena): Promise<number | null> => {
      // Advancing to an arena does not necessarily leave its workspace loaded,
      // so the first turn there would otherwise be refused for lack of a record.
      // Load it on demand and only give up if it genuinely cannot be read.
      await controller.loadArena(arena);
      const record = controller.get(arena);
      if (record === null) return null;
      if (arena === 'Brainstorm') {
        runtime.setVisualCapture(undefined);
        return record.workingRevision;
      }
      try {
        // Capture can stall rather than fail when the surface is not painting.
        // Racing it keeps a stalled screenshot from consuming the turn budget.
        const capture = await Promise.race([
          visual.capture({
            projectId,
            arena,
            canonicalRevision: record.canonicalRevision,
            workingRevision: record.workingRevision,
            workspaceFingerprint: record.workspaceFingerprint,
          }),
          new Promise<never>((_resolve, reject) =>
            globalThis.setTimeout(
              () => reject(new Error('VISUAL_CAPTURE_TIMEOUT')),
              arena === 'Product' ? APP_CAPTURE_TIMEOUT_MS : VISUAL_CAPTURE_TIMEOUT_MS,
            ),
          ),
        ]);
        runtime.setVisualCapture(capture);
      } catch {
        // A screenshot is ephemeral context that helps Product Pal target what
        // the user is looking at. It carries no authority — revision and
        // fingerprint come from the canonical record — so a capture that fails
        // drops the context and the turn continues. Failing the turn here made
        // every arena past Brainstorm unusable whenever capture was unavailable.
        runtime.setVisualCapture({ note: 'No picture could be taken of what is on screen.' });
      }
      return record.workingRevision;
    },
    [controller, projectId, runtime, visual],
  );

  const refreshFromCanonicalAuthority = useCallback(
    async (arena: PresentationArena, payload?: unknown): Promise<boolean> => {
      const expectedWorkingRevision =
        payload !== null && typeof payload === 'object' && !Array.isArray(payload)
          ? (payload as { readonly expectedWorkingRevision?: unknown }).expectedWorkingRevision
          : undefined;
      const expectedRevision =
        typeof expectedWorkingRevision === 'number' ? expectedWorkingRevision : undefined;
      const expectedCanonicalRevisionValue =
        payload !== null && typeof payload === 'object' && !Array.isArray(payload)
          ? (payload as { readonly canonicalRevision?: unknown; readonly revision?: unknown })
          : null;
      const expectedCanonicalRevision =
        typeof expectedCanonicalRevisionValue?.canonicalRevision === 'number' &&
        Number.isSafeInteger(expectedCanonicalRevisionValue.canonicalRevision) &&
        expectedCanonicalRevisionValue.canonicalRevision >= 0
          ? expectedCanonicalRevisionValue.canonicalRevision
          : typeof expectedCanonicalRevisionValue?.revision === 'number' &&
              Number.isSafeInteger(expectedCanonicalRevisionValue.revision) &&
              expectedCanonicalRevisionValue.revision >= 0
            ? expectedCanonicalRevisionValue.revision
            : undefined;
      const retryDelays = [250, 500, 750, 1_000, 1_250] as const;
      for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
        try {
          await controller.loadArena(arena);
          const facade =
            arena === 'Brainstorm'
              ? sessions.brainstorm
              : arena === 'System'
                ? sessions.system
                : arena === 'Design'
                  ? sessions.design
                  : arena === 'Product'
                    ? sessions.product
                    : sessions.exportSession;
          facade.refreshFromAuthority();
          const current = controller.get(arena);
          if (expectedCanonicalRevision !== undefined) {
            if (current !== null && current.canonicalRevision >= expectedCanonicalRevision)
              return true;
          } else if (
            expectedRevision === undefined ||
            (current !== null && current.workingRevision >= expectedRevision)
          ) {
            return true;
          }
          if (attempt === retryDelays.length) return false;
          await new Promise<void>((resolve) =>
            globalThis.setTimeout(resolve, retryDelays[attempt] ?? retryDelays.at(-1)),
          );
        } catch {
          return false;
        }
      }
      return false;
    },
    [controller, sessions],
  );

  const onCheckpointCommand = useCallback(
    async (
      arena: PresentationArena,
      advance: boolean,
      expectedWorkingRevision: number,
    ): Promise<boolean> => {
      const record = controller.get(arena);
      if (record === null || record.workingRevision !== expectedWorkingRevision) return false;
      if (arena === 'Product')
        return sessions.product.checkpointProduct(expectedWorkingRevision, advance);
      return controller.checkpoint(arena, advance, 'accept', undefined, expectedWorkingRevision);
    },
    [controller, sessions],
  );

  const onNavigateCommand = useCallback(
    async (target: PresentationArena): Promise<boolean> => {
      try {
        await controller.loadArena(target);
        const current = controller.get(target)?.project.activeArena;
        if (current === undefined || ARENAS.indexOf(target) > ARENAS.indexOf(current)) return false;
        setAvailableArena(current as PresentationArena);
        setActiveArena(target);
        return true;
      } catch {
        return false;
      }
    },
    [controller],
  );

  const reopenBrainstorm = useCallback(async () => {
    try {
      await controller.loadArena('Brainstorm');
      const project = controller.currentProject();
      if (project === undefined) throw new Error('Workspace unavailable.');
      const current = project.activeArena;
      if (
        current !== 'Brainstorm' &&
        !(await controller.checkpoint(
          current,
          false,
          'reopen',
          'Brainstorm',
          project.arenas[current].workingRevision,
        ))
      )
        throw new Error('The plan could not be reopened.');
      setActiveArena('Brainstorm');
      setAvailableArena('Brainstorm');
    } catch {
      toast.error('The Product Brief could not be reopened. Please try again.');
    }
  }, [controller]);

  /* One runtime path for both hosts. Product Pal resolves through the canonical
     application server the window is already served from -- there is no second,
     host-owned runtime to adopt. */
  const harness = useMemo<ProductPalRuntimeHarness>(
    () => ({
      runtime,
      driveTurn: () => undefined,
      persistTurn: (request) => persistTurn(projectId, request),
      dispose: () => undefined,
    }),
    [projectId, runtime],
  );

  if (!ready) {
    return (
      <div className="web-loading-shell">
        <header className="app-header projects-header-bar entry-state-header">
          <span className="brand-lockup">
            <BrandMark />
          </span>
          <span className="wordmark">
            Vibe<span>Product</span>Pal
          </span>
          <div className="header-actions">{accountActions}</div>
        </header>
        <main className="web-loading-screen" aria-live="polite">
          {openFailure === null ? (
            <div className="entry-state">
              <span className="entry-state-emblem" aria-hidden="true">
                <Rosette states={OPEN_BRIEF} r={64} inner={0.86} label={false} />
                <Orbit r={34} state="thinking" dot={4} quietRing />
              </span>
              <p className="entry-state-wait">Opening your workspace…</p>
            </div>
          ) : (
            <div className="entry-state">
              <span className="entry-state-emblem entry-state-emblem-failed" aria-hidden="true">
                <Orbit r={30} state="unavailable" />
              </span>
              <h1 className="entry-state-title">Your workspace could not be opened.</h1>
              <p className="entry-state-body">
                Nothing was changed. Try again, or go back to your projects and open it from there.
                <span className="screen-reader-only"> {openFailure}</span>
              </p>
              <div className="entry-state-actions">
                {onOpenProjects === undefined ? null : (
                  <button
                    className="button button-quiet button-lg"
                    type="button"
                    onClick={openProjects}
                  >
                    <LayoutGrid aria-hidden="true" />
                    Back to projects
                  </button>
                )}
                <button
                  className="button button-accent button-lg"
                  type="button"
                  onClick={() => {
                    setOpenFailure(null);
                    setOpenAttempt((attempt) => attempt + 1);
                  }}
                >
                  <RotateCw aria-hidden="true" />
                  Try again
                </button>
              </div>
            </div>
          )}
        </main>
      </div>
    );
  }

  const layout = wideLayout ? 'wide' : narrowLayout ? 'narrow' : 'medium';
  const onSystemProposalApplied = () => {
    void controller.loadArena('System');
  };
  const planStage = activeArena === 'Brainstorm' && !planReviewing;
  const palOpenInFrame = wideLayout && !palFolded;

  const arenaSurface = (
    <motion.section
      key={activeArena}
      className="web-arena-region"
      data-arena={activeArena}
      initial={reducedMotion ? false : { opacity: 0, y: 8 }}
      animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
      transition={reducedMotion ? { duration: 0 } : { duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
    >
      {activeArena === 'Brainstorm' && availableArena !== 'Brainstorm' ? (
        <button
          type="button"
          className="button button-quiet"
          onClick={() => void reopenBrainstorm()}
        >
          Reopen Product Brief
        </button>
      ) : null}
      <ArenaWorkspace
        arena={activeArena}
        onNavigateNext={navigateNext}
        brainstorm={sessions.brainstorm}
        system={sessions.system}
        design={sessions.design}
        product={sessions.product}
        exportSession={sessions.exportSession}
        webMode
        onOpenProjects={openProjects}
        onPlanReviewChange={setPlanReviewing}
        onPlanEditingChange={setPlanEditing}
        onPreviewFocusChange={setPreviewFocus}
        onSelectionChange={setSelection}
        onReopenBrainstorm={() => void reopenBrainstorm()}
      />
    </motion.section>
  );

  const palSurface = (
    <div className="web-pal-dock" data-arena={activeArena}>
      <ProductPalRail
        projectId={projectId}
        /* The assistant names the project the same way the header does; two
           names for one project reads as two projects. */
        projectName={displayName}
        arena={activeArena}
        planActivity={{ reviewing: planReviewing, editing: planEditing }}
        previewActivity={previewFocus}
        selectionActivity={selection}
        harness={harness}
        brainstorm={sessions.brainstorm}
        system={sessions.system}
        design={sessions.design}
        product={sessions.product}
        exportSession={sessions.exportSession}
        collapsed={!palOpenInFrame}
        collapsedVariant={narrowLayout ? 'askbar' : 'tab'}
        presentation={palOpenInFrame && planStage ? 'stage' : 'margin'}
        onOpenDrawer={() => {
          setUnread(false);
          if (wideLayout) setPalFolded(false);
          else setDrawerOpen(true);
        }}
        drawerOpen={!wideLayout && drawerOpen}
        drawerVariant={narrowLayout ? 'sheet' : 'side'}
        onCloseDrawer={closeDrawer}
        {...(wideLayout ? { onFold: () => setPalFolded(true) } : {})}
        unread={unread}
        projectReady
        serverAuthoritative
        beforeStartTurn={beforeStartTurn}
        refreshFromCanonicalAuthority={refreshFromCanonicalAuthority}
        onCheckpointCommand={onCheckpointCommand}
        onNavigateCommand={onNavigateCommand}
        initialConversation={initialConversation}
        onReply={() => {
          if (!palOpenInFrame && !drawerOpen) setUnread(true);
        }}
      />
    </div>
  );

  const palBounds =
    PRODUCT_PAL_WIDTH_BOUNDS[planStage || activeArena !== 'Brainstorm' ? activeArena : 'System'];

  return (
    <div
      className="vpp-web-shell"
      data-layout={layout}
      data-arena={activeArena}
      data-pal={palOpenInFrame ? (planStage ? 'stage' : 'open') : 'folded'}
    >
      <StudioHeader
        projectName={displayName}
        untitled={displayName === projectName && projectName === 'Untitled project'}
        arena={activeArena}
        availableArena={frontierArena}
        onSelectArena={selectArena}
        stepperVariant={wideLayout ? 'full' : narrowLayout ? 'none' : 'compact'}
        onNewProject={() => leaveProject(onNewProject)}
        {...(openProjects === undefined ? {} : { onOpenProjects: openProjects })}
        accountActions={accountActions}
        {...(wideLayout
          ? {
              palToggle: {
                open: !palFolded,
                onToggle: () => {
                  setPalFolded((folded) => !folded);
                  setUnread(false);
                },
              },
            }
          : narrowLayout
            ? {}
            : {
                /* Medium: Product Pal lives in the margin; the toggle opens its drawer. */
                palToggle: {
                  open: drawerOpen,
                  onToggle: () => {
                    setUnread(false);
                    setDrawerOpen(true);
                  },
                },
              })}
      />
      {narrowLayout ? (
        <div className="studio-step-strip">
          <ArenaIconRail
            activeArena={activeArena}
            availableArena={frontierArena}
            onSelect={selectArena}
            variant="compact"
          />
        </div>
      ) : null}
      <SystemArchitectureProposalPanel
        projectId={projectId}
        enabled={activeArena === 'System'}
        onApplied={onSystemProposalApplied}
      >
        <div className="web-studio-frame">
          {palOpenInFrame ? (
            /* The split is the workspace, not a decoration: the artifact keeps a
             hard floor and Product Pal keeps a bounded, draggable width. */
            <PanelGroup
              groupRef={panelGroupRef}
              className="web-workspace-panels"
              id="vpp-workspace"
              orientation="horizontal"
            >
              <Panel
                id="artifact"
                className="web-panel web-panel-artifact"
                minSize={`${100 - palBounds.max}%`}
                defaultSize={`${100 - palBounds.initial}%`}
              >
                {arenaSurface}
              </Panel>
              <Separator className="web-panel-handle" />
              <Panel
                id="assistant"
                className="web-panel web-panel-pal"
                minSize={`${palBounds.min}%`}
                maxSize={`${palBounds.max}%`}
                defaultSize={`${palBounds.initial}%`}
              >
                {palSurface}
              </Panel>
            </PanelGroup>
          ) : (
            <>
              {arenaSurface}
              {palSurface}
            </>
          )}
        </div>
      </SystemArchitectureProposalPanel>
      <Toaster
        position="top-center"
        closeButton={false}
        icons={{ success: <CircleCheck aria-hidden="true" /> }}
        toastOptions={{ unstyled: true, classNames: { toast: 'atelier-toast' } }}
      />
    </div>
  );
};

const ARENAS: readonly PresentationArena[] = [
  'Brainstorm',
  'System',
  'Design',
  'Product',
  'Export',
];

const OPEN_BRIEF = Array.from({ length: 8 }, () => 'open' as const);
