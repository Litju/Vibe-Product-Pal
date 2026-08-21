import {
  useLayoutEffect,
  useMemo,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type RefObject,
} from 'react';
import { ArrowRight, X } from 'lucide-react';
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
  ProductPalRecommendation,
  ProductPalTaskProgress,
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

const ProductPalAssistantToolUi: ToolCallMessagePartComponent = ({ toolName, isError, result }) => {
  const resultState =
    result !== null && typeof result === 'object' && !Array.isArray(result)
      ? (result as { readonly state?: unknown }).state
      : undefined;
  const state: ProductPalToolActivityModel['state'] =
    isError === true ? 'failed' : resultState === 'completed' ? 'completed' : 'running';
  return (
    <ProductPalToolChips
      compact
      tools={[
        {
          id: `assistant-tool-${toolName}`,
          label: productPalToolLabel(toolName, state),
          technicalName: toolName,
          state,
        },
      ]}
    />
  );
};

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

const ProductPalAssistantMessage = ({ safeFailureText }: { readonly safeFailureText: string }) => {
  const message = useAuiState((state) => state.message);
  const status = message.status?.type;
  const isStreaming = status === 'running';
  const isFailed = status === 'incomplete' && message.status?.reason === 'error';
  const isStopped = status === 'incomplete' && message.status?.reason === 'cancelled';
  return (
    <MessagePrimitive.Root
      className={`message message-${message.role} message-${isStreaming ? 'streaming' : isFailed ? 'failed' : isStopped ? 'stopped' : 'complete'}`}
    >
      <p className="message-author">{message.role === 'user' ? 'You' : 'Assistant'}</p>
      {isFailed ? (
        <div className="message-failure-card">
          <span>Response</span>
          <p>{safeFailureText}</p>
          <small>Nothing changed</small>
        </div>
      ) : (
        <ProductPalStreamingText streaming={isStreaming}>
          <MessagePrimitive.Parts
            components={message.role === 'assistant' ? assistantParts : userParts}
          />
        </ProductPalStreamingText>
      )}
      {isStopped && <small>Stopped</small>}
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
}: {
  readonly message: ConversationMessage;
  readonly safeFailureText: string;
}) => {
  const isStreaming = message.state === 'streaming';
  const isFailed = message.state === 'failed';
  const isStopped = message.state === 'stopped';
  return (
    <article
      className={`message message-${message.role} message-${isStreaming ? 'streaming' : isFailed ? 'failed' : isStopped ? 'stopped' : 'complete'}`}
      data-product-pal-pending-message={message.id}
    >
      <p className="message-author">{message.role === 'user' ? 'You' : 'Assistant'}</p>
      {isFailed ? (
        <div className="message-failure-card">
          <span>Response</span>
          <p>{safeFailureText}</p>
          <small>Nothing changed</small>
        </div>
      ) : (
        <ProductPalStreamingText streaming={isStreaming}>
          {message.role === 'assistant' ? (
            <AiElementsResponse>
              {message.text || (isStreaming ? 'Responding…' : '')}
            </AiElementsResponse>
          ) : (
            <p className="message-plain-text">{message.text}</p>
          )}
        </ProductPalStreamingText>
      )}
      {isStopped ? <small>Stopped</small> : null}
    </article>
  );
};

const ProductPalComposer = ({
  disabled,
  placeholder,
  turnActive,
  showRetry,
  onSubmit,
  onStop,
  onRetry,
}: {
  readonly disabled: boolean;
  readonly placeholder: string;
  readonly turnActive: boolean;
  readonly showRetry: boolean;
  readonly onSubmit: (prompt: string) => Promise<void>;
  readonly onStop: () => void;
  readonly onRetry: () => void;
}) => {
  const aui = useAui();
  const draft = useAuiState((state) => state.composer.text);
  const submit = () => {
    if (disabled || draft.trim() === '') return;
    void onSubmit(draft);
    void aui.composer.reset();
  };

  return (
    <ProductPalPromptBar disabled={disabled} turnActive={turnActive}>
      <ThreadPrimitive.Root className="assistant-ui-composer-thread">
        <ComposerPrimitive.Root className="composer">
          <label htmlFor="product-pal-composer">Message assistant</label>
          <PromptInput disabled={disabled} maxHeight={140} onSubmit={submit}>
            <PromptInputTextarea
              id="product-pal-composer"
              placeholder={placeholder}
              aria-label="Message assistant"
            />
            <PromptInputActions className="composer-actions">
              {!turnActive ? (
                <button
                  className="button button-accent"
                  type="button"
                  disabled={disabled}
                  aria-keyshortcuts="Enter"
                  title="Send message (Enter)"
                  onClick={(event) => {
                    event.preventDefault();
                    submit();
                  }}
                >
                  Send
                </button>
              ) : (
                <button className="button button-danger" type="button" onClick={onStop}>
                  Stop
                </button>
              )}
              {!turnActive && showRetry ? (
                <button className="button button-quiet" type="button" onClick={onRetry}>
                  Try again
                </button>
              ) : null}
            </PromptInputActions>
          </PromptInput>
        </ComposerPrimitive.Root>
      </ThreadPrimitive.Root>
    </ProductPalPromptBar>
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
}: {
  readonly messages: readonly ConversationMessage[];
  readonly safeFailure: string;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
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
          />
        ))
      )}
    </>
  );
};
const synchronizationFailure =
  'The assistant changed the workspace, but the save could not be verified. The visible state was kept; try again.';
const PRODUCT_PAL_UI_TURN_TIMEOUT_MS = 100_000;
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

const COMPOSER_PLACEHOLDERS: Readonly<Record<PresentationArena, string>> = {
  Brainstorm: 'Describe what you want to make…',
  System: 'Ask about the structure…',
  Design: 'Ask about this design…',
  Product: 'Ask about the preview…',
  Export: 'Ask about saving the app…',
};

/** A change waiting in the working sandbox for the person's decision. */
interface PreparedSourceChange {
  readonly promotion: unknown;
  readonly path: string;
  readonly before: string;
  readonly after: string;
  readonly summary: string;
}

const asRecord = (value: unknown): Readonly<Record<string, unknown>> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;

/**
 * Reads a prepared change out of what the canonical server returned.
 *
 * The promotion is passed back untouched when the person approves it, so which
 * change is applied is decided entirely by the server that prepared it.
 */
const preparedSourceChangeFrom = (
  output: unknown,
  currentSource: readonly { readonly path: string; readonly content: string }[],
): PreparedSourceChange | null => {
  const data = asRecord(asRecord(output)?.data);
  const promotion = asRecord(data?.promotion);
  const diff = asRecord(promotion?.diff);
  const files = Array.isArray(diff?.files) ? diff.files : [];
  const changed = files.map(asRecord).find((file) => typeof file?.path === 'string');
  if (promotion === null || changed === undefined || changed === null) return null;
  const path = changed.path as string;
  const after = typeof changed.content === 'string' ? changed.content : '';
  const before = currentSource.find((file) => file.path === path)?.content ?? '';
  if (before === after) return null;
  return {
    promotion,
    path,
    before,
    after,
    summary: `Product Pal prepared a change to ${path}.`,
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
}: {
  readonly projectId: string;
  readonly projectName: string;
  readonly arena: PresentationArena;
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
  const authoritativeResultRef = useRef(new Set<string>());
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
      setToolActivities((current) =>
        [
          ...current.filter((tool) => tool.id !== toolId),
          {
            id: toolId,
            label: productPalToolLabel(event.request.toolName, 'running'),
            technicalName: event.request.toolName,
            state: 'running' as const,
            detail: toolDetailFor(event.request.toolName, event.request.payload),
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
          authoritativeResultRef.current.add(event.turnId);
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
          const refreshed =
            refreshFromCanonicalAuthority === undefined
              ? true
              : ((await boundedUiOperation(
                  () =>
                    refreshFromCanonicalAuthority(event.arena, {
                      ...(outputRecord === null ? {} : outputRecord),
                      expectedWorkingRevision: expectedRevision,
                    }),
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
          if (operationRecord?.toolName === 'navigate_arena') {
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
            const message = 'The workspace navigation could not be reflected. Nothing changed.';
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
      const captureAction = (apply: () => { readonly ok: boolean }, success: string): void => {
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
            if (!valid || !result.ok) {
              await acknowledgeTool(false, 'The change could not be saved.');
              return false;
            }
            const revision = await synchronizeAction();
            if (revision === null) {
              await acknowledgeTool(false, synchronizationFailure);
              return false;
            }
            return acknowledgeTool(true, success, revision);
          }),
        );
        if (result.ok) {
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
      if (
        serverAuthoritative &&
        event.type === 'turn.completed' &&
        actionCommitted &&
        authoritativeResultRef.current.has(event.turnId) &&
        refreshFromCanonicalAuthority !== undefined
      ) {
        // A provider can publish the action result at the session boundary. The
        // final read closes that race and keeps the rendered authority aligned
        // even when the action event was delivered after turn completion.
        const refreshed =
          (await boundedUiOperation(
            () =>
              refreshFromCanonicalAuthority(activeTurn.arena, {
                expectedWorkingRevision: activeTurn.expectedWorkingRevision,
              }),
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
    };
    const assistantMessage: ConversationMessage = {
      id: assistantId,
      role: 'assistant',
      text: '',
      state: 'streaming',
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
  const brainstormSnapshot = brainstorm.getSnapshot();
  const systemSnapshot = system.getSnapshot();
  const designSnapshot = design.getSnapshot();
  const productSnapshot = product.getSnapshot();
  const exportSnapshot = exportSession.getSnapshot();
  const contextItems =
    arena === 'Brainstorm'
      ? [
          {
            label: 'Product brief',
            value: `${brainstormSnapshot.payload.decisions.filter((decision) => decision.value.trim() !== '').length} of ${brainstormSnapshot.payload.decisions.length} written`,
          },
          {
            label: 'State',
            value: brainstormSnapshot.acceptedSnapshot === null ? 'In progress' : 'Saved',
          },
        ]
      : arena === 'System'
        ? [
            { label: 'Components', value: String(systemSnapshot.payload?.components.length ?? 0) },
            {
              label: 'Connections',
              value: String(systemSnapshot.payload?.relationships.length ?? 0),
            },
          ]
        : arena === 'Design'
          ? [
              { label: 'Screens', value: String(designSnapshot.artifact?.screens.length ?? 0) },
              { label: 'Items', value: String(designSnapshot.artifact?.nodes.length ?? 0) },
            ]
          : arena === 'Product'
            ? [
                {
                  label: 'Source files',
                  value: String(productSnapshot.artifact?.source?.files.length ?? 0),
                },
                { label: 'Issues', value: String(productSnapshot.diagnostics.length) },
              ]
            : [
                { label: 'Files', value: String(exportSnapshot.package?.files.length ?? 0) },
                {
                  label: 'State',
                  value: exportSnapshot.package === null ? 'Not checked' : 'Ready to confirm',
                },
              ];
  const activeToolActivities =
    turn === null ? [] : toolActivities.filter((tool) => tool.id.startsWith(`${turn.turnId}:`));
  if (collapsed && !drawerOpen) {
    return (
      <aside className="product-pal product-pal-collapsed" aria-label="Assistant">
        <span className="pal-collapsed-label">Ask assistant</span>
        <button
          ref={drawerOpenerRef}
          className="icon-button"
          type="button"
          aria-label="Open assistant"
          title="Open assistant"
          onClick={onOpenDrawer}
        >
          <ArrowRight size={16} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </aside>
    );
  }

  const panelContent = (
    <aside
      ref={drawerRef}
      className={`product-pal ${drawerOpen ? 'product-pal-drawer-open' : 'product-pal-contextual'}`}
      data-arena={arena}
      aria-label="Assistant"
      aria-labelledby="product-pal-title"
      onKeyDown={trapDrawerFocus}
    >
      <div className="pal-header">
        <div>
          <h2 id="product-pal-title">Assistant</h2>
          {/* One grounding line. The rail owns the arena and the workspace owns
              the revision, so neither is restated here. */}
          <p className="pal-grounding">
            {projectName}
            <span aria-hidden="true"> · </span>
            {arenaLabel(arena)}
          </p>
        </div>
        <div className="pal-header-actions">
          <button
            ref={(node) => {
              closeDrawerRef.current = node;
              if (node !== null && drawerOpen) node.focus();
            }}
            className="icon-button drawer-close"
            type="button"
            aria-label="Close assistant"
            onClick={onCloseDrawer}
          >
            <X size={16} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>
      </div>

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
        <span aria-hidden="true" />
        Assistant: {statusText}
        {runtimeStatus === 'unavailable' && (
          <button className="text-button" type="button" onClick={() => void connect()}>
            Try again
          </button>
        )}
      </div>

      <AnimatePresence initial={false} mode="wait">
        <motion.div
          key={`${turn?.turnId ?? 'idle'}-${startingTurn ? 'starting' : 'settled'}`}
          initial={reducedMotion ? false : { opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          {...(reducedMotion ? {} : { exit: { opacity: 0, y: -4 } })}
          transition={reducedMotion ? { duration: 0 } : { duration: 0.16, ease: 'easeOut' }}
        >
          <ProductPalThinking label={activityText} active={turn !== null || startingTurn} />
        </motion.div>
      </AnimatePresence>

      {activeToolActivities.length > 0 ? (
        <div className="pal-work-observability">
          <ProductPalToolChips tools={activeToolActivities} />
          <ProductPalTaskProgress tasks={activeToolActivities} />
        </div>
      ) : null}

      <ProductPalContext title={arenaLabel(arena)} items={contextItems} />

      <div className="conversation-shell">
        <ThreadPrimitive.Root className="assistant-ui-thread">
          <ThreadPrimitive.Viewport
            ref={conversationRef}
            className="conversation"
            aria-label="Assistant conversation"
            tabIndex={0}
            autoScroll={false}
          >
            <AiElementsConversation className="assistant-ui-conversation" stickToBottom={false}>
              {messages.length === 0 ? (
                <div className="conversation-empty">
                  <p>Ask about the step you are on.</p>
                  <span>Tell the assistant what to change, check, or explain.</span>
                </div>
              ) : (
                <ConversationMessages
                  messages={messages}
                  safeFailure={safeFailure}
                  scrollRef={conversationRef}
                />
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
            Jump to latest message
          </button>
        ) : null}
      </div>

      <p className="screen-reader-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>

      {preparedChange === null ? null : (
        <div className="pal-outcome-cards">
          <ProductPalRecommendation
            summary={preparedChange.summary}
            onPreview={() =>
              document
                .getElementById('product-pal-change-preview')
                ?.scrollIntoView({ block: 'nearest' })
            }
          />
          <ProductPalApproval
            summary={`Review ${preparedChange.path} before it becomes part of the app.`}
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
          <div id="product-pal-change-preview">
            <ProductPalChangePreview
              path={preparedChange.path}
              before={preparedChange.before}
              after={preparedChange.after}
            />
          </div>
        </div>
      )}

      <ProductPalComposer
        disabled={composerBlocked}
        placeholder={COMPOSER_PLACEHOLDERS[arena]}
        turnActive={turn !== null}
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
            <Dialog.Viewport className="product-pal-dialog-viewport">
              <Dialog.Popup
                className="product-pal-dialog-popup"
                aria-labelledby="product-pal-title"
                initialFocus={closeDrawerRef}
                onKeyDown={trapDrawerFocus}
              >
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
