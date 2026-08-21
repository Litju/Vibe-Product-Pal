import {
  CheckCircle2,
  ChevronDown,
  CircleDashed,
  FileDiff,
  Lightbulb,
  LoaderCircle,
  PanelsTopLeft,
  ShieldCheck,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { ReactNode } from 'react';

/*
 * Beautiful UI provenance: adapted from the official beautifului.dev patterns
 * for Thinking, Streaming Text, Tool Chips, Task Rows, Prompt Bar,
 * Recommendation Card, Context Cards, Diff Table, and Approval Card. The
 * source catalog is https://beautifului.dev/#thinking-state and its adjacent
 * anchored patterns. VPP keeps the interaction language and replaces demo
 * state/Tailwind with typed Product Pal state and the existing CSS tokens.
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

const stateIcon = (state: ProductPalToolState) =>
  state === 'completed' ? CheckCircle2 : state === 'failed' ? XCircle : LoaderCircle;

export const ProductPalThinking = ({
  label,
  active,
}: {
  readonly label: string;
  readonly active: boolean;
}) => (
  <section
    className="pal-thinking-state"
    role="status"
    aria-live="polite"
    data-state={active ? 'running' : 'ready'}
  >
    {/* Grounding is stated once. Idle needs one word, not three restatements
        of the same fact (AI-UX-001). */}
    <span className="pal-thinking-orbit" aria-hidden="true" />
    {active ? (
      <>
        <span className="pal-card-kicker">Thinking</span>
        <strong className="pal-thinking-copy">{label}</strong>
      </>
    ) : (
      <span className="pal-thinking-copy">Ready</span>
    )}
  </section>
);

export const ProductPalActivity = ProductPalThinking;

export const ProductPalContext = ({
  title,
  items,
}: {
  readonly title: string;
  readonly items: readonly { readonly label: string; readonly value: string }[];
}) => (
  <section className="pal-context-card" aria-label="Current context">
    <div className="pal-card-heading">
      <span className="pal-card-kicker">Current context</span>
      <PanelsTopLeft size={13} aria-hidden="true" />
    </div>
    <strong>{title}</strong>
    <dl>
      {items.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  </section>
);

export const ProductPalToolChips = ({
  tools,
  compact = false,
}: {
  readonly tools: readonly ProductPalToolActivityModel[];
  readonly compact?: boolean;
}) =>
  tools.length === 0 ? null : (
    <section
      className={`pal-tool-activity ${compact ? 'is-compact' : ''}`}
      aria-label="Assistant work"
    >
      <div className="pal-card-heading">
        <span className="pal-card-kicker">Working on</span>
        <span className="pal-card-count">
          <Wrench size={12} aria-hidden="true" />
          {tools.length}
        </span>
      </div>
      <div className="pal-tool-chips">
        {tools.map((tool) => {
          const Icon = stateIcon(tool.state);
          const label = productPalToolLabel(tool.technicalName, tool.state);
          return (
            <details
              className={`pal-tool-chip tool-${tool.state}`}
              data-state={tool.state}
              key={tool.id}
            >
              <summary>
                <span className="pal-tool-chip-icon">
                  <Icon
                    size={13}
                    aria-hidden="true"
                    className={tool.state === 'running' ? 'is-spinning' : ''}
                  />
                </span>
                <span className="pal-tool-chip-copy">
                  <strong>{label}</strong>
                  <small>{stateLabel(tool.state)}</small>
                  <ChevronDown className="pal-tool-chip-chevron" size={13} aria-hidden="true" />
                </span>
              </summary>
              <div className="pal-tool-chip-detail">
                <span>Technical detail</span>
                <code>{tool.technicalName}</code>
                {tool.detail === undefined || tool.detail === tool.technicalName ? null : (
                  <span>{tool.detail}</span>
                )}
              </div>
            </details>
          );
        })}
      </div>
    </section>
  );

export const ProductPalTaskProgress = ({
  tasks,
}: {
  readonly tasks: readonly ProductPalToolActivityModel[];
}) =>
  tasks.length === 0 ? null : (
    <section className="pal-task-progress" aria-label="Assistant progress">
      <div className="pal-card-heading">
        <span className="pal-card-kicker">Work stages</span>
        <CircleDashed size={13} aria-hidden="true" />
      </div>
      <ol>
        {tasks.map((task, index) => {
          const Icon = stateIcon(task.state);
          const label = productPalToolLabel(task.technicalName, task.state);
          return (
            <li className={`task-${task.state}`} data-state={task.state} key={`task-${task.id}`}>
              <span className="pal-task-index">{String(index + 1).padStart(2, '0')}</span>
              <span className="pal-task-status">
                <Icon
                  size={13}
                  aria-hidden="true"
                  className={task.state === 'running' ? 'is-spinning' : ''}
                />
              </span>
              <span className="pal-task-copy">
                <strong>{label}</strong>
                <small>{stateLabel(task.state)}</small>
              </span>
            </li>
          );
        })}
      </ol>
    </section>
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
    {streaming ? (
      <div className="pal-streaming-meta">
        <span className="pal-card-kicker">Replying</span>
        <span className="pal-live-mark">Live</span>
      </div>
    ) : null}
    <div className="pal-streaming-content">
      {children}
      {streaming ? <span className="pal-streaming-caret" aria-hidden="true" /> : null}
    </div>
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
    aria-label="Assistant message"
    aria-busy={turnActive}
    data-state={turnActive ? 'working' : disabled ? 'disabled' : 'ready'}
  >
    <div className="pal-prompt-bar-heading">
      <span className="pal-card-kicker">Message</span>
      <span className="pal-prompt-bar-hint">
        {turnActive ? 'Working in context' : 'Enter to send'}
      </span>
    </div>
    {children}
  </section>
);

export const ProductPalRecommendation = ({
  summary,
  onPreview,
}: {
  readonly summary: string;
  readonly onPreview?: () => void;
}) => (
  <section className="pal-recommendation-card" aria-label="Assistant suggestion">
    <div className="pal-card-heading">
      <span className="pal-card-kicker">Suggested next move</span>
      <Lightbulb size={13} aria-hidden="true" />
    </div>
    <div className="pal-recommendation-body">
      <span className="pal-recommendation-mark" aria-hidden="true">
        ↳
      </span>
      <p>{summary}</p>
    </div>
    {onPreview === undefined ? null : (
      <button className="text-button" type="button" onClick={onPreview}>
        Review suggestion
      </button>
    )}
  </section>
);

export const ProductPalApproval = ({
  summary,
  onApprove,
  onDismiss,
}: {
  readonly summary: string;
  readonly onApprove?: () => void;
  readonly onDismiss?: () => void;
}) => (
  <section className="pal-approval-card" aria-label="Review change" data-state="pending">
    <div className="pal-card-heading">
      <span className="pal-card-kicker">Review before applying</span>
      <ShieldCheck size={13} aria-hidden="true" />
    </div>
    <div className="pal-approval-intent">
      <span className="pal-approval-mark" aria-hidden="true">
        !
      </span>
      <p>{summary}</p>
    </div>
    {onApprove === undefined && onDismiss === undefined ? null : (
      <div className="pal-card-actions">
        {onApprove === undefined ? null : (
          <button className="button button-accent" type="button" onClick={onApprove}>
            Approve
          </button>
        )}
        {onDismiss === undefined ? null : (
          <button className="button button-quiet" type="button" onClick={onDismiss}>
            Keep reviewing
          </button>
        )}
      </div>
    )}
  </section>
);

export const ProductPalChangePreview = ({
  path,
  before,
  after,
}: {
  readonly path: string;
  readonly before: string;
  readonly after: string;
}) => (
  <section className="pal-diff-table" aria-label="Change preview">
    <div className="pal-card-heading">
      <span className="pal-card-kicker">Change preview</span>
      <FileDiff size={13} aria-hidden="true" />
    </div>
    <div className="pal-diff-meta">
      <code className="pal-diff-path">{path}</code>
      <span>Before / after</span>
    </div>
    <div className="pal-diff-columns" role="table" aria-label="Before and after change">
      <div role="rowgroup">
        <span className="pal-diff-column-heading" role="columnheader">
          Before
        </span>
        <pre role="cell" aria-label="Before change">
          {before}
        </pre>
      </div>
      <div role="rowgroup">
        <span className="pal-diff-column-heading" role="columnheader">
          After
        </span>
        <pre role="cell" aria-label="After change">
          {after}
        </pre>
      </div>
    </div>
  </section>
);

export const ProductPalToolActivity = ProductPalToolChips;
