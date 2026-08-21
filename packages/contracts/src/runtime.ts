import { ARENAS, type Arena, type JsonValue } from '@vibeproductpal/domain';
import type { ContextPacketV1 } from './product-pal';
import type { ProductPalToolAuthorityEnvelope, ProductPalWorkingToolName } from './operations';

export const RUNTIME_STATUS_STATES = [
  'available',
  'unavailable',
  'not-configured',
  'reconnecting',
  'degraded',
] as const;

export type RuntimeStatusState = (typeof RUNTIME_STATUS_STATES)[number];

export const PRODUCT_PAL_ERROR_CODES = [
  'NOT_CONFIGURED',
  'AUTHENTICATION_FAILED',
  'RATE_LIMITED',
  'TIMEOUT',
  'NETWORK_UNAVAILABLE',
  'RUNTIME_UNAVAILABLE',
  'SESSION_STALE',
  'SESSION_RECONNECT_FAILED',
  'TURN_ALREADY_ACTIVE',
  'TURN_CANCELED',
  'MALFORMED_RESPONSE',
  'MALFORMED_TOOL_REQUEST',
  'MALFORMED_SUGGESTION',
  'STALE_WORKING_REVISION',
  'IDEMPOTENCY_CONFLICT',
  'PROJECT_MISMATCH',
  'ARENA_MISMATCH',
  'SUGGESTION_EXPIRED',
  'SUGGESTION_CONFLICT',
  'OPERATION_NOT_AUTHORIZED',
  'INTERNAL',
] as const;

export type ProductPalErrorCode = (typeof PRODUCT_PAL_ERROR_CODES)[number];

export interface ProductPalError {
  readonly code: ProductPalErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly requestId: string;
}

export interface ProductPalRuntimeStatus {
  readonly projectId: string;
  readonly state: RuntimeStatusState;
  readonly sessionId?: string;
  readonly error?: ProductPalError;
}

export interface OpenOrResumeSessionInput {
  readonly projectId: string;
  readonly requestId: string;
  readonly sessionId?: string;
}

export interface ProductPalSessionHandle {
  readonly projectId: string;
  readonly sessionId: string;
  readonly requestId: string;
  readonly resumed: boolean;
}

export interface RuntimeTurnInput {
  readonly idempotencyKey: string;
  readonly projectId: string;
  readonly sessionId: string;
  readonly arena: Arena;
  readonly expectedWorkingRevision: number;
  readonly requestId: string;
  readonly messageId: string;
  readonly message: string;
  readonly context?: ContextPacketV1;
}

export interface ProductPalTurnHandle {
  readonly idempotencyKey: string;
  readonly projectId: string;
  readonly sessionId: string;
  readonly arena: Arena;
  readonly expectedWorkingRevision: number;
  readonly turnId: string;
  readonly requestId: string;
  readonly messageId: string;
}

export interface RuntimeCancelInput {
  readonly projectId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly requestId: string;
}

export interface RuntimeSubscriptionInput {
  readonly projectId: string;
  readonly sessionId: string;
  readonly afterSequence?: number;
}

export interface SafeUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly totalTokens?: number;
}

export interface ProductPalToolRequest {
  readonly toolCallId: string;
  readonly projectId: string;
  readonly arena: Arena;
  readonly expectedWorkingRevision: number;
  readonly toolName: ProductPalWorkingToolName | (string & {});
  readonly payload: JsonValue;
  readonly authority: ProductPalToolAuthorityEnvelope;
}

interface RuntimeEventBase {
  readonly eventId: string;
  readonly sequence: number;
  readonly projectId: string;
  readonly sessionId: string;
}

interface TurnEventBase extends RuntimeEventBase {
  readonly turnId: string;
  readonly requestId: string;
  readonly arena: Arena;
}

export type NormalizedRuntimeEvent =
  | (TurnEventBase & { readonly type: 'turn.started' })
  | (TurnEventBase & { readonly type: 'text.delta'; readonly delta: string })
  | (TurnEventBase & {
      readonly type: 'tool.requested';
      readonly request: ProductPalToolRequest;
    })
  | (TurnEventBase & {
      readonly type: 'suggestions.completed';
      readonly suggestions: JsonValue;
    })
  | (TurnEventBase & { readonly type: 'turn.completed'; readonly usage?: SafeUsage })
  | (TurnEventBase & { readonly type: 'turn.canceled' })
  | (TurnEventBase & { readonly type: 'turn.failed'; readonly error: ProductPalError })
  | (RuntimeEventBase & { readonly type: 'session.reconnecting'; readonly requestId: string })
  | (RuntimeEventBase & { readonly type: 'session.restored'; readonly requestId: string });

/**
 * Portable client-to-agent-session seam. It deliberately contains no provider,
 * model, transport, desktop, or web types.
 */
export type ProductPalSessionEventListener = (event: NormalizedRuntimeEvent) => void;

export interface ProductPalSessionPort {
  readonly getStatus: (projectId: string) => Promise<ProductPalRuntimeStatus>;
  readonly openOrResumeSession: (
    input: OpenOrResumeSessionInput,
  ) => Promise<ProductPalSessionHandle>;
  readonly startTurn: (input: RuntimeTurnInput) => Promise<ProductPalTurnHandle>;
  readonly cancelTurn: (input: RuntimeCancelInput) => Promise<void>;
  readonly subscribe: (
    input: RuntimeSubscriptionInput,
    listener: ProductPalSessionEventListener,
  ) => () => void;
  readonly closeProjectSession: (projectId: string) => Promise<void>;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasString = (value: Readonly<Record<string, unknown>>, key: string): boolean =>
  typeof value[key] === 'string' && value[key].length > 0;

const hasOnlyKeys = (
  value: Readonly<Record<string, unknown>>,
  allowed: readonly string[],
): boolean => Object.keys(value).every((key) => allowed.includes(key));

const isJsonValue = (value: unknown): value is JsonValue => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return isRecord(value) && Object.values(value).every(isJsonValue);
};

const isSafeUsage = (value: unknown): value is SafeUsage => {
  if (!isRecord(value) || !hasOnlyKeys(value, ['inputTokens', 'outputTokens', 'totalTokens'])) {
    return false;
  }
  return ['inputTokens', 'outputTokens', 'totalTokens'].every((key) => {
    const count = value[key];
    return count === undefined || (Number.isSafeInteger(count) && (count as number) >= 0);
  });
};

const isProductPalToolRequest = (value: unknown): value is ProductPalToolRequest => {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      'toolCallId',
      'projectId',
      'arena',
      'expectedWorkingRevision',
      'toolName',
      'payload',
      'authority',
    ])
  ) {
    return false;
  }
  return (
    hasString(value, 'toolCallId') &&
    hasString(value, 'projectId') &&
    typeof value.arena === 'string' &&
    ARENAS.includes(value.arena as Arena) &&
    Number.isSafeInteger(value.expectedWorkingRevision) &&
    (value.expectedWorkingRevision as number) >= 0 &&
    hasString(value, 'toolName') &&
    isJsonValue(value.payload) &&
    isRecord(value.authority) &&
    hasOnlyKeys(value.authority, ['classification', 'sourceUserInstructionId']) &&
    (value.authority.classification === 'user-directed' ||
      value.authority.classification === 'agent-initiated') &&
    (value.authority.sourceUserInstructionId === undefined ||
      hasString(value.authority, 'sourceUserInstructionId'))
  );
};

export const isProductPalError = (value: unknown): value is ProductPalError => {
  if (!isRecord(value) || !hasOnlyKeys(value, ['code', 'message', 'retryable', 'requestId'])) {
    return false;
  }
  return (
    typeof value.code === 'string' &&
    PRODUCT_PAL_ERROR_CODES.includes(value.code as ProductPalErrorCode) &&
    hasString(value, 'message') &&
    typeof value.retryable === 'boolean' &&
    hasString(value, 'requestId')
  );
};

export const isNormalizedRuntimeEvent = (value: unknown): value is NormalizedRuntimeEvent => {
  if (!isRecord(value)) return false;
  if (
    !hasString(value, 'type') ||
    !hasString(value, 'eventId') ||
    !Number.isSafeInteger(value.sequence) ||
    (value.sequence as number) < 0 ||
    !hasString(value, 'projectId') ||
    !hasString(value, 'sessionId') ||
    !hasString(value, 'requestId')
  ) {
    return false;
  }

  if (value.type === 'session.reconnecting' || value.type === 'session.restored') return true;
  if (
    !hasString(value, 'turnId') ||
    typeof value.arena !== 'string' ||
    !ARENAS.includes(value.arena as Arena)
  ) {
    return false;
  }

  switch (value.type) {
    case 'turn.started':
    case 'turn.canceled':
      return true;
    case 'text.delta':
      return typeof value.delta === 'string';
    case 'tool.requested':
      return isProductPalToolRequest(value.request);
    case 'suggestions.completed':
      return isJsonValue(value.suggestions);
    case 'turn.completed':
      return value.usage === undefined || isSafeUsage(value.usage);
    case 'turn.failed':
      return isProductPalError(value.error);
    default:
      return false;
  }
};
