import {
  useLayoutEffect,
  useMemo,
  useEffect,
  useRef,
  useReducer,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type RefObject,
} from 'react';
import {
  AppWindow,
  ArrowDown,
  ArrowUp,
  CircleAlert,
  CircleStop,
  CornerDownLeft,
  FileCode,
  Frame,
  LoaderCircle,
  MousePointer2,
  Package,
  PackageCheck,
  PanelRightClose,
  PanelRightOpen,
  RotateCw,
  ScrollText,
  ShieldCheck,
  Workflow,
  X,
} from 'lucide-react';
import { acceptedRevisionLabel, Orbit } from './atelier/Atelier';
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAui,
  useAuiState,
  useExternalStoreRuntime,
  type ThreadMessageLike,
  type TextMessagePartComponent,
  type ToolCallMessagePartComponent,
} from '@assistant-ui/react';
import { Dialog } from '@base-ui/react/dialog';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { toast } from 'sonner';
import type {
  ProductPalConversationTurnV1,
  NormalizedRuntimeEvent,
  ProductPalSessionHandle,
  ProductPalTurnHandle,
  RuntimeStatusState,
} from '@vibeproductpal/contracts';
import type { ProductPalRecordTurnRequest } from '@vibeproductpal/contracts';
import {
  isExplainSystemElementRequest,
  isSystemOperation,
  isWorkingOperation,
} from '@vibeproductpal/domain';
import type { ProductPalRuntimeHarness } from '../product-pal-runtime';
import {
  BRAINSTORM_CATEGORIES,
  type BrainstormCategory,
  type BrainstormArenaSession,
} from '../studio/arena-sessions';
import { arenaLabel, type PresentationArena } from './JourneyRail';
import { planStatusFor, verificationHeadline } from '../studio/app-status';
import type { ProductSessionSnapshot } from '../studio/arena-sessions';
import { describeWorkspaceChanges, type ProposedFileChange } from '../studio/workspace-tree';
import type { SystemArenaSession } from '../studio/arena-sessions';
import type { DesignArenaSession } from '../studio/arena-sessions';
import type { ProductArenaSession } from '../studio/arena-sessions';
import type { ExportArenaSession } from '../studio/arena-sessions';
import { Conversation as AiElementsConversation } from './ai-elements/Conversation';
import { Response as AiElementsResponse } from './ai-elements/Response';
import {
  ProductPalApproval,
  ProductPalChangePreview,
  ProductPalContext,
  ProductPalPromptBar,
  ProductPalStreamingText,
  ProductPalThinking,
  ProductPalToolChips,
  productPalToolLabel,
  type ProductPalToolActivityModel,
} from './beautiful-ui/ProductPalPrimitives';
import { PromptInput, PromptInputActions, PromptInputTextarea } from './prompt-kit/PromptInput';

interface ConversationMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly state: 'complete' | 'streaming' | 'stopped' | 'failed';
  readonly turnId?: string;
  /** When the message was written, for the quiet time label beside Pal's name. */
  readonly at?: string;
}

const toolDetailFor = (toolName: string, payload: unknown): string => {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return toolName;
  const record = payload as Record<string, unknown>;
  if (typeof record.path === 'string') return record.path;
  return toolName;
};

const assistantMessageFor = (
  message: ConversationMessage,
  tools: readonly ProductPalToolActivityModel[],
): ThreadMessageLike => ({
  id: message.id,
  role: message.role,
  ...(message.at === undefined ? {} : { createdAt: new Date(message.at) }),
  content: [
    {
      type: 'text',
      text: message.text || (message.state === 'streaming' ? 'Responding…' : ''),
    },
    ...tools
      .filter((tool) => tool.id.startsWith(`${message.turnId ?? '__no-turn__'}:`))
      .map((tool) => ({
        type: 'tool-call' as const,
        toolCallId: tool.id,
        toolName: tool.technicalName,
        args: {},
        ...(tool.state === 'running'
          ? {}
          : {
              result: { state: tool.state },
              ...(tool.state === 'failed' ? { isError: true } : {}),
            }),
      })),
  ],
  ...(message.role === 'assistant'
    ? {
        status:
          message.state === 'streaming'
            ? { type: 'running' as const }
            : message.state === 'failed'
              ? { type: 'incomplete' as const, reason: 'error' as const }
              : message.state === 'stopped'
                ? { type: 'incomplete' as const, reason: 'cancelled' as const }
                : { type: 'complete' as const, reason: 'unknown' as const },
      }
    : {}),
});

const SAFE_STATUS: Readonly<Record<RuntimeStatusState, string>> = {
  available: 'Available',
  unavailable: 'Temporarily unavailable',
  'not-configured': 'Not ready',
  reconnecting: 'Reconnecting',
  degraded: 'Limited availability',
};

const safeFailure = 'The assistant could not finish. Nothing was changed.';

/**
 * Codes that mean "that particular call was wrong", not "the workspace is
 * broken".
 *
 * The assistant routinely gets one tool call wrong -- a parent that does not
 * exist, a stale revision -- and then fixes it on the next call. Those must not
 * take the rest of the turn down with them. Anything to do with storage really
 * is fatal, because later writes cannot be trusted after it.
 */
const RECOVERABLE_TOOL_ERROR =
  /INVALID_OPERATION|TARGET_NOT_FOUND|CONFLICT|MALFORMED|STALE|NOT_FOUND|UNKNOWN_FIELD|INVALID_VALUE/u;

export const isFatalToolError = (output: { readonly [key: string]: unknown } | null): boolean => {
  if (output === null) return true;
  if (output.recoverable === true) return false;
  const code = typeof output.code === 'string' ? output.code : '';
  return code === '' ? true : !RECOVERABLE_TOOL_ERROR.test(code);
};

/**
 * What to tell someone when a turn ends badly.
 *
 * Never claim nothing changed when canonical work was already committed during
 * the turn: a tool can succeed and the run still end badly, and telling someone
 * their work was discarded when it was saved is worse than the failure itself.
 */
export const turnFailureMessage = (committedRevision?: number): string =>
  committedRevision === undefined
    ? safeFailure
    : `The assistant did not finish, but your changes were saved (revision ${String(
        committedRevision,
      )}). Check the workspace before carrying on.`;

/**
 * One conversation persists across all five arenas, so the transcript is the
 * only unbounded list in the product. Below the threshold every message stays
 * in the DOM, which keeps find-in-page, screen-reader traversal and the
 * existing scroll behaviour exactly as they were; past it the list virtualises
 * so a long project does not accumulate thousands of nodes.
 */
export const PRODUCT_PAL_TRANSCRIPT_VIRTUALIZE_ABOVE = 60;

export const productPalTranscriptRenderMode = (messageCount: number): 'full' | 'virtualized' =>
  messageCount > PRODUCT_PAL_TRANSCRIPT_VIRTUALIZE_ABOVE ? 'virtualized' : 'full';

/* Tool calls render as one work log above the text, so each part is silent. */
const ProductPalAssistantToolUi: ToolCallMessagePartComponent = () => null;

const ProductPalAssistantText: TextMessagePartComponent = ({ text }) => (
  <AiElementsResponse>{text}</AiElementsResponse>
);

const ProductPalUserText: TextMessagePartComponent = ({ text }) => (
  <p className="message-plain-text">{text}</p>
);

const assistantParts = {
  Text: ProductPalAssistantText,
  tools: { Fallback: ProductPalAssistantToolUi },
} as const;

const userParts = {
  Text: ProductPalUserText,
  tools: { Fallback: ProductPalAssistantToolUi },
} as const;

/** "just now", "2 min ago" — said the way a person would say it. */
const messageTime = (value: Date | string | undefined, now = Date.now()): string | null => {
  if (value === undefined) return null;
  const then = typeof value === 'string' ? Date.parse(value) : value.getTime();
  if (Number.isNaN(then)) return null;
  const minutes = Math.floor((now - then) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${String(minutes)} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${String(hours)} h ago`;
  return new Date(then).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

/** Who is speaking: "You" above a bubble, or Pal's orbit and italic name. */
const MessageAuthor = ({
  role,
  at,
  streaming,
}: {
  readonly role: 'user' | 'assistant' | 'system';
  readonly at?: Date | string | undefined;
  readonly streaming: boolean;
}) => {
  const time = messageTime(at);
  return role === 'user' ? (
    <p className="message-author">You</p>
  ) : (
    <p className="message-author message-author-pal">
      <Orbit r={6.5} state={streaming ? 'thinking' : 'ready'} />
      <span className="message-author-name">Product Pal</span>
      {time === null || streaming ? null : <time className="message-time">{time}</time>}
    </p>
  );
};

const MessageFailure = ({ text }: { readonly text: string }) => (
  <div className="message-failure-card">
    <CircleAlert aria-hidden="true" />
    <div>
      <strong>Response interrupted</strong>
      <p>{text}</p>
    </div>
    <span className="chip message-failure-chip">
      <ShieldCheck aria-hidden="true" />
      Nothing changed
    </span>
  </div>
);

const MessageStopped = () => (
  <span className="chip message-stopped-chip">
    <CircleStop aria-hidden="true" />
    Stopped · nothing changed
  </span>
);

const toolsFromParts = (
  content: readonly { readonly type: string }[],
): readonly ProductPalToolActivityModel[] =>
  content.flatMap((part) => {
    if (part.type !== 'tool-call') return [];
    const tool = part as unknown as {
      readonly toolCallId: string;
      readonly toolName: string;
      readonly isError?: boolean;
      readonly result?: { readonly state?: unknown };
    };
    const state: ProductPalToolActivityModel['state'] =
      tool.isError === true
        ? 'failed'
        : tool.result?.state === 'completed'
          ? 'completed'
          : 'running';
    return [
      {
        id: tool.toolCallId,
        label: productPalToolLabel(tool.toolName, state),
        technicalName: tool.toolName,
        state,
      },
    ];
  });

const ProductPalAssistantMessage = ({ safeFailureText }: { readonly safeFailureText: string }) => {
  const message = useAuiState((state) => state.message);
  const status = message.status?.type;
  const isStreaming = status === 'running';
  const isFailed = status === 'incomplete' && message.status?.reason === 'error';
  const isStopped = status === 'incomplete' && message.status?.reason === 'cancelled';
  const tools = message.role === 'assistant' ? toolsFromParts(message.content) : [];
  return (
    <MessagePrimitive.Root
      className={`message message-${message.role} message-${isStreaming ? 'streaming' : isFailed ? 'failed' : isStopped ? 'stopped' : 'complete'}`}
    >
      <MessageAuthor role={message.role} at={message.createdAt} streaming={isStreaming} />
      {tools.length > 0 ? <ProductPalToolChips tools={tools} /> : null}
      {isFailed ? (
        <MessageFailure text={safeFailureText} />
      ) : (
        <ProductPalStreamingText streaming={isStreaming}>
          <MessagePrimitive.Parts
            components={message.role === 'assistant' ? assistantParts : userParts}
          />
        </ProductPalStreamingText>
      )}
      {isStopped ? <MessageStopped /> : null}
    </MessagePrimitive.Root>
  );
};

/**
 * The message components assistant-ui renders the transcript with.
 *
 * These must keep the same identity across renders. Building the object inline
 * handed assistant-ui a new `Message` component type every render, so React
 * remounted every message, each remount re-attached MessageRoot's managed ref,
 * and that ref sets hover state -- which re-rendered, remounted, and so on
 * until React gave up with "Maximum update depth exceeded". The failure text is
 * a constant in practice, so one entry per distinct message is all this holds.
 */
const assistantMessageComponentsByFailureText = new Map<
  string,
  { readonly Message: () => ReactElement }
>();

const assistantMessageComponents = (
  safeFailureText: string,
): { readonly Message: () => ReactElement } => {
  const existing = assistantMessageComponentsByFailureText.get(safeFailureText);
  if (existing !== undefined) return existing;
  const components = {
    Message: () => <ProductPalAssistantMessage safeFailureText={safeFailureText} />,
  } as const;
  assistantMessageComponentsByFailureText.set(safeFailureText, components);
  return components;
};

const PendingProductPalMessage = ({
  message,
  safeFailureText,
  tools,
}: {
  readonly message: ConversationMessage;
  readonly safeFailureText: string;
  readonly tools: readonly ProductPalToolActivityModel[];
}) => {
  const isStreaming = message.state === 'streaming';
  const isFailed = message.state === 'failed';
  const isStopped = message.state === 'stopped';
  return (
    <article
      className={`message message-${message.role} message-${isStreaming ? 'streaming' : isFailed ? 'failed' : isStopped ? 'stopped' : 'complete'}`}
      data-product-pal-pending-message={message.id}
    >
      <MessageAuthor role={message.role} at={message.at} streaming={isStreaming} />
      {message.role === 'assistant' && tools.length > 0 ? (
        <ProductPalToolChips tools={tools} />
      ) : null}
      {isFailed ? (
        <MessageFailure text={safeFailureText} />
      ) : (
        <ProductPalStreamingText streaming={isStreaming}>
          {message.role === 'assistant' ? (
            message.text === '' && isStreaming ? (
              <p className="message-responding">Responding…</p>
            ) : (
              <AiElementsResponse>{message.text}</AiElementsResponse>
            )
          ) : (
            <p className="message-plain-text">{message.text}</p>
          )}
        </ProductPalStreamingText>
      )}
      {isStopped ? <MessageStopped /> : null}
    </article>
  );
};

const ProductPalComposer = ({
  disabled,
  placeholder,
  turnActive,
  workingLabel,
  showRetry,
  onSubmit,
  onStop,
  onRetry,
  unavailable,
}: {
  readonly disabled: boolean;
  readonly placeholder: string;
  readonly turnActive: boolean;
  readonly workingLabel: string;
  readonly showRetry: boolean;
  readonly onSubmit: (prompt: string) => Promise<void>;
  readonly onStop: () => void;
  readonly onRetry: () => void;
  readonly unavailable: boolean;
}) => {
  const aui = useAui();
  const draft = useAuiState((state) => state.composer.text);
  const submit = () => {
    if (disabled || draft.trim() === '') return;
    void onSubmit(draft);
    void aui.composer.reset();
  };
  const hasDraft = draft.trim() !== '';

  return (
    <ProductPalPromptBar disabled={disabled} turnActive={turnActive}>
      <ThreadPrimitive.Root className="assistant-ui-composer-thread">
        <ComposerPrimitive.Root className="composer">
          <label htmlFor="product-pal-composer" className="screen-reader-only">
            Message Product Pal
          </label>
          <PromptInput disabled={disabled} maxHeight={140} onSubmit={submit}>
            <PromptInputTextarea
              id="product-pal-composer"
              placeholder={unavailable ? 'Product Pal is unavailable right now.' : placeholder}
              aria-label="Message Product Pal"
            />
            <PromptInputActions className="composer-actions">
              {turnActive ? (
                <p className="composer-working">
                  <LoaderCircle className="is-spinning" aria-hidden="true" />
                  <span>{workingLabel}</span>
                </p>
              ) : (
                <p className="composer-hint" aria-hidden="true">
                  <strong>Enter</strong> to send
                  <span className="composer-hint-extra">
                    {'  ·  '}
                    <strong>Shift + Enter</strong> new line
                  </span>
                </p>
              )}
              {!turnActive && showRetry ? (
                <button className="button button-quiet button-sm" type="button" onClick={onRetry}>
                  <RotateCw aria-hidden="true" />
                  Try again
                </button>
              ) : null}
              {!turnActive ? (
                <button
                  className="composer-send"
                  type="button"
                  disabled={disabled || !hasDraft}
                  data-ready={hasDraft && !disabled}
                  aria-keyshortcuts="Enter"
                  aria-label="Send"
                  title="Send message (Enter)"
                  onClick={(event) => {
                    event.preventDefault();
                    submit();
                  }}
                >
                  <ArrowUp aria-hidden="true" />
                </button>
              ) : (
                <button
                  className="composer-send composer-stop"
                  type="button"
                  aria-label="Stop"
                  title="Stop"
                  onClick={onStop}
                >
                  <span className="composer-stop-glyph" aria-hidden="true" />
                </button>
              )}
            </PromptInputActions>
          </PromptInput>
        </ComposerPrimitive.Root>
      </ThreadPrimitive.Root>
    </ProductPalPromptBar>
  );
};

/** Starter prompts put a beginning into the composer; they never send. */
const StarterPrompts = ({ prompts }: { readonly prompts: readonly string[] }) => {
  const aui = useAui();
  return (
    <ul className="conversation-starters" aria-label="Ways to begin">
      {prompts.map((prompt) => (
        <li key={prompt}>
          <button
            type="button"
            className="conversation-starter"
            onClick={() => {
              aui.composer.setText(prompt.replace(/…$/u, ' '));
              document.getElementById('product-pal-composer')?.focus();
            }}
          >
            <CornerDownLeft aria-hidden="true" />
            {prompt}
          </button>
        </li>
      ))}
    </ul>
  );
};

const VirtualizedMessages = ({
  messages,
  safeFailure: safeFailureText,
  scrollRef,
}: {
  readonly messages: readonly ConversationMessage[];
  readonly safeFailure: string;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
}) => {
  const virtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 96,
    overscan: 8,
    getItemKey: (index) => messages[index]?.id ?? index,
  });

  return (
    <div style={{ position: 'relative', height: `${virtualizer.getTotalSize()}px` }}>
      {virtualizer.getVirtualItems().map((item) => {
        const message = messages[item.index];
        if (message === undefined) return null;
        return (
          <div
            key={item.key}
            ref={virtualizer.measureElement}
            data-index={item.index}
            style={{
              position: 'absolute',
              insetInlineStart: 0,
              width: '100%',
              transform: `translateY(${item.start}px)`,
            }}
          >
            <ThreadPrimitive.MessageByIndex
              index={item.index}
              components={assistantMessageComponents(safeFailureText)}
            />
          </div>
        );
      })}
    </div>
  );
};

const ConversationMessages = ({
  messages,
  safeFailure: safeFailureText,
  scrollRef,
  toolActivities,
}: {
  readonly messages: readonly ConversationMessage[];
  readonly safeFailure: string;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly toolActivities: readonly ProductPalToolActivityModel[];
}) => {
  // VPP remains the source of truth, while assistant-ui receives its external
  // snapshot in an effect. Render only the presentation rows already mounted
  // in that snapshot so a new VPP turn cannot address an out-of-bounds index.
  const runtimeMessages = useAuiState((state) => state.thread.messages);
  const runtimeSynchronized =
    !messages.some((message) => message.state === 'streaming') &&
    runtimeMessages.length === messages.length &&
    messages.every((message, index) => {
      const runtimeMessage = runtimeMessages[index];
      if (runtimeMessage?.id !== message.id) return false;
      const content = runtimeMessage.content;
      const runtimeText =
        typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? content
                .filter((part) => part.type === 'text')
                .map((part) => (part.type === 'text' ? part.text : ''))
                .join('')
            : '';
      return (
        runtimeText === message.text ||
        (message.state === 'streaming' && runtimeText === 'Responding…')
      );
    });

  return (
    <>
      {runtimeSynchronized && productPalTranscriptRenderMode(messages.length) === 'virtualized' ? (
        <VirtualizedMessages
          messages={messages}
          safeFailure={safeFailureText}
          scrollRef={scrollRef}
        />
      ) : runtimeSynchronized ? (
        messages.map((message, index) => (
          <ThreadPrimitive.MessageByIndex
            key={message.id}
            index={index}
            components={assistantMessageComponents(safeFailureText)}
          />
        ))
      ) : (
        messages.map((message) => (
          <PendingProductPalMessage
            key={`pending-${message.id}`}
            message={message}
            safeFailureText={safeFailureText}
            tools={toolActivities.filter((tool) =>
              tool.id.startsWith(`${message.turnId ?? '__no-turn__'}:`),
            )}
          />
        ))
      )}
    </>
  );
};
const synchronizationFailure =
  'The assistant changed the workspace, but the save could not be verified. The visible state was kept; try again.';
// Silence, not duration: every event re-arms this. Installing or testing an app is
// one quiet step of up to five minutes, and it must not read as a stopped answer.
const PRODUCT_PAL_UI_TURN_TIMEOUT_MS = 6 * 60_000;
const PRODUCT_PAL_UI_PERSISTENCE_TIMEOUT_MS = 15_000;
const PRODUCT_PAL_UI_START_TIMEOUT_MS = 30_000;
const EVE_READ_ONLY_TOOLS = new Set([
  'inspect_workspace',
  'inspect_selection',
  'prototype_inspect',
  'prototype_preview',
  'prototype_runtime',
  'prototype_run',
  'prototype_execute',
  'prototype_browser',
]);

const uniqueTurnIdentity = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

const boundedUiOperation = async <T,>(
  operation: () => Promise<T>,
  timeoutMs: number,
): Promise<T | undefined> => {
  let timer: ReturnType<typeof globalThis.setTimeout> | null = null;
  try {
    return await Promise.race([
      operation(),
      new Promise<undefined>((resolve) => {
        timer = globalThis.setTimeout(() => resolve(undefined), timeoutMs);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    if (timer !== null) globalThis.clearTimeout(timer);
  }
};

const problemsLabel = (count: number): string =>
  `${String(count)} problem${count === 1 ? '' : 's'}`;

/** What the last check actually established; never "no issues" when nothing was checked. */
const checkLabelFor = (snapshot: ProductSessionSnapshot): string =>
  snapshot.diagnostics.length > 0
    ? problemsLabel(snapshot.diagnostics.length)
    : verificationHeadline(
        snapshot.verification,
        snapshot.checkProfile,
        0,
        snapshot.requirements,
        planStatusFor(snapshot.artifact?.implementation, snapshot.project).behind,
      );

/**
 * Whether a prepared change still waits for a decision. The server applies one only to the
 * revision it was prepared from. Once the app has moved on, usually because Product Pal
 * applied it itself, pressing Apply could only fail, so it is not offered.
 */
export const isChangeStillOpen = (
  change: { readonly promotion: unknown },
  workingRevision: number | undefined,
): boolean => {
  const base = asRecord(change.promotion)?.baseWorkingRevision;
  return typeof base !== 'number' || workingRevision === undefined || base === workingRevision;
};

const COMPOSER_PLACEHOLDERS: Readonly<Record<PresentationArena, string>> = {
  Brainstorm: 'Describe what you want to make…',
  System: 'Ask about the structure…',
  Design: 'Ask about this design…',
  Product: 'Ask about the prototype…',
  Export: 'Ask about saving the app…',
};

const PREPARED_KIND_WORDS = {
  added: 'Added',
  modified: 'Changed',
  deleted: 'Deleted',
  renamed: 'Renamed',
} as const;

/** One file a prepared change touches, with what it was and what it becomes. */
interface PreparedFileChange {
  readonly kind: 'added' | 'modified' | 'deleted' | 'renamed';
  readonly path: string;
  readonly from?: string;
  readonly before: string;
  readonly after: string;
}

/** A change waiting in the working sandbox for the person's decision. */
interface PreparedSourceChange {
  /** Passed back untouched when the person approves, so the server decides what is applied. */
  readonly promotion: unknown;
  readonly files: readonly PreparedFileChange[];
  readonly summary: string;
}

const asRecord = (value: unknown): Readonly<Record<string, unknown>> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;

/**
 * Reads a prepared change out of what the canonical server returned. Every file
 * in the promotion is listed, with its kind, so a multi-file change is shown in
 * full before the person decides.
 *
 * The promotion is passed back untouched when the person approves it, so which
 * change is applied is decided entirely by the server that prepared it.
 */
export const preparedSourceChangeFrom = (
  output: unknown,
  currentSource: readonly { readonly path: string; readonly content: string }[],
): PreparedSourceChange | null => {
  const data = asRecord(asRecord(output)?.data);
  const promotion = asRecord(data?.promotion);
  const diff = asRecord(promotion?.diff);
  const rawFiles = Array.isArray(diff?.files) ? diff.files : [];
  if (promotion === null) return null;
  const proposed: ProposedFileChange[] = rawFiles.flatMap((item): ProposedFileChange[] => {
    const file = asRecord(item);
    if (file === null || typeof file.path !== 'string') return [];
    return [
      {
        path: file.path,
        baseSha256: typeof file.baseSha256 === 'string' ? file.baseSha256 : null,
        currentSha256: typeof file.currentSha256 === 'string' ? file.currentSha256 : null,
        content: typeof file.content === 'string' ? file.content : null,
      },
    ];
  });
  const sourceText = (path: string) =>
    currentSource.find((file) => file.path === path)?.content ?? '';
  const files = describeWorkspaceChanges(proposed).flatMap((change): PreparedFileChange[] => {
    const before = sourceText(change.from ?? change.path);
    const after = proposed.find((item) => item.path === change.path)?.content ?? '';
    // A change that leaves the bytes as they were is not a change to show.
    if (change.kind === 'modified' && before === after) return [];
    return [
      {
        kind: change.kind,
        path: change.path,
        ...(change.from === undefined ? {} : { from: change.from }),
        before: change.kind === 'added' ? '' : before,
        after: change.kind === 'deleted' ? '' : after,
      },
    ];
  });
  if (files.length === 0) return null;
  return {
    promotion,
    files,
    summary:
      files.length === 1
        ? `Product Pal prepared a change to ${files[0]!.path}.`
        : `Product Pal prepared changes to ${files.length} files.`,
  };
};

const conversationMessagesFor = (
  turns: readonly ProductPalConversationTurnV1[],
): readonly ConversationMessage[] =>
  turns.map((turn) => ({
    id: turn.turnId,
    role: turn.actor === 'user' ? 'user' : 'assistant',
    text: turn.content,
    state:
      turn.status === 'completed' ? 'complete' : turn.status === 'failed' ? 'failed' : 'stopped',
    at: turn.createdAt,
  }));

const presentationArenaFor = (value: unknown): PresentationArena | null => {
  if (value === 'Prototype') return 'Product';
  return value === 'Brainstorm' ||
    value === 'System' ||
    value === 'Design' ||
    value === 'Product' ||
    value === 'Export'
    ? value
    : null;
};

const recordTurn = async (
  request: ProductPalRecordTurnRequest,
  persistTurn?: (request: ProductPalRecordTurnRequest) => Promise<boolean>,
): Promise<boolean> => {
  // Conversation turns are recorded by the canonical application server the
  // window is served from. There is no second, host-owned persistence path.
  if (persistTurn === undefined) return true;
  return (
    (await boundedUiOperation(() => persistTurn(request), PRODUCT_PAL_UI_PERSISTENCE_TIMEOUT_MS)) ??
    false
  );
};

export const ProductPalRail = ({
  projectId,
  projectName,
  arena,
  planActivity,
  previewActivity,
  selectionActivity,
  harness,
  brainstorm,
  system,
  design,
  product,
  exportSession,
  collapsed,
  onOpenDrawer,
  drawerOpen,
  onCloseDrawer,
  initialConversation,
  projectReady = true,
  serverAuthoritative = false,
  beforeStartTurn,
  refreshFromCanonicalAuthority,
  onCheckpointCommand,
  onNavigateCommand,
  presentation = 'margin',
  collapsedVariant = 'tab',
  drawerVariant = 'side',
  onFold,
  unread = false,
  onReply,
}: {
  readonly projectId: string;
  readonly projectName: string;
  readonly arena: PresentationArena;
  /** What the person is doing in the plan, so the context line can say it. */
  readonly planActivity?: { readonly reviewing: boolean; readonly editing: string | null };
  /** Preview or code, and the open file, so the context line and prompt follow the view. */
  /** The part or item selected in Structure or Design. */
  readonly selectionActivity?: { readonly name: string; readonly detail: string } | null;
  readonly previewActivity?: {
    readonly view: 'preview' | 'source';
    readonly file: string;
  } | null;
  readonly harness: ProductPalRuntimeHarness;
  readonly brainstorm: BrainstormArenaSession;
  readonly system: SystemArenaSession;
  readonly design: DesignArenaSession;
  readonly product: ProductArenaSession;
  readonly exportSession: ExportArenaSession;
  readonly collapsed: boolean;
  readonly onOpenDrawer: () => void;
  readonly drawerOpen: boolean;
  readonly onCloseDrawer: () => void;
  readonly initialConversation?: readonly ProductPalConversationTurnV1[];
  /** The main-process project claim and open record must exist before native probing. */
  readonly projectReady?: boolean;
  /** Web sessions receive server-authoritative tool results and must not replay them locally. */
  readonly serverAuthoritative?: boolean;
  /** Flushes visible renderer state to the canonical main-process snapshot before sending. */
  readonly beforeStartTurn?: (arena: PresentationArena) => Promise<number | null>;
  /** Reloads the canonical record after an application-level semantic command has persisted. */
  readonly refreshFromCanonicalAuthority?: (
    arena: PresentationArena,
    payload: unknown,
  ) => Promise<boolean>;
  readonly onCheckpointCommand: (
    arena: PresentationArena,
    advance: boolean,
    expectedWorkingRevision: number,
  ) => Promise<boolean> | boolean;
  readonly onNavigateCommand?: (target: PresentationArena) => Promise<boolean> | boolean;
  /** Plan gives Pal the stage; every later step puts it in the margin. */
  readonly presentation?: 'stage' | 'margin';
  /** Folded, Pal is a margin tab (wide, medium) or an ask bar (narrow). */
  readonly collapsedVariant?: 'tab' | 'askbar';
  /** The drawer slides in from the side (medium) or rises as a sheet (narrow). */
  readonly drawerVariant?: 'side' | 'sheet';
  /** Wide screens can fold Pal into the margin from its own header. */
  readonly onFold?: () => void;
  /** A reply arrived while Pal was folded. */
  readonly unread?: boolean;
  readonly onReply?: () => void;
}) => {
  const [runtimeStatus, setRuntimeStatus] = useState<RuntimeStatusState | 'checking'>('checking');
  const [session, setSession] = useState<ProductPalSessionHandle | null>(null);
  const [messages, setMessages] = useState<readonly ConversationMessage[]>([]);
  const [announcement, setAnnouncement] = useState('');
  const [isAtLatestMessage, setIsAtLatestMessage] = useState(true);
  const [lastPrompt, setLastPrompt] = useState<string | null>(null);
  const [turn, setTurn] = useState<ProductPalTurnHandle | null>(null);
  const [startingTurn, setStartingTurn] = useState(false);
  const [toolActivities, setToolActivities] = useState<readonly ProductPalToolActivityModel[]>([]);
  /* A reply that lands while Pal is folded lights the margin tab's dot. */
  const lastAssistantStateRef = useRef<ConversationMessage['state'] | undefined>(undefined);
  useEffect(() => {
    const last = messages.at(-1);
    if (last?.role !== 'assistant') return;
    if (lastAssistantStateRef.current === 'streaming' && last.state !== 'streaming') onReply?.();
    lastAssistantStateRef.current = last.state;
  }, [messages, onReply]);
  /**
   * A change Product Pal prepared in the prototype's working sandbox.
   *
   * Patching the working tree and making it canonical are separate acts: the
   * assistant can prepare a change, and the person decides whether it becomes
   * the product. Until they do, this is what there is to look at.
   */
  const [preparedChange, setPreparedChange] = useState<PreparedSourceChange | null>(null);
  const [promoting, setPromoting] = useState(false);
  // Why the most recent turn failed, so the transcript can say more than
  // "something went wrong". Sourced from the runtime, never from the model.
  const activeTurnRef = useRef<ProductPalTurnHandle | null>(null);
  const startingTurnRef = useRef(false);
  const sessionRef = useRef<ProductPalSessionHandle | null>(null);
  const connectionPromiseRef = useRef<Promise<ProductPalSessionHandle | null> | null>(null);
  const assistantMessageRef = useRef<string | null>(null);
  const subscriptionRef = useRef<(() => void) | null>(null);
  const receiveEventRef = useRef<(event: NormalizedRuntimeEvent) => void>(() => undefined);
  const streamedTextRef = useRef('');
  const announcementTimerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);
  const turnWatchdogRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);
  // Re-arms the response-window watchdog. A turn that is still doing real work
  // must not be cancelled for taking several tool calls to get there.
  const armTurnWatchdogRef = useRef<(() => void) | null>(null);
  const terminalTurnRef = useRef(new Set<string>());
  const lastEventSequenceRef = useRef(-1);
  const sequenceRef = useRef(0);
  const hydratedConversationRef = useRef(false);
  const drawerOpenerRef = useRef<HTMLButtonElement>(null);
  const drawerWasOpenRef = useRef(false);
  const closeDrawerRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const conversationRef = useRef<HTMLDivElement>(null);
  const stickToLatestRef = useRef(true);
  const actionRevisionRef = useRef(new Map<string, number>());
  const actionCommitRef = useRef(new Map<string, Promise<boolean>>());
  const actionFailureRef = useRef(new Map<string, string>());
  const authoritativeResultRef = useRef(
    new Map<string, { arena: PresentationArena; payload: unknown }>(),
  );
  const sendPromptRef = useRef<(prompt: string, retry: boolean) => Promise<void>>(
    async () => undefined,
  );
  const reducedMotion = useReducedMotion();

  const clearTurnWatchdog = () => {
    if (turnWatchdogRef.current === null) return;
    globalThis.clearTimeout(turnWatchdogRef.current);
    turnWatchdogRef.current = null;
  };

  useEffect(() => {
    if (hydratedConversationRef.current || initialConversation === undefined) return;
    hydratedConversationRef.current = true;
    setMessages(conversationMessagesFor(initialConversation));
    sequenceRef.current = initialConversation.length;
  }, [initialConversation]);

  const finishAnnouncement = (message: string) => {
    if (announcementTimerRef.current !== null) {
      globalThis.clearTimeout(announcementTimerRef.current);
      announcementTimerRef.current = null;
    }
    setAnnouncement(message);
    if (/response complete|persisted|updated from your request/iu.test(message))
      toast.success('Assistant finished the requested work.');
    else if (/failed|nothing changed|could not/iu.test(message))
      toast.error('Assistant stopped safely; the workspace was not changed.');
  };

  const updateAssistant = (
    id: string,
    change: (message: ConversationMessage) => ConversationMessage,
  ) => {
    setMessages((current) =>
      current.map((message) => (message.id === id ? change(message) : message)),
    );
  };

  const receiveEvent = (event: NormalizedRuntimeEvent) => {
    if (!event.eventId.startsWith('ui-watchdog-') && !event.eventId.startsWith('gateway-event-')) {
      lastEventSequenceRef.current = Math.max(lastEventSequenceRef.current, event.sequence);
      // The watchdog guards against silence, not against effort: a turn that is
      // still streaming text or running tools gets a fresh window each time it
      // shows progress, so a legitimate multi-tool turn is never cancelled
      // out from under the work it has already committed.
      if (
        event.type !== 'turn.completed' &&
        event.type !== 'turn.failed' &&
        event.type !== 'turn.canceled'
      )
        armTurnWatchdogRef.current?.();
    }
    if (event.type === 'session.reconnecting') {
      setRuntimeStatus('reconnecting');
      return;
    }
    if (event.type === 'session.restored') {
      setRuntimeStatus('available');
      return;
    }
    if (event.type === 'tool.requested') {
      const toolId = `${event.turnId}:${event.request.toolCallId}`;
      const payload = event.request.payload;
      const receipt =
        payload !== null &&
        typeof payload === 'object' &&
        !Array.isArray(payload) &&
        'kind' in payload &&
        payload.kind === 'eve-action-result' &&
        typeof payload.toolName === 'string'
          ? payload
          : null;
      const toolName =
        typeof receipt?.toolName === 'string' ? receipt.toolName : event.request.toolName;
      const output = receipt?.output;
      const state: ProductPalToolActivityModel['state'] =
        receipt === null
          ? 'running'
          : receipt.status === 'completed' &&
              output !== null &&
              typeof output === 'object' &&
              !Array.isArray(output) &&
              'ok' in output &&
              output.ok === true
            ? 'completed'
            : 'failed';
      setToolActivities((current) =>
        [
          ...current.filter((tool) => tool.id !== toolId),
          {
            id: toolId,
            label: productPalToolLabel(toolName, state),
            technicalName: toolName,
            state,
            detail: toolDetailFor(toolName, payload),
          },
        ].slice(-12),
      );
      const activeTurn = activeTurnRef.current;
      if (
        activeTurn === null ||
        event.turnId !== activeTurn.turnId ||
        event.projectId !== projectId ||
        event.arena !== activeTurn.arena
      )
        return;
      const operation = event.request.payload;
      const expectedRevision =
        actionRevisionRef.current.get(event.turnId) ?? event.request.expectedWorkingRevision;
      // The canonical application server commits and acknowledges every tool
      // result before the event reaches this rail, on either host. There is no
      // separate acknowledgement channel left to answer on.
      const acknowledgeTool = async (..._outcome: readonly unknown[]): Promise<boolean> =>
        serverAuthoritative;
      if (serverAuthoritative) {
        const previous = actionCommitRef.current.get(event.turnId) ?? Promise.resolve(true);
        const serverCommit = previous.then(async (valid) => {
          if (!valid) {
            await acknowledgeTool(false, 'An earlier change could not be saved.');
            return false;
          }
          const operationRecord =
            operation !== null && typeof operation === 'object' && !Array.isArray(operation)
              ? (operation as { readonly [key: string]: unknown })
              : null;
          const operationStatus = operationRecord?.status;
          const outputRecord =
            operationRecord?.output !== null &&
            typeof operationRecord?.output === 'object' &&
            !Array.isArray(operationRecord.output)
              ? (operationRecord.output as { readonly [key: string]: unknown })
              : null;
          if (outputRecord === null || typeof outputRecord.ok !== 'boolean') return true;
          const operationToolName =
            typeof operationRecord?.toolName === 'string' ? operationRecord.toolName : null;
          if (operationToolName !== null && EVE_READ_ONLY_TOOLS.has(operationToolName)) {
            const completed = operationStatus === 'completed' && outputRecord.ok === true;
            if (!completed) {
              await acknowledgeTool(false, 'The assistant could not check the workspace.');
              return true;
            }
            const message = 'Checked.';
            const acknowledged = await acknowledgeTool(completed, message);
            if (!acknowledged) actionFailureRef.current.set(event.turnId, message);
            finishAnnouncement(message);
            return acknowledged;
          }
          if (operationStatus !== 'completed' || outputRecord?.ok !== true) {
            const fatal = isFatalToolError(outputRecord);
            const message = fatal
              ? 'The change could not be saved. Nothing changed.'
              : 'That change did not apply. The assistant can try another way.';
            actionFailureRef.current.set(event.turnId, message);
            await acknowledgeTool(false, message);
            finishAnnouncement(message);
            // A recoverable miss is reported honestly for this call and then
            // left behind: the next tool call is judged on its own result.
            return !fatal;
          }
          const resultArena = presentationArenaFor(outputRecord.arena) ?? event.arena;
          const refreshPayload = {
            ...outputRecord,
            ...(resultArena === event.arena ? { expectedWorkingRevision: expectedRevision } : {}),
          };
          authoritativeResultRef.current.set(event.turnId, {
            arena: resultArena,
            payload: refreshPayload,
          });
          const refreshed =
            refreshFromCanonicalAuthority === undefined
              ? true
              : ((await boundedUiOperation(
                  () => refreshFromCanonicalAuthority(resultArena, refreshPayload),
                  PRODUCT_PAL_UI_PERSISTENCE_TIMEOUT_MS,
                )) ?? false);
          if (!refreshed) {
            const message = 'The saved change could not be shown in the workspace.';
            actionFailureRef.current.set(event.turnId, message);
            await acknowledgeTool(false, message);
            finishAnnouncement(message);
            return false;
          }
          let navigated = true;
          if (operationToolName === 'navigate_arena' || operationToolName === 'reopen_brainstorm') {
            const outputData =
              outputRecord?.data !== null &&
              typeof outputRecord?.data === 'object' &&
              !Array.isArray(outputRecord.data)
                ? (outputRecord.data as { readonly [key: string]: unknown })
                : null;
            const target = presentationArenaFor(outputData?.actualArena ?? outputData?.target);
            navigated =
              target !== null &&
              onNavigateCommand !== undefined &&
              ((await boundedUiOperation(
                () => Promise.resolve(onNavigateCommand(target)),
                PRODUCT_PAL_UI_PERSISTENCE_TIMEOUT_MS,
              )) ??
                false);
          }
          if (!navigated) {
            const message =
              'The workspace changed on the server. Its new location could not be shown.';
            actionFailureRef.current.set(event.turnId, message);
            await acknowledgeTool(false, message);
            finishAnnouncement(message);
            return false;
          }
          const canonicalRevision =
            typeof outputRecord?.revision === 'number' ? outputRecord.revision : undefined;
          // Patching the prototype's working tree does not make it the product.
          // What comes back is a promotion the person can approve, so it is
          // surfaced for a decision rather than applied on their behalf.
          if (operationRecord?.toolName === 'prototype_patch') {
            const prepared = preparedSourceChangeFrom(
              outputRecord,
              product.getSnapshot().artifact?.source?.files ?? [],
            );
            if (prepared !== null) setPreparedChange(prepared);
          }
          const message = 'The change was saved and the workspace was refreshed.';
          const acknowledged = await acknowledgeTool(true, message, canonicalRevision);
          if (!acknowledged) actionFailureRef.current.set(event.turnId, message);
          finishAnnouncement(message);
          return acknowledged;
        });
        actionCommitRef.current.set(event.turnId, serverCommit);
        return;
      }
      if (event.request.toolName === 'canonical-project-refresh') {
        const previous = actionCommitRef.current.get(event.turnId) ?? Promise.resolve(true);
        const refreshCommit = previous.then(async (valid) => {
          if (!valid) {
            await acknowledgeTool(false, 'An earlier change could not be saved.');
            return false;
          }
          const refreshed =
            refreshFromCanonicalAuthority === undefined
              ? false
              : ((await boundedUiOperation(
                  () => refreshFromCanonicalAuthority(event.arena, operation),
                  PRODUCT_PAL_UI_PERSISTENCE_TIMEOUT_MS,
                )) ?? false);
          const refreshRecord =
            operation !== null && typeof operation === 'object' && !Array.isArray(operation)
              ? (operation as { readonly [key: string]: unknown })
              : null;
          const canonicalRevision =
            refreshRecord !== null && typeof refreshRecord.canonicalRevision === 'number'
              ? refreshRecord.canonicalRevision
              : undefined;
          const message = refreshed
            ? 'The change was saved and the workspace was refreshed.'
            : 'The saved change could not be shown in the workspace.';
          const acknowledged = await acknowledgeTool(refreshed, message, canonicalRevision);
          if (refreshed && canonicalRevision !== undefined)
            actionRevisionRef.current.set(event.turnId, canonicalRevision);
          if (!refreshed || !acknowledged) actionFailureRef.current.set(event.turnId, message);
          finishAnnouncement(message);
          return refreshed && acknowledged;
        });
        actionCommitRef.current.set(event.turnId, refreshCommit);
        return;
      }
      const synchronizeAction = async (): Promise<number | null> => {
        if (beforeStartTurn === undefined) return expectedRevision + 1;
        const synchronized =
          (await boundedUiOperation(
            () => beforeStartTurn(event.arena),
            PRODUCT_PAL_UI_PERSISTENCE_TIMEOUT_MS,
          )) ?? null;
        if (synchronized === null)
          actionFailureRef.current.set(event.turnId, synchronizationFailure);
        return synchronized;
      };
      const captureAction = (
        apply: () => { readonly ok: boolean } | Promise<{ readonly ok: boolean }>,
        success: string,
      ): void => {
        if (!brainstorm.ensureArenaEditable(event.arena)) {
          actionCommitRef.current.set(event.turnId, Promise.resolve(false));
          finishAnnouncement('This step could not be reopened safely. Nothing changed.');
          return;
        }
        const result = apply();
        const previous = actionCommitRef.current.get(event.turnId) ?? Promise.resolve(true);
        actionCommitRef.current.set(
          event.turnId,
          previous.then(async (valid) => {
            if (!valid || !(await result).ok) {
              if (result instanceof Promise)
                finishAnnouncement('The app files could not be saved.');
              await acknowledgeTool(false, 'The change could not be saved.');
              return false;
            }
            const revision = await synchronizeAction();
            if (revision === null) {
              await acknowledgeTool(false, synchronizationFailure);
              return false;
            }
            if (result instanceof Promise) {
              actionRevisionRef.current.set(event.turnId, revision);
              finishAnnouncement(success);
            }
            return acknowledgeTool(true, success, revision);
          }),
        );
        if (result instanceof Promise) {
          finishAnnouncement('Saving the change…');
        } else if (result.ok) {
          actionRevisionRef.current.set(event.turnId, expectedRevision + 1);
          finishAnnouncement(serverAuthoritative ? 'Saving the change…' : success);
        } else {
          finishAnnouncement(
            'The workspace changed before the assistant could apply that action. Nothing stale was applied.',
          );
        }
      };
      const rejectAction = (message: string): void => {
        actionCommitRef.current.set(event.turnId, Promise.resolve(false));
        actionFailureRef.current.set(event.turnId, message);
        void acknowledgeTool(false, message);
        finishAnnouncement(message);
      };
      const sourceProposal =
        operation !== null && typeof operation === 'object' && !Array.isArray(operation)
          ? (operation as { readonly [key: string]: import('@vibeproductpal/domain').JsonValue })
          : null;
      if (
        event.arena === 'System' &&
        event.request.toolName === 'system_patch' &&
        sourceProposal !== null &&
        typeof sourceProposal.targetId === 'string' &&
        sourceProposal.changes !== null &&
        typeof sourceProposal.changes === 'object' &&
        !Array.isArray(sourceProposal.changes)
      ) {
        const component = system
          .getSnapshot()
          .payload?.components.find(({ id }) => id === sourceProposal.targetId);
        if (component === undefined) {
          rejectAction('That part no longer exists. Nothing changed.');
          return;
        }
        const changes = sourceProposal.changes as Record<string, unknown>;
        const boundary =
          typeof changes.responsibility === 'string'
            ? changes.responsibility
            : typeof changes.description === 'string'
              ? changes.description
              : component.boundary;
        captureAction(
          () =>
            system.applyUserDirected(
              event.request.authority.sourceUserInstructionId ?? event.request.toolCallId,
              {
                type: 'update-system-element',
                collection: 'components',
                elementId: component.id,
                element: {
                  ...component,
                  ...(typeof changes.name === 'string' ? { name: changes.name } : {}),
                  boundary,
                  ...(typeof changes.technology === 'string'
                    ? { technology: changes.technology }
                    : {}),
                },
              },
              expectedRevision,
            ),
          'Structure updated from your request.',
        );
        return;
      }
      if (
        event.arena === 'System' &&
        event.request.toolName === 'system_remove' &&
        sourceProposal !== null &&
        typeof sourceProposal.targetId === 'string'
      ) {
        const exists = system
          .getSnapshot()
          .payload?.components.some(({ id }) => id === sourceProposal.targetId);
        if (!exists) {
          rejectAction('That part no longer exists. Nothing changed.');
          return;
        }
        captureAction(
          () =>
            system.applyUserDirected(
              event.request.authority.sourceUserInstructionId ?? event.request.toolCallId,
              {
                type: 'remove-system-element',
                collection: 'components',
                elementId: sourceProposal.targetId as string,
              },
              expectedRevision,
            ),
          'Part removed.',
        );
        return;
      }
      if (
        event.arena === 'System' &&
        event.request.toolName === 'system_connect' &&
        sourceProposal !== null &&
        typeof sourceProposal.sourceId === 'string' &&
        typeof sourceProposal.targetId === 'string' &&
        typeof sourceProposal.relationship === 'string'
      ) {
        const payload = system.getSnapshot().payload;
        const source = payload?.components.find(({ id }) => id === sourceProposal.sourceId);
        const target = payload?.components.find(({ id }) => id === sourceProposal.targetId);
        if (source === undefined || target === undefined) {
          rejectAction('That connection target no longer exists. Nothing changed.');
          return;
        }
        const relationshipText = sourceProposal.relationship.toLowerCase();
        const relationshipDescription = sourceProposal.relationship;
        const relationshipLabel =
          typeof sourceProposal.label === 'string' ? sourceProposal.label : relationshipDescription;
        const relationshipType =
          (['collaboration', 'dependency', 'ownership', 'request', 'data', 'event'] as const).find(
            (value) => relationshipText.includes(value),
          ) ?? 'dependency';
        captureAction(
          () =>
            system.applyUserDirected(
              event.request.authority.sourceUserInstructionId ?? event.request.toolCallId,
              {
                type: 'relate-system-elements',
                relationship: {
                  id: `relationship-${event.request.toolCallId.replace(/[^A-Za-z0-9_-]/gu, '-').slice(-48)}`,
                  name: relationshipLabel,
                  relationshipType,
                  from: { projectId, arena: 'System', kind: 'component', id: source.id },
                  to: { projectId, arena: 'System', kind: 'component', id: target.id },
                  description: relationshipDescription,
                  brainstormRefs: [
                    ...new Set([...source.brainstormRefs, ...target.brainstormRefs]),
                  ],
                },
              },
              expectedRevision,
            ),
          'Connection saved.',
        );
        return;
      }
      if (
        event.arena === 'Design' &&
        event.request.toolName === 'design_patch' &&
        sourceProposal !== null &&
        typeof sourceProposal.targetId === 'string' &&
        sourceProposal.changes !== null &&
        typeof sourceProposal.changes === 'object' &&
        !Array.isArray(sourceProposal.changes)
      ) {
        const artifact = design.getSnapshot().artifact;
        const changes = sourceProposal.changes as Record<string, unknown>;
        const screen = artifact?.screens.find(({ id }) => id === sourceProposal.targetId);
        const node = artifact?.nodes.find(({ id }) => id === sourceProposal.targetId);
        if (screen === undefined && node === undefined) {
          rejectAction('That screen item no longer exists. Nothing changed.');
          return;
        }
        const patch = {
          ...(typeof changes.name === 'string' ? { name: changes.name } : {}),
          ...(typeof changes.text === 'string' ? { text: changes.text } : {}),
          ...(typeof changes.x === 'number' ? { x: changes.x } : {}),
          ...(typeof changes.y === 'number' ? { y: changes.y } : {}),
          ...(typeof changes.width === 'number' ? { width: changes.width } : {}),
          ...(typeof changes.height === 'number' ? { height: changes.height } : {}),
          ...(typeof changes.opacity === 'number' ? { opacity: changes.opacity } : {}),
          ...(typeof changes.visible === 'boolean' ? { visible: changes.visible } : {}),
          ...(changes.style !== null &&
          typeof changes.style === 'object' &&
          !Array.isArray(changes.style)
            ? changes.style
            : {}),
        };
        captureAction(
          () =>
            design.applyUserDirected(
              screen === undefined
                ? { type: 'update-node', nodeId: sourceProposal.targetId, patch }
                : { type: 'update-screen', screenId: sourceProposal.targetId, patch },
              expectedRevision,
            ),
          'Design updated from your request.',
        );
        return;
      }
      if (
        event.arena === 'Design' &&
        event.request.toolName === 'design_remove' &&
        sourceProposal !== null &&
        typeof sourceProposal.targetId === 'string'
      ) {
        const exists = design
          .getSnapshot()
          .artifact?.nodes.some(({ id }) => id === sourceProposal.targetId);
        if (!exists) {
          rejectAction('That screen item no longer exists. Nothing changed.');
          return;
        }
        captureAction(
          () =>
            design.applyUserDirected(
              { type: 'remove-node', nodeId: sourceProposal.targetId },
              expectedRevision,
            ),
          'Screen item removed.',
        );
        return;
      }
      if (
        event.arena === 'Design' &&
        event.request.toolName === 'design_create' &&
        sourceProposal !== null &&
        typeof sourceProposal.kind === 'string'
      ) {
        const artifact = design.getSnapshot().artifact;
        const parentId =
          typeof sourceProposal.parentId === 'string' ? sourceProposal.parentId : undefined;
        const parent = artifact?.nodes.find(({ id }) => id === parentId);
        const screen =
          parent === undefined
            ? artifact?.screens[0]
            : artifact?.screens.find(({ id }) => id === parent.screenId);
        if (artifact === null || artifact === undefined || screen === undefined) {
          rejectAction('The design is not ready for that change. Nothing changed.');
          return;
        }
        const frame =
          sourceProposal.frame !== null &&
          typeof sourceProposal.frame === 'object' &&
          !Array.isArray(sourceProposal.frame)
            ? (sourceProposal.frame as Record<string, unknown>)
            : {};
        const kind =
          sourceProposal.kind === 'text'
            ? 'Text'
            : sourceProposal.kind === 'image-placeholder'
              ? 'Image'
              : sourceProposal.kind === 'component'
                ? 'Container'
                : 'Frame';
        const id = `node-${event.request.toolCallId.replace(/[^A-Za-z0-9_-]/gu, '-').slice(-48)}`;
        captureAction(
          () =>
            design.applyUserDirected(
              {
                type: 'add-node',
                node: {
                  id,
                  screenId: screen.id,
                  parentId: parent?.id ?? screen.rootNodeId,
                  order: artifact.nodes.filter(
                    ({ parentId: candidate }) => candidate === (parent?.id ?? screen.rootNodeId),
                  ).length,
                  kind,
                  x: typeof frame.x === 'number' ? frame.x : 24,
                  y: typeof frame.y === 'number' ? frame.y : 24,
                  width: typeof frame.width === 'number' ? frame.width : 240,
                  height: typeof frame.height === 'number' ? frame.height : 120,
                  ...(typeof sourceProposal.name === 'string'
                    ? { label: sourceProposal.name }
                    : {}),
                  ...(typeof sourceProposal.text === 'string' ? { text: sourceProposal.text } : {}),
                },
              },
              expectedRevision,
            ),
          'Screen item added.',
        );
        return;
      }
      if (
        event.arena === 'System' &&
        event.request.toolName === 'apply-system-component-update' &&
        event.request.authority.classification === 'user-directed' &&
        sourceProposal !== null &&
        typeof sourceProposal.componentId === 'string' &&
        typeof sourceProposal.name === 'string'
      ) {
        const componentName = sourceProposal.name;
        const componentBoundary = sourceProposal.boundary;
        const componentTechnology = sourceProposal.technology;
        const component = system
          .getSnapshot()
          .payload?.components.find(({ id }) => id === sourceProposal.componentId);
        if (component === undefined) {
          actionCommitRef.current.set(event.turnId, Promise.resolve(false));
          finishAnnouncement('That part no longer exists. Nothing changed.');
          return;
        }
        captureAction(
          () =>
            system.applyUserDirected(
              event.request.authority.sourceUserInstructionId ?? event.request.toolCallId,
              {
                type: 'update-system-element',
                collection: 'components',
                elementId: component.id,
                element: {
                  ...component,
                  name: componentName,
                  ...(typeof componentBoundary === 'string' ? { boundary: componentBoundary } : {}),
                  ...(typeof componentTechnology === 'string'
                    ? { technology: componentTechnology }
                    : {}),
                },
              },
              expectedRevision,
            ),
          'Structure updated from your request.',
        );
        return;
      }
      if (
        event.arena === 'Design' &&
        event.request.toolName === 'apply-design-screen-update' &&
        event.request.authority.classification === 'user-directed' &&
        sourceProposal !== null &&
        typeof sourceProposal.screenId === 'string' &&
        typeof sourceProposal.name === 'string'
      ) {
        const screenExists = design
          .getSnapshot()
          .artifact?.screens.some(({ id }) => id === sourceProposal.screenId);
        if (!screenExists) {
          actionCommitRef.current.set(event.turnId, Promise.resolve(false));
          finishAnnouncement('That screen no longer exists. Nothing changed.');
          return;
        }
        captureAction(
          () =>
            design.applyUserDirected(
              {
                type: 'update-screen',
                screenId: sourceProposal.screenId,
                patch: { name: sourceProposal.name },
              },
              expectedRevision,
            ),
          'Design updated from your request.',
        );
        return;
      }
      if (
        event.arena === 'Product' &&
        event.request.toolName === 'apply-prototype-source-set' &&
        event.request.authority.classification === 'user-directed' &&
        sourceProposal !== null &&
        Array.isArray(sourceProposal.files)
      ) {
        const changes = sourceProposal.files.flatMap((candidate) => {
          if (
            candidate === null ||
            typeof candidate !== 'object' ||
            Array.isArray(candidate) ||
            typeof candidate.path !== 'string' ||
            typeof candidate.content !== 'string' ||
            typeof candidate.expectedContentSha256 !== 'string'
          )
            return [];
          return [
            {
              path: candidate.path,
              content: candidate.content,
              expectedContentSha256: candidate.expectedContentSha256,
            },
          ];
        });
        if (changes.length !== sourceProposal.files.length) {
          rejectAction('The app file change was not understood. Nothing changed.');
          return;
        }
        captureAction(
          () => product.applyUserDirectedSourceSet(changes, expectedRevision),
          'App files updated.',
        );
        return;
      }
      if (
        event.arena === 'Product' &&
        (event.request.toolName === 'propose_product_change' ||
          event.request.toolName === 'apply-prototype-source') &&
        sourceProposal !== null &&
        typeof sourceProposal.path === 'string' &&
        typeof sourceProposal.replacement === 'string' &&
        typeof sourceProposal.rationale === 'string'
      ) {
        const sourcePath = sourceProposal.path;
        const sourceReplacement = sourceProposal.replacement;
        if (event.request.authority.classification === 'user-directed') {
          const sourceExists = product
            .getSnapshot()
            .artifact?.source?.files.some(({ path }) => path === sourcePath);
          if (!sourceExists) {
            actionCommitRef.current.set(event.turnId, Promise.resolve(false));
            finishAnnouncement('That app file no longer exists. Nothing changed.');
            return;
          }
          captureAction(
            () =>
              product.applyUserDirectedSourceChange(
                sourcePath,
                sourceReplacement,
                expectedRevision,
              ),
            'App file updated.',
          );
          return;
        }
        // An app-file change the person did not ask for has nowhere to be
        // reviewed, so it is refused rather than announced as pending. Saying a
        // change is "ready to review" when no review exists is worse than
        // saying nothing changed.
        actionCommitRef.current.set(event.turnId, Promise.resolve(false));
        finishAnnouncement('Ask for an app-file change directly to make one. Nothing changed.');
        return;
      }
      if (
        event.arena === 'Design' &&
        event.request.toolName === 'apply-design-mutation' &&
        event.request.authority.classification === 'user-directed'
      ) {
        captureAction(
          () => design.applyUserDirected(operation, expectedRevision),
          'Design updated from your request.',
        );
        return;
      }
      if (
        event.arena === 'Export' &&
        event.request.toolName === 'prepare-export-package' &&
        event.request.authority.classification === 'user-directed'
      ) {
        if (
          sourceProposal?.materializationProfile !== 'clean-source' &&
          sourceProposal?.materializationProfile !== 'complete-project'
        ) {
          actionCommitRef.current.set(event.turnId, Promise.resolve(false));
          finishAnnouncement('The export choice was invalid. Nothing changed.');
          return;
        }
        const materializationProfile = sourceProposal.materializationProfile;
        captureAction(
          () => exportSession.prepare(expectedRevision, materializationProfile),
          `Export files prepared: ${materializationProfile === 'clean-source' ? 'app files only' : 'complete app'}.`,
        );
        return;
      }
      if (
        (event.request.toolName === 'checkpoint-arena' ||
          event.request.toolName === 'request-snapshot-review') &&
        event.request.authority.classification === 'user-directed' &&
        sourceProposal !== null &&
        typeof sourceProposal.advance === 'boolean'
      ) {
        if (!brainstorm.ensureArenaEditable(event.arena)) {
          actionCommitRef.current.set(event.turnId, Promise.resolve(false));
          finishAnnouncement('This step could not be reopened safely. Nothing changed.');
          return;
        }
        const previous = actionCommitRef.current.get(event.turnId) ?? Promise.resolve(true);
        const shouldAdvance = sourceProposal.advance as boolean;
        actionCommitRef.current.set(
          event.turnId,
          previous.then(async (valid) => {
            const checkpointed =
              valid &&
              ((await boundedUiOperation(
                () =>
                  Promise.resolve(
                    onCheckpointCommand(event.arena, shouldAdvance, expectedRevision),
                  ),
                PRODUCT_PAL_UI_PERSISTENCE_TIMEOUT_MS,
              )) ??
                false);
            if (!valid || !checkpointed) {
              await acknowledgeTool(
                false,
                checkpointed
                  ? 'An earlier change could not be saved. Nothing changed.'
                  : 'This step is not ready to save yet. Nothing changed.',
              );
              return false;
            }
            const revision = await synchronizeAction();
            if (revision === null) {
              await acknowledgeTool(false, synchronizationFailure);
              return false;
            }
            return acknowledgeTool(true, 'Progress saved.', revision);
          }),
        );
        finishAnnouncement(
          serverAuthoritative
            ? 'Saving progress…'
            : shouldAdvance
              ? 'Saving progress before moving on…'
              : 'Saving progress…',
        );
        return;
      }
      if (event.arena === 'System' && isSystemOperation(operation)) {
        if (event.request.authority.classification === 'user-directed') {
          captureAction(
            () =>
              system.applyUserDirected(
                event.request.authority.sourceUserInstructionId ?? event.request.toolCallId,
                operation,
                expectedRevision,
              ),
            'Structure updated from your request.',
          );
        } else {
          actionCommitRef.current.set(event.turnId, Promise.resolve(false));
          finishAnnouncement('Ask for a structure change directly to make one. Nothing changed.');
        }
        return;
      }
      if (!isWorkingOperation(operation)) {
        if (event.request.authority.classification === 'user-directed') {
          const unsupportedAction =
            'The assistant returned a change it could not apply. Nothing changed.';
          actionCommitRef.current.set(event.turnId, Promise.resolve(false));
          actionFailureRef.current.set(event.turnId, unsupportedAction);
          void acknowledgeTool(false, unsupportedAction);
          finishAnnouncement(unsupportedAction);
        }
        return;
      }
      const field = operation.target.field;
      if (
        event.arena === 'Brainstorm' &&
        (BRAINSTORM_CATEGORIES as readonly string[]).includes(field) &&
        typeof operation.value === 'string'
      ) {
        const directedValue = operation.value;
        if (event.request.authority.classification === 'user-directed') {
          captureAction(
            () =>
              brainstorm.applyUserDirected(
                event.request.authority.sourceUserInstructionId ?? event.request.toolCallId,
                field as BrainstormCategory,
                directedValue,
                expectedRevision,
              ),
            'Plan updated from your request.',
          );
        } else {
          actionCommitRef.current.set(event.turnId, Promise.resolve(false));
          finishAnnouncement('Ask for a plan change directly to make one. Nothing changed.');
        }
      } else if (event.request.authority.classification === 'user-directed') {
        actionCommitRef.current.set(event.turnId, Promise.resolve(false));
        finishAnnouncement('The assistant targeted the wrong step. Nothing changed.');
      }
      return;
    }
    if (event.type === 'suggestions.completed') {
      finishAnnouncement('Suggestion ready.');
      return;
    }
    const activeTurn = activeTurnRef.current;
    const assistantId = assistantMessageRef.current;
    if (activeTurn === null || assistantId === null || event.turnId !== activeTurn.turnId) return;

    if (event.type === 'text.delta') {
      streamedTextRef.current += event.delta;
      updateAssistant(assistantId, (message) => ({
        ...message,
        text: `${message.text}${event.delta}`,
      }));
      if (announcementTimerRef.current === null) {
        announcementTimerRef.current = globalThis.setTimeout(() => {
          announcementTimerRef.current = null;
          setAnnouncement(`Assistant says: ${streamedTextRef.current}`);
        }, 250);
      }
      return;
    }

    if (
      event.type !== 'turn.completed' &&
      event.type !== 'turn.canceled' &&
      event.type !== 'turn.failed'
    )
      return;
    setToolActivities((current) =>
      current.map((tool) =>
        tool.id.startsWith(`${event.turnId}:`) && tool.state === 'running'
          ? { ...tool, state: event.type === 'turn.failed' ? 'failed' : 'completed' }
          : tool,
      ),
    );
    if (terminalTurnRef.current.has(event.turnId)) return;
    terminalTurnRef.current.add(event.turnId);
    clearTurnWatchdog();
    const completionStatus =
      event.type === 'turn.completed'
        ? 'completed'
        : event.type === 'turn.canceled'
          ? 'cancelled'
          : 'failed';
    const failureText = turnFailureMessage(actionRevisionRef.current.get(event.turnId));
    const completionText =
      event.type === 'turn.failed'
        ? failureText
        : streamedTextRef.current || 'No response came back.';
    if (event.type === 'turn.canceled') {
      updateAssistant(assistantId, (message) => ({
        ...message,
        state: 'stopped',
        text: message.text || completionText,
      }));
    } else if (event.type === 'turn.failed') {
      updateAssistant(assistantId, (message) => ({
        ...message,
        state: 'failed',
        text: failureText,
      }));
    }
    void (async () => {
      let actionCommitted =
        (await boundedUiOperation(
          () => actionCommitRef.current.get(event.turnId) ?? Promise.resolve(true),
          PRODUCT_PAL_UI_PERSISTENCE_TIMEOUT_MS,
        )) ?? false;
      const authoritativeResult = authoritativeResultRef.current.get(event.turnId);
      if (
        serverAuthoritative &&
        event.type === 'turn.completed' &&
        actionCommitted &&
        authoritativeResult !== undefined &&
        refreshFromCanonicalAuthority !== undefined
      ) {
        // A provider can publish the action result at the session boundary. The
        // final read closes that race and keeps the rendered authority aligned
        // even when the action event was delivered after turn completion.
        const refreshed =
          (await boundedUiOperation(
            () =>
              refreshFromCanonicalAuthority(authoritativeResult.arena, authoritativeResult.payload),
            PRODUCT_PAL_UI_PERSISTENCE_TIMEOUT_MS,
          )) ?? false;
        if (!refreshed) {
          actionCommitted = false;
          actionFailureRef.current.set(
            event.turnId,
            'The workspace could not be refreshed after the assistant finished.',
          );
        }
      }
      const finalStatus = actionCommitted ? completionStatus : 'failed';
      const finalText = actionCommitted
        ? completionText
        : (actionFailureRef.current.get(event.turnId) ?? safeFailure);
      const persisted = await recordTurn(
        {
          projectId,
          turnId: `pal-${activeTurn.messageId}`,
          arena: activeTurn.arena,
          actor: 'product-pal',
          content: finalText,
          status: finalStatus,
          replyToTurnId: activeTurn.messageId,
        },
        harness.persistTurn,
      );
      if (!persisted) {
        updateAssistant(assistantId, (message) => ({
          ...message,
          state: 'failed',
          text: finalText,
        }));
        finishAnnouncement(finalText);
      } else if (event.type === 'turn.completed' && actionCommitted) {
        updateAssistant(assistantId, (message) => ({ ...message, state: 'complete' }));
        finishAnnouncement(`Assistant finished: ${streamedTextRef.current}`);
      } else if (event.type === 'turn.canceled') {
        finishAnnouncement('Assistant response stopped.');
      } else {
        updateAssistant(assistantId, (message) => ({
          ...message,
          state: 'failed',
          text: safeFailure,
        }));
        finishAnnouncement(safeFailure);
      }
      activeTurnRef.current = null;
      assistantMessageRef.current = null;
      actionRevisionRef.current.delete(event.turnId);
      actionCommitRef.current.delete(event.turnId);
      actionFailureRef.current.delete(event.turnId);
      authoritativeResultRef.current.delete(event.turnId);
      terminalTurnRef.current.delete(event.turnId);
      setTurn(null);
    })();
  };

  receiveEventRef.current = receiveEvent;

  const connect = async () => {
    if (sessionRef.current !== null) return sessionRef.current;
    if (connectionPromiseRef.current !== null) return connectionPromiseRef.current;

    const pendingConnection = (async (): Promise<ProductPalSessionHandle | null> => {
      if (!projectReady) {
        setRuntimeStatus('checking');
        return null;
      }
      setRuntimeStatus('checking');
      subscriptionRef.current?.();
      subscriptionRef.current = null;
      try {
        const status = await boundedUiOperation(
          () => harness.runtime.getStatus(projectId),
          PRODUCT_PAL_UI_START_TIMEOUT_MS,
        );
        if (status === undefined) throw new Error('Assistant status did not resolve in time.');
        if (status.state !== 'available' && status.state !== 'degraded') {
          setRuntimeStatus(status.state);
          return null;
        }
        const handle = await boundedUiOperation(
          () =>
            harness.runtime.openOrResumeSession({
              projectId,
              requestId: 's03-open-session',
            }),
          PRODUCT_PAL_UI_START_TIMEOUT_MS,
        );
        if (handle === undefined) throw new Error('Assistant session did not open in time.');
        lastEventSequenceRef.current = -1;
        terminalTurnRef.current.clear();
        sessionRef.current = handle;
        setSession(handle);
        setRuntimeStatus(status.state);
        subscriptionRef.current = harness.runtime.subscribe(
          { projectId, sessionId: handle.sessionId },
          (event) => receiveEventRef.current(event),
        );
        return handle;
      } catch {
        setRuntimeStatus('unavailable');
        return null;
      }
    })();
    connectionPromiseRef.current = pendingConnection;
    try {
      return await pendingConnection;
    } finally {
      if (connectionPromiseRef.current === pendingConnection) connectionPromiseRef.current = null;
    }
  };

  useEffect(() => {
    let disposed = false;
    void connect().then((handle) => {
      if (disposed && handle !== null) subscriptionRef.current?.();
    });
    return () => {
      disposed = true;
      subscriptionRef.current?.();
      subscriptionRef.current = null;
      clearTurnWatchdog();
      if (announcementTimerRef.current !== null) {
        globalThis.clearTimeout(announcementTimerRef.current);
      }
    };
  }, [harness, projectId, projectReady]);

  useEffect(() => {
    const node = conversationRef.current;
    if (node === null) return;
    const handleScroll = () => {
      const distanceFromLatest = node.scrollHeight - node.clientHeight - node.scrollTop;
      const atLatest = distanceFromLatest <= 32;
      stickToLatestRef.current = atLatest;
      setIsAtLatestMessage(atLatest);
    };
    node.addEventListener('scroll', handleScroll);
    handleScroll();
    return () => node.removeEventListener('scroll', handleScroll);
  }, []);

  useLayoutEffect(() => {
    if (!drawerOpen && drawerWasOpenRef.current) {
      drawerWasOpenRef.current = false;
      drawerOpenerRef.current?.focus();
    } else if (drawerOpen) {
      drawerWasOpenRef.current = true;
    }
    if (drawerOpen) closeDrawerRef.current?.focus();
  }, [drawerOpen]);

  /* Keep new turns in view until the user chooses to read older messages. */
  useEffect(() => {
    const node = conversationRef.current;
    if (node === null || !stickToLatestRef.current) return;
    node.scrollTop = node.scrollHeight;
    setIsAtLatestMessage(true);
  }, [messages]);

  const jumpToLatest = () => {
    const node = conversationRef.current;
    if (node === null) return;
    node.scrollTop = node.scrollHeight;
    stickToLatestRef.current = true;
    setIsAtLatestMessage(true);
  };

  const trapDrawerFocus = (event: KeyboardEvent<HTMLElement>) => {
    if (!drawerOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onCloseDrawer();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = Array.from(
      drawerRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), textarea:not(:disabled), input:not(:disabled)',
      ) ?? [],
    );
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (first === undefined || last === undefined) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const sendPrompt = async (prompt: string, retry: boolean) => {
    const currentSession = session ?? sessionRef.current;
    if (
      (currentSession === null &&
        (!projectReady || runtimeStatus === 'unavailable' || runtimeStatus === 'not-configured')) ||
      activeTurnRef.current !== null ||
      startingTurnRef.current
    ) {
      return;
    }
    startingTurnRef.current = true;
    setStartingTurn(true);
    sequenceRef.current += 1;
    const sequence = sequenceRef.current;
    const assistantId = `assistant-${sequence}`;
    const userMessage: ConversationMessage = {
      id: `user-${sequence}`,
      role: 'user',
      text: prompt,
      state: 'complete',
      at: new Date().toISOString(),
    };
    const assistantMessage: ConversationMessage = {
      id: assistantId,
      role: 'assistant',
      text: '',
      state: 'streaming',
      at: new Date().toISOString(),
    };
    setMessages((current) => [...current, ...(retry ? [] : [userMessage]), assistantMessage]);
    setLastPrompt(prompt);
    assistantMessageRef.current = assistantId;
    streamedTextRef.current = '';
    setAnnouncement('Assistant is responding.');
    const turnIdentity = uniqueTurnIdentity();
    const messageId = `s06-message-${turnIdentity}`;
    const eventSequenceBeforeStart = lastEventSequenceRef.current;
    try {
      const connectedSession = currentSession ?? (await connect());
      if (connectedSession === null) throw new Error('Assistant session did not open.');
      const synchronizedRevision =
        beforeStartTurn === undefined
          ? null
          : ((await boundedUiOperation(
              () => beforeStartTurn(arena),
              PRODUCT_PAL_UI_PERSISTENCE_TIMEOUT_MS,
            )) ?? null);
      if (beforeStartTurn !== undefined && synchronizedRevision === null)
        throw new Error('The project could not be saved before the assistant replied.');
      if (arena === 'Brainstorm') brainstorm.recordInstruction(messageId, prompt);
      const persisted = await recordTurn(
        {
          projectId,
          turnId: messageId,
          arena,
          actor: 'user',
          content: prompt,
          status: 'completed',
        },
        harness.persistTurn,
      );
      if (!persisted) throw new Error('Assistant message could not be saved.');
      const startTurnInput = {
        idempotencyKey: `s03-turn-${turnIdentity}`,
        projectId,
        sessionId: connectedSession.sessionId,
        arena,
        expectedWorkingRevision:
          synchronizedRevision ??
          (arena === 'Brainstorm'
            ? brainstorm.getSnapshot().project.arenas.Brainstorm.workingRevision
            : arena === 'System'
              ? system.getSnapshot().project.arenas.System.workingRevision
              : arena === 'Design'
                ? design.getSnapshot().project.arenas.Design.workingRevision
                : arena === 'Product'
                  ? product.getSnapshot().project.arenas.Product.workingRevision
                  : exportSession.getSnapshot().project.arenas.Export.workingRevision),
        requestId: `s03-request-${turnIdentity}`,
        messageId,
        message: prompt,
      };
      const pendingStart = harness.runtime.startTurn(startTurnInput);
      const handle = await boundedUiOperation(() => pendingStart, PRODUCT_PAL_UI_START_TIMEOUT_MS);
      if (handle === undefined) {
        void pendingStart
          .then((lateHandle) =>
            boundedUiOperation(
              () =>
                harness.runtime.cancelTurn({
                  projectId,
                  sessionId: lateHandle.sessionId,
                  turnId: lateHandle.turnId,
                  requestId: `s03-start-timeout-cancel-${sequence}`,
                }),
              PRODUCT_PAL_UI_PERSISTENCE_TIMEOUT_MS,
            ),
          )
          .catch(() => undefined);
        throw new Error('Assistant did not finish in time.');
      }
      activeTurnRef.current = handle;
      updateAssistant(assistantId, (message) => ({ ...message, turnId: handle.turnId }));
      setTurn(handle);
      subscriptionRef.current?.();
      subscriptionRef.current = harness.runtime.subscribe(
        {
          projectId,
          sessionId: handle.sessionId,
          afterSequence: eventSequenceBeforeStart,
        },
        (event) => receiveEventRef.current(event),
      );
      clearTurnWatchdog();
      const armTurnWatchdog = () => {
        clearTurnWatchdog();
        turnWatchdogRef.current = globalThis.setTimeout(() => {
          turnWatchdogRef.current = null;
          if (activeTurnRef.current?.turnId !== handle.turnId) return;
          void (async () => {
            await boundedUiOperation(
              () =>
                harness.runtime.cancelTurn({
                  projectId,
                  sessionId: handle.sessionId,
                  turnId: handle.turnId,
                  requestId: `s03-timeout-${sequence}`,
                }),
              PRODUCT_PAL_UI_PERSISTENCE_TIMEOUT_MS,
            );
            if (activeTurnRef.current?.turnId !== handle.turnId) return;
            receiveEventRef.current({
              type: 'turn.failed',
              eventId: `ui-watchdog-${handle.turnId}`,
              sequence: Number.MAX_SAFE_INTEGER,
              projectId,
              sessionId: handle.sessionId,
              turnId: handle.turnId,
              requestId: handle.requestId,
              arena: handle.arena,
              error: {
                code: 'TIMEOUT',
                message: 'Assistant did not finish within the response window.',
                requestId: handle.requestId,
                retryable: true,
              },
            });
          })();
        }, PRODUCT_PAL_UI_TURN_TIMEOUT_MS);
      };
      armTurnWatchdogRef.current = armTurnWatchdog;
      armTurnWatchdog();
      startingTurnRef.current = false;
      setStartingTurn(false);
      harness.driveTurn(handle, prompt);
    } catch (error) {
      globalThis.console?.warn?.(
        `[product-pal] start failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      clearTurnWatchdog();
      await recordTurn(
        {
          projectId,
          turnId: `failed-${messageId}`,
          arena,
          actor: 'product-pal',
          content: safeFailure,
          status: 'failed',
          replyToTurnId: messageId,
        },
        harness.persistTurn,
      );
      updateAssistant(assistantId, (message) => ({
        ...message,
        state: 'failed',
        text: safeFailure,
      }));
      assistantMessageRef.current = null;
      activeTurnRef.current = null;
      startingTurnRef.current = false;
      setStartingTurn(false);
      setTurn(null);
      finishAnnouncement(safeFailure);
    }
  };

  const stop = () => {
    if (session === null || turn === null) return;
    void harness.runtime.cancelTurn({
      projectId,
      sessionId: session.sessionId,
      turnId: turn.turnId,
      requestId: `s03-stop-${sequenceRef.current}`,
    });
  };

  const statusText = runtimeStatus === 'checking' ? 'Checking' : SAFE_STATUS[runtimeStatus];
  const activityText =
    startingTurn || turn !== null
      ? 'Preparing a response'
      : runtimeStatus === 'checking'
        ? 'Connecting'
        : messages.at(-1)?.state === 'failed'
          ? 'Response failed'
          : 'Ready';
  const canSend =
    session !== null &&
    (runtimeStatus === 'available' || runtimeStatus === 'degraded') &&
    turn === null &&
    !startingTurn;
  const composerBlocked =
    !projectReady ||
    turn !== null ||
    startingTurn ||
    runtimeStatus === 'unavailable' ||
    runtimeStatus === 'not-configured';
  const assistantComposerCanSend = !composerBlocked && (runtimeStatus === 'checking' || canSend);
  const assistantMessages = useMemo(
    () => messages.map((message) => assistantMessageFor(message, toolActivities)),
    [messages, toolActivities],
  );
  const assistantRuntime = useExternalStoreRuntime({
    messages: assistantMessages,
    convertMessage: (message) => message,
    isRunning: startingTurn || turn !== null,
    isSendDisabled: !assistantComposerCanSend,
    onNew: async (message) => {
      const prompt =
        typeof message.content === 'string'
          ? message.content
          : message.content
              .filter((part) => part.type === 'text')
              .map((part) => (part.type === 'text' ? part.text : ''))
              .join('');
      await sendPromptRef.current(prompt, false);
    },
  });
  sendPromptRef.current = sendPrompt;
  // The context line reads every arena; re-render when any of them changes.
  const [, refreshContext] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const unsubscribe = [brainstorm, system, design, product, exportSession].map((arenaSession) =>
      arenaSession.subscribe(refreshContext),
    );
    return () => unsubscribe.forEach((stop) => stop());
  }, [brainstorm, design, exportSession, product, system]);
  const brainstormSnapshot = brainstorm.getSnapshot();
  const systemSnapshot = system.getSnapshot();
  const designSnapshot = design.getSnapshot();
  const productSnapshot = product.getSnapshot();
  const exportSnapshot = exportSession.getSnapshot();
  const revisionOf = (key: PresentationArena): number | undefined =>
    brainstormSnapshot.project.arenas?.[key]?.workingRevision;
  const decisionsWritten = brainstormSnapshot.payload.decisions.filter(
    (decision) => decision.value.trim() !== '',
  ).length;
  const planSaved = brainstormSnapshot.acceptedSnapshot !== null;
  const exportArena = exportSnapshot.project.arenas?.Export;
  const exportFilesConfirmed =
    exportSnapshot.package != null &&
    exportArena !== undefined &&
    exportArena.acceptedSnapshots.some(
      (snapshot) =>
        snapshot.id === exportArena.currentAcceptedSnapshotId &&
        snapshot.sourceWorkingRevision === exportArena.workingRevision,
    );
  const selectionContext =
    (arena === 'System' || arena === 'Design') && selectionActivity != null
      ? [
          {
            icon: <MousePointer2 aria-hidden="true" />,
            label: selectionActivity.name,
            strong: true,
          },
          { label: selectionActivity.detail },
          ...(revisionOf(arena) === undefined ? [] : [{ label: `r${String(revisionOf(arena))}` }]),
        ]
      : null;
  const contextItems: { label: string; icon?: ReactElement; strong?: boolean }[] =
    selectionContext !== null
      ? selectionContext
      : arena === 'Brainstorm' && planActivity?.reviewing === true
        ? [
            { icon: <ScrollText aria-hidden="true" />, label: 'Reviewing the plan', strong: true },
            {
              label: `${decisionsWritten} of ${brainstormSnapshot.payload.decisions.length} written`,
            },
          ]
        : arena === 'Brainstorm' && planActivity?.editing != null
          ? [
              {
                icon: <ScrollText aria-hidden="true" />,
                label: 'Grounded in the brief',
                strong: true,
              },
              {
                label: `You are editing ${planActivity.editing.charAt(0)}${planActivity.editing.slice(1).toLowerCase()}`,
              },
            ]
          : arena === 'Brainstorm'
            ? [
                {
                  icon: <ScrollText aria-hidden="true" />,
                  label: planSaved ? 'Grounded in the saved plan' : 'Grounded in the brief',
                  strong: true,
                },
                {
                  label:
                    decisionsWritten === 0
                      ? 'Nothing written yet'
                      : `${decisionsWritten} of ${brainstormSnapshot.payload.decisions.length} written`,
                },
                ...(decisionsWritten === 0 || revisionOf('Brainstorm') === undefined
                  ? []
                  : [
                      {
                        label: planSaved
                          ? `revision ${String(revisionOf('Brainstorm'))}`
                          : `working revision ${String(revisionOf('Brainstorm'))}`,
                      },
                    ]),
              ]
            : arena === 'System'
              ? systemSnapshot.payload === null
                ? [
                    {
                      icon: <ScrollText aria-hidden="true" />,
                      label: 'Grounded in the saved plan',
                      strong: true,
                    },
                    ...(acceptedRevisionLabel(brainstormSnapshot.project, 'Brainstorm') === null
                      ? []
                      : [
                          {
                            label:
                              acceptedRevisionLabel(brainstormSnapshot.project, 'Brainstorm') ?? '',
                          },
                        ]),
                  ]
                : [
                    {
                      icon: <Workflow aria-hidden="true" />,
                      label: 'Grounded in the structure',
                      strong: true,
                    },
                    { label: `${String(systemSnapshot.payload.components.length)} parts` },
                    ...(revisionOf('System') === undefined
                      ? []
                      : [{ label: `r${String(revisionOf('System'))}` }]),
                  ]
              : arena === 'Design'
                ? designSnapshot.artifact === null
                  ? [
                      {
                        icon: <Workflow aria-hidden="true" />,
                        label: 'Grounded in the saved structure',
                        strong: true,
                      },
                      ...(acceptedRevisionLabel(brainstormSnapshot.project, 'System') === null
                        ? []
                        : [
                            {
                              label:
                                acceptedRevisionLabel(brainstormSnapshot.project, 'System') ?? '',
                            },
                          ]),
                    ]
                  : [
                      {
                        icon: <Frame aria-hidden="true" />,
                        label: 'Grounded in the design',
                        strong: true,
                      },
                      { label: `${String(designSnapshot.artifact.screens.length)} screens` },
                      { label: `${String(designSnapshot.artifact.nodes.length)} items` },
                      ...(revisionOf('Design') === undefined
                        ? []
                        : [{ label: `r${String(revisionOf('Design'))}` }]),
                    ]
                : arena === 'Product'
                  ? productSnapshot.artifact?.source === undefined
                    ? [
                        {
                          icon: <Frame aria-hidden="true" />,
                          label: 'Grounded in the saved design',
                          strong: true,
                        },
                        ...(acceptedRevisionLabel(brainstormSnapshot.project, 'Design') === null
                          ? []
                          : [
                              {
                                label:
                                  acceptedRevisionLabel(brainstormSnapshot.project, 'Design') ?? '',
                              },
                            ]),
                      ]
                    : previewActivity?.view === 'source'
                      ? [
                          {
                            icon: <FileCode aria-hidden="true" />,
                            label: previewActivity.file,
                            strong: true,
                          },
                          { label: checkLabelFor(productSnapshot) },
                          ...(revisionOf('Product') === undefined
                            ? []
                            : [{ label: `r${String(revisionOf('Product'))}` }]),
                        ]
                      : [
                          {
                            icon: <AppWindow aria-hidden="true" />,
                            label: 'Live preview',
                            strong: true,
                          },
                          {
                            label: `${String(productSnapshot.artifact.source.files.length)} files`,
                          },
                          { label: checkLabelFor(productSnapshot) },
                        ]
                  : exportSnapshot.lastOutcome === 'Export saved.' && exportSnapshot.package != null
                    ? [
                        {
                          icon: <PackageCheck aria-hidden="true" />,
                          label: 'Exported',
                          strong: true,
                        },
                        { label: `${String(exportSnapshot.package.files.length)} files` },
                      ]
                    : [
                        {
                          icon: exportFilesConfirmed ? (
                            <PackageCheck aria-hidden="true" />
                          ) : (
                            <Package aria-hidden="true" />
                          ),
                          label: 'Export',
                          strong: true,
                        },
                        {
                          label:
                            exportSnapshot.package === null
                              ? 'not checked'
                              : `${String(exportSnapshot.package.files.length)} files`,
                        },
                        ...(exportFilesConfirmed ? [{ label: 'confirmed' }] : []),
                      ];
  const activeToolActivities =
    turn === null ? [] : toolActivities.filter((tool) => tool.id.startsWith(`${turn.turnId}:`));
  const runningTool = activeToolActivities.filter((tool) => tool.state === 'running').at(-1);
  const workingLabel = runningTool === undefined ? `${activityText}…` : `${runningTool.label}…`;
  const headerActivity = runningTool === undefined ? activityText : runningTool.label;
  const orbitState =
    runtimeStatus === 'unavailable' || runtimeStatus === 'not-configured'
      ? 'unavailable'
      : turn !== null || startingTurn
        ? 'thinking'
        : 'ready';

  if (collapsed && !drawerOpen) {
    return collapsedVariant === 'askbar' ? (
      <aside className="product-pal product-pal-collapsed pal-askbar" aria-label="Product Pal">
        <button
          ref={drawerOpenerRef}
          className="pal-askbar-button"
          type="button"
          aria-label="Open Product Pal"
          onClick={onOpenDrawer}
        >
          <Orbit r={9} state={orbitState} />
          <span className="pal-askbar-placeholder">Ask Product Pal…</span>
          {unread ? <span className="pal-unread" aria-hidden="true" /> : null}
          {unread ? <span className="screen-reader-only">Product Pal has replied.</span> : null}
          <span className="pal-askbar-send" aria-hidden="true">
            <ArrowUp />
          </span>
        </button>
      </aside>
    ) : (
      <aside className="product-pal product-pal-collapsed pal-margin-tab" aria-label="Product Pal">
        <button
          ref={drawerOpenerRef}
          className="icon-button"
          type="button"
          aria-label="Open Product Pal"
          title="Open Product Pal"
          onClick={onOpenDrawer}
        >
          <PanelRightOpen aria-hidden="true" />
        </button>
        <button
          type="button"
          className="pal-margin-tab-label"
          tabIndex={-1}
          aria-hidden="true"
          onClick={onOpenDrawer}
        >
          <span className="pal-margin-tab-orbit">
            <Orbit r={11} state={orbitState} />
            {unread ? <span className="pal-unread" /> : null}
          </span>
          <span className="pal-margin-tab-name">Product Pal</span>
        </button>
        {unread ? <span className="screen-reader-only">Product Pal has replied.</span> : null}
      </aside>
    );
  }

  const emptyState =
    runtimeStatus === 'unavailable' || runtimeStatus === 'not-configured' ? (
      <p className="conversation-unavailable">
        No provider is configured, or it could not be reached. Everything on the canvas still works
        by hand — Product Pal only ever proposes.
      </p>
    ) : arena === 'Brainstorm' && decisionsWritten === 0 ? (
      <div className="conversation-empty">
        <Orbit r={22} state="ready" />
        <p className="conversation-empty-title">Start with the idea.</p>
        <span className="conversation-empty-body">
          Describe what you want to make, in your own words. Product Pal writes it into the brief;
          you can edit, reject or reopen any line.
        </span>
        <StarterPrompts
          prompts={[
            'It’s an app for…',
            'The people I’m making this for are…',
            'The problem I want to solve is…',
          ]}
        />
      </div>
    ) : (
      <div className="conversation-empty">
        <Orbit r={22} state="ready" />
        <p className="conversation-empty-title">Ask about the step you are on.</p>
        <span className="conversation-empty-body">
          Tell Product Pal what to change, check or explain. It proposes; you decide what is
          applied.
        </span>
      </div>
    );

  const panelContent = (
    <aside
      ref={drawerRef}
      className={`product-pal ${drawerOpen ? 'product-pal-drawer-open' : 'product-pal-contextual'}`}
      data-arena={arena}
      data-presentation={drawerOpen ? 'drawer' : presentation}
      aria-label="Product Pal"
      aria-labelledby="product-pal-title"
      onKeyDown={trapDrawerFocus}
    >
      <div className="pal-header">
        <Orbit r={11} state={orbitState} className="pal-header-orbit" />
        <div className="pal-header-copy">
          <h2 id="product-pal-title">Product Pal</h2>
          <ProductPalThinking
            label={orbitState === 'unavailable' ? 'Unavailable' : headerActivity}
            active={turn !== null || startingTurn || orbitState === 'unavailable'}
            arena={arenaLabel(arena)}
          />
        </div>
        <div className="pal-header-actions">
          {drawerOpen ? (
            <button
              ref={(node) => {
                closeDrawerRef.current = node;
                if (node !== null && drawerOpen) node.focus();
              }}
              className="icon-button drawer-close"
              type="button"
              aria-label="Close Product Pal"
              onClick={onCloseDrawer}
            >
              <X aria-hidden="true" />
            </button>
          ) : onFold === undefined || presentation === 'stage' ? null : (
            <button
              className="icon-button pal-fold"
              type="button"
              aria-label="Fold Product Pal into the margin"
              title="Fold Product Pal into the margin"
              onClick={onFold}
            >
              <PanelRightClose aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <ProductPalContext items={contextItems.map((item) => ({ ...item }))} />

      {/* Runtime state stays in the accessibility tree and keeps announcing
          changes, but a healthy runtime is the expected case and does not earn
          a permanent banner. Only an unavailable runtime becomes visible. */}
      <div
        className={
          runtimeStatus === 'unavailable'
            ? `runtime-status runtime-${runtimeStatus}`
            : 'screen-reader-only'
        }
        role="status"
        aria-live="polite"
      >
        <CircleAlert aria-hidden="true" />
        <span className="runtime-status-copy">
          <strong className="screen-reader-only">Product Pal: {statusText}</strong>
          {runtimeStatus === 'unavailable' ? (
            <>
              <strong aria-hidden="true">Product Pal is unavailable</strong>
              <span>Every step still works by hand.</span>
            </>
          ) : null}
        </span>
        {runtimeStatus === 'unavailable' && (
          <button className="button button-sm" type="button" onClick={() => void connect()}>
            Try again
          </button>
        )}
      </div>

      <div className="conversation-shell">
        <ThreadPrimitive.Root className="assistant-ui-thread">
          <ThreadPrimitive.Viewport
            ref={conversationRef}
            className="conversation"
            aria-label="Product Pal conversation"
            tabIndex={0}
            autoScroll={false}
          >
            <AiElementsConversation className="assistant-ui-conversation" stickToBottom={false}>
              {messages.length === 0 ? (
                emptyState
              ) : (
                <ConversationMessages
                  messages={messages}
                  safeFailure={safeFailure}
                  scrollRef={conversationRef}
                  toolActivities={toolActivities}
                />
              )}
              {preparedChange === null ||
              !isChangeStillOpen(
                preparedChange,
                productSnapshot.project.arenas?.Product?.workingRevision,
              ) ? null : (
                <div className="pal-outcome-cards" id="product-pal-change-preview">
                  <ProductPalApproval
                    summary={preparedChange.summary}
                    busy={promoting}
                    preview={
                      <ol className="pal-change-files" aria-label="Files in this change">
                        {preparedChange.files.map((file, index) => (
                          <li
                            key={`${file.kind}:${file.path}`}
                            className="pal-change-file"
                            data-kind={file.kind}
                          >
                            <details open={index === 0 && preparedChange.files.length <= 2}>
                              <summary>
                                <strong>{PREPARED_KIND_WORDS[file.kind]}</strong>
                                <code className="pal-diff-path">
                                  {file.kind === 'renamed'
                                    ? `${file.from ?? ''} → ${file.path}`
                                    : file.path}
                                </code>
                              </summary>
                              {file.kind === 'renamed' && file.before === file.after ? (
                                <p className="pal-proposal-note">The contents stay the same.</p>
                              ) : (
                                <ProductPalChangePreview
                                  path={file.path}
                                  before={file.before}
                                  after={file.after}
                                />
                              )}
                            </details>
                          </li>
                        ))}
                      </ol>
                    }
                    onApprove={() => {
                      if (promoting) return;
                      setPromoting(true);
                      void product
                        .promoteSourceChange(preparedChange.promotion)
                        .then(async (result) => {
                          if (!result.ok) {
                            toast.error('That change could not be applied.');
                            return;
                          }
                          setPreparedChange(null);
                          await refreshFromCanonicalAuthority?.('Product', undefined);
                          toast.success('Change applied to the app.');
                        })
                        .finally(() => setPromoting(false));
                    }}
                    onDismiss={() => {
                      // The change stays in the working sandbox; only the decision is
                      // deferred, so nothing is silently thrown away.
                      setPreparedChange(null);
                      toast('Left for you to review.');
                    }}
                  />
                </div>
              )}
            </AiElementsConversation>
          </ThreadPrimitive.Viewport>
        </ThreadPrimitive.Root>
        {!isAtLatestMessage && messages.length > 0 ? (
          <button
            className="conversation-jump"
            type="button"
            onClick={jumpToLatest}
            aria-label="Jump to latest message"
          >
            <ArrowDown aria-hidden="true" />
            Latest message
          </button>
        ) : null}
      </div>

      <p className="screen-reader-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>

      <ProductPalComposer
        disabled={composerBlocked}
        placeholder={
          arena === 'Brainstorm' && decisionsWritten > 0
            ? 'Ask about the plan…'
            : arena === 'Product' && previewActivity?.view === 'source'
              ? 'Ask about the source…'
              : COMPOSER_PLACEHOLDERS[arena]
        }
        turnActive={turn !== null}
        workingLabel={workingLabel}
        unavailable={runtimeStatus === 'unavailable' || runtimeStatus === 'not-configured'}
        showRetry={messages.some((message) => message.state === 'failed') && lastPrompt !== null}
        onSubmit={(prompt) => sendPrompt(prompt, false)}
        onStop={stop}
        onRetry={() => {
          if (lastPrompt !== null) void sendPrompt(lastPrompt, true);
        }}
      />
    </aside>
  );

  const panel = (
    <AssistantRuntimeProvider runtime={assistantRuntime}>
      {drawerOpen ? (
        <Dialog.Root open onOpenChange={(open) => !open && onCloseDrawer()}>
          <Dialog.Portal>
            <Dialog.Backdrop className="product-pal-dialog-backdrop" />
            <Dialog.Viewport className="product-pal-dialog-viewport" data-variant={drawerVariant}>
              <Dialog.Popup
                className="product-pal-dialog-popup"
                data-variant={drawerVariant}
                aria-labelledby="product-pal-title"
                initialFocus={closeDrawerRef}
                onKeyDown={trapDrawerFocus}
              >
                {drawerVariant === 'sheet' ? (
                  <span className="product-pal-sheet-handle" aria-hidden="true" />
                ) : null}
                {panelContent}
              </Dialog.Popup>
            </Dialog.Viewport>
          </Dialog.Portal>
        </Dialog.Root>
      ) : (
        panelContent
      )}
    </AssistantRuntimeProvider>
  );

  return panel;
};
