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
import { Group as PanelGroup, Panel, Separator } from 'react-resizable-panels';
import { toast, Toaster } from 'sonner';
import type { ProductPalRecordTurnRequest } from '@vibeproductpal/contracts';
import type { ProductPalConversationTurnV1 } from '@vibeproductpal/contracts';
import { ArenaWorkspace } from '../product/components/ArenaWorkspace';
import { SystemArchitectureProposalPanel } from './SystemArchitectureProposalPanel';
import {
  ArenaIconRail,
  arenaLabel,
  PRODUCT_PAL_WIDTH_BOUNDS,
  type PresentationArena,
} from '../product/components/JourneyRail';
import { useWideLayout } from '../product/components/use-wide-layout';
import { ProductPalRail } from '../product/components/ProductPalRail';
import { StudioHeader } from '../product/components/StudioHeader';
import type { ProductPalRuntimeHarness } from '../product/product-pal-runtime';
import { BrowserEveProductPalSessionAdapter } from './eve-product-pal-session';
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
      new BrowserVisualContextAdapter({
        read: async (_projectId, arena) => {
          const record = controller.get(arena);
          if (record === null) throw new Error('Your workspace is still loading.');
          return {
            canonicalRevision: record.canonicalRevision,
            workingRevision: record.workingRevision,
            workspaceFingerprint: record.workspaceFingerprint,
          };
        },
      }),
    [controller],
  );
  const [activeArena, setActiveArena] = useState<PresentationArena>('Brainstorm');
  const [availableArena, setAvailableArena] = useState<PresentationArena>('Brainstorm');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const [openFailure, setOpenFailure] = useState<string | null>(null);
  const [openAttempt, setOpenAttempt] = useState(0);
  const [initialConversation, setInitialConversation] = useState<
    readonly ProductPalConversationTurnV1[]
  >([]);
  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
  }, []);
  const wideLayout = useWideLayout();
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
        const project = controller.get('Brainstorm')?.project;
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
      const project = controller.get('Brainstorm')?.project;
      if (project !== undefined) setAvailableArena(project.activeArena as PresentationArena);
    };
    const unsubscribe = controller.subscribe(refreshAvailability);
    refreshAvailability();
    return unsubscribe;
  }, [controller]);

  const selectArena = useCallback(
    (arena: PresentationArena) => {
      if (ARENAS.indexOf(arena) <= ARENAS.indexOf(availableArena)) {
        setActiveArena(arena);
        if (arena !== activeArena) toast.success(`${arenaLabel(arena)} ready`, { duration: 1400 });
      }
    },
    [activeArena, availableArena],
  );

  const advanceCanonical = useCallback(
    async (
      arena: PresentationArena,
      next: PresentationArena,
      expected?: number,
    ): Promise<boolean> => {
      const current = controller.get(arena);
      if (current === null || current.project.activeArena !== arena) return false;
      const ok = await controller.checkpoint(
        arena,
        true,
        'accept',
        undefined,
        expected ?? current.workingRevision,
      );
      if (!ok) return false;
      await controller.loadArena(next).catch(() => undefined);
      setActiveArena(next);
      return true;
    },
    [controller],
  );

  const navigateNext = useCallback(() => {
    const currentIndex = ARENAS.indexOf(activeArena);
    const next = ARENAS[currentIndex + 1];
    if (next === undefined) return;
    if (currentIndex < ARENAS.indexOf(availableArena)) {
      setActiveArena(next);
      return;
    }
    void advanceCanonical(activeArena, next);
  }, [activeArena, availableArena, advanceCanonical]);

  const beforeStartTurn = useCallback(
    async (arena: PresentationArena): Promise<number | null> => {
      // Advancing to an arena does not necessarily leave its workspace loaded,
      // so the first turn there would otherwise be refused for lack of a record.
      // Load it on demand and only give up if it genuinely cannot be read.
      let record = controller.get(arena);
      if (record === null) {
        await controller.loadArena(arena as unknown as Parameters<typeof controller.loadArena>[0]);
        record = controller.get(arena);
      }
      if (record === null) return null;
      if (arena === 'Brainstorm') {
        runtime.setVisualContext(undefined);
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
              VISUAL_CAPTURE_TIMEOUT_MS,
            ),
          ),
        ]);
        runtime.setVisualContext(capture.context);
      } catch {
        // A screenshot is ephemeral context that helps Product Pal target what
        // the user is looking at. It carries no authority — revision and
        // fingerprint come from the canonical record — so a capture that fails
        // drops the context and the turn continues. Failing the turn here made
        // every arena past Brainstorm unusable whenever capture was unavailable.
        runtime.setVisualContext(undefined);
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
          if (
            expectedCanonicalRevision !== undefined &&
            current !== null &&
            current.canonicalRevision >= expectedCanonicalRevision
          )
            return true;
          const currentRevision = current?.workingRevision;
          if (expectedRevision === undefined) return expectedCanonicalRevision === undefined;
          if (currentRevision !== undefined && currentRevision >= expectedRevision) return true;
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
      return controller.checkpoint(arena, advance, 'accept', undefined, expectedWorkingRevision);
    },
    [controller],
  );

  const onNavigateCommand = useCallback(
    async (target: PresentationArena): Promise<boolean> => {
      const current = controller.get('Brainstorm')?.project.activeArena as
        | PresentationArena
        | undefined;
      if (current === undefined || ARENAS.indexOf(target) > ARENAS.indexOf(current)) return false;
      try {
        await controller.loadArena(target);
        setActiveArena(target);
        return true;
      } catch {
        return false;
      }
    },
    [controller],
  );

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
      <main className="web-loading-screen" aria-live="polite">
        {openFailure === null ? (
          <>
            <span className="loading-orbit" aria-hidden="true" />
            <p>Opening your workspace…</p>
          </>
        ) : (
          <>
            <p>{openFailure}</p>
            <button
              className="button button-accent"
              type="button"
              onClick={() => {
                setOpenFailure(null);
                setOpenAttempt((attempt) => attempt + 1);
              }}
            >
              Try again
            </button>
          </>
        )}
      </main>
    );
  }

  const arenaSurface = (
    <motion.section
      key={activeArena}
      className="web-arena-region"
      data-arena={activeArena}
      initial={reducedMotion ? false : { opacity: 0, y: 8 }}
      animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
      transition={reducedMotion ? { duration: 0 } : { duration: 0.2, ease: 'easeOut' }}
    >
      {activeArena === 'System' && (
        <SystemArchitectureProposalPanel
          projectId={projectId}
          onApplied={() => {
            void controller.loadArena('System');
          }}
        />
      )}
      <ArenaWorkspace
        arena={activeArena}
        onNavigateNext={navigateNext}
        brainstorm={sessions.brainstorm}
        system={sessions.system}
        design={sessions.design}
        product={sessions.product}
        exportSession={sessions.exportSession}
        webMode
        onReopenBrainstorm={() => {
          const current = controller.get('System');
          if (current === null) return;
          void controller
            .checkpoint('System', false, 'reopen', 'Brainstorm', current.workingRevision)
            .then((ok) => {
              if (ok) setActiveArena('Brainstorm');
            });
        }}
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
        harness={harness}
        brainstorm={sessions.brainstorm}
        system={sessions.system}
        design={sessions.design}
        product={sessions.product}
        exportSession={sessions.exportSession}
        collapsed={!wideLayout}
        onOpenDrawer={() => setDrawerOpen(true)}
        drawerOpen={drawerOpen}
        onCloseDrawer={closeDrawer}
        projectReady
        serverAuthoritative
        beforeStartTurn={beforeStartTurn}
        refreshFromCanonicalAuthority={refreshFromCanonicalAuthority}
        onCheckpointCommand={onCheckpointCommand}
        onNavigateCommand={onNavigateCommand}
        initialConversation={initialConversation}
      />
    </div>
  );

  const palBounds = PRODUCT_PAL_WIDTH_BOUNDS[activeArena];

  return (
    <div className="vpp-web-shell" data-layout={wideLayout ? 'wide' : 'narrow'}>
      <StudioHeader
        projectName={displayName}
        arena={activeArena}
        onNewProject={onNewProject ?? (() => undefined)}
        {...(onOpenProjects === undefined ? {} : { onOpenProjects })}
        accountActions={accountActions}
      />
      <div className="web-studio-frame">
        <ArenaIconRail
          activeArena={activeArena}
          availableArena={availableArena}
          onSelect={selectArena}
          orientation={wideLayout ? 'vertical' : 'horizontal'}
        />
        {wideLayout ? (
          /* The split is the workspace, not a decoration: the artifact keeps a
             hard floor and Product Pal keeps a bounded, draggable width. */
          <PanelGroup
            className="web-workspace-panels"
            id={`vpp-workspace-${activeArena}`}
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
      <Toaster position="top-center" closeButton={false} />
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
