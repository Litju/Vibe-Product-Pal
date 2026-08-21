import type {
  ContextPacketV1,
  NormalizedRuntimeEvent,
  OpenOrResumeSessionInput,
  ProductPalError,
  ProductPalRuntimeStatus,
  ProductPalSessionHandle,
  ProductPalSessionPort,
  ProductPalTurnHandle,
  RuntimeCancelInput,
  RuntimeSubscriptionInput,
  RuntimeTurnInput,
} from '@vibeproductpal/contracts';
import { canonicalJsonStringify } from '@vibeproductpal/domain';
import { ProductPalRuntimeError } from './deterministic-runtime';
import type { RuntimeEventListener, RuntimeIdGenerator } from './runtime-port';
import type { VisualContext } from './visual-context';
export type { ProductPalVisualContext, VisualContext } from './visual-context';

/**
 * The only runtime-specific seam accepted by the VPP session adapter. Eve owns
 * the model/tool loop and returns an already-completed assistant result here.
 */
export interface EveSessionTurnRequest {
  readonly projectId: string;
  readonly arena: RuntimeTurnInput['arena'];
  readonly message: string;
  readonly requestId: string;
  readonly sessionId: string;
  readonly turnId?: string;
  readonly messageId?: string;
  readonly expectedWorkingRevision?: number;
  readonly context?: ContextPacketV1;
  readonly screenContext?: VisualContext;
  readonly onTextDelta?: (delta: string) => void;
}

export interface EveSessionTurnResult {
  readonly text: string;
}

export interface EveSessionTransport {
  readonly request: (
    input: EveSessionTurnRequest,
    signal: AbortSignal,
  ) => Promise<EveSessionTurnResult>;
}

const redact = (value: string): string =>
  value
    .replace(/(bearer\s+|api[_-]?key\s*[=:]\s*|token\s*[=:]\s*)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/https?:\/\/[^\s/@]+:[^\s/@]+@/gi, 'https://[REDACTED]@');

const errorFor = (
  code: ProductPalError['code'],
  message: string,
  requestId: string,
  retryable: boolean,
): ProductPalError => ({ code, message: redact(message), requestId, retryable });

const EMPTY_EVE_RESPONSE_MESSAGE = 'Eve completed without a distinct assistant message.';

type ActiveTurn = {
  readonly handle: ProductPalTurnHandle;
  readonly controller: AbortController;
  cancelled: boolean;
};

type Session = {
  readonly projectId: string;
  readonly sessionId: string;
  readonly listeners: Set<RuntimeEventListener>;
  readonly events: NormalizedRuntimeEvent[];
  readonly turns: Map<string, ActiveTurn>;
  readonly idempotency: Map<
    string,
    { readonly fingerprint: string; readonly handle: ProductPalTurnHandle }
  >;
  nextSequence: number;
};

type RuntimeEventPayload =
  | Omit<
      Extract<NormalizedRuntimeEvent, { readonly type: 'turn.started' }>,
      'eventId' | 'sequence' | 'projectId' | 'sessionId'
    >
  | Omit<
      Extract<NormalizedRuntimeEvent, { readonly type: 'text.delta' }>,
      'eventId' | 'sequence' | 'projectId' | 'sessionId'
    >
  | Omit<
      Extract<NormalizedRuntimeEvent, { readonly type: 'turn.completed' }>,
      'eventId' | 'sequence' | 'projectId' | 'sessionId'
    >
  | Omit<
      Extract<NormalizedRuntimeEvent, { readonly type: 'turn.canceled' }>,
      'eventId' | 'sequence' | 'projectId' | 'sessionId'
    >
  | Omit<
      Extract<NormalizedRuntimeEvent, { readonly type: 'turn.failed' }>,
      'eventId' | 'sequence' | 'projectId' | 'sessionId'
    >;

/**
 * VPP's thin Eve session adapter. It binds project identity and typed event
 * delivery to an Eve transport; it does not implement a model, tool, provider,
 * retry, timeout, or compaction loop.
 */
export class EveProductPalSessionAdapterV1 implements ProductPalSessionPort {
  public readonly adapterId = 'eve-product-pal-session-v1';

  private readonly sessions = new Map<string, Session>();
  private readonly projectSessions = new Map<string, string>();
  private readonly statuses = new Map<string, ProductPalRuntimeStatus>();

  public constructor(
    private readonly ids: RuntimeIdGenerator,
    private readonly transport?: EveSessionTransport,
  ) {}

  private fail(
    code: ProductPalError['code'],
    message: string,
    requestId: string,
    retryable: boolean,
  ): never {
    throw new ProductPalRuntimeError(errorFor(code, message, requestId, retryable));
  }

  private fingerprint(input: unknown): string {
    const result = canonicalJsonStringify(input);
    if (!result.ok) throw new TypeError('The Product Pal turn input is not canonical JSON.');
    return result.value;
  }

  public getStatus = async (projectId: string): Promise<ProductPalRuntimeStatus> => {
    const existing = this.statuses.get(projectId);
    if (existing !== undefined) return existing;
    return {
      projectId,
      state: this.transport === undefined ? 'not-configured' : 'available',
    };
  };

  public openOrResumeSession = async (
    input: OpenOrResumeSessionInput,
  ): Promise<ProductPalSessionHandle> => {
    const existing =
      input.sessionId === undefined ? this.projectSessions.get(input.projectId) : input.sessionId;
    if (existing !== undefined) {
      const session = this.sessions.get(existing);
      if (session === undefined || session.projectId !== input.projectId)
        this.fail('SESSION_STALE', 'The Product Pal session is stale.', input.requestId, false);
      this.statuses.set(input.projectId, {
        projectId: input.projectId,
        state: 'available',
        sessionId: existing,
      });
      return { ...input, sessionId: existing, resumed: true };
    }
    if (this.transport === undefined)
      this.fail(
        'NOT_CONFIGURED',
        'No Eve session transport is configured.',
        input.requestId,
        false,
      );

    const sessionId = this.ids.next('runtime-session');
    this.sessions.set(sessionId, {
      projectId: input.projectId,
      sessionId,
      listeners: new Set(),
      events: [],
      turns: new Map(),
      idempotency: new Map(),
      nextSequence: 0,
    });
    this.projectSessions.set(input.projectId, sessionId);
    this.statuses.set(input.projectId, {
      projectId: input.projectId,
      state: 'available',
      sessionId,
    });
    return { ...input, sessionId, resumed: false };
  };

  public startTurn = async (
    input: RuntimeTurnInput & { readonly screenContext?: VisualContext },
  ): Promise<ProductPalTurnHandle> => {
    const session = this.sessions.get(input.sessionId);
    if (session === undefined || session.projectId !== input.projectId)
      this.fail('SESSION_STALE', 'The Product Pal session is stale.', input.requestId, false);
    if (this.transport === undefined)
      this.fail(
        'NOT_CONFIGURED',
        'No Eve session transport is configured.',
        input.requestId,
        false,
      );

    const inputFingerprint = this.fingerprint(input);
    const prior = session!.idempotency.get(input.idempotencyKey);
    if (prior !== undefined) {
      if (prior.fingerprint !== inputFingerprint)
        this.fail(
          'IDEMPOTENCY_CONFLICT',
          'The turn idempotency key was reused with different input.',
          input.requestId,
          false,
        );
      return prior.handle;
    }
    if ([...session!.turns.values()].some((turn) => !turn.controller.signal.aborted))
      this.fail(
        'TURN_ALREADY_ACTIVE',
        'A Product Pal turn is already active.',
        input.requestId,
        false,
      );

    const handle: ProductPalTurnHandle = {
      idempotencyKey: input.idempotencyKey,
      projectId: input.projectId,
      sessionId: input.sessionId,
      arena: input.arena,
      expectedWorkingRevision: input.expectedWorkingRevision,
      turnId: this.ids.next('runtime-turn'),
      requestId: input.requestId,
      messageId: input.messageId,
    };
    const controller = new AbortController();
    const activeTurn: ActiveTurn = { handle, controller, cancelled: false };
    session!.turns.set(handle.turnId, activeTurn);
    session!.idempotency.set(input.idempotencyKey, {
      fingerprint: inputFingerprint,
      handle,
    });
    this.emit(session!, {
      type: 'turn.started',
      turnId: handle.turnId,
      requestId: input.requestId,
      arena: input.arena,
    });
    void this.runTurn(session!, activeTurn, input);
    return handle;
  };

  public cancelTurn = async (input: RuntimeCancelInput): Promise<void> => {
    const session = this.sessions.get(input.sessionId);
    const turn = session?.turns.get(input.turnId);
    if (
      session === undefined ||
      session.projectId !== input.projectId ||
      turn === undefined ||
      turn.handle.projectId !== input.projectId ||
      turn.cancelled
    )
      return;
    turn.cancelled = true;
    turn.controller.abort();
    this.emit(session, {
      type: 'turn.canceled',
      turnId: input.turnId,
      requestId: input.requestId,
      arena: turn.handle.arena,
    });
    this.statuses.set(input.projectId, {
      projectId: input.projectId,
      state: 'degraded',
      sessionId: input.sessionId,
      error: errorFor('TURN_CANCELED', 'The Product Pal turn was canceled.', input.requestId, true),
    });
  };

  public subscribe = (
    input: RuntimeSubscriptionInput,
    listener: RuntimeEventListener,
  ): (() => void) => {
    const session = this.sessions.get(input.sessionId);
    if (session === undefined || session.projectId !== input.projectId)
      throw new Error('The Product Pal session is stale.');
    for (const event of session.events)
      if (event.sequence > (input.afterSequence ?? -1)) listener(event);
    session.listeners.add(listener);
    return () => session.listeners.delete(listener);
  };

  public closeProjectSession = async (projectId: string): Promise<void> => {
    const sessionId = this.projectSessions.get(projectId);
    if (sessionId === undefined) return;
    const session = this.sessions.get(sessionId);
    if (session !== undefined) {
      for (const turn of session.turns.values()) turn.controller.abort();
      session.listeners.clear();
    }
    this.sessions.delete(sessionId);
    this.projectSessions.delete(projectId);
    this.statuses.delete(projectId);
  };

  private async runTurn(
    session: Session,
    turn: ActiveTurn,
    input: RuntimeTurnInput & { readonly screenContext?: VisualContext },
  ): Promise<void> {
    let streamedText = '';
    try {
      const result = await this.transport!.request(
        {
          projectId: input.projectId,
          arena: input.arena,
          message: input.message,
          requestId: input.requestId,
          sessionId: input.sessionId,
          turnId: turn.handle.turnId,
          messageId: input.messageId,
          expectedWorkingRevision: input.expectedWorkingRevision,
          ...(input.context === undefined ? {} : { context: input.context }),
          ...(input.screenContext === undefined ? {} : { screenContext: input.screenContext }),
          onTextDelta: (delta) => {
            if (delta.length === 0 || turn.controller.signal.aborted) return;
            const safeDelta = redact(delta);
            if (safeDelta.length === 0) return;
            streamedText += safeDelta;
            this.emit(session, {
              type: 'text.delta',
              turnId: turn.handle.turnId,
              requestId: turn.handle.requestId,
              arena: turn.handle.arena,
              delta: safeDelta,
            });
          },
        },
        turn.controller.signal,
      );
      if (turn.cancelled || turn.controller.signal.aborted) return;

      const safeText = redact(result.text);
      if (safeText.length === 0 && streamedText.length === 0)
        this.fail('MALFORMED_RESPONSE', EMPTY_EVE_RESPONSE_MESSAGE, turn.handle.requestId, false);
      if (safeText.length > 0 && streamedText.length === 0)
        this.emit(session, {
          type: 'text.delta',
          turnId: turn.handle.turnId,
          requestId: turn.handle.requestId,
          arena: turn.handle.arena,
          delta: safeText,
        });
      this.emit(session, {
        type: 'turn.completed',
        turnId: turn.handle.turnId,
        requestId: turn.handle.requestId,
        arena: turn.handle.arena,
      });
      this.statuses.set(turn.handle.projectId, {
        projectId: turn.handle.projectId,
        state: 'available',
        sessionId: turn.handle.sessionId,
      });
    } catch (caught) {
      if (turn.cancelled || turn.controller.signal.aborted) return;
      const detail =
        caught instanceof ProductPalRuntimeError &&
        caught.detail.code === 'MALFORMED_RESPONSE' &&
        caught.detail.message === EMPTY_EVE_RESPONSE_MESSAGE
          ? caught.detail
          : errorFor('RUNTIME_UNAVAILABLE', 'The Eve session failed.', turn.handle.requestId, true);
      this.emit(session, {
        type: 'turn.failed',
        turnId: turn.handle.turnId,
        requestId: turn.handle.requestId,
        arena: turn.handle.arena,
        error: detail,
      });
      this.statuses.set(turn.handle.projectId, {
        projectId: turn.handle.projectId,
        state: 'degraded',
        sessionId: turn.handle.sessionId,
        error: detail,
      });
    } finally {
      session.turns.delete(turn.handle.turnId);
    }
  }

  private emit(session: Session, event: RuntimeEventPayload): void {
    const normalized = {
      ...event,
      eventId: this.ids.next('runtime-event'),
      sequence: session.nextSequence++,
      projectId: session.projectId,
      sessionId: session.sessionId,
    } as NormalizedRuntimeEvent;
    session.events.push(normalized);
    for (const listener of session.listeners) listener(normalized);
  }
}

/** Gate 2B source compatibility for consumers that have not renamed the seam yet. */
export { EveProductPalSessionAdapterV1 as EveProductPalRuntimeAdapterV1 };
