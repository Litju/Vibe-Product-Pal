import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { Tooltip } from '@base-ui/react/tooltip';
import { ArrowRight } from 'lucide-react';
import { BrainstormWorkspace } from '../studio/BrainstormWorkspace';
import type { BrainstormArenaSession } from '../studio/arena-sessions';
import { SystemGraphWorkspace } from '../studio/SystemGraphWorkspace';
import type { SystemArenaSession } from '../studio/arena-sessions';
import { DesignWorkspace } from '../studio/DesignWorkspace';
import type { DesignArenaSession } from '../studio/arena-sessions';
import { ProductWorkspace } from '../studio/ProductWorkspace';
import type { ProductArenaSession } from '../studio/arena-sessions';
import { ExportWorkspace } from '../studio/ExportWorkspace';
import type { ExportArenaSession } from '../studio/arena-sessions';
import { PRESENTATION_ARENAS, arenaLabel, type PresentationArena } from './JourneyRail';
import { StageSlotContext } from './atelier/Atelier';

/**
 * Starting the next step is an explicit act, and it is named in plain language
 * for what it does rather than as a generic "next".
 */
export const START_LABELS: Readonly<Record<PresentationArena, string>> = {
  Brainstorm: 'Start Plan',
  System: 'Start Structure',
  Design: 'Start Design',
  Product: 'Build Prototype',
  Export: 'Prepare Export',
};

/** Why a disabled primary is disabled, and what an enabled one does. */
const primaryTooltip = (arena: PresentationArena, canNavigate: boolean): string | null => {
  if (arena !== 'Brainstorm') return null;
  return canNavigate
    ? 'Opens Structure with your saved plan'
    : 'Write and confirm all eight lines first';
};

/** The one progression bar under every artifact. */
const StageBar = ({
  arena,
  onNavigateNext,
  canNavigate,
  hidePrimary,
  onSlots,
}: {
  readonly arena: PresentationArena;
  readonly onNavigateNext: () => void;
  readonly canNavigate: boolean;
  readonly hidePrimary: boolean;
  readonly onSlots: (status: HTMLElement | null, actions: HTMLElement | null) => void;
}) => {
  const index = PRESENTATION_ARENAS.indexOf(arena);
  const next = PRESENTATION_ARENAS[index + 1];
  const tip = primaryTooltip(arena, canNavigate);
  const primary =
    next === undefined || hidePrimary ? null : (
      <button
        className="button button-accent stage-primary"
        type="button"
        onClick={onNavigateNext}
        disabled={!canNavigate}
      >
        {START_LABELS[next]}
        <ArrowRight aria-hidden="true" />
      </button>
    );
  return (
    <footer className="arena-stage-footer stage-bar">
      <div className="stage-bar-status" ref={(node) => onSlots(node, null)} data-slot="status" />
      <div className="stage-bar-actions" ref={(node) => onSlots(null, node)} data-slot="actions" />
      {primary === null ? null : tip === null ? (
        primary
      ) : (
        <Tooltip.Root>
          <Tooltip.Trigger render={<span className="stage-primary-wrap" />}>
            {primary}
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Positioner side="top" sideOffset={10} className="tooltip-positioner">
              <Tooltip.Popup className="tooltip">
                {tip}
                <Tooltip.Arrow className="tooltip-arrow" />
              </Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>
      )}
      {next === undefined ? <p className="screen-reader-only">This is the last step.</p> : null}
      <span className="screen-reader-only">
        Step {index + 1} of {PRESENTATION_ARENAS.length}: {arenaLabel(arena)}
      </span>
    </footer>
  );
};

export const ArenaWorkspace = ({
  arena,
  onNavigateNext,
  brainstorm,
  system,
  design,
  product,
  exportSession,
  onReopenBrainstorm,
  onOpenProjects,
  onPlanReviewChange,
  onPlanEditingChange,
  onPreviewFocusChange,
  onSelectionChange,
  webMode = false,
}: {
  readonly arena: PresentationArena;
  readonly onNavigateNext: () => void;
  readonly brainstorm: BrainstormArenaSession;
  readonly system: SystemArenaSession;
  readonly design: DesignArenaSession;
  readonly product: ProductArenaSession;
  readonly exportSession: ExportArenaSession;
  readonly onReopenBrainstorm: () => void;
  readonly onOpenProjects?: (() => void) | undefined;
  readonly onPlanReviewChange?: (reviewing: boolean) => void;
  readonly onPlanEditingChange?: (label: string | null) => void;
  readonly onPreviewFocusChange?: (focus: {
    readonly view: 'preview' | 'source';
    readonly file: string;
  }) => void;
  /** The selected part or item in Structure and Design. */
  readonly onSelectionChange?: (
    selection: { readonly name: string; readonly detail: string } | null,
  ) => void;
  readonly webMode?: boolean;
}) => {
  const [planReviewing, setPlanReviewing] = useState(false);
  const onReviewChange = useCallback(
    (reviewing: boolean) => {
      setPlanReviewing(reviewing);
      onPlanReviewChange?.(reviewing);
    },
    [onPlanReviewChange],
  );
  const [statusSlot, setStatusSlot] = useState<HTMLElement | null>(null);
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
  const slots = useMemo(
    () => ({ status: statusSlot, actions: actionsSlot }),
    [statusSlot, actionsSlot],
  );

  useLayoutEffect(() => {
    const workspace = document.querySelector<HTMLElement>('.arena-workspace');
    if (workspace !== null) {
      workspace.scrollTop = 0;
      workspace.scrollLeft = 0;
    }
  }, [arena]);

  const content =
    arena === 'Brainstorm' ? (
      <BrainstormWorkspace
        brainstorm={brainstorm}
        webMode={webMode}
        onReviewChange={onReviewChange}
        {...(onPlanEditingChange === undefined ? {} : { onEditingChange: onPlanEditingChange })}
      />
    ) : arena === 'System' ? (
      <SystemGraphWorkspace
        session={system}
        onReopenBrainstorm={onReopenBrainstorm}
        {...(onSelectionChange === undefined ? {} : { onSelectionChange })}
      />
    ) : arena === 'Design' ? (
      <DesignWorkspace
        session={design}
        {...(onSelectionChange === undefined ? {} : { onSelectionChange })}
      />
    ) : arena === 'Product' ? (
      <ProductWorkspace
        session={product}
        {...(onPreviewFocusChange === undefined ? {} : { onFocusChange: onPreviewFocusChange })}
      />
    ) : (
      <ExportWorkspace session={exportSession} product={product} onOpenProjects={onOpenProjects} />
    );
  const planDecisions = brainstorm.getSnapshot().payload.decisions;
  const canNavigate =
    arena !== 'Brainstorm' ||
    (planDecisions.length > 0 &&
      planDecisions.every(
        (decision) => decision.value.trim() !== '' && decision.status === 'Confirmed',
      ));

  return (
    <StageSlotContext.Provider value={slots}>
      <main
        className={`arena-workspace ${arena.toLowerCase()}-arena-workspace`}
        data-arena={arena}
        aria-label={`${arenaLabel(arena)} workspace`}
      >
        <div className="arena-content">{content}</div>
        <StageBar
          arena={arena}
          onNavigateNext={onNavigateNext}
          canNavigate={canNavigate}
          hidePrimary={arena === 'Brainstorm' && planReviewing}
          onSlots={(status, actions) => {
            if (status !== null)
              setStatusSlot((current) => (current === status ? current : status));
            if (actions !== null)
              setActionsSlot((current) => (current === actions ? current : actions));
          }}
        />
      </main>
    </StageSlotContext.Provider>
  );
};
