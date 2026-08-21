import { describe, expect, it } from 'vitest';
import {
  appendForwardHistoryTransition,
  appendRedoHistoryTransition,
  appendUndoHistoryTransition,
  applyJsonValueOperations,
  invertJsonValueOperations,
  restoreOperationsBetween,
  type HistoryLedger,
  type HistoryTransitionLike,
  type JsonValue,
  type JsonValuePathOperation,
} from '@vibeproductpal/domain';

const transition = (
  historyId: string,
  fromRevision: number,
  toRevision: number,
  forwardOperations: readonly JsonValuePathOperation[],
  inverseOperations: readonly JsonValuePathOperation[],
): HistoryTransitionLike => ({
  historyId,
  fromRevision,
  toRevision,
  forwardOperations,
  inverseOperations,
});

describe('VPP-B10-04 pure history transitions', () => {
  it('derives ordered inverses for set, insert, and object removal', () => {
    const before: JsonValue = {
      title: 'Original',
      items: ['one', 'three'],
      metadata: { mode: 'draft' },
    };
    const operations: readonly JsonValuePathOperation[] = [
      { type: 'set', path: [{ type: 'key', key: 'title' }], value: 'Updated' },
      { type: 'insert', path: [{ type: 'key', key: 'items' }], index: 1, value: 'two' },
      { type: 'remove', path: [{ type: 'key', key: 'metadata' }] },
    ];
    const inverse = invertJsonValueOperations(before, operations);
    expect(inverse).toMatchObject({ ok: true });
    if (!inverse.ok) throw new Error('Expected an inverse.');
    const after = applyJsonValueOperations(before, operations);
    expect(after).toMatchObject({ ok: true });
    if (!after.ok) throw new Error('Expected the forward operations to apply.');
    const restored = applyJsonValueOperations(after.value, inverse.value);
    expect(restored).toEqual({ ok: true, value: before });
    expect(before).toEqual({
      title: 'Original',
      items: ['one', 'three'],
      metadata: { mode: 'draft' },
    });
  });

  it('uses insert to invert array removal and remove to invert insertion', () => {
    const before: JsonValue = { items: ['one', 'two', 'three'], absent: false };
    const operations: readonly JsonValuePathOperation[] = [
      {
        type: 'remove',
        path: [
          { type: 'key', key: 'items' },
          { type: 'index', index: 1 },
        ],
      },
      { type: 'set', path: [{ type: 'key', key: 'newField' }], value: 'new' },
    ];
    const inverse = invertJsonValueOperations(before, operations);
    expect(inverse).toMatchObject({ ok: true });
    if (!inverse.ok) throw new Error('Expected an inverse.');
    const after = applyJsonValueOperations(before, operations);
    if (!after.ok) throw new Error('Expected the forward operations to apply.');
    expect(applyJsonValueOperations(after.value, inverse.value)).toEqual({
      ok: true,
      value: before,
    });
    expect(inverse.value[0]).toMatchObject({ type: 'remove' });
    expect(inverse.value[1]).toMatchObject({ type: 'insert', index: 1, value: 'two' });
  });

  it('inverts root replacement and rejects path failures', () => {
    const before: JsonValue = { title: 'Original' };
    const inverse = invertJsonValueOperations(before, [
      { type: 'set', path: [], value: { title: 'Changed' } },
    ]);
    expect(inverse).toMatchObject({ ok: true, value: [{ type: 'set', path: [], value: before }] });
    expect(
      invertJsonValueOperations(before, [
        { type: 'remove', path: [{ type: 'key', key: 'missing' }] },
      ]),
    ).toMatchObject({ ok: false, error: { code: 'PATH_CONFLICT', operationIndex: 0 } });
  });

  it('inverts a set at an indexed array path', () => {
    const before: JsonValue = { items: ['one', 'two'] };
    const operations: readonly JsonValuePathOperation[] = [
      {
        type: 'set',
        path: [
          { type: 'key', key: 'items' },
          { type: 'index', index: 1 },
        ],
        value: 'changed',
      },
    ];
    const inverse = invertJsonValueOperations(before, operations);
    expect(inverse).toMatchObject({ ok: true });
    if (!inverse.ok) throw new Error('Expected an inverse.');
    const after = applyJsonValueOperations(before, operations);
    if (!after.ok) throw new Error('Expected the forward operation to apply.');
    expect(applyJsonValueOperations(after.value, inverse.value)).toEqual({
      ok: true,
      value: before,
    });
  });

  it('builds deterministic restore operations in both directions and rejects gaps/no-op', () => {
    const firstForward: readonly JsonValuePathOperation[] = [
      { type: 'set', path: [{ type: 'key', key: 'title' }], value: 'First' },
    ];
    const secondForward: readonly JsonValuePathOperation[] = [
      { type: 'set', path: [{ type: 'key', key: 'title' }], value: 'Second' },
    ];
    const ledger: HistoryLedger = {
      entries: [
        transition('h-1', 0, 1, firstForward, [
          { type: 'set', path: [{ type: 'key', key: 'title' }], value: 'Original' },
        ]),
        transition('h-2', 1, 2, secondForward, [
          { type: 'set', path: [{ type: 'key', key: 'title' }], value: 'First' },
        ]),
      ],
      undoHistoryIds: ['h-1', 'h-2'],
      redoHistoryIds: [],
    };
    expect(restoreOperationsBetween(ledger, 2, 0)).toEqual({
      ok: true,
      value: [
        { type: 'set', path: [{ type: 'key', key: 'title' }], value: 'First' },
        { type: 'set', path: [{ type: 'key', key: 'title' }], value: 'Original' },
      ],
    });
    expect(restoreOperationsBetween(ledger, 0, 2)).toEqual({
      ok: true,
      value: [...firstForward, ...secondForward],
    });
    expect(restoreOperationsBetween(ledger, 2, 2)).toMatchObject({
      ok: false,
      error: { code: 'RESTORE_NOOP', revision: 2 },
    });
    expect(
      restoreOperationsBetween({ ...ledger, entries: [ledger.entries[0]!] }, 2, 0),
    ).toMatchObject({
      ok: false,
      error: { code: 'HISTORY_GAP', revision: 2 },
    });
  });

  it('keeps ledger values immutable and clears redo only on divergence', () => {
    const ledger: HistoryLedger = { entries: [], undoHistoryIds: [], redoHistoryIds: ['old'] };
    const forward = transition('new', 1, 2, [], []);
    const forwardResult = appendForwardHistoryTransition(ledger, forward);
    expect(forwardResult).toEqual({
      entries: [forward],
      undoHistoryIds: ['new'],
      redoHistoryIds: [],
    });
    expect(ledger).toEqual({ entries: [], undoHistoryIds: [], redoHistoryIds: ['old'] });

    const undoResult = appendUndoHistoryTransition(
      { ...forwardResult, redoHistoryIds: [] },
      transition('undo', 2, 3, [], []),
      'new',
    );
    expect(undoResult.redoHistoryIds).toEqual(['new']);
    expect(undoResult.undoHistoryIds).toEqual([]);
    const redoResult = appendRedoHistoryTransition(
      { ...undoResult, redoHistoryIds: ['new'] },
      transition('redo', 3, 4, [], []),
    );
    expect(redoResult.undoHistoryIds).toEqual(['redo']);
    expect(redoResult.redoHistoryIds).toEqual([]);
  });
});
