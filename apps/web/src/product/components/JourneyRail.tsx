import { useRef, type KeyboardEvent } from 'react';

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

export const PRODUCT_PAL_WIDTH_BOUNDS: Readonly<
  Record<
    PresentationArena,
    { readonly min: number; readonly max: number; readonly initial: number }
  >
> = {
  Brainstorm: { min: 38, max: 42, initial: 40 },
  System: { min: 30, max: 35, initial: 33 },
  Design: { min: 25, max: 35, initial: 30 },
  Product: { min: 30, max: 35, initial: 33 },
  Export: { min: 30, max: 35, initial: 33 },
};

/** A readable step bar keeps the whole journey reachable without icon decoding. */
export const ArenaIconRail = ({
  activeArena,
  availableArena,
  onSelect,
  orientation = 'vertical',
}: {
  readonly activeArena: PresentationArena;
  readonly availableArena: PresentationArena;
  readonly onSelect: (arena: PresentationArena) => void;
  readonly orientation?: 'vertical' | 'horizontal';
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
    <nav className="arena-icon-rail" data-orientation={orientation} aria-label="Project steps">
      <ul>
        {PRESENTATION_ARENAS.map((arena, index) => {
          const locked = index > availableIndex;
          return (
            <li key={arena}>
              <button
                ref={(node) => {
                  buttons.current[index] = node;
                }}
                type="button"
                className="arena-icon"
                data-arena={arena}
                data-state={arena === activeArena ? 'active' : locked ? 'future' : 'reachable'}
                aria-current={arena === activeArena ? 'page' : undefined}
                aria-disabled={locked}
                disabled={locked}
                onClick={() => {
                  if (!locked) onSelect(arena);
                }}
                onKeyDown={(event) => moveFocus(event, index)}
              >
                <span className="journey-step-number" aria-hidden="true">
                  {index + 1}
                </span>
                <span className="journey-step-name">{arenaLabel(arena)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
};
