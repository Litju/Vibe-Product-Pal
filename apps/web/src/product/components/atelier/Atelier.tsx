'use client';

import {
  createContext,
  useContext,
  type ButtonHTMLAttributes,
  type ReactNode,
  type SVGProps,
} from 'react';
import { createPortal } from 'react-dom';
import { LoaderCircle } from 'lucide-react';

/*
 * Atelier primitives: the marks, glyphs and slots every surface shares.
 * Geometry follows design/redesign/generator/lib/base.mjs exactly.
 */

export const ROMAN = ['I', 'II', 'III', 'IV', 'V'] as const;
export const ROMAN_LOWER = ['i.', 'ii.', 'iii.', 'iv.', 'v.', 'vi.', 'vii.', 'viii.'] as const;

const VELLUM = '#f6f1e7';
const ACCENT_INK = '#0b0a09';
const INK2 = '#bfb7ab';
const INK3 = '#9d958a';
const INK4 = '#5f5a53';
const LINE3 = 'rgba(236,228,216,0.22)';

/**
 * Monochrome semantic marks — shape carries meaning, never hue.
 *   confirmed ● sealed · unresolved ◌ dashed · open ○ ring
 *   rejected ⊘ slashed · saving ◐ half · current ◉ ringed
 */
export type MarkKind = 'confirmed' | 'unresolved' | 'open' | 'rejected' | 'saving' | 'current';

export const Mark = ({
  kind,
  r = 5,
  onLight = false,
  className,
}: {
  readonly kind: MarkKind;
  readonly r?: number;
  readonly onLight?: boolean;
  readonly className?: string;
}) => {
  const size = (r + 3) * 2;
  const c = r + 3;
  const ink = onLight ? ACCENT_INK : VELLUM;
  let body: ReactNode;
  switch (kind) {
    case 'confirmed':
      body = (
        <>
          <circle cx={c} cy={c} r={r} fill={ink} />
          {r >= 5 ? (
            <path
              d={`M${c - r * 0.45} ${c + 0.1}l${r * 0.3} ${r * 0.32} ${r * 0.6}-${r * 0.68}`}
              fill="none"
              stroke={onLight ? VELLUM : ACCENT_INK}
              strokeWidth={Math.max(1.2, r * 0.26)}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : null}
        </>
      );
      break;
    case 'saving':
      body = (
        <>
          <circle cx={c} cy={c} r={r - 0.5} fill="none" stroke={INK2} strokeWidth={1.1} />
          <path
            d={`M${c} ${c - r + 0.5}A${r - 0.5} ${r - 0.5} 0 0 1 ${c} ${c + r - 0.5}Z`}
            fill={INK2}
          />
        </>
      );
      break;
    case 'unresolved':
      body = (
        <circle
          cx={c}
          cy={c}
          r={r - 0.5}
          fill="none"
          stroke={INK2}
          strokeWidth={1.1}
          strokeDasharray="2 1.6"
        />
      );
      break;
    case 'rejected':
      body = (
        <>
          <circle cx={c} cy={c} r={r - 0.5} fill="none" stroke={INK3} strokeWidth={1.1} />
          <line
            x1={c - r * 0.62}
            y1={c + r * 0.62}
            x2={c + r * 0.62}
            y2={c - r * 0.62}
            stroke={INK3}
            strokeWidth={1.1}
          />
        </>
      );
      break;
    case 'current':
      body = (
        <>
          <circle cx={c} cy={c} r={r + 2.5} fill="none" stroke={VELLUM} strokeOpacity={0.45} />
          <circle cx={c} cy={c} r={r - 1} fill={VELLUM} />
        </>
      );
      break;
    default:
      body = <circle cx={c} cy={c} r={r - 0.5} fill="none" stroke={INK4} strokeWidth={1.1} />;
  }
  return (
    <svg
      className={className === undefined ? 'mark' : `mark ${className}`}
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden="true"
      data-mark={kind}
    >
      {body}
    </svg>
  );
};

/** The orbit: Product Pal’s glyph, and every wait. */
export const Orbit = ({
  r = 11,
  state = 'ready',
  className,
  dot: dotRadius,
  quietRing = false,
}: {
  readonly r?: number;
  readonly state?: 'ready' | 'thinking' | 'unavailable';
  readonly className?: string;
  /** The travelling dot's radius; by default it scales with the orbit. */
  readonly dot?: number;
  /** Keep the resting ring while thinking (large waits, where the dot says enough). */
  readonly quietRing?: boolean;
}) => {
  const size = Math.ceil(r * 2 + 8);
  const c = size / 2;
  const dot = dotRadius ?? Math.max(1.6, r * 0.22);
  const off = state === 'unavailable';
  return (
    <svg
      className={className === undefined ? 'orbit' : `orbit ${className}`}
      data-state={state}
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden="true"
    >
      <circle
        cx={c}
        cy={c}
        r={r}
        fill="none"
        stroke={off ? INK4 : state === 'thinking' && !quietRing ? INK3 : LINE3}
      />
      <circle cx={c} cy={c} r={r * 0.34} fill={off ? INK4 : INK2} />
      <g className="orbit-dot">
        <circle cx={c + r * 0.7071} cy={c - r * 0.7071} r={dot} fill={VELLUM} />
      </g>
      {off ? (
        <line
          x1={c - r * 0.82}
          y1={c + r * 0.82}
          x2={c + r * 0.82}
          y2={c - r * 0.82}
          stroke={INK3}
        />
      ) : null}
    </svg>
  );
};

export type RosetteState = 'confirmed' | 'unresolved' | 'open' | 'rejected' | 'active';

/** Eight segments — one per brief line — filled as lines are sealed. */
export const Rosette = ({
  states,
  r,
  count,
  inner = 0.64,
  label = true,
  className,
}: {
  readonly states: readonly RosetteState[];
  readonly r: number;
  readonly count?: number;
  readonly inner?: number;
  readonly label?: boolean;
  readonly className?: string;
}) => {
  const size = r * 2 + 4;
  const c = size / 2;
  const n = states.length;
  const gap = 0.09;
  const ir = r * inner;
  const pt = (radius: number, angle: number) =>
    `${(c + radius * Math.cos(angle)).toFixed(2)} ${(c + radius * Math.sin(angle)).toFixed(2)}`;
  const shown = count ?? states.filter((state) => state === 'confirmed').length;
  return (
    <svg
      className={className === undefined ? 'rosette' : `rosette ${className}`}
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden="true"
    >
      <defs>
        <pattern
          id={`rosette-hatch-${r}`}
          width="5"
          height="5"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <line
            x1="0"
            y1="0"
            x2="0"
            y2="5"
            stroke="#eee8de"
            strokeOpacity="0.34"
            strokeWidth="1.2"
          />
        </pattern>
      </defs>
      {states.map((state, index) => {
        const a0 = -Math.PI / 2 + (index / n) * Math.PI * 2 + gap / 2;
        const a1 = -Math.PI / 2 + ((index + 1) / n) * Math.PI * 2 - gap / 2;
        const d = `M${pt(r, a0)}A${r} ${r} 0 0 1 ${pt(r, a1)}L${pt(ir, a1)}A${ir} ${ir} 0 0 0 ${pt(ir, a0)}Z`;
        const props: SVGProps<SVGPathElement> =
          state === 'confirmed'
            ? { fill: VELLUM }
            : state === 'rejected'
              ? { fill: `url(#rosette-hatch-${r})`, stroke: INK4, strokeWidth: 0.8 }
              : state === 'active'
                ? { fill: 'none', stroke: VELLUM, strokeWidth: 1.2, strokeDasharray: '2 2' }
                : state === 'unresolved'
                  ? { fill: 'none', stroke: INK2, strokeWidth: 0.9, strokeDasharray: '2 1.6' }
                  : { fill: 'none', stroke: INK4, strokeWidth: 0.9 };
        return <path key={index} d={d} {...props} />;
      })}
      {label ? (
        <>
          <text
            x={c}
            y={c + r * 0.06}
            textAnchor="middle"
            className="rosette-count"
            style={{ fontSize: r * 0.62 }}
          >
            {shown}
          </text>
          <text
            x={c}
            y={c + r * 0.4}
            textAnchor="middle"
            className="rosette-of"
            style={{ fontSize: Math.max(9, r * 0.2) }}
          >
            of {n}
          </text>
        </>
      ) : null}
    </svg>
  );
};

/** The mark: a lit tile holding an orbit — the same orbit Product Pal wears. */
export const BrandMark = ({ size = 28 }: { readonly size?: number }) => (
  <svg className="brand-mark" width={size} height={size} viewBox="0 0 28 28" aria-hidden="true">
    <circle cx="14" cy="14" r="7.5" fill="none" stroke={VELLUM} strokeWidth="1.3" />
    <circle cx="14" cy="14" r="2.6" fill={INK2} />
    <circle cx="19.3" cy="8.7" r="2" fill={VELLUM} />
  </svg>
);

export const Spinner = ({
  size = 14,
  className,
}: {
  readonly size?: number;
  readonly className?: string;
}) => (
  <LoaderCircle
    className={className === undefined ? 'is-spinning spinner' : `is-spinning spinner ${className}`}
    size={size}
    strokeWidth={1.5}
    aria-hidden="true"
  />
);

/* ------------------------------------------------------------ segmented */
export const Segmented = <T extends string>({
  items,
  value,
  onChange,
  label,
  className,
}: {
  readonly items: readonly {
    readonly value: T;
    readonly label: string;
    readonly icon?: ReactNode;
    readonly count?: number;
    readonly ariaLabel?: string;
  }[];
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly label: string;
  readonly className?: string;
}) => (
  <div
    className={className === undefined ? 'segmented' : `segmented ${className}`}
    role="group"
    aria-label={label}
  >
    {items.map((item) => (
      <button
        key={item.value}
        type="button"
        aria-pressed={item.value === value}
        aria-label={item.ariaLabel}
        onClick={() => onChange(item.value)}
      >
        {item.icon}
        {item.label}
        {item.count === undefined ? null : <span className="segmented-count">{item.count}</span>}
      </button>
    ))}
  </div>
);

/* ------------------------------------------------------------ stage bar */
/**
 * The single progression bar under every artifact. The arena workspace owns
 * the bar and its primary (the next step); each arena fills the status on the
 * left and its own actions before the primary through these slots.
 */
export interface StageSlots {
  readonly status: HTMLElement | null;
  readonly actions: HTMLElement | null;
}

export const StageSlotContext = createContext<StageSlots>({ status: null, actions: null });

export const StageStatus = ({ children }: { readonly children: ReactNode }) => {
  const { status } = useContext(StageSlotContext);
  return status === null ? null : createPortal(children, status);
};

export const StageActions = ({ children }: { readonly children: ReactNode }) => {
  const { actions } = useContext(StageSlotContext);
  return actions === null ? null : createPortal(children, actions);
};

export type StageMark = MarkKind | 'spinner';

/** Where things stand, in words — never a bare spinner. */
export const StageLine = ({
  mark,
  text,
  revision,
}: {
  readonly mark?: StageMark;
  readonly text: string;
  readonly revision?: string;
}) => (
  <span className="stage-line" role="status" aria-live="polite">
    {mark === undefined ? null : mark === 'spinner' ? (
      <Spinner size={14} />
    ) : (
      <Mark kind={mark} r={5} />
    )}
    <span className="stage-line-text">{text}</span>
    {revision === undefined ? null : <span className="stage-line-revision">{revision}</span>}
  </span>
);

/** Map a session's last outcome to the stage bar's status line. */
export const stageStatusFrom = (
  lastOutcome: string,
  lastError: string | null,
): { readonly mark: StageMark; readonly text: string } => {
  if (lastError !== null && lastError.trim() !== '')
    return { mark: 'unresolved', text: lastError.replace(/^[A-Z0-9_]+:\s*/u, '') };
  const outcome = lastOutcome.trim();
  if (outcome.endsWith('…')) return { mark: 'spinner', text: outcome };
  if (outcome === '' || outcome === 'Ready.' || outcome === 'Change saved.')
    return { mark: 'confirmed', text: 'All changes saved' };
  if (outcome === 'Nothing changed.') return { mark: 'open', text: 'Nothing changed' };
  return { mark: 'confirmed', text: outcome.replace(/\.$/u, '') };
};

/* ------------------------------------------------------------ buttons */
export const Button = ({
  kind = 'secondary',
  size = 'md',
  icon,
  iconRight,
  children,
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  readonly kind?: 'primary' | 'secondary' | 'quiet' | 'danger';
  readonly size?: 'sm' | 'md' | 'lg';
  readonly icon?: ReactNode;
  readonly iconRight?: ReactNode;
}) => (
  <button
    type="button"
    {...props}
    className={[
      'button',
      kind === 'primary'
        ? 'button-accent'
        : kind === 'quiet'
          ? 'button-quiet'
          : kind === 'danger'
            ? 'button-danger'
            : '',
      size === 'sm' ? 'button-sm' : size === 'lg' ? 'button-lg' : '',
      className ?? '',
    ]
      .filter(Boolean)
      .join(' ')}
  >
    {icon}
    {children}
    {iconRight}
  </button>
);

/** "r9" for the accepted snapshot an arena currently stands on, or null. */
export const acceptedRevisionLabel = (
  project:
    | {
        readonly arenas?: Readonly<
          Record<
            string,
            {
              readonly currentAcceptedSnapshotId?: string;
              readonly acceptedSnapshots: readonly {
                readonly id: string;
                readonly sourceWorkingRevision: number;
              }[];
            }
          >
        >;
      }
    | undefined,
  arena: string,
): string | null => {
  const state = project?.arenas?.[arena];
  const snapshot = state?.acceptedSnapshots.find(
    (item) => item.id === state.currentAcceptedSnapshotId,
  );
  return snapshot === undefined ? null : `r${snapshot.sourceWorkingRevision}`;
};

/** Absolutely placed, measured from the centre of a well (x) and its top (y). */
export const at = (
  dx: number,
  y: number,
  extra: React.CSSProperties = {},
): React.CSSProperties => ({
  position: 'absolute',
  left: `calc(50% + ${dx}px)`,
  top: y,
  ...extra,
});
