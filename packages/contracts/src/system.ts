import {
  isExplainSystemElementRequest,
  isSystemOperation,
  type ExplainSystemElementRequest,
  type SystemOperation,
} from '@vibeproductpal/domain';
import {
  isProductPalToolAuthorityEnvelope,
  type ProductPalToolAuthorityEnvelope,
} from './operations';

export const SYSTEM_PRODUCT_PAL_TOOLS = [
  'system.create-element',
  'system.update-element',
  'system.remove-element',
  'system.relate-elements',
  'system.compose-architecture',
  'system.explain-element',
] as const;

export type SystemProductPalToolName = (typeof SYSTEM_PRODUCT_PAL_TOOLS)[number];

interface SystemCommandBase {
  readonly commandId: string;
  readonly idempotencyKey: string;
  readonly projectId: string;
  readonly arena: 'System';
  readonly expectedWorkingRevision: number;
}

export interface SystemProductPalToolRequest extends SystemCommandBase {
  readonly type: 'system-product-pal-tool';
  readonly toolCallId: string;
  readonly toolName: SystemProductPalToolName;
  readonly authority: ProductPalToolAuthorityEnvelope;
  readonly payload: SystemOperation | ExplainSystemElementRequest;
}

export interface ApplyManualSystemOperationCommand extends SystemCommandBase {
  readonly type: 'apply-manual-system-operation';
  readonly operation: SystemOperation;
}

export interface AcceptSystemSnapshotCommand extends SystemCommandBase {
  readonly type: 'accept-system-snapshot';
}

export type SystemCommand =
  | SystemProductPalToolRequest
  | ApplyManualSystemOperationCommand
  | AcceptSystemSnapshotCommand;

export type SystemCommandParseResult =
  | { readonly ok: true; readonly command: SystemCommand }
  | {
      readonly ok: false;
      readonly error: { readonly code: 'MALFORMED_SYSTEM_COMMAND'; readonly message: string };
    };

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).every((key) => keys.includes(key)) &&
  keys.every((key) => Object.hasOwn(value, key));
const nonEmpty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;
const revision = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const base = (value: Record<string, unknown>, extra: readonly string[]): boolean =>
  exact(value, [
    'type',
    'commandId',
    'idempotencyKey',
    'projectId',
    'arena',
    'expectedWorkingRevision',
    ...extra,
  ]) &&
  nonEmpty(value.commandId) &&
  nonEmpty(value.idempotencyKey) &&
  nonEmpty(value.projectId) &&
  value.arena === 'System' &&
  revision(value.expectedWorkingRevision);
const malformed = (message: string): SystemCommandParseResult => ({
  ok: false,
  error: { code: 'MALFORMED_SYSTEM_COMMAND', message },
});

const toolMatchesPayload = (
  tool: SystemProductPalToolName,
  payload: SystemOperation | ExplainSystemElementRequest,
): boolean =>
  (tool === 'system.create-element' && payload.type === 'create-system-element') ||
  (tool === 'system.update-element' && payload.type === 'update-system-element') ||
  (tool === 'system.remove-element' && payload.type === 'remove-system-element') ||
  (tool === 'system.relate-elements' && payload.type === 'relate-system-elements') ||
  (tool === 'system.compose-architecture' && payload.type === 'compose-system-architecture') ||
  (tool === 'system.explain-element' && payload.type === 'explain-system-element');

export const parseSystemCommand = (input: unknown): SystemCommandParseResult => {
  if (!record(input) || !nonEmpty(input.type)) return malformed('System command is malformed.');
  if (input.type === 'system-product-pal-tool') {
    if (
      !base(input, ['toolCallId', 'toolName', 'authority', 'payload']) ||
      !nonEmpty(input.toolCallId) ||
      !SYSTEM_PRODUCT_PAL_TOOLS.includes(input.toolName as SystemProductPalToolName) ||
      !isProductPalToolAuthorityEnvelope(input.authority) ||
      (!isSystemOperation(input.payload) && !isExplainSystemElementRequest(input.payload)) ||
      !toolMatchesPayload(
        input.toolName as SystemProductPalToolName,
        input.payload as SystemOperation | ExplainSystemElementRequest,
      )
    )
      return malformed('System Product Pal tool request is malformed.');
    return { ok: true, command: input as unknown as SystemProductPalToolRequest };
  }
  if (input.type === 'apply-manual-system-operation') {
    if (!base(input, ['operation']) || !isSystemOperation(input.operation))
      return malformed('Manual System operation is malformed.');
    return { ok: true, command: input as unknown as ApplyManualSystemOperationCommand };
  }
  if (input.type === 'accept-system-snapshot') {
    if (!base(input, [])) return malformed('System acceptance command is malformed.');
    return { ok: true, command: input as unknown as AcceptSystemSnapshotCommand };
  }
  return malformed('System command variant is unknown.');
};
