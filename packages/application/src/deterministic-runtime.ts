import {
  type NormalizedRuntimeEvent,
  type OpenOrResumeSessionInput,
  type ProductPalError,
  type ProductPalErrorCode,
  type ProductPalRuntimeStatus,
  type ProductPalSessionHandle,
  type ProductPalToolRequest,
  type ProductPalTurnHandle,
  type RuntimeCancelInput,
  type RuntimeStatusState,
  type RuntimeSubscriptionInput,
  type RuntimeTurnInput,
  isProductPalError,
} from '@vibeproductpal/contracts';
import { canonicalize, type JsonValue } from '@vibeproductpal/domain';

import type {
  ProductPalRuntimePort,
  RuntimeEventListener,
  RuntimeIdGenerator,
} from './runtime-port';

interface TurnState {
  readonly input: RuntimeTurnInput;
  readonly handle: ProductPalTurnHandle;
}

interface IdempotencyEntry {
  readonly fingerprint: string;
  readonly handle: ProductPalTurnHandle;
}

interface SessionState {
  readonly projectId: string;
  readonly sessionId: string;
  readonly events: NormalizedRuntimeEvent[];
  readonly listeners: Set<RuntimeEventListener>;
  readonly eventIds: Set<string>;
  readonly turns: Map<string, TurnState>;
  readonly terminalTurnIds: Set<string>;
  readonly idempotency: Map<string, IdempotencyEntry>;
  nextSequence: number;
  activeTurnId?: string;
}

type RuntimeRecord = Readonly<Record<string, unknown>>;

export class ProductPalRuntimeError extends Error {
  public constructor(public readonly detail: ProductPalError) {
    super(detail.message);
    this.name = 'ProductPalRuntimeError';
  }
}

const isRecord = (value: unknown): value is RuntimeRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isJsonValue = (value: unknown): value is JsonValue => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return isRecord(value) && Object.values(value).every(isJsonValue);
};

const fingerprint = (input: RuntimeTurnInput): string => canonicalize(input);

const safeError = (
  code: ProductPalErrorCode,
  message: string,
  retryable: boolean,
  requestId: string,
): ProductPalError => ({ code, message, retryable, requestId });

function fail(
  code: ProductPalErrorCode,
  message: string,
  requestId: string,
  retryable = false,
): never {
  throw new ProductPalRuntimeError(safeError(code, message, retryable, requestId));
}

export class DeterministicProductPalRuntimeAdapter implements ProductPalRuntimePort {
  private readonly sessions = new Map<string, SessionState>();
  private readonly projectSessions = new Map<string, string>();
  private readonly statuses = new Map<string, ProductPalRuntimeStatus>();

  public constructor(private readonly ids: RuntimeIdGenerator) {}

  public readonly getStatus = async (projectId: string): Promise<ProductPalRuntimeStatus> => {
    const status = this.statuses.get(projectId);
    const sessionId = this.projectSessions.get(projectId);
    return (
      status ?? {
        projectId,
        state: 'available',
        ...(sessionId === undefined ? {} : { sessionId }),
      }
    );
  };

  public readonly setStatus = (
    projectId: string,
    state: RuntimeStatusState,
    error?: ProductPalError,
  ): void => {
    const sessionId = this.projectSessions.get(projectId);
    this.statuses.set(projectId, {
      projectId,
      state,
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(error === undefined ? {} : { error }),
    });
  };

  public readonly openOrResumeSession = async (
    input: OpenOrResumeSessionInput,
  ): Promise<ProductPalSessionHandle> => {
    this.assertConfigured(input.projectId, input.requestId);

    if (input.sessionId !== undefined) {
      const explicit = this.sessions.get(input.sessionId);
      if (explicit === undefined) {
        fail(
          'SESSION_STALE',
          'The requested Product Pal session is not available.',
          input.requestId,
        );
      }
      if (explicit.projectId !== input.projectId) {
        fail(
          'PROJECT_MISMATCH',
          'The Product Pal session belongs to another project.',
          input.requestId,
        );
      }
      return { ...input, sessionId: explicit.sessionId, resumed: true };
    }

    const existingId = this.projectSessions.get(input.projectId);
    if (existingId !== undefined) {
      return { ...input, sessionId: existingId, resumed: true };
    }

    const sessionId = this.ids.next('runtime-session');
    this.sessions.set(sessionId, {
      projectId: input.projectId,
      sessionId,
      events: [],
      listeners: new Set(),
      eventIds: new Set(),
      turns: new Map(),
      terminalTurnIds: new Set(),
      idempotency: new Map(),
      nextSequence: 0,
    });
    this.projectSessions.set(input.projectId, sessionId);
    return { ...input, sessionId, resumed: false };
  };

  public readonly startTurn = async (input: RuntimeTurnInput): Promise<ProductPalTurnHandle> => {
    const session = this.requireSession(input.projectId, input.sessionId, input.requestId);
    this.assertAvailable(input.projectId, input.requestId);
    const existing = session.idempotency.get(input.idempotencyKey);
    const inputFingerprint = fingerprint(input);
    if (existing !== undefined) {
      if (existing.fingerprint !== inputFingerprint) {
        fail(
          'IDEMPOTENCY_CONFLICT',
          'The turn idempotency key was reused with different input.',
          input.requestId,
        );
      }
      return existing.handle;
    }
    if (session.activeTurnId !== undefined) {
      fail(
        'TURN_ALREADY_ACTIVE',
        'A Product Pal turn is already active for this project.',
        input.requestId,
      );
    }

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
    session.turns.set(handle.turnId, { input, handle });
    session.idempotency.set(input.idempotencyKey, { fingerprint: inputFingerprint, handle });
    session.activeTurnId = handle.turnId;
    this.emitTurnEvent(session, handle, { type: 'turn.started' });
    return handle;
  };

  public readonly cancelTurn = async (input: RuntimeCancelInput): Promise<void> => {
    const session = this.requireSession(input.projectId, input.sessionId, input.requestId);
    const turn = session.turns.get(input.turnId);
    if (turn === undefined || session.terminalTurnIds.has(input.turnId)) return;
    this.emitTurnEvent(session, turn.handle, { type: 'turn.canceled' });
    this.finishTurn(session, input.turnId);
  };

  public readonly subscribe = (
    input: RuntimeSubscriptionInput,
    listener: RuntimeEventListener,
  ): (() => void) => {
    const session = this.requireSession(input.projectId, input.sessionId, 'subscription');
    const after = input.afterSequence ?? -1;
    for (const event of session.events) {
      if (event.sequence > after) listener(event);
    }
    session.listeners.add(listener);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      session.listeners.delete(listener);
    };
  };

  public readonly closeProjectSession = async (projectId: string): Promise<void> => {
    const sessionId = this.projectSessions.get(projectId);
    if (sessionId === undefined) return;
    const session = this.sessions.get(sessionId);
    if (session?.activeTurnId !== undefined) {
      const turn = session.turns.get(session.activeTurnId);
      if (turn !== undefined) {
        this.emitTurnEvent(session, turn.handle, { type: 'turn.canceled' });
        this.finishTurn(session, turn.handle.turnId);
      }
    }
    session?.listeners.clear();
    this.sessions.delete(sessionId);
    this.projectSessions.delete(projectId);
    const status = this.statuses.get(projectId);
    if (status !== undefined) {
      this.statuses.set(projectId, {
        projectId,
        state: status.state,
        ...(status.error === undefined ? {} : { error: status.error }),
      });
    }
  };

  public readonly ingest = (
    sessionId: string,
    emission: unknown,
  ): NormalizedRuntimeEvent | undefined => {
    const session = this.sessions.get(sessionId);
    if (session === undefined) {
      fail('SESSION_STALE', 'The Product Pal session is not available.', 'runtime-emission');
    }
    if (!isRecord(emission) || typeof emission.type !== 'string') {
      fail('MALFORMED_RESPONSE', 'The runtime event is malformed.', 'runtime-emission');
    }

    const eventId =
      typeof emission.eventId === 'string' && emission.eventId.length > 0
        ? emission.eventId
        : this.ids.next('runtime-event');
    if (session.eventIds.has(eventId)) return undefined;
    if (
      emission.sequence !== undefined &&
      (!Number.isSafeInteger(emission.sequence) || emission.sequence !== session.nextSequence)
    ) {
      fail(
        'MALFORMED_RESPONSE',
        'The runtime event sequence is not contiguous.',
        'runtime-emission',
      );
    }

    if (emission.type === 'session.reconnecting' || emission.type === 'session.restored') {
      const requestId = this.requireString(emission, 'requestId');
      this.setStatus(
        session.projectId,
        emission.type === 'session.reconnecting' ? 'reconnecting' : 'available',
      );
      return this.emit(session, {
        type: emission.type,
        eventId,
        sequence: session.nextSequence,
        projectId: session.projectId,
        sessionId,
        requestId,
      });
    }

    const turnId = this.requireString(emission, 'turnId');
    if (session.terminalTurnIds.has(turnId)) return undefined;
    const turn = session.turns.get(turnId);
    if (turn === undefined) {
      fail(
        'MALFORMED_RESPONSE',
        'The runtime event references an unknown turn.',
        'runtime-emission',
      );
    }

    let event: NormalizedRuntimeEvent;
    switch (emission.type) {
      case 'text.delta': {
        const delta = this.requireString(emission, 'delta', true);
        event = this.makeTurnEvent(session, turn.handle, eventId, { type: 'text.delta', delta });
        break;
      }
      case 'tool.requested': {
        const request = this.normalizeToolRequest(emission.request, turn.handle);
        event = this.makeTurnEvent(session, turn.handle, eventId, {
          type: 'tool.requested',
          request,
        });
        break;
      }
      case 'suggestions.completed':
        if (!isJsonValue(emission.suggestions)) {
          fail(
            'MALFORMED_RESPONSE',
            'The runtime suggestions payload is malformed.',
            turn.handle.requestId,
          );
        }
        event = this.makeTurnEvent(session, turn.handle, eventId, {
          type: 'suggestions.completed',
          suggestions: emission.suggestions,
        });
        break;
      case 'turn.completed': {
        const usage = this.normalizeUsage(emission.usage, turn.handle.requestId);
        event = this.makeTurnEvent(session, turn.handle, eventId, {
          type: 'turn.completed',
          ...(usage === undefined ? {} : { usage }),
        });
        break;
      }
      case 'turn.failed':
        if (!isProductPalError(emission.error)) {
          fail(
            'MALFORMED_RESPONSE',
            'The runtime failure is not a safe typed error.',
            turn.handle.requestId,
          );
        }
        event = this.makeTurnEvent(session, turn.handle, eventId, {
          type: 'turn.failed',
          error: {
            code: emission.error.code,
            message: emission.error.message,
            retryable: emission.error.retryable,
            requestId: turn.handle.requestId,
          },
        });
        break;
      case 'reasoning.delta':
      case 'reasoning':
        fail(
          'MALFORMED_RESPONSE',
          'Hidden reasoning events are not supported.',
          turn.handle.requestId,
        );
      default:
        fail(
          'MALFORMED_RESPONSE',
          'The runtime event type is not supported.',
          turn.handle.requestId,
        );
    }

    const emitted = this.emit(session, event);
    if (event.type === 'turn.completed' || event.type === 'turn.failed') {
      this.finishTurn(session, turnId);
    }
    return emitted;
  };

  public readonly eventsFor = (projectId: string): readonly NormalizedRuntimeEvent[] => {
    const sessionId = this.projectSessions.get(projectId);
    if (sessionId === undefined) return [];
    return [...(this.sessions.get(sessionId)?.events ?? [])];
  };

  private requireSession(projectId: string, sessionId: string, requestId: string): SessionState {
    const session = this.sessions.get(sessionId);
    if (session === undefined) {
      fail('SESSION_STALE', 'The Product Pal session is not available.', requestId);
    }
    if (session.projectId !== projectId) {
      fail('PROJECT_MISMATCH', 'The Product Pal session belongs to another project.', requestId);
    }
    return session;
  }

  private assertConfigured(projectId: string, requestId: string): void {
    const status = this.statuses.get(projectId);
    if (status?.state === 'not-configured') {
      fail('NOT_CONFIGURED', 'Product Pal is not configured for this project.', requestId);
    }
  }

  private assertAvailable(projectId: string, requestId: string): void {
    const status = this.statuses.get(projectId);
    if (status === undefined || status.state === 'available' || status.state === 'degraded') return;
    if (status.state === 'not-configured') {
      fail('NOT_CONFIGURED', 'Product Pal is not configured for this project.', requestId);
    }
    fail('RUNTIME_UNAVAILABLE', 'Product Pal runtime is not available.', requestId, true);
  }

  private makeTurnEvent<
    T extends Omit<NormalizedRuntimeEvent, keyof ProductPalTurnHandle | 'eventId' | 'sequence'>,
  >(
    session: SessionState,
    handle: ProductPalTurnHandle,
    eventId: string,
    detail: T,
  ): NormalizedRuntimeEvent {
    return {
      ...detail,
      eventId,
      sequence: session.nextSequence,
      projectId: handle.projectId,
      sessionId: handle.sessionId,
      turnId: handle.turnId,
      requestId: handle.requestId,
      arena: handle.arena,
    } as NormalizedRuntimeEvent;
  }

  private emitTurnEvent(
    session: SessionState,
    handle: ProductPalTurnHandle,
    detail: { readonly type: 'turn.started' | 'turn.canceled' },
  ): NormalizedRuntimeEvent {
    return this.emit(
      session,
      this.makeTurnEvent(session, handle, this.ids.next('runtime-event'), detail),
    );
  }

  private emit(session: SessionState, event: NormalizedRuntimeEvent): NormalizedRuntimeEvent {
    session.eventIds.add(event.eventId);
    session.events.push(event);
    session.nextSequence += 1;
    for (const listener of [...session.listeners]) listener(event);
    return event;
  }

  private finishTurn(session: SessionState, turnId: string): void {
    session.terminalTurnIds.add(turnId);
    if (session.activeTurnId === turnId) delete session.activeTurnId;
  }

  private requireString(record: RuntimeRecord, key: string, allowEmpty = false): string {
    const value = record[key];
    if (typeof value !== 'string' || (!allowEmpty && value.length === 0)) {
      fail(
        'MALFORMED_RESPONSE',
        `The runtime event field ${key} is malformed.`,
        'runtime-emission',
      );
    }
    return value;
  }

  private normalizeToolRequest(
    value: unknown,
    handle: ProductPalTurnHandle,
  ): ProductPalToolRequest {
    if (!isRecord(value)) {
      fail('MALFORMED_TOOL_REQUEST', 'The runtime tool request is malformed.', handle.requestId);
    }
    if (value.projectId !== handle.projectId) {
      fail(
        'PROJECT_MISMATCH',
        'The runtime tool request belongs to another project.',
        handle.requestId,
      );
    }
    if (value.arena !== handle.arena) {
      fail(
        'ARENA_MISMATCH',
        'The runtime tool request belongs to another arena.',
        handle.requestId,
      );
    }
    if (value.expectedWorkingRevision !== handle.expectedWorkingRevision) {
      fail(
        'STALE_WORKING_REVISION',
        'The runtime tool request targets another revision.',
        handle.requestId,
      );
    }
    if (
      typeof value.toolCallId !== 'string' ||
      value.toolCallId.length === 0 ||
      typeof value.toolName !== 'string' ||
      value.toolName.length === 0 ||
      !isJsonValue(value.payload) ||
      !isRecord(value.authority) ||
      (value.authority.classification !== 'user-directed' &&
        value.authority.classification !== 'agent-initiated') ||
      (value.authority.sourceUserInstructionId !== undefined &&
        (typeof value.authority.sourceUserInstructionId !== 'string' ||
          value.authority.sourceUserInstructionId.length === 0))
    ) {
      fail('MALFORMED_TOOL_REQUEST', 'The runtime tool request is malformed.', handle.requestId);
    }
    return {
      toolCallId: value.toolCallId,
      projectId: handle.projectId,
      arena: handle.arena,
      expectedWorkingRevision: handle.expectedWorkingRevision,
      toolName: value.toolName,
      payload: value.payload,
      authority: {
        classification: value.authority.classification,
        ...(value.authority.sourceUserInstructionId === undefined
          ? {}
          : { sourceUserInstructionId: value.authority.sourceUserInstructionId }),
      },
    };
  }

  private normalizeUsage(value: unknown, requestId: string) {
    if (value === undefined) return undefined;
    if (!isRecord(value)) fail('MALFORMED_RESPONSE', 'The runtime usage is malformed.', requestId);
    const keys = ['inputTokens', 'outputTokens', 'totalTokens'] as const;
    for (const key of keys) {
      const count = value[key];
      if (count !== undefined && (!Number.isSafeInteger(count) || (count as number) < 0)) {
        fail('MALFORMED_RESPONSE', 'The runtime usage is malformed.', requestId);
      }
    }
    return {
      ...(value.inputTokens === undefined ? {} : { inputTokens: value.inputTokens as number }),
      ...(value.outputTokens === undefined ? {} : { outputTokens: value.outputTokens as number }),
      ...(value.totalTokens === undefined ? {} : { totalTokens: value.totalTokens as number }),
    };
  }
}
