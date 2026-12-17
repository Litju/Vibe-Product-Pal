import { useRef, type KeyboardEvent } from 'react';
import { ROMAN } from './atelier/Atelier';

export const PRESENTATION_ARENAS = ['Brainstorm', 'System', 'Design', 'Product', 'Export'] as const;

export type PresentationArena = (typeof PRESENTATION_ARENAS)[number];

/** Keep persisted arena ids stable while showing plain-language step names. */
export const ARENA_LABELS: Readonly<Record<PresentationArena, string>> = {
  Brainstorm: 'Plan',
  System: 'Structure',
  Design: 'Design',
  Product: 'Preview',
  Export: 'Export',
};

export const arenaLabel = (arena: PresentationArena): string => ARENA_LABELS[arena];

/**
 * Product Pal's share of the studio, as percentages of the shell width.
 * Plan gives the conversation the major golden share (1440 → 890 px); every
 * later step puts Pal in the margin (1440 → 384 px, Design 360 px).
 */
export const PRODUCT_PAL_WIDTH_BOUNDS: Readonly<
  Record<
    PresentationArena,
    { readonly min: number; readonly max: number; readonly initial: number }
  >
> = {
  Brainstorm: { min: 50, max: 70, initial: 61.8 },
  System: { min: 24, max: 35, initial: 26.667 },
  Design: { min: 22, max: 35, initial: 25 },
  Product: { min: 24, max: 35, initial: 26.667 },
  Export: { min: 24, max: 35, initial: 26.667 },
};

type StepState = 'active' | 'accepted' | 'frontier' | 'locked';

/** The sealed badge on an accepted step. */
const SealedBadge = () => (
  <svg className="journey-step-seal" width="11" height="11" viewBox="0 0 11 11" aria-hidden="true">
    <circle cx="5.5" cy="5.5" r="4.2" fill="#bfb7ab" stroke="#100f0e" strokeWidth="1.5" />
    <path
      d="M3.6 5.4l1.3 1.3 2.4-2.6"
      fill="none"
      stroke="#100f0e"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/**
 * The journey: I Plan — II Structure — III Design — IV Preview — V Export.
 * The rule between steps is drawn solid as each step is accepted; a step
 * ahead of the frontier is a dashed ring that cannot be entered.
 */
export const ArenaIconRail = ({
  activeArena,
  availableArena,
  onSelect,
  orientation = 'horizontal',
  variant = 'full',
}: {
  readonly activeArena: PresentationArena;
  readonly availableArena: PresentationArena;
  readonly onSelect: (arena: PresentationArena) => void;
  /** Retained for callers; the journey is always laid out as a row now. */
  readonly orientation?: 'vertical' | 'horizontal';
  /** `compact` shows only the active step's name (medium and narrow widths). */
  readonly variant?: 'full' | 'compact';
}) => {
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const availableIndex = PRESENTATION_ARENAS.indexOf(availableArena);
  const moveFocus = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = index;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight')
      next = (index + 1) % PRESENTATION_ARENAS.length;
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft')
      next = (index - 1 + PRESENTATION_ARENAS.length) % PRESENTATION_ARENAS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = PRESENTATION_ARENAS.length - 1;
    else return;
    event.preventDefault();
    buttons.current[next]?.focus();
  };

  return (
    <nav
      className="arena-icon-rail journey-stepper"
      data-orientation={orientation}
      data-variant={variant}
      aria-label="Project steps"
    >
      <ol>
        {PRESENTATION_ARENAS.map((arena, index) => {
          const locked = index > availableIndex;
          const state: StepState =
            arena === activeArena
              ? 'active'
              : index < availableIndex
                ? 'accepted'
                : index === availableIndex
                  ? 'frontier'
                  : 'locked';
          return (
            <li key={arena}>
              <button
                ref={(node) => {
                  buttons.current[index] = node;
                }}
                type="button"
                className="arena-icon journey-step"
                data-arena={arena}
                data-state={state}
                data-accepted={index < availableIndex ? 'true' : undefined}
                aria-current={arena === activeArena ? 'page' : undefined}
                aria-disabled={locked}
                disabled={locked}
                onClick={() => {
                  if (!locked) onSelect(arena);
                }}
                onKeyDown={(event) => moveFocus(event, index)}
              >
                <span className="journey-step-number" aria-hidden="true">
                  {ROMAN[index]}
                  {state === 'accepted' ? <SealedBadge /> : null}
                </span>
                <span className="journey-step-name">{arenaLabel(arena)}</span>
              </button>
              {index < PRESENTATION_ARENAS.length - 1 ? (
                <span
                  className="journey-rule"
                  data-solid={index < availableIndex ? 'true' : undefined}
                  aria-hidden="true"
                />
              ) : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
};
