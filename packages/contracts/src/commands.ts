import type { Arena, JsonValue } from '@vibeproductpal/domain';

export interface CommandBase {
  readonly commandId: string;
  readonly idempotencyKey: string;
}

export interface CreateProjectCommand extends CommandBase {
  readonly type: 'create-project';
  readonly projectId?: string;
}

export interface EditArenaWorkingCommand extends CommandBase {
  readonly type: 'edit-arena-working';
  readonly projectId: string;
  readonly arena: Arena;
  readonly expectedWorkingRevision: number;
  readonly payload: JsonValue;
}

export interface AcceptArenaSnapshotCommand extends CommandBase {
  readonly type: 'accept-arena-snapshot';
  readonly projectId: string;
  readonly arena: Arena;
  readonly expectedWorkingRevision: number;
}

export interface AdvanceArenaCommand extends CommandBase {
  readonly type: 'advance-arena';
  readonly projectId: string;
  readonly from: Arena;
  readonly to: Arena;
  readonly predecessorSnapshotId: string;
}

export interface ReopenArenaCommand extends CommandBase {
  readonly type: 'reopen-arena';
  readonly projectId: string;
  readonly from: Arena;
  readonly to: Arena;
}

export type ProductProjectCommand =
  | CreateProjectCommand
  | EditArenaWorkingCommand
  | AcceptArenaSnapshotCommand
  | AdvanceArenaCommand
  | ReopenArenaCommand;

export type CommandErrorCode = 'MALFORMED_COMMAND' | 'UNKNOWN_COMMAND';
export interface CommandParseError {
  readonly code: CommandErrorCode;
  readonly message: string;
}
export type CommandParseResult =
  | { readonly ok: true; readonly command: ProductProjectCommand }
  | { readonly ok: false; readonly error: CommandParseError };
