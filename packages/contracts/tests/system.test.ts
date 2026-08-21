import { describe, expect, it } from 'vitest';
import { parseSystemCommand, SYSTEM_PRODUCT_PAL_TOOLS } from '../src';

const actor = {
  id: 'actor-002',
  name: 'Reviewer',
  summary: 'Reviews System authority.',
  brainstormRefs: [],
};

const base = {
  commandId: 'command-001',
  idempotencyKey: 'key-001',
  projectId: 'p1',
  arena: 'System' as const,
  expectedWorkingRevision: 1,
};

describe('S07 System command contracts', () => {
  it('freezes the exact six Product Pal tools', () => {
    expect(SYSTEM_PRODUCT_PAL_TOOLS).toEqual([
      'system.create-element',
      'system.update-element',
      'system.remove-element',
      'system.relate-elements',
      'system.compose-architecture',
      'system.explain-element',
    ]);
  });

  it('parses exact user-directed, agent-initiated, manual, explain, and acceptance commands', () => {
    const operation = {
      type: 'create-system-element' as const,
      collection: 'actors' as const,
      element: actor,
    };
    expect(
      parseSystemCommand({
        ...base,
        type: 'system-product-pal-tool',
        toolCallId: 'tool-001',
        toolName: 'system.create-element',
        authority: {
          classification: 'user-directed',
          sourceUserInstructionId: 'instruction-001',
        },
        payload: operation,
      }).ok,
    ).toBe(true);
    expect(
      parseSystemCommand({
        ...base,
        type: 'system-product-pal-tool',
        toolCallId: 'tool-002',
        toolName: 'system.create-element',
        authority: { classification: 'agent-initiated' },
        payload: operation,
      }).ok,
    ).toBe(true);
    expect(
      parseSystemCommand({ ...base, type: 'apply-manual-system-operation', operation }).ok,
    ).toBe(true);
    expect(
      parseSystemCommand({
        ...base,
        type: 'system-product-pal-tool',
        toolCallId: 'tool-003',
        toolName: 'system.explain-element',
        authority: { classification: 'user-directed', sourceUserInstructionId: 'instruction-003' },
        payload: {
          type: 'explain-system-element',
          collection: 'actors',
          elementId: 'actor-001',
        },
      }).ok,
    ).toBe(true);
    expect(parseSystemCommand({ ...base, type: 'accept-system-snapshot' }).ok).toBe(true);
  });

  it('fails closed for unknown keys, invalid identifiers, tool/payload mismatch, and cross-arena input', () => {
    const operation = {
      type: 'create-system-element',
      collection: 'actors',
      element: actor,
    };
    expect(
      parseSystemCommand({
        ...base,
        type: 'apply-manual-system-operation',
        operation,
        rendererAuthority: true,
      }),
    ).toMatchObject({ ok: false, error: { code: 'MALFORMED_SYSTEM_COMMAND' } });
    expect(
      parseSystemCommand({
        ...base,
        type: 'apply-manual-system-operation',
        operation: {
          ...operation,
          element: { ...actor, id: 'Invalid ID' },
        },
      }),
    ).toMatchObject({ ok: false });
    expect(
      parseSystemCommand({
        ...base,
        type: 'system-product-pal-tool',
        toolCallId: 'tool-004',
        toolName: 'system.remove-element',
        authority: { classification: 'agent-initiated' },
        payload: operation,
      }),
    ).toMatchObject({ ok: false });
    expect(
      parseSystemCommand({
        ...base,
        arena: 'Design',
        type: 'accept-system-snapshot',
      }),
    ).toMatchObject({ ok: false });
  });
});
