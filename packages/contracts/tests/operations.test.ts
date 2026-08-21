import { describe, expect, it } from 'vitest';
import {
  isApplyManualWorkingOperationCommand,
  isProductPalOperationToolRequest,
  isProductPalToolAuthorityEnvelope,
} from '../src';

const operation = {
  type: 'set-working-field',
  target: { type: 'working-field', field: 'summary' },
  value: 'Clear scope',
} as const;

describe('S04 typed operation contracts', () => {
  it('accepts an explicit typed Product Pal authority envelope and operation request', () => {
    expect(
      isProductPalOperationToolRequest({
        toolCallId: 'tool-1',
        projectId: 'p1',
        arena: 'Brainstorm',
        expectedWorkingRevision: 0,
        toolName: 'apply-working-operation',
        payload: operation,
        authority: { classification: 'user-directed', sourceUserInstructionId: 'user-1' },
      }),
    ).toBe(true);
  });

  it('accepts agent initiative without inventing a source user instruction', () => {
    expect(isProductPalToolAuthorityEnvelope({ classification: 'agent-initiated' })).toBe(true);
  });

  it('accepts a typed manual command', () => {
    expect(
      isApplyManualWorkingOperationCommand({
        type: 'apply-manual-working-operation',
        commandId: 'manual-1',
        idempotencyKey: 'manual-key-1',
        projectId: 'p1',
        arena: 'Brainstorm',
        expectedWorkingRevision: 0,
        operation,
      }),
    ).toBe(true);
  });

  it('rejects ambiguous authority, destructive operations, and unknown fields', () => {
    expect(isProductPalToolAuthorityEnvelope({ classification: 'maybe' })).toBe(false);
    expect(
      isApplyManualWorkingOperationCommand({
        type: 'apply-manual-working-operation',
        commandId: 'manual-1',
        idempotencyKey: 'manual-key-1',
        projectId: 'p1',
        arena: 'Brainstorm',
        expectedWorkingRevision: 0,
        operation: { type: 'remove-working-field', target: operation.target },
      }),
    ).toBe(false);
    expect(
      isProductPalOperationToolRequest({
        toolCallId: 'tool-1',
        projectId: 'p1',
        arena: 'Brainstorm',
        expectedWorkingRevision: 0,
        toolName: 'apply-working-operation',
        payload: operation,
        authority: { classification: 'agent-initiated' },
        rendererAuthorized: true,
      }),
    ).toBe(false);
  });
});
