import { describe, expect, it } from 'vitest';
import {
  isArtifactHistoryCommand,
  parseArtifactHistoryCommand,
  type ArtifactHistoryTarget,
} from '@vibeproductpal/contracts';

const target: ArtifactHistoryTarget = {
  projectId: 'project-1',
  arena: 'brainstorm',
  artifactId: 'artifact-1',
  artifactType: 'test.artifact',
  schemaVersion: 1,
};

const base = {
  commandId: 'command-1',
  idempotencyKey: 'history-key-1',
  target,
  expectedWorkingRevision: 2,
};

describe('VPP-B10-04 history command contracts', () => {
  it('parses every command variant with exact discriminants', () => {
    const commands = [
      { ...base, type: 'undo' },
      { ...base, type: 'redo' },
      { ...base, type: 'create-checkpoint', checkpointId: 'checkpoint-1', label: 'Before export' },
      { type: 'lookup-checkpoint', target, checkpointId: 'checkpoint-1' },
      { ...base, type: 'restore-checkpoint', checkpointId: 'checkpoint-1' },
    ];

    for (const command of commands) {
      const parsed = parseArtifactHistoryCommand(command);
      expect(parsed).toEqual({ ok: true, value: command });
      expect(isArtifactHistoryCommand(command)).toBe(true);
    }
  });

  it('rejects unknown fields and malformed nested data at the boundary', () => {
    expect(parseArtifactHistoryCommand({ ...base, type: 'undo', extra: true })).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_FIELD', path: '$' },
    });
    const hidden = { ...base, type: 'undo' } as Record<string, unknown>;
    Object.defineProperty(hidden, 'hiddenExtra', { value: true, enumerable: false });
    expect(parseArtifactHistoryCommand(hidden)).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_FIELD', path: '$' },
    });
    const symbol = Symbol('extra');
    const symbolKey = { ...base, type: 'undo' } as Record<string | symbol, unknown>;
    Object.defineProperty(symbolKey, symbol, { value: true });
    expect(parseArtifactHistoryCommand(symbolKey)).toMatchObject({
      ok: false,
      error: { code: 'MALFORMED_HISTORY_COMMAND', path: '$' },
    });
    expect(
      parseArtifactHistoryCommand({
        ...base,
        type: 'undo',
        target: { ...target, unknown: true },
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNKNOWN_FIELD', path: 'target' } });

    const nestedAccessor = { ...base, type: 'undo', target: { ...target } };
    Object.defineProperty(nestedAccessor.target, 'artifactId', { get: () => 'artifact-1' });
    expect(parseArtifactHistoryCommand(nestedAccessor)).toMatchObject({
      ok: false,
      error: { code: 'MALFORMED_HISTORY_COMMAND', path: 'target' },
    });

    const missingCommandId = { ...base, type: 'undo' } as Record<string, unknown>;
    delete missingCommandId.commandId;
    expect(parseArtifactHistoryCommand(missingCommandId)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_VALUE', path: '$' },
    });
    const missingTarget = { ...base, type: 'undo' } as Record<string, unknown>;
    delete missingTarget.target;
    expect(parseArtifactHistoryCommand(missingTarget)).toMatchObject({
      ok: false,
      error: { code: 'MALFORMED_HISTORY_COMMAND', path: 'target' },
    });

    const accessor = { ...base, type: 'undo' } as Record<string, unknown>;
    Object.defineProperty(accessor, 'commandId', { get: () => 'command-1' });
    expect(parseArtifactHistoryCommand(accessor)).toMatchObject({
      ok: false,
      error: { code: 'MALFORMED_HISTORY_COMMAND', path: '$' },
    });
    expect(parseArtifactHistoryCommand({ ...base, type: 'future-history-command' })).toMatchObject({
      ok: false,
      error: { code: 'UNSUPPORTED_COMMAND', path: 'type' },
    });
  });

  it('rejects invalid IDs, revisions, labels, and arenas', () => {
    expect(parseArtifactHistoryCommand({ ...base, type: 'undo', commandId: '-bad' })).toMatchObject(
      {
        ok: false,
        error: { code: 'INVALID_VALUE', path: '$' },
      },
    );
    expect(
      parseArtifactHistoryCommand({ ...base, type: 'undo', expectedWorkingRevision: -1 }),
    ).toMatchObject({
      ok: false,
      error: { code: 'INVALID_VALUE', path: 'expectedWorkingRevision' },
    });
    expect(
      parseArtifactHistoryCommand({
        ...base,
        type: 'create-checkpoint',
        checkpointId: 'checkpoint-1',
        label: ' padded ',
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE', path: 'label' } });
    expect(
      parseArtifactHistoryCommand({
        ...base,
        type: 'undo',
        target: { ...target, arena: 'Brainstorm' },
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_VALUE', path: 'target.arena' } });
  });

  it('returns detached deterministic values and does not mutate the request', () => {
    const input = {
      ...base,
      type: 'create-checkpoint',
      checkpointId: 'checkpoint-1',
      label: 'Stable',
    };
    const parsed = parseArtifactHistoryCommand(input);
    expect(parsed).toMatchObject({ ok: true });
    if (!parsed.ok) throw new Error('Expected a valid command.');
    expect(parsed.value).not.toBe(input);
    expect(parsed.value.target).not.toBe(input.target);
    expect(input).toEqual({
      ...base,
      type: 'create-checkpoint',
      checkpointId: 'checkpoint-1',
      label: 'Stable',
    });
  });
});
