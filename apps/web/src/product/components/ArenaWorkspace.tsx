import { useLayoutEffect } from 'react';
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

const StageFooter = ({
  arena,
  onNavigateNext,
  canNavigate,
}: {
  readonly arena: PresentationArena;
  readonly onNavigateNext: () => void;
  readonly canNavigate: boolean;
}) => {
  const index = PRESENTATION_ARENAS.indexOf(arena);
  const next = PRESENTATION_ARENAS[index + 1];
  return (
    <footer className="arena-stage-footer">
      {next === undefined ? (
        <p>This is the last step.</p>
      ) : (
        <button
          className="button button-accent"
          type="button"
          onClick={onNavigateNext}
          disabled={!canNavigate}
          title={!canNavigate ? 'Finish all eight Product Brief lines first.' : undefined}
        >
          {START_LABELS[next]}
        </button>
      )}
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
  readonly webMode?: boolean;
}) => {
  useLayoutEffect(() => {
    const workspace = document.querySelector<HTMLElement>('.arena-workspace');
    if (workspace !== null) {
      workspace.scrollTop = 0;
      workspace.scrollLeft = 0;
    }
  }, [arena]);

  const content =
    arena === 'Brainstorm' ? (
      <BrainstormWorkspace brainstorm={brainstorm} webMode={webMode} />
    ) : arena === 'System' ? (
      <SystemGraphWorkspace session={system} onReopenBrainstorm={onReopenBrainstorm} />
    ) : arena === 'Design' ? (
      <DesignWorkspace session={design} />
    ) : arena === 'Product' ? (
      <ProductWorkspace session={product} />
    ) : (
      <ExportWorkspace session={exportSession} />
    );
  const planDecisions = brainstorm.getSnapshot().payload.decisions;
  const canNavigate =
    arena !== 'Brainstorm' ||
    (planDecisions.length > 0 &&
      planDecisions.every(
        (decision) => decision.value.trim() !== '' && decision.status === 'Confirmed',
      ));

  return (
    <main
      className={`arena-workspace ${arena.toLowerCase()}-arena-workspace`}
      data-arena={arena}
      aria-label={`${arenaLabel(arena)} workspace`}
    >
      {content}
      <StageFooter arena={arena} onNavigateNext={onNavigateNext} canNavigate={canNavigate} />
    </main>
  );
};
