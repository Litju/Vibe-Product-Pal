'use client';

import {
  Client,
  type ClientSession,
  type MessageResponse,
  type MessageStreamEvent,
  type SendTurnInput,
} from 'eve/client';
import {
  architectureProposalFrom,
  systemArchitectureProposalStore,
} from './system-architecture-proposal';
import type {
  NormalizedRuntimeEvent,
  OpenOrResumeSessionInput,
  ProductPalError,
  ProductPalRuntimeStatus,
  ProductPalSessionHandle,
  ProductPalSessionPort,
  ProductPalToolRequest,
  ProductPalTurnHandle,
  RuntimeCancelInput,
  RuntimeSubscriptionInput,
  RuntimeTurnInput,
} from '@vibeproductpal/contracts';
import type { Arena, JsonValue } from '@vibeproductpal/domain';
import type { VisualContext, VisualContextCaptureResult } from '@vibeproductpal/application';
import {
  canonicalHostHeaders,
  canonicalRequestHeaders,
} from '../product/platform/canonical-request';

type ClientLike = Pick<Client, 'health'> & {
  readonly sessions: {
    readonly create: <TOutput = unknown>(
      input: SendTurnInput<TOutput>,
    ) => Promise<{
      readonly response: MessageResponse<TOutput>;
      readonly session: ClientSession;
    }>;
    readonly attach: (
      sessionId: string,
      options?: { readonly streamIndex?: number },
    ) => ClientSession;
  };
};

type VisualCapture = Pick<VisualContextCaptureResult, 'context' | 'note' | 'page'>;
type WebRuntimeTurnInput = RuntimeTurnInput & { readonly screenContext?: VisualContext };

type NormalizedRuntimeEventWithoutSequence = {
  [Type in NormalizedRuntimeEvent['type']]: Omit<
    Extract<NormalizedRuntimeEvent, { readonly type: Type }>,
    'sequence'
  >;
}[NormalizedRuntimeEvent['type']];

type ActiveTurn = {
  readonly handle: ProductPalTurnHandle;
  readonly controller: AbortController;
  readonly actions: Map<string, { readonly toolName: string; readonly input: JsonValue }>;
  readonly completedActionIds: Set<string>;
  text: string;
  terminal: boolean;
  pendingCompletionEventId: string | undefined;
  /** Event types seen on this turn, so a silent stream can explain itself. */
  readonly seenEventTypes: string[];
};

/** What was said before a session began, so a fresh one is not a stranger to the project. */
interface EarlierTurn {
  readonly who: 'person' | 'product-pal';
  readonly said: string;
}
const EARLIER_TURNS = 8;
const EARLIER_TURN_CHARACTERS = 2_000;

type SessionState = {
  readonly projectId: string;
  readonly logicalSessionId: string;
  eveSessionId?: string;
  eve?: ClientSession;
  /** The next Eve session takes over from one that ended, so it must be told what was said. */
  replacesSession: boolean;
  readonly listeners: Set<(event: NormalizedRuntimeEvent) => void>;
  readonly events: NormalizedRuntimeEvent[];
  readonly turns: Map<string, ActiveTurn>;
  readonly idempotency: Map<string, ProductPalTurnHandle>;
  nextSequence: number;
};

class EveSessionBindingError extends Error {
  public constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'EveSessionBindingError';
  }
}

const isRecoverableBindingFailure = (error: unknown): boolean => {
  if (!(error instanceof EveSessionBindingError)) return false;
  const message = error.message.toLowerCase();
  return (
    error.code === 'EVE_SESSION_PROJECT_CONFLICT' ||
    error.code === 'EVE_SESSION_PRINCIPAL_CONFLICT' ||
    message.includes('another project') ||
    message.includes('another user')
  );
};

const SESSION_STORAGE_PREFIX = 'vpp.web.eve.session.';
const bindHeaders = canonicalRequestHeaders;
const arenaFor = (value: string): Arena => (value === 'Prototype' ? 'Product' : (value as Arena));

/** The picture was for the model. Every listener would otherwise keep a copy of it. */
const withoutPicture = (output: JsonValue): JsonValue => {
  if (output === null || typeof output !== 'object' || Array.isArray(output)) return output;
  const record = output as { readonly [key: string]: JsonValue };
  const { data } = record;
  if (data === null || typeof data !== 'object' || Array.isArray(data) || !('image' in data))
    return output;
  const { image: _image, ...rest } = data as { readonly [key: string]: JsonValue };
  return { ...record, data: rest };
};

const isBrowser = (): boolean => typeof window !== 'undefined';
const storageKey = (projectId: string): string => `${SESSION_STORAGE_PREFIX}${projectId}`;

const safeSessionId = (): string =>
  `web-pending-${
    isBrowser() && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2)
  }`;

const sessionBootstrapMessage =
  'Initialize this Product Pal session. Do not call tools or change any workspace. Wait for the next user instruction.';

const runtimeError = (
  code: ProductPalError['code'],
  message: string,
  requestId: string,
  retryable: boolean,
): ProductPalError => ({ code, message, requestId, retryable });

const isToolAction = (
  action: unknown,
): action is {
  readonly kind: 'tool-call';
  readonly callId: string;
  readonly toolName: string;
  readonly input: JsonValue;
} =>
  typeof action === 'object' &&
  action !== null &&
  !Array.isArray(action) &&
  (action as { readonly kind?: unknown }).kind === 'tool-call' &&
  typeof (action as { readonly callId?: unknown }).callId === 'string' &&
  typeof (action as { readonly toolName?: unknown }).toolName === 'string';

const isJsonValue = (value: unknown): value is JsonValue => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return typeof value === 'object' && value !== null && Object.values(value).every(isJsonValue);
};

const eventTurnId = (event: MessageStreamEvent): string | undefined => {
  if (!('data' in event) || typeof event.data !== 'object' || event.data === null) return undefined;
  const turnId = (event.data as { readonly turnId?: unknown }).turnId;
  return typeof turnId === 'string' ? turnId : undefined;
};

const drainSessionBootstrap = async (
  response: MessageResponse<unknown>,
  session: ClientSession,
  signal: AbortSignal,
): Promise<void> => {
  let started = false;
  const drain = async (events: AsyncIterable<MessageStreamEvent>): Promise<boolean> => {
    for await (const event of events) {
      if (event.type === 'turn.started') started = true;
      if (event.type === 'session.failed') throw new Error(event.data.message);
      if (event.type === 'session.completed') return true;
      if (started && event.type === 'session.waiting') return true;
    }
    return started;
  };
  if (await drain(response)) return;
  if (await drain(session.stream({ signal }))) return;
  throw new Error('The assistant session did not initialize.');
};

/**
 * Browser adapter for the portable ProductPalSessionPort.
 * Eve owns session durability, streaming, model selection, and tool execution;
 * this class only binds VPP identity and normalizes the official stream.
 */
export const SESSION_ALLOWANCE_NOTICE =
  'This conversation has reached its length limit, so I stopped here. Everything already saved in the project is safe. Say “continue” and I will carry on from here in a fresh conversation.';

export class BrowserEveProductPalSessionAdapter implements ProductPalSessionPort {
  public readonly adapterId = 'web-eve-product-pal-session-v1';
  private readonly sessions = new Map<string, SessionState>();
  private readonly projectSessions = new Map<string, string>();
  private readonly statuses = new Map<string, ProductPalRuntimeStatus>();
  private visualCapture: VisualCapture | undefined;

  // withEve mounts the unnamed agent at /eve/v1/*; the official client adds
  // that route to its host, so same-origin Next.js usage must use an empty host.
  public constructor(
    private readonly client: ClientLike = new Client({
      host: '',
      // Product Pal's runtime is reached through the application server this
      // window is served from, so the connection proves itself exactly the way
      // every other canonical request does. On the desktop that is the launch
      // token; in the browser it is nothing beyond the session cookie.
      headers: () => canonicalHostHeaders(),
    }),
  ) {}

  public setVisualCapture = (capture: VisualCapture | undefined): void => {
    this.visualCapture = capture;
  };

  public getStatus = async (projectId: string): Promise<ProductPalRuntimeStatus> => {
    const existing = this.statuses.get(projectId);
    if (existing !== undefined && existing.state === 'available') return existing;
    try {
      await this.client.health();
      const sessionId = this.projectSessions.get(projectId);
      const result: ProductPalRuntimeStatus = {
        projectId,
        state: 'available',
        ...(sessionId === undefined ? {} : { sessionId }),
      };
      this.statuses.set(projectId, result);
      return result;
    } catch {
      const result: ProductPalRuntimeStatus = {
        projectId,
        state: 'unavailable',
        error: runtimeError(
          'RUNTIME_UNAVAILABLE',
          'The assistant is temporarily unavailable.',
          'web-runtime-status',
          true,
        ),
      };
      this.statuses.set(projectId, result);
      return result;
    }
  };

  private makeLogicalState = (projectId: string, logicalSessionId: string): SessionState => ({
    projectId,
    logicalSessionId,
    replacesSession: false,
    listeners: new Set(),
    events: [],
    turns: new Map(),
    idempotency: new Map(),
    nextSequence: 0,
  });

  public openOrResumeSession = async (
    input: OpenOrResumeSessionInput,
  ): Promise<ProductPalSessionHandle> => {
    const persisted = isBrowser() ? window.localStorage.getItem(storageKey(input.projectId)) : null;
    const requested = input.sessionId ?? persisted ?? this.projectSessions.get(input.projectId);
    if (requested !== undefined) {
      const existing = this.sessions.get(requested);
      if (existing !== undefined && existing.projectId === input.projectId)
        return { ...input, sessionId: requested, resumed: existing.eveSessionId !== undefined };
      // ClientSession.attach defaults its cursor to zero. On a page reload that
      // would make the next send replay the first historical turn, and the
      // response iterator would stop at that old turn boundary. Read the
      // durable tail first, then attach at the current cursor.
      try {
        const attached = this.client.sessions.attach(requested);
        // A saved run may disappear across deployments; Eve retries its 404s for about 35 seconds.
        const snapshot = await attached.snapshot({ signal: AbortSignal.timeout(4_000) });
        const eve = this.client.sessions.attach(requested, {
          streamIndex: snapshot.session.streamIndex,
        });
        const state: SessionState = this.makeLogicalState(input.projectId, requested);
        state.eveSessionId = requested;
        state.eve = eve;
        this.sessions.set(requested, state);
        this.projectSessions.set(input.projectId, requested);
        this.statuses.set(input.projectId, {
          projectId: input.projectId,
          state: 'available',
          sessionId: requested,
        });
        return { ...input, sessionId: requested, resumed: true };
      } catch {
        this.sessions.delete(requested);
        if (isBrowser()) window.localStorage.removeItem(storageKey(input.projectId));
        const logicalSessionId = safeSessionId();
        const state = this.makeLogicalState(input.projectId, logicalSessionId);
        state.replacesSession = true;
        this.sessions.set(logicalSessionId, state);
        this.projectSessions.set(input.projectId, logicalSessionId);
        this.statuses.set(input.projectId, {
          projectId: input.projectId,
          state: 'available',
          sessionId: logicalSessionId,
        });
        return { ...input, sessionId: logicalSessionId, resumed: false };
      }
    }
    const logicalSessionId = safeSessionId();
    const state = this.makeLogicalState(input.projectId, logicalSessionId);
    this.sessions.set(logicalSessionId, state);
    this.projectSessions.set(input.projectId, logicalSessionId);
    this.statuses.set(input.projectId, {
      projectId: input.projectId,
      state: 'available',
      sessionId: logicalSessionId,
    });
    return { ...input, sessionId: logicalSessionId, resumed: false };
  };

  public startTurn = async (input: WebRuntimeTurnInput): Promise<ProductPalTurnHandle> => {
    const state = this.sessions.get(input.sessionId);
    if (state === undefined || state.projectId !== input.projectId)
      throw new Error('The assistant session is out of date.');
    const prior = state.idempotency.get(input.idempotencyKey);
    if (prior !== undefined) return prior;
    if ([...state.turns.values()].some((turn) => !turn.terminal))
      throw new Error('The assistant is already working.');
    const controller = new AbortController();
    let eve: ClientSession;
    let boundInput = input;
    const message = this.messageFor(input);
    let clientContext: JsonValue;
    const createAndBindFreshSession = async (): Promise<ClientSession> => {
      const created = await this.client.sessions.create({
        // Eve starts the first turn as part of session creation. Keep that
        // first turn tool-free; the real user turn is sent only after the
        // durable session is bound to the VPP project. Bind before reading
        // the bootstrap stream so its ownership check can succeed.
        message: sessionBootstrapMessage,
        signal: controller.signal,
      });
      eve = created.session;
      try {
        boundInput = await this.bindServerSession(input, eve.state.sessionId);
        await drainSessionBootstrap(created.response, eve, controller.signal);
      } catch (error) {
        // A failed bind leaves the newly created Eve session at its bootstrap
        // cursor. Do not cache that half-initialized session for a retry: its
        // bootstrap events could otherwise be replayed as the next user turn.
        await eve.cancel().catch(() => undefined);
        throw error;
      }
      state.eve = eve;
      state.eveSessionId = eve.state.sessionId;
      // ProductPalRail keeps the handle returned by openOrResumeSession. That
      // handle is logical until the first turn creates Eve's durable session,
      // so retain both ids as aliases for the same state across later turns.
      this.sessions.set(eve.state.sessionId, state);
      this.projectSessions.set(input.projectId, eve.state.sessionId);
      if (isBrowser())
        window.localStorage.setItem(storageKey(input.projectId), eve.state.sessionId);
      return eve;
    };

    if (state.eve === undefined) {
      eve = await createAndBindFreshSession();
    } else {
      eve = state.eve;
      try {
        boundInput = await this.bindServerSession(
          input,
          state.eveSessionId ?? state.logicalSessionId,
        );
      } catch (error) {
        if (!isRecoverableBindingFailure(error)) throw error;
        this.forgetEveSession(state, input.projectId);
        eve = await createAndBindFreshSession();
      }
    }
    // Only a session that replaces another one has something to catch up on.
    const earlierConversation = state.replacesSession
      ? await this.earlierConversation(input, controller.signal)
      : [];
    clientContext = {
      vpp: {
        projectId: boundInput.projectId,
        arena: boundInput.arena,
        expectedWorkingRevision: boundInput.expectedWorkingRevision,
        workspaceFingerprint: boundInput.screenContext?.workspaceFingerprint ?? null,
        messageId: boundInput.messageId,
        ...(this.visualCapture?.page === undefined
          ? {}
          : { runningAppPage: this.visualCapture.page as unknown as JsonValue }),
        ...(earlierConversation.length === 0
          ? {}
          : { earlierConversation: earlierConversation.map((turn) => ({ ...turn })) }),
      },
    };
    const response = await eve.send(message, { clientContext, signal: controller.signal });

    const iterator = response[Symbol.asyncIterator]();
    let first: IteratorResult<MessageStreamEvent> = await iterator.next();
    while (!first.done && first.value.type !== 'turn.started') {
      first = await iterator.next();
    }
    if (first.done || first.value.type !== 'turn.started')
      throw new Error('The assistant could not start.');
    // Only now has the new session been told. A send that failed must tell it again.
    state.replacesSession = false;
    const turnId = first.value.data.turnId;
    const handle: ProductPalTurnHandle = {
      idempotencyKey: input.idempotencyKey,
      projectId: input.projectId,
      sessionId: state.eveSessionId ?? state.logicalSessionId,
      arena: boundInput.arena,
      expectedWorkingRevision: boundInput.expectedWorkingRevision,
      turnId,
      requestId: input.requestId,
      messageId: boundInput.messageId,
    };
    const active: ActiveTurn = {
      handle,
      controller,
      seenEventTypes: [],
      actions: new Map(),
      completedActionIds: new Set(),
      text: '',
      terminal: false,
      pendingCompletionEventId: undefined,
    };
    state.turns.set(turnId, active);
    state.idempotency.set(input.idempotencyKey, handle);
    this.emit(state, {
      type: 'turn.started',
      eventId: `eve-${first.value.meta.id}`,
      projectId: input.projectId,
      sessionId: handle.sessionId,
      turnId,
      requestId: input.requestId,
      arena: input.arena,
    });
    void this.consume(state, active, iterator);
    return handle;
  };

  public cancelTurn = async (input: RuntimeCancelInput): Promise<void> => {
    const state = this.sessions.get(input.sessionId);
    const turn = state?.turns.get(input.turnId);
    if (state === undefined || turn === undefined || turn.terminal) return;
    turn.controller.abort();
    await state.eve?.cancel({ turnId: input.turnId });
    if (!turn.terminal) {
      turn.terminal = true;
      this.emit(state, {
        type: 'turn.canceled',
        eventId: `web-canceled-${input.turnId}`,
        projectId: input.projectId,
        sessionId: input.sessionId,
        turnId: input.turnId,
        requestId: input.requestId,
        arena: turn.handle.arena,
      });
    }
  };

  public subscribe = (
    input: RuntimeSubscriptionInput,
    listener: (event: NormalizedRuntimeEvent) => void,
  ): (() => void) => {
    const state = this.sessions.get(input.sessionId);
    if (state === undefined || state.projectId !== input.projectId)
      throw new Error('SESSION_STALE: The Product Pal session is stale.');
    state.events.filter((event) => event.sequence > (input.afterSequence ?? -1)).forEach(listener);
    state.listeners.add(listener);
    return () => state.listeners.delete(listener);
  };

  private interruptServerTurn = (handle: ProductPalTurnHandle): void => {
    const body = JSON.stringify({
      turnId: `pal-${handle.messageId}`,
      projectId: handle.projectId,
      arena: handle.arena,
      actor: 'product-pal',
      content: 'The response stopped.',
      status: 'interrupted',
      replyToTurnId: handle.messageId,
    });
    const url = `/api/projects/${encodeURIComponent(handle.projectId)}/product-pal/turns`;
    if (isBrowser() && typeof navigator.sendBeacon === 'function') {
      try {
        if (navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }))) return;
      } catch {
        // Fall through to a keepalive request when Beacon is unavailable.
      }
    }
    void fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      credentials: 'same-origin',
      keepalive: true,
    }).catch(() => undefined);
  };

  public closeProjectSession = async (projectId: string): Promise<void> => {
    const sessionId = this.projectSessions.get(projectId);
    if (sessionId === undefined) return;
    const state = this.sessions.get(sessionId);
    if (state !== undefined) {
      for (const turn of state.turns.values()) {
        if (!turn.terminal) this.interruptServerTurn(turn.handle);
        turn.controller.abort();
      }
      state.listeners.clear();
      if (state.eve !== undefined) await state.eve.cancel().catch(() => undefined);
    }
    this.sessions.delete(sessionId);
    if (state !== undefined) this.sessions.delete(state.logicalSessionId);
    this.projectSessions.delete(projectId);
    this.statuses.delete(projectId);
  };

  private messageFor = (input: WebRuntimeTurnInput): SendTurnInput['message'] => {
    // Keep arena routing explicit in the model-facing message. The Eve client
    // context is intentionally untrusted project data, while tool selection
    // still needs a stable active-arena signal for the single Product Pal
    // agent to avoid crossing canonical arena boundaries.
    const visual = input.screenContext ?? this.visualCapture?.context;
    // Without this a missing or blank picture reads as an empty app. The person's words stay last.
    const note = this.visualCapture?.note;
    const about = note === undefined ? '' : `[About the picture: ${note}]\n`;
    const routedMessage = `[Active arena: ${input.arena}]\n${about}${input.message}`;
    const parts: SendTurnInput['message'] = [{ type: 'text', text: routedMessage }];
    if (visual !== undefined)
      parts.push({ type: 'file', data: visual.imageBase64, mediaType: visual.mediaType });
    return parts;
  };

  private bindServerSession = async (
    input: WebRuntimeTurnInput,
    eveSessionId: string,
  ): Promise<WebRuntimeTurnInput> => {
    const response = await fetch('/api/eve/session/bind', {
      method: 'POST',
      headers: bindHeaders(),
      body: JSON.stringify({
        eveSessionId,
        projectId: input.projectId,
        arena: input.arena,
        expectedWorkingRevision: input.expectedWorkingRevision,
        messageId: input.messageId,
      }),
      redirect: 'error',
    });
    if (response.ok) return input;
    const body = (await response.json().catch(() => null)) as {
      readonly error?: { readonly code?: unknown; readonly message?: unknown };
    } | null;
    const code = typeof body?.error?.code === 'string' ? body.error.code : 'SESSION_BIND_FAILED';
    const message =
      typeof body?.error?.message === 'string'
        ? body.error.message
        : 'The assistant could not connect to this workspace.';
    throw new EveSessionBindingError(code, message);
  };

  /**
   * The project keeps the conversation; a session does not outlive its allowance. Without
   * this, "try again" after a fresh start means nothing to Product Pal. Failing to read it
   * must not stop the person's message, so the turn then goes ahead without it.
   */
  private earlierConversation = async (
    input: WebRuntimeTurnInput,
    signal: AbortSignal,
  ): Promise<readonly EarlierTurn[]> => {
    try {
      const response = await fetch(
        `/api/projects/${encodeURIComponent(input.projectId)}/product-pal/turns`,
        { headers: canonicalRequestHeaders(), cache: 'no-store', signal },
      );
      const body = (await response.json()) as { readonly conversation?: unknown };
      if (!response.ok || !Array.isArray(body.conversation)) return [];
      const turns = body.conversation.flatMap((turn: unknown): EarlierTurn[] => {
        if (turn === null || typeof turn !== 'object') return [];
        const { actor, content } = turn as { readonly actor?: unknown; readonly content?: unknown };
        return typeof content === 'string' && content.trim() !== ''
          ? [
              {
                who: actor === 'user' ? 'person' : 'product-pal',
                said: content.slice(0, EARLIER_TURN_CHARACTERS),
              },
            ]
          : [];
      });
      // The message being sent now may already be stored; it is not earlier than itself.
      const last = turns.at(-1);
      if (last?.who === 'person' && input.message.startsWith(last.said.slice(0, 200))) turns.pop();
      return turns.slice(-EARLIER_TURNS);
    } catch {
      return [];
    }
  };

  private forgetEveSession = (state: SessionState, projectId: string): void => {
    const previousSessionId = state.eveSessionId;
    if (previousSessionId !== undefined && previousSessionId !== state.logicalSessionId)
      this.sessions.delete(previousSessionId);
    delete state.eve;
    delete state.eveSessionId;
    state.replacesSession = true;
    this.projectSessions.set(projectId, state.logicalSessionId);
    if (isBrowser()) window.localStorage.removeItem(storageKey(projectId));
  };

  private consume = async (
    state: SessionState,
    active: ActiveTurn,
    iterator: AsyncIterator<MessageStreamEvent>,
  ): Promise<void> => {
    let streamEnded = false;
    try {
      while (!active.controller.signal.aborted) {
        const next = await iterator.next();
        if (next.done) {
          streamEnded = true;
          break;
        }
        this.consumeEvent(state, active, next.value);
      }
      if (streamEnded && !active.terminal && !active.controller.signal.aborted) {
        // A serverless stream can disconnect after a tool result while Eve's
        // durable workflow is still writing the final message and turn
        // boundary. Reattach at ClientSession's advanced cursor before
        // classifying the response as malformed.
        try {
          await iterator.return?.();
        } catch {
          // The durable cursor is still safe to resume from its last update.
        }
        const eve = state.eve;
        if (eve !== undefined && typeof eve.stream === 'function') {
          const resumeController = new AbortController();
          const abortResume = () => resumeController.abort();
          active.controller.signal.addEventListener('abort', abortResume, { once: true });
          const timeout = globalThis.setTimeout(() => resumeController.abort(), 30_000);
          try {
            for await (const event of eve.stream({ signal: resumeController.signal })) {
              this.consumeEvent(state, active, event);
              if (active.terminal) break;
            }
          } catch (error) {
            if (!resumeController.signal.aborted) throw error;
          } finally {
            globalThis.clearTimeout(timeout);
            active.controller.signal.removeEventListener('abort', abortResume);
          }
        }
        if (active.pendingCompletionEventId !== undefined)
          this.emitPendingCompletion(state, active, true);
        if (!active.terminal)
          this.emitFailure(
            state,
            active,
            'MALFORMED_RESPONSE',
            `The assistant stopped before finishing. [actions=${String(
              active.actions.size,
            )} results=${String(active.completedActionIds.size)} events=${active.seenEventTypes.join(
              '>',
            )}]`,
          );
      }
    } catch (error) {
      if (!active.terminal && !active.controller.signal.aborted)
        this.emitFailure(
          state,
          active,
          'NETWORK_UNAVAILABLE',
          error instanceof Error ? error.message : 'The assistant could not finish.',
        );
    } finally {
      // ClientSession advances its durable stream cursor in the response
      // iterator's finally block. We stop at the turn boundary above, so
      // explicitly close the iterator or the next send will replay turn one.
      try {
        await iterator.return?.();
      } catch {
        // The turn result has already been normalized; a close failure must
        // not replace it with a second terminal event.
      }
    }
  };

  private consumeEvent = (
    state: SessionState,
    active: ActiveTurn,
    event: MessageStreamEvent,
  ): void => {
    const streamedTurnId = eventTurnId(event);
    if (streamedTurnId !== undefined && streamedTurnId !== active.handle.turnId) return;
    if (active.seenEventTypes.length < 64) active.seenEventTypes.push(String(event.type));
    switch (event.type) {
      case 'message.appended': {
        const delta = event.data.messageDelta;
        active.text += delta;
        this.emit(state, {
          type: 'text.delta',
          eventId: `eve-${event.meta.id}`,
          projectId: active.handle.projectId,
          sessionId: active.handle.sessionId,
          turnId: active.handle.turnId,
          requestId: active.handle.requestId,
          arena: active.handle.arena,
          delta,
        });
        break;
      }
      case 'message.completed': {
        const message = event.data.message;
        if (
          typeof message === 'string' &&
          message.startsWith(active.text) &&
          message.length > active.text.length
        ) {
          const delta = message.slice(active.text.length);
          active.text = message;
          this.emit(state, {
            type: 'text.delta',
            eventId: `eve-${event.meta.id}`,
            projectId: active.handle.projectId,
            sessionId: active.handle.sessionId,
            turnId: active.handle.turnId,
            requestId: active.handle.requestId,
            arena: active.handle.arena,
            delta,
          });
        }
        break;
      }
      case 'actions.requested':
        for (const action of event.data.actions) {
          if (isToolAction(action))
            active.actions.set(action.callId, { toolName: action.toolName, input: action.input });
        }
        break;
      case 'action.result': {
        const result = event.data.result;
        if (typeof result !== 'object' || result === null || Array.isArray(result)) break;
        const callId =
          typeof (result as { readonly callId?: unknown }).callId === 'string'
            ? (result as { callId: string }).callId
            : null;
        if (callId === null) break;
        const action = active.actions.get(callId);
        if (action === undefined) break;
        active.completedActionIds.add(callId);
        const output = isJsonValue((result as { readonly output?: unknown }).output)
          ? (result as { output: JsonValue }).output
          : null;
        const proposed = architectureProposalFrom(action.toolName, output, active.handle.projectId);
        if (proposed !== null) systemArchitectureProposalStore.set(proposed);
        const payload: JsonValue = {
          kind: 'eve-action-result',
          toolName: action.toolName,
          status: event.data.status,
          output: withoutPicture(output),
        };
        const request: ProductPalToolRequest = {
          toolCallId: callId,
          projectId: active.handle.projectId,
          arena: active.handle.arena,
          expectedWorkingRevision: active.handle.expectedWorkingRevision,
          toolName: 'server-canonical-mutation',
          payload,
          authority: {
            classification: 'user-directed',
            sourceUserInstructionId: active.handle.messageId,
          },
        };
        this.emit(state, {
          type: 'tool.requested',
          eventId: `eve-${event.meta.id}`,
          projectId: active.handle.projectId,
          sessionId: active.handle.sessionId,
          turnId: active.handle.turnId,
          requestId: active.handle.requestId,
          arena: active.handle.arena,
          request,
        });
        this.emitPendingCompletion(state, active);
        break;
      }
      case 'input.requested':
        // The runtime pauses a session that used up its token allowance and waits
        // for an answer this surface has no control for. Left alone, every later
        // message comes back blank. The project is canonical and saved, so the next
        // message simply starts a new session.
        if (event.data.requests.some((request) => request.kind === 'session-limit')) {
          const notice = `${active.text === '' ? '' : '\n\n'}${SESSION_ALLOWANCE_NOTICE}`;
          active.text += notice;
          this.emit(state, {
            type: 'text.delta',
            eventId: `eve-${event.meta.id}`,
            projectId: active.handle.projectId,
            sessionId: active.handle.sessionId,
            turnId: active.handle.turnId,
            requestId: active.handle.requestId,
            arena: active.handle.arena,
            delta: notice,
          });
          this.forgetEveSession(state, active.handle.projectId);
        }
        break;
      case 'turn.completed':
        active.pendingCompletionEventId = `eve-${event.meta.id}`;
        this.emitPendingCompletion(state, active);
        break;
      case 'turn.cancelled':
        active.terminal = true;
        this.emit(state, {
          type: 'turn.canceled',
          eventId: `eve-${event.meta.id}`,
          projectId: active.handle.projectId,
          sessionId: active.handle.sessionId,
          turnId: active.handle.turnId,
          requestId: active.handle.requestId,
          arena: active.handle.arena,
        });
        break;
      case 'turn.failed':
        this.emitFailure(state, active, event.data.code, event.data.message);
        break;
      case 'session.waiting':
      case 'session.completed':
        // The official Eve client stops a turn stream at the session boundary.
        // A successful response normally includes turn.completed first, but
        // the boundary is the authoritative success signal for runtimes that
        // omit that intermediate event.
        active.pendingCompletionEventId = `eve-${event.meta.id}`;
        this.emitPendingCompletion(state, active, true);
        break;
      case 'session.failed':
      case 'step.failed':
        this.emitFailure(state, active, 'RUNTIME_UNAVAILABLE', event.data.message);
        break;
      default:
        break;
    }
  };

  private emitFailure = (
    state: SessionState,
    active: ActiveTurn,
    code: string,
    message: string,
  ): void => {
    if (active.terminal) return;
    active.terminal = true;
    // A failed turn is worth explaining in the console: the person sees clean
    // copy, but whoever is debugging needs the shape of the stream that ended.
    globalThis.console?.warn?.(
      `[product-pal] turn ${active.handle.turnId} failed: ${code} ${message}`,
    );
    this.emit(state, {
      type: 'turn.failed',
      eventId: `web-failed-${active.handle.turnId}`,
      projectId: active.handle.projectId,
      sessionId: active.handle.sessionId,
      turnId: active.handle.turnId,
      requestId: active.handle.requestId,
      arena: active.handle.arena,
      error: runtimeError(
        code === 'TURN_CANCELLED' ? 'TURN_CANCELED' : 'RUNTIME_UNAVAILABLE',
        message,
        active.handle.requestId,
        true,
      ),
    });
  };

  /**
   * Completes a turn once its pending completion event can be honoured.
   *
   * `turn.completed` can arrive before the tool results that belong to it, so
   * that path waits for every requested action to resolve. The session boundary
   * is different: the run is over, and any action still outstanding will never
   * resolve on this stream — VPP's tool results come back through the trusted
   * callback, not the event stream. Waiting for them there leaves the turn
   * permanently non-terminal, which blocks every later turn at `startTurn`
   * before it can bind. `authoritative` marks that boundary.
   */
  private emitPendingCompletion = (
    state: SessionState,
    active: ActiveTurn,
    authoritative = false,
  ): void => {
    const eventId = active.pendingCompletionEventId;
    if (
      eventId === undefined ||
      (!authoritative && active.completedActionIds.size < active.actions.size) ||
      active.terminal
    )
      return;
    active.pendingCompletionEventId = undefined;
    active.terminal = true;
    this.emit(state, {
      type: 'turn.completed',
      eventId,
      projectId: active.handle.projectId,
      sessionId: active.handle.sessionId,
      turnId: active.handle.turnId,
      requestId: active.handle.requestId,
      arena: active.handle.arena,
    });
  };

  private emit = (state: SessionState, event: NormalizedRuntimeEventWithoutSequence): void => {
    const normalized = { ...event, sequence: state.nextSequence++ } as NormalizedRuntimeEvent;
    state.events.push(normalized);
    for (const listener of state.listeners) listener(normalized);
  };
}

export const EveProductPalSessionAdapterV1 = BrowserEveProductPalSessionAdapter;
