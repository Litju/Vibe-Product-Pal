import { describe, expect, it } from 'vitest';
import {
  applyJsonValueOperation,
  applyJsonValueOperations,
  type JsonValuePathOperation,
} from '@vibeproductpal/domain';

describe('VPP-B10-02 immutable generic JsonValue operations', () => {
  it('sets, removes, and inserts without mutating the source value', () => {
    const source = { title: 'Original', items: ['one', 'three'] } as const;
    const set = applyJsonValueOperation(source, {
      type: 'set',
      path: [{ type: 'key', key: 'title' }],
      value: 'Updated',
    });
    expect(set).toMatchObject({ ok: true, value: { title: 'Updated', items: ['one', 'three'] } });
    expect(source).toEqual({ title: 'Original', items: ['one', 'three'] });

    const inserted = applyJsonValueOperation(source, {
      type: 'insert',
      path: [{ type: 'key', key: 'items' }],
      index: 1,
      value: 'two',
    });
    expect(inserted).toMatchObject({ ok: true, value: { items: ['one', 'two', 'three'] } });

    const removed = applyJsonValueOperation(source, {
      type: 'remove',
      path: [
        { type: 'key', key: 'items' },
        { type: 'index', index: 1 },
      ],
    });
    expect(removed).toMatchObject({ ok: true, value: { items: ['one'] } });
  });

  it('simulates ordered operations and clones nested payloads', () => {
    const operations: readonly JsonValuePathOperation[] = [
      { type: 'set', path: [{ type: 'key', key: 'title' }], value: 'Updated' },
      { type: 'insert', path: [{ type: 'key', key: 'items' }], index: 1, value: 'two' },
      {
        type: 'set',
        path: [
          { type: 'key', key: 'items' },
          { type: 'index', index: 0 },
        ],
        value: 'ONE',
      },
    ];
    const source = { title: 'Original', items: ['one', 'three'] };
    const result = applyJsonValueOperations(source, operations);
    expect(result).toEqual({
      ok: true,
      value: { title: 'Updated', items: ['ONE', 'two', 'three'] },
    });
    expect(source).toEqual({ title: 'Original', items: ['one', 'three'] });
  });

  it('returns typed path conflicts without partially changing the input', () => {
    const source = { items: ['one'] };
    const result = applyJsonValueOperations(source, [
      {
        type: 'set',
        path: [
          { type: 'key', key: 'items' },
          { type: 'index', index: 0 },
        ],
        value: 'ONE',
      },
      { type: 'remove', path: [{ type: 'key', key: 'missing' }] },
    ]);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'PATH_CONFLICT', operationIndex: 1 },
    });
    expect(source).toEqual({ items: ['one'] });
  });
});
