import {
  ChevronDown,
  CircleCheck,
  CircleDashed,
  CircleX,
  FileCode,
  GitCompare,
  LoaderCircle,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Mark, Orbit } from '../atelier/Atelier';

/*
 * Beautiful UI provenance: adapted from the official beautifului.dev patterns
 * for Thinking, Streaming Text, Tool Chips, Task Rows, Prompt Bar,
 * Recommendation Card, Context Cards, Diff Table, and Approval Card. The
 * source catalog is https://beautifului.dev/#thinking-state and its adjacent
 * anchored patterns. VPP keeps the interaction language and replaces demo
 * state/Tailwind with typed Product Pal state and the Atelier tokens: the
 * tool chips and task rows are one work log; the recommendation, approval
 * and diff are one proposal card.
 */
export type ProductPalToolState = 'running' | 'completed' | 'failed';

export interface ProductPalToolActivityModel {
  readonly id: string;
  readonly label: string;
  readonly technicalName: string;
  readonly state: ProductPalToolState;
  readonly detail?: string;
}

const TOOL_OUTCOMES: Readonly<Record<string, Readonly<Record<ProductPalToolState, string>>>> = {
  inspect_workspace: {
    running: 'Inspecting workspace',
    completed: 'Inspected workspace',
    failed: 'Could not inspect workspace',
  },
  inspect_selection: {
    running: 'Inspecting selection',
    completed: 'Inspected selection',
    failed: 'Could not inspect selection',
  },
  brainstorm_update: {
    running: 'Updating product brief',
    completed: 'Updated product brief',
    failed: 'Could not update product brief',
  },
  brainstorm_record: {
    running: 'Adding to the plan',
    completed: 'Added to the plan',
    failed: 'Could not add to the plan',
  },
  brainstorm_revise: {
    running: 'Revising the plan',
    completed: 'Revised the plan',
    failed: 'Could not revise the plan',
  },
  system_review: {
    running: 'Checking parts against the plan',
    completed: 'Checked parts against the plan',
    failed: 'Could not check parts against the plan',
  },
  'apply-working-operation': {
    running: 'Updating workspace',
    completed: 'Updated workspace',
    failed: 'Could not update workspace',
  },
  system_patch: {
    running: 'Updating structure',
    completed: 'Updated structure',
    failed: 'Could not update structure',
  },
  system_connect: {
    running: 'Connecting components',
    completed: 'Connected components',
    failed: 'Could not connect components',
  },
  system_remove: {
    running: 'Removing component',
    completed: 'Removed component',
    failed: 'Could not remove component',
  },
  'system.compose-architecture': {
    running: 'Composing architecture',
    completed: 'Composed architecture',
    failed: 'Could not compose architecture',
  },
  'system.update-element': {
    running: 'Updating structure',
    completed: 'Updated structure',
    failed: 'Could not update structure',
  },
  'system.explain-element': {
    running: 'Inspecting structure',
    completed: 'Explained structure',
    failed: 'Could not explain structure',
  },
  design_patch: {
    running: 'Updating design',
    completed: 'Updated design',
    failed: 'Could not update design',
  },
  design_create: {
    running: 'Creating design item',
    completed: 'Created design item',
    failed: 'Could not create design item',
  },
  design_remove: {
    running: 'Removing design item',
    completed: 'Removed design item',
    failed: 'Could not remove design item',
  },
  prototype_patch: {
    running: 'Updating prototype',
    completed: 'Updated prototype',
    failed: 'Could not update prototype',
  },
  prototype_inspect: {
    running: 'Checking prototype',
    completed: 'Checked prototype',
    failed: 'Could not check prototype',
  },
  prototype_browser: {
    running: 'Looking at the running app',
    completed: 'Looked at the running app',
    failed: 'Could not look at the running app',
  },
  prototype_run: {
    running: 'Running prototype checks',
    completed: 'Ran prototype checks',
    failed: 'Prototype checks failed',
  },
  export_configure: {
    running: 'Preparing export',
    completed: 'Prepared export',
    failed: 'Could not prepare export',
  },
  reopen_brainstorm: {
    running: 'Reopening Product Brief',
    completed: 'Reopened Product Brief',
    failed: 'Could not reopen Product Brief',
  },
  navigate_arena: {
    running: 'Opening next step',
    completed: 'Opened next step',
    failed: 'Could not open next step',
  },
};

export const productPalToolLabel = (toolName: string, state: ProductPalToolState): string =>
  TOOL_OUTCOMES[toolName]?.[state] ??
  (state === 'running' ? 'Working' : state === 'completed' ? 'Completed work' : 'Needs attention');

const stateLabel = (state: ProductPalToolState): string =>
  state === 'running' ? 'In progress' : state === 'completed' ? 'Done' : 'Needs attention';

const stateIcon = (state: ProductPalToolState): LucideIcon =>
  state === 'completed' ? CircleCheck : state === 'failed' ? CircleX : LoaderCircle;

/**
 * Pal's live status, stated once in its header: "Ready", or what it is doing.
 */
export const ProductPalThinking = ({
  label,
  active,
  arena,
}: {
  readonly label: string;
  readonly active: boolean;
  readonly arena?: string;
}) => (
  <p
    className="pal-thinking-state pal-status-line"
    role="status"
    aria-live="polite"
    data-state={active ? 'running' : 'ready'}
  >
    <span className="pal-status-text">{active ? label : 'Ready'}</span>
    {arena === undefined ? null : <span className="pal-status-arena"> · {arena}</span>}
  </p>
);

export const ProductPalActivity = ProductPalThinking;

/**
 * What Pal is grounded in, stated once, as a quiet line. When the line is too
 * narrow, the trailing items drop out whole (the wrap is drawn below the
 * line's height) and a single item too long for the line ends in an
 * ellipsis: a word is never cut mid-way. Screen readers get every item.
 */
export const ProductPalContext = ({
  items,
}: {
  readonly title?: string;
  readonly items: readonly {
    readonly label: string;
    readonly value?: string;
    readonly icon?: ReactNode;
    readonly strong?: boolean;
  }[];
}) => (
  <p className="pal-context-line" aria-label="Current context">
    {items.map((item, index) => (
      <span
        key={`${item.label}-${index}`}
        className={item.strong === true ? 'pal-context-item is-strong' : 'pal-context-item'}
      >
        {item.icon}
        <span className="pal-context-label">
          {item.value === undefined ? item.label : `${item.label} ${item.value}`}
        </span>
      </span>
    ))}
  </p>
);

/**
 * The work log: one list of what Pal dispatched and how it resolved. Each row
 * opens to its technical name.
 */
export const ProductPalToolChips = ({
  tools,
  compact = false,
}: {
  readonly tools: readonly ProductPalToolActivityModel[];
  readonly compact?: boolean;
}) => {
  if (tools.length === 0) return null;
  const done = tools.filter((tool) => tool.state === 'completed').length;
  return (
    <section
      className={`pal-tool-activity pal-work-log ${compact ? 'is-compact' : ''}`}
      aria-label="Product Pal work"
    >
      <p className="overline pal-work-log-title">
        Work · {done} of {tools.length}
      </p>
      <ol className="pal-tool-chips">
        {tools.map((tool) => {
          const Icon = stateIcon(tool.state);
          const label = productPalToolLabel(tool.technicalName, tool.state);
          return (
            <li key={tool.id}>
              <details className={`pal-tool-chip tool-${tool.state}`} data-state={tool.state}>
                <summary>
                  <Icon
                    className={
                      tool.state === 'running'
                        ? 'pal-tool-chip-icon is-spinning'
                        : 'pal-tool-chip-icon'
                    }
                    size={14}
                    aria-hidden="true"
                  />
                  <strong className="pal-tool-chip-label">{label}</strong>
                  <span className="screen-reader-only">{stateLabel(tool.state)}</span>
                  <span className="pal-tool-chip-name">{tool.technicalName}</span>
                  <ChevronDown className="pal-tool-chip-chevron" size={12} aria-hidden="true" />
                </summary>
                <div className="pal-tool-chip-detail">
                  <span>tool</span>
                  <code>{tool.technicalName}</code>
                  {tool.detail === undefined || tool.detail === tool.technicalName ? null : (
                    <code className="pal-tool-chip-extra">{tool.detail}</code>
                  )}
                </div>
              </details>
            </li>
          );
        })}
      </ol>
    </section>
  );
};

export const ProductPalToolActivity = ProductPalToolChips;

/** Queued work, shown in the same log language. */
export const ProductPalTaskProgress = ({
  tasks,
}: {
  readonly tasks: readonly ProductPalToolActivityModel[];
}) =>
  tasks.length === 0 ? null : (
    <ol className="pal-task-progress" aria-label="Product Pal progress">
      {tasks.map((task) => (
        <li key={task.id} data-state={task.state}>
          <CircleDashed size={14} aria-hidden="true" />
          {productPalToolLabel(task.technicalName, task.state)}
        </li>
      ))}
    </ol>
  );

export const ProductPalStreamingText = ({
  children,
  streaming,
}: {
  readonly children: ReactNode;
  readonly streaming: boolean;
}) => (
  <div
    className={streaming ? 'pal-streaming-text is-streaming' : 'pal-streaming-text'}
    data-streaming={streaming}
  >
    <div className="pal-streaming-content">{children}</div>
  </div>
);

export const ProductPalPromptBar = ({
  children,
  disabled,
  turnActive,
}: {
  readonly children: ReactNode;
  readonly disabled: boolean;
  readonly turnActive: boolean;
}) => (
  <section
    className={`pal-prompt-bar ${disabled ? 'is-disabled' : ''}`}
    aria-label="Product Pal message"
    aria-busy={turnActive}
    data-state={turnActive ? 'working' : disabled ? 'disabled' : 'ready'}
  >
    {children}
  </section>
);

/** The orbit header glyph, exported for the rail. */
export const ProductPalOrbit = Orbit;

/** Changed lines only: the shared head and tail are trimmed away. */
export const changedLines = (
  before: string,
  after: string,
): { readonly removed: readonly string[]; readonly added: readonly string[] } => {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end += 1;
  return { removed: a.slice(start, a.length - end), added: b.slice(start, b.length - end) };
};

const DiffLines = ({
  lines,
  sign,
  label,
}: {
  readonly lines: readonly string[];
  readonly sign: 'removed' | 'added';
  readonly label: string;
}) => (
  <pre className={`pal-diff-lines pal-diff-${sign}`} role="group" aria-label={label}>
    {lines.map((line, index) => (
      <span key={index} className="pal-diff-line">
        {line}
        {index < lines.length - 1 ? '\n' : null}
      </span>
    ))}
  </pre>
);

/** Before and after, as the lines that change. */
export const ProductPalChangePreview = ({
  path,
  before,
  after,
}: {
  readonly path: string;
  readonly before: string;
  readonly after: string;
}) => {
  const { removed, added } = changedLines(before, after);
  return (
    <div className="pal-diff-table" role="group" aria-label="Change preview">
      <div className="pal-diff-meta">
        <FileCode size={13} aria-hidden="true" />
        <code className="pal-diff-path">{path}</code>
        <span className="pal-diff-count">
          +{added.length} −{removed.length}
        </span>
      </div>
      <DiffLines lines={removed} sign="removed" label="Before change" />
      <DiffLines lines={added} sign="added" label="After change" />
    </div>
  );
};

/**
 * A proposal, drawn proposed: hatched head, dashed rule, "Not applied yet".
 * Nothing changes until the person applies it.
 */
export const ProductPalApproval = ({
  summary,
  preview,
  busy = false,
  onApprove,
  onDismiss,
}: {
  readonly summary: string;
  readonly preview?: ReactNode;
  readonly busy?: boolean;
  readonly onApprove?: () => void;
  readonly onDismiss?: () => void;
}) => (
  <section
    className="pal-approval-card pal-proposal"
    aria-label="Review change"
    data-state="pending"
  >
    <div className="pal-card-heading">
      <GitCompare size={14} aria-hidden="true" />
      <span className="overline">Proposed change</span>
      <span className="chip pal-proposal-chip">
        <Mark kind="unresolved" r={4.5} />
        Not applied yet
      </span>
    </div>
    <p className="pal-proposal-summary">{summary}</p>
    {preview}
    <p className="pal-proposal-note">
      <ShieldCheck size={13} aria-hidden="true" />
      Nothing changes until you apply it.
    </p>
    {onApprove === undefined && onDismiss === undefined ? null : (
      <div className="pal-card-actions">
        {onApprove === undefined ? null : (
          <button
            className="button button-accent button-sm"
            type="button"
            onClick={onApprove}
            disabled={busy}
          >
            {busy ? (
              <LoaderCircle className="is-spinning" aria-hidden="true" />
            ) : (
              <CircleCheck aria-hidden="true" />
            )}
            Apply change
          </button>
        )}
        {onDismiss === undefined ? null : (
          <button className="button button-quiet button-sm" type="button" onClick={onDismiss}>
            Keep reviewing
          </button>
        )}
      </div>
    )}
  </section>
);
