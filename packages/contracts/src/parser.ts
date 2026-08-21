import { isArena, isJsonValue, type ProductProject } from '@vibeproductpal/domain';
import type { CommandParseResult, ProductProjectCommand } from './commands';

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const nonEmpty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;
const revision = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;
const exactKeys = (value: Record<string, unknown>, allowed: readonly string[]): boolean =>
  Object.keys(value).every((key) => allowed.includes(key));
const malformed = (message: string): CommandParseResult => ({
  ok: false,
  error: { code: 'MALFORMED_COMMAND', message },
});

export const parseProductProjectCommand = (input: unknown): CommandParseResult => {
  if (!record(input) || typeof input.type !== 'string')
    return malformed('Command must be an object with a type.');
  if (
    ![
      'create-project',
      'edit-arena-working',
      'accept-arena-snapshot',
      'advance-arena',
      'reopen-arena',
    ].includes(input.type)
  )
    return {
      ok: false,
      error: { code: 'UNKNOWN_COMMAND', message: `Unknown command type: ${input.type}` },
    };
  if (!nonEmpty(input.commandId) || !nonEmpty(input.idempotencyKey))
    return malformed('Commands require non-empty commandId and idempotencyKey values.');
  if (input.type === 'create-project') {
    if (!exactKeys(input, ['type', 'commandId', 'idempotencyKey', 'projectId']))
      return malformed('create-project contains unknown fields.');
    if (input.projectId !== undefined && !nonEmpty(input.projectId))
      return malformed('projectId must be non-empty when provided.');
    return { ok: true, command: input as unknown as ProductProjectCommand };
  }
  if (!nonEmpty(input.projectId)) return malformed('Command requires a valid projectId.');
  if (input.type === 'edit-arena-working') {
    if (
      !exactKeys(input, [
        'type',
        'commandId',
        'idempotencyKey',
        'projectId',
        'arena',
        'expectedWorkingRevision',
        'payload',
      ])
    )
      return malformed('edit-arena-working contains unknown fields.');
    if (
      !isArena(input.arena) ||
      !revision(input.expectedWorkingRevision) ||
      !isJsonValue(input.payload)
    )
      return malformed('edit-arena-working contains invalid arena, revision, or payload.');
    return { ok: true, command: input as unknown as ProductProjectCommand };
  }
  if (input.type === 'accept-arena-snapshot') {
    if (
      !exactKeys(input, [
        'type',
        'commandId',
        'idempotencyKey',
        'projectId',
        'arena',
        'expectedWorkingRevision',
      ])
    )
      return malformed('accept-arena-snapshot contains unknown fields.');
    if (!isArena(input.arena) || !revision(input.expectedWorkingRevision))
      return malformed('accept-arena-snapshot contains an invalid arena or revision.');
    return { ok: true, command: input as unknown as ProductProjectCommand };
  }
  if (input.type === 'reopen-arena') {
    if (
      !exactKeys(input, ['type', 'commandId', 'idempotencyKey', 'projectId', 'from', 'to']) ||
      !isArena(input.from) ||
      !isArena(input.to)
    )
      return malformed('reopen-arena contains an invalid arena reference.');
    return { ok: true, command: input as unknown as ProductProjectCommand };
  }
  if (
    !exactKeys(input, [
      'type',
      'commandId',
      'idempotencyKey',
      'projectId',
      'from',
      'to',
      'predecessorSnapshotId',
    ])
  )
    return malformed('advance-arena contains unknown fields.');
  if (!isArena(input.from) || !isArena(input.to) || !nonEmpty(input.predecessorSnapshotId))
    return malformed('advance-arena contains an invalid arena or predecessor snapshot.');
  return { ok: true, command: input as unknown as ProductProjectCommand };
};

export const isProductProject = (value: unknown): value is ProductProject =>
  record(value) && nonEmpty(value.projectId) && isArena(value.activeArena) && record(value.arenas);
