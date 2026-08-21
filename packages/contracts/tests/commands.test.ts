import { describe, expect, it } from 'vitest';
import { parseProductProjectCommand } from '../src';

const base = { commandId: 'c1', idempotencyKey: 'k1' } as const;
const edit = {
  ...base,
  type: 'edit-arena-working',
  projectId: 'p1',
  arena: 'Brainstorm',
  expectedWorkingRevision: 0,
  payload: { title: 'One' },
} as const;

describe('S01 fail-closed command contracts', () => {
  it('S07 parses only an exact user-only earlier-arena reopen command shape', () => {
    expect(
      parseProductProjectCommand({
        type: 'reopen-arena',
        commandId: 'reopen-1',
        idempotencyKey: 'reopen-key-1',
        projectId: 'p1',
        from: 'System',
        to: 'Brainstorm',
      }),
    ).toMatchObject({ ok: true, command: { type: 'reopen-arena' } });
    expect(
      parseProductProjectCommand({
        type: 'reopen-arena',
        commandId: 'reopen-1',
        idempotencyKey: 'reopen-key-1',
        projectId: 'p1',
        from: 'System',
        to: 'Brainstorm',
        rendererAuthority: true,
      }),
    ).toMatchObject({ ok: false, error: { code: 'MALFORMED_COMMAND' } });
  });
  it.each([
    { ...base, type: 'create-project', projectId: 'p1' },
    edit,
    {
      ...base,
      type: 'accept-arena-snapshot',
      projectId: 'p1',
      arena: 'Brainstorm',
      expectedWorkingRevision: 1,
    },
    {
      ...base,
      type: 'advance-arena',
      projectId: 'p1',
      from: 'Brainstorm',
      to: 'System',
      predecessorSnapshotId: 's1',
    },
  ])('parses $type', (command) => {
    expect(parseProductProjectCommand(command)).toMatchObject({ ok: true, command });
  });

  it('allows deterministic project ID allocation when projectId is omitted', () => {
    expect(parseProductProjectCommand({ ...base, type: 'create-project' })).toMatchObject({
      ok: true,
    });
  });

  it('rejects malformed JSON-like roots and missing types', () => {
    expect(parseProductProjectCommand(null)).toMatchObject({
      ok: false,
      error: { code: 'MALFORMED_COMMAND' },
    });
    expect(parseProductProjectCommand({ ...base })).toMatchObject({
      ok: false,
      error: { code: 'MALFORMED_COMMAND' },
    });
  });

  it('rejects unknown command variants', () => {
    expect(parseProductProjectCommand({ ...base, type: 'delete-project' })).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_COMMAND' },
    });
  });

  it.each([
    { ...edit, commandId: '' },
    { ...edit, idempotencyKey: '' },
    { ...edit, projectId: '' },
  ])('rejects missing identity field %#', (command) => {
    expect(parseProductProjectCommand(command)).toMatchObject({
      ok: false,
      error: { code: 'MALFORMED_COMMAND' },
    });
  });

  it.each(['Clarify', 'brainstorm', 'SYSTEM'])('rejects noncanonical arena %s', (arena) => {
    expect(parseProductProjectCommand({ ...edit, arena })).toMatchObject({
      ok: false,
      error: { code: 'MALFORMED_COMMAND' },
    });
  });

  it.each([-1, 1.5, Number.NaN])('rejects invalid working revision %s', (revision) => {
    expect(
      parseProductProjectCommand({ ...edit, expectedWorkingRevision: revision }),
    ).toMatchObject({ ok: false, error: { code: 'MALFORMED_COMMAND' } });
  });

  it('rejects caller-selected lineage and non-JSON payloads', () => {
    expect(parseProductProjectCommand({ ...edit, origin: 'agent' })).toMatchObject({
      ok: false,
      error: { code: 'MALFORMED_COMMAND' },
    });
    expect(parseProductProjectCommand({ ...edit, payload: { value: undefined } })).toMatchObject({
      ok: false,
      error: { code: 'MALFORMED_COMMAND' },
    });
  });

  it.each([
    { ...edit, extra: true },
    { ...base, type: 'create-project', projectId: 'p1', extra: true },
    {
      ...base,
      type: 'accept-arena-snapshot',
      projectId: 'p1',
      arena: 'Brainstorm',
      expectedWorkingRevision: 1,
      extra: true,
    },
    {
      ...base,
      type: 'advance-arena',
      projectId: 'p1',
      from: 'Brainstorm',
      to: 'System',
      predecessorSnapshotId: 's1',
      extra: true,
    },
  ])('rejects unknown fields for every variant %#', (command) => {
    expect(parseProductProjectCommand(command)).toMatchObject({
      ok: false,
      error: { code: 'MALFORMED_COMMAND' },
    });
  });

  it('rejects malformed advance references', () => {
    expect(
      parseProductProjectCommand({
        ...base,
        type: 'advance-arena',
        projectId: 'p1',
        from: 'Brainstorm',
        to: 'System',
        predecessorSnapshotId: '',
      }),
    ).toMatchObject({ ok: false, error: { code: 'MALFORMED_COMMAND' } });
  });
});
