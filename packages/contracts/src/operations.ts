import {
  isArena,
  isJsonValue,
  isWorkingOperation,
  type Arena,
  type JsonValue,
  type WorkingChangeLineage,
  type WorkingOperation,
} from '@vibeproductpal/domain';
import type { ProductPalToolRequest } from './runtime';

export interface ProductPalToolAuthorityEnvelope {
  readonly classification: 'user-directed' | 'agent-initiated';
  readonly sourceUserInstructionId?: string;
}

export type ProductPalWorkingToolName =
  | 'apply-working-operation'
  | 'accept-arena-snapshot'
  | 'advance-arena';

export interface SourceUserInstruction {
  readonly id: string;
  readonly projectId: string;
  readonly arena: Arena;
  readonly expectedWorkingRevision: number;
  readonly text: string;
  readonly grounding: 'explicit' | 'ambiguous';
  readonly authorizedOperation?: WorkingOperation;
}

export interface ApplyManualWorkingOperationCommand {
  readonly type: 'apply-manual-working-operation';
  readonly commandId: string;
  readonly idempotencyKey: string;
  readonly projectId: string;
  readonly arena: Arena;
  readonly expectedWorkingRevision: number;
  readonly operation: WorkingOperation;
}

export interface WorkingValueState {
  readonly exists: boolean;
  readonly value?: JsonValue;
}

export interface WorkingChangeDiff {
  readonly projectId: string;
  readonly arena: Arena;
  readonly fromRevision: number;
  readonly toRevision: number;
  readonly target: WorkingOperation['target'];
  readonly before: WorkingValueState;
  readonly after: WorkingValueState;
}

export interface AgentOperationProposalRecord {
  readonly id: string;
  readonly projectId: string;
  readonly arena: Arena;
  readonly expectedWorkingRevision: number;
  readonly operation: WorkingOperation;
  readonly diff: WorkingChangeDiff;
  readonly state: 'approval-required';
  readonly createdAt: string;
}

export type OperationErrorCode =
  | 'MALFORMED_OPERATION_REQUEST'
  | 'NO_ACTIVE_PROJECT'
  | 'PROJECT_MISMATCH'
  | 'ARENA_MISMATCH'
  | 'STALE_WORKING_REVISION'
  | 'INVALID_WORKING_STATE'
  | 'INVALID_WORKING_OPERATION'
  | 'MISSING_SOURCE_USER_INSTRUCTION'
  | 'UNKNOWN_SOURCE_USER_INSTRUCTION'
  | 'AMBIGUOUS_USER_INSTRUCTION'
  | 'OPERATION_EXCEEDS_USER_INSTRUCTION'
  | 'UNSUPPORTED_OPERATION'
  | 'OPERATION_NOT_AUTHORIZED'
  | 'IDEMPOTENCY_CONFLICT';

export type OperationResult =
  | {
      readonly ok: true;
      readonly data: {
        readonly kind: 'working-change-applied' | 'agent-operation-proposed';
        readonly replayed: boolean;
        readonly projectRevision: number;
        readonly workingRevision: number;
        readonly diff: WorkingChangeDiff;
        readonly lineage?: WorkingChangeLineage;
        readonly proposal?: AgentOperationProposalRecord;
      };
    }
  | {
      readonly ok: false;
      readonly error: { readonly code: OperationErrorCode; readonly message: string };
    };

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const nonEmpty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;
const revision = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;
const exact = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).every((key) => keys.includes(key));

export const isProductPalToolAuthorityEnvelope = (
  value: unknown,
): value is ProductPalToolAuthorityEnvelope => {
  if (!record(value) || !exact(value, ['classification', 'sourceUserInstructionId'])) return false;
  if (value.classification !== 'user-directed' && value.classification !== 'agent-initiated')
    return false;
  return value.sourceUserInstructionId === undefined || nonEmpty(value.sourceUserInstructionId);
};

export const isProductPalOperationToolRequest = (value: unknown): value is ProductPalToolRequest =>
  record(value) &&
  exact(value, [
    'toolCallId',
    'projectId',
    'arena',
    'expectedWorkingRevision',
    'toolName',
    'payload',
    'authority',
  ]) &&
  nonEmpty(value.toolCallId) &&
  nonEmpty(value.projectId) &&
  isArena(value.arena) &&
  revision(value.expectedWorkingRevision) &&
  nonEmpty(value.toolName) &&
  isJsonValue(value.payload) &&
  isProductPalToolAuthorityEnvelope(value.authority);

export const isApplyManualWorkingOperationCommand = (
  value: unknown,
): value is ApplyManualWorkingOperationCommand =>
  record(value) &&
  exact(value, [
    'type',
    'commandId',
    'idempotencyKey',
    'projectId',
    'arena',
    'expectedWorkingRevision',
    'operation',
  ]) &&
  value.type === 'apply-manual-working-operation' &&
  nonEmpty(value.commandId) &&
  nonEmpty(value.idempotencyKey) &&
  nonEmpty(value.projectId) &&
  isArena(value.arena) &&
  revision(value.expectedWorkingRevision) &&
  isWorkingOperation(value.operation);
