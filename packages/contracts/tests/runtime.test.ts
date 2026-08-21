import { describe, expect, it } from 'vitest';

import {
  PRODUCT_PAL_ERROR_CODES,
  RUNTIME_STATUS_STATES,
  isNormalizedRuntimeEvent,
  isProductPalError,
} from '../src';
import type { ProductPalSessionPort } from '../src';

describe('runtime contracts', () => {
  it('freezes status and typed error taxonomies', () => {
    expect(RUNTIME_STATUS_STATES).toEqual([
      'available',
      'unavailable',
      'not-configured',
      'reconnecting',
      'degraded',
    ]);
    expect(PRODUCT_PAL_ERROR_CODES).toContain('TURN_ALREADY_ACTIVE');
    expect(PRODUCT_PAL_ERROR_CODES).toContain('PROJECT_MISMATCH');
    expect(new Set(PRODUCT_PAL_ERROR_CODES).size).toBe(PRODUCT_PAL_ERROR_CODES.length);
  });

  it('accepts only safe typed errors', () => {
    expect(
      isProductPalError({
        code: 'TIMEOUT',
        message: 'The deterministic turn timed out.',
        retryable: true,
        requestId: 'request-1',
      }),
    ).toBe(true);
    expect(isProductPalError({ code: 'PROVIDER_SECRET', message: 'no', retryable: false })).toBe(
      false,
    );
    expect(
      isProductPalError({
        code: 'TIMEOUT',
        message: 'no',
        retryable: true,
        requestId: 'request-1',
        rawBody: 'secret',
      }),
    ).toBe(false);
  });

  it('rejects hidden and unsupported events fail-closed', () => {
    const base = {
      eventId: 'event-1',
      sequence: 1,
      projectId: 'project-1',
      sessionId: 'session-1',
      requestId: 'request-1',
      turnId: 'turn-1',
      arena: 'Brainstorm',
    };
    expect(isNormalizedRuntimeEvent({ ...base, type: 'text.delta', delta: 'hello' })).toBe(true);
    expect(isNormalizedRuntimeEvent({ ...base, type: 'reasoning.delta', delta: 'hidden' })).toBe(
      false,
    );
    expect(isNormalizedRuntimeEvent({ ...base, type: 'provider.internal' })).toBe(false);
    expect(
      isNormalizedRuntimeEvent({
        ...base,
        type: 'tool.requested',
        request: { projectId: 'project-1' },
      }),
    ).toBe(false);
  });

  it('keeps the session seam portable and provider-agnostic', () => {
    const port: ProductPalSessionPort = {
      getStatus: async () => ({ projectId: 'project-1', state: 'available' }),
      openOrResumeSession: async () => ({
        projectId: 'project-1',
        sessionId: 'session-1',
        requestId: 'request-1',
        resumed: false,
      }),
      startTurn: async () => ({
        idempotencyKey: 'key-1',
        projectId: 'project-1',
        sessionId: 'session-1',
        arena: 'Brainstorm',
        expectedWorkingRevision: 0,
        turnId: 'turn-1',
        requestId: 'request-1',
        messageId: 'message-1',
      }),
      cancelTurn: async () => undefined,
      subscribe: () => () => undefined,
      closeProjectSession: async () => undefined,
    };

    expect(Object.keys(port).sort()).toEqual([
      'cancelTurn',
      'closeProjectSession',
      'getStatus',
      'openOrResumeSession',
      'startTurn',
      'subscribe',
    ]);
  });
});
