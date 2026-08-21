import {
  isApplyManualWorkingOperationCommand,
  isProductPalOperationToolRequest,
  type AgentOperationProposalRecord,
  type OperationErrorCode,
  type OperationResult,
  type ProductPalToolRequest,
  type WorkingChangeDiff,
} from '@vibeproductpal/contracts';
import {
  applyWorkingOperation,
  canonicalize,
  isArena,
  isWorkingOperation,
  type JsonValue,
  type ProductProject,
  type WorkingChangeOrigin,
  type WorkingOperation,
} from '@vibeproductpal/domain';
import type { ProductPalOperationPorts } from './ports';
import type { ArtifactPatchOperationInput } from './artifact-patch-adapter';
import type { ArtifactPatchFailure } from './artifact-patch-service';

const failure = (code: OperationErrorCode, message: string): OperationResult => ({
  ok: false,
  error: { code, message },
});

const replay = (result: OperationResult): OperationResult =>
  result.ok ? { ...result, data: { ...result.data, replayed: true } } : result;

const currentPayload = (project: ProductProject): JsonValue | undefined =>
  project.arenas[project.activeArena].workingState?.payload;

const mapArtifactFailure = (error: ArtifactPatchFailure): OperationResult => {
  switch (error.code) {
    case 'IDEMPOTENCY_CONFLICT':
      return failure('IDEMPOTENCY_CONFLICT', 'The canonical artifact mutation was rejected.');
    case 'PROJECT_MISMATCH':
      return failure('PROJECT_MISMATCH', 'The canonical artifact mutation was rejected.');
    case 'ARENA_MISMATCH':
      return failure('ARENA_MISMATCH', 'The canonical artifact mutation was rejected.');
    case 'STALE_REVISION':
      return failure('STALE_WORKING_REVISION', 'The canonical artifact mutation was rejected.');
    case 'PATH_CONFLICT':
      return failure('INVALID_WORKING_OPERATION', 'The canonical artifact mutation was rejected.');
    case 'MALFORMED_PATCH':
    case 'UNKNOWN_FIELD':
    case 'INVALID_VALUE':
    case 'UNSUPPORTED_OPERATION':
      return failure(
        'MALFORMED_OPERATION_REQUEST',
        'The canonical artifact mutation was rejected.',
      );
    default:
      return failure('OPERATION_NOT_AUTHORIZED', 'The canonical artifact mutation was rejected.');
  }
};

export interface ApprovedAgentOperationCommand {
  readonly type: 'apply-approved-agent-operation';
  readonly commandId: string;
  readonly idempotencyKey: string;
  readonly projectId: string;
  readonly arena: ProductPalToolRequest['arena'];
  readonly expectedWorkingRevision: number;
  readonly suggestionId: string;
  readonly operation: WorkingOperation;
}

const isApprovedAgentOperationCommand = (
  input: unknown,
): input is ApprovedAgentOperationCommand => {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return false;
  const command = input as Record<string, unknown>;
  return (
    Object.keys(command).every((key) =>
      [
        'type',
        'commandId',
        'idempotencyKey',
        'projectId',
        'arena',
        'expectedWorkingRevision',
        'suggestionId',
        'operation',
      ].includes(key),
    ) &&
    command.type === 'apply-approved-agent-operation' &&
    typeof command.commandId === 'string' &&
    command.commandId.length > 0 &&
    typeof command.idempotencyKey === 'string' &&
    command.idempotencyKey.length > 0 &&
    typeof command.projectId === 'string' &&
    command.projectId.length > 0 &&
    isArena(command.arena) &&
    typeof command.expectedWorkingRevision === 'number' &&
    Number.isSafeInteger(command.expectedWorkingRevision) &&
    command.expectedWorkingRevision >= 0 &&
    typeof command.suggestionId === 'string' &&
    command.suggestionId.length > 0 &&
    isWorkingOperation(command.operation)
  );
};

const validateAndDiff = (
  project: ProductProject,
  projectId: string,
  arena: ProductPalToolRequest['arena'],
  expectedWorkingRevision: number,
  operation: unknown,
): OperationResult | { readonly operation: WorkingOperation; readonly diff: WorkingChangeDiff } => {
  if (project.projectId !== projectId)
    return failure('PROJECT_MISMATCH', 'The operation targets another project.');
  if (project.activeArena !== arena)
    return failure('ARENA_MISMATCH', 'The operation targets another arena.');
  const state = project.arenas[arena];
  if (state.workingRevision !== expectedWorkingRevision)
    return failure('STALE_WORKING_REVISION', 'The operation targets a stale working revision.');
  if (!isWorkingOperation(operation))
    return failure('UNSUPPORTED_OPERATION', 'The requested working operation is unsupported.');
  const payload = currentPayload(project);
  if (
    payload !== undefined &&
    (payload === null || typeof payload !== 'object' || Array.isArray(payload))
  )
    return failure(
      'INVALID_WORKING_STATE',
      'Working-field operations require object working state.',
    );
  const object = (payload ?? {}) as Readonly<Record<string, JsonValue>>;
  const prior = object[operation.target.field];
  return {
    operation,
    diff: {
      projectId,
      arena,
      fromRevision: expectedWorkingRevision,
      toRevision: expectedWorkingRevision + 1,
      target: operation.target,
      before: prior === undefined ? { exists: false } : { exists: true, value: prior },
      after: { exists: true, value: operation.value },
    },
  };
};

export class ProductPalOperationService {
  public constructor(private readonly ports: ProductPalOperationPorts) {}

  public executeToolRequest(input: unknown): OperationResult {
    if (!isProductPalOperationToolRequest(input))
      return failure('MALFORMED_OPERATION_REQUEST', 'The Product Pal tool request is malformed.');
    return this.idempotent(`tool:${input.toolCallId}`, input, () => this.dispatchTool(input));
  }

  public async executeToolRequestWithArtifactPatch(input: unknown): Promise<OperationResult> {
    if (!isProductPalOperationToolRequest(input))
      return failure('MALFORMED_OPERATION_REQUEST', 'The Product Pal tool request is malformed.');
    if (
      input.authority.classification === 'agent-initiated' ||
      input.toolName !== 'apply-working-operation'
    )
      return this.executeToolRequest(input);
    if (this.ports.artifactPatch === undefined)
      return failure(
        'OPERATION_NOT_AUTHORIZED',
        'The canonical artifact adapter is not configured for this operation.',
      );
    const project = this.ports.projects.getActive();
    if (project === undefined) return failure('NO_ACTIVE_PROJECT', 'No active project exists.');
    const validation = validateAndDiff(
      project,
      input.projectId,
      input.arena,
      input.expectedWorkingRevision,
      input.payload,
    );
    if ('ok' in validation) return validation;
    const sourceId = input.authority.sourceUserInstructionId;
    if (sourceId === undefined)
      return failure(
        'MISSING_SOURCE_USER_INSTRUCTION',
        'A user-directed request requires a source user instruction.',
      );
    const instruction = this.ports.instructions.get(sourceId);
    if (instruction === undefined)
      return failure('UNKNOWN_SOURCE_USER_INSTRUCTION', 'The source user instruction is unknown.');
    if (instruction.grounding !== 'explicit' || instruction.text.trim().length === 0)
      return failure('AMBIGUOUS_USER_INSTRUCTION', 'The source user instruction is ambiguous.');
    if (instruction.projectId !== input.projectId)
      return failure('PROJECT_MISMATCH', 'The source instruction belongs to another project.');
    if (instruction.arena !== input.arena)
      return failure('ARENA_MISMATCH', 'The source instruction belongs to another arena.');
    if (instruction.expectedWorkingRevision !== input.expectedWorkingRevision)
      return failure('STALE_WORKING_REVISION', 'The source instruction targets another revision.');
    if (
      instruction.authorizedOperation === undefined ||
      canonicalize(instruction.authorizedOperation) !== canonicalize(validation.operation)
    )
      return failure(
        'OPERATION_EXCEEDS_USER_INSTRUCTION',
        'The requested operation exceeds the source user instruction.',
      );
    return this.applyCanonical(
      project,
      validation.operation,
      validation.diff,
      'user-directed-agent',
      {
        commandId: input.toolCallId,
        idempotencyKey: input.toolCallId,
        projectId: input.projectId,
        arena: input.arena,
        expectedWorkingRevision: input.expectedWorkingRevision,
        operation: validation.operation,
        origin: { kind: 'user-directed-agent', sourceUserInstructionId: sourceId },
      },
      instruction.id,
    );
  }

  public applyManualOperation(input: unknown): OperationResult {
    if (!isApplyManualWorkingOperationCommand(input)) {
      if (
        input !== null &&
        typeof input === 'object' &&
        'operation' in input &&
        !isWorkingOperation((input as { operation?: unknown }).operation)
      )
        return failure('INVALID_WORKING_OPERATION', 'The manual working operation is invalid.');
      return failure('MALFORMED_OPERATION_REQUEST', 'The manual operation command is malformed.');
    }
    return this.idempotent(input.idempotencyKey, input, () => {
      const project = this.ports.projects.getActive();
      if (project === undefined) return failure('NO_ACTIVE_PROJECT', 'No active project exists.');
      const validation = validateAndDiff(
        project,
        input.projectId,
        input.arena,
        input.expectedWorkingRevision,
        input.operation,
      );
      if ('ok' in validation) return validation;
      return this.apply(
        project,
        validation.operation,
        validation.diff,
        'user-manual',
        this.ports.ids.next('change'),
      );
    });
  }

  public async applyManualOperationWithArtifactPatch(input: unknown): Promise<OperationResult> {
    if (!isApplyManualWorkingOperationCommand(input)) {
      if (
        input !== null &&
        typeof input === 'object' &&
        'operation' in input &&
        !isWorkingOperation((input as { operation?: unknown }).operation)
      )
        return failure('INVALID_WORKING_OPERATION', 'The manual working operation is invalid.');
      return failure('MALFORMED_OPERATION_REQUEST', 'The manual operation command is malformed.');
    }
    if (this.ports.artifactPatch === undefined)
      return failure(
        'OPERATION_NOT_AUTHORIZED',
        'The canonical artifact adapter is not configured for this operation.',
      );
    const project = this.ports.projects.getActive();
    if (project === undefined) return failure('NO_ACTIVE_PROJECT', 'No active project exists.');
    const validation = validateAndDiff(
      project,
      input.projectId,
      input.arena,
      input.expectedWorkingRevision,
      input.operation,
    );
    if ('ok' in validation) return validation;
    return this.applyCanonical(project, validation.operation, validation.diff, 'user-manual', {
      commandId: input.commandId,
      idempotencyKey: input.idempotencyKey,
      projectId: input.projectId,
      arena: input.arena,
      expectedWorkingRevision: input.expectedWorkingRevision,
      operation: validation.operation,
      origin: { kind: 'manual' },
    });
  }

  public applyApprovedAgentOperation(input: unknown): OperationResult {
    if (!isApprovedAgentOperationCommand(input))
      return failure(
        'MALFORMED_OPERATION_REQUEST',
        'The approved agent operation command is malformed.',
      );
    return this.idempotent(`approved:${input.idempotencyKey}`, input, () => {
      const project = this.ports.projects.getActive();
      if (project === undefined) return failure('NO_ACTIVE_PROJECT', 'No active project exists.');
      const validation = validateAndDiff(
        project,
        input.projectId,
        input.arena,
        input.expectedWorkingRevision,
        input.operation,
      );
      if ('ok' in validation) return validation;
      return this.apply(
        project,
        validation.operation,
        validation.diff,
        'agent-initiated-approved',
        this.ports.ids.next('change'),
        undefined,
        input.suggestionId,
      );
    });
  }

  public async applyApprovedAgentOperationWithArtifactPatch(
    input: unknown,
  ): Promise<OperationResult> {
    if (!isApprovedAgentOperationCommand(input))
      return failure(
        'MALFORMED_OPERATION_REQUEST',
        'The approved agent operation command is malformed.',
      );
    if (this.ports.artifactPatch === undefined)
      return failure(
        'OPERATION_NOT_AUTHORIZED',
        'The canonical artifact adapter is not configured for this operation.',
      );
    const project = this.ports.projects.getActive();
    if (project === undefined) return failure('NO_ACTIVE_PROJECT', 'No active project exists.');
    const validation = validateAndDiff(
      project,
      input.projectId,
      input.arena,
      input.expectedWorkingRevision,
      input.operation,
    );
    if ('ok' in validation) return validation;
    return this.applyCanonical(
      project,
      validation.operation,
      validation.diff,
      'agent-initiated-approved',
      {
        commandId: input.commandId,
        idempotencyKey: input.idempotencyKey,
        projectId: input.projectId,
        arena: input.arena,
        expectedWorkingRevision: input.expectedWorkingRevision,
        operation: validation.operation,
        origin: { kind: 'approved-agent', suggestionId: input.suggestionId },
      },
      undefined,
      input.suggestionId,
    );
  }

  private async applyCanonical(
    project: ProductProject,
    operation: WorkingOperation,
    diff: WorkingChangeDiff,
    origin: WorkingChangeOrigin,
    input: ArtifactPatchOperationInput,
    instructionReference?: string,
    proposalId?: string,
  ): Promise<OperationResult> {
    try {
      const result = await this.ports.artifactPatch!.apply(input);
      if (!result.ok) return mapArtifactFailure(result.error);
      const workingRevision = result.data.value.workingRevision;
      return {
        ok: true,
        data: {
          kind: 'working-change-applied',
          replayed: result.data.replayed,
          projectRevision: project.revision,
          workingRevision,
          diff,
          lineage: {
            changeId: result.data.lineage.changeId,
            origin,
            operation,
            ...(instructionReference === undefined ? {} : { instructionReference }),
            ...(proposalId === undefined ? {} : { proposalId }),
          },
        },
      };
    } catch {
      return failure('OPERATION_NOT_AUTHORIZED', 'The canonical artifact mutation failed safely.');
    }
  }

  private dispatchTool(request: ProductPalToolRequest): OperationResult {
    if (request.toolName === 'accept-arena-snapshot')
      return failure('OPERATION_NOT_AUTHORIZED', 'Product Pal cannot accept snapshots.');
    if (request.toolName === 'advance-arena')
      return failure('OPERATION_NOT_AUTHORIZED', 'Product Pal cannot transition arenas.');
    if (request.toolName !== 'apply-working-operation')
      return failure('UNSUPPORTED_OPERATION', 'The Product Pal tool is unsupported.');
    const project = this.ports.projects.getActive();
    if (project === undefined) return failure('NO_ACTIVE_PROJECT', 'No active project exists.');
    const validation = validateAndDiff(
      project,
      request.projectId,
      request.arena,
      request.expectedWorkingRevision,
      request.payload,
    );
    if ('ok' in validation) return validation;

    if (request.authority.classification === 'agent-initiated') {
      const proposal: AgentOperationProposalRecord = {
        id: this.ports.ids.next('proposal'),
        projectId: request.projectId,
        arena: request.arena,
        expectedWorkingRevision: request.expectedWorkingRevision,
        operation: validation.operation,
        diff: validation.diff,
        state: 'approval-required',
        createdAt: this.ports.clock.now(),
      };
      this.ports.proposals.put(proposal);
      return {
        ok: true,
        data: {
          kind: 'agent-operation-proposed',
          replayed: false,
          projectRevision: project.revision,
          workingRevision: project.arenas[request.arena].workingRevision,
          diff: validation.diff,
          proposal,
        },
      };
    }

    const sourceId = request.authority.sourceUserInstructionId;
    if (sourceId === undefined)
      return failure(
        'MISSING_SOURCE_USER_INSTRUCTION',
        'A user-directed request requires a source user instruction.',
      );
    const instruction = this.ports.instructions.get(sourceId);
    if (instruction === undefined)
      return failure('UNKNOWN_SOURCE_USER_INSTRUCTION', 'The source user instruction is unknown.');
    if (instruction.grounding !== 'explicit' || instruction.text.trim().length === 0)
      return failure('AMBIGUOUS_USER_INSTRUCTION', 'The source user instruction is ambiguous.');
    if (instruction.projectId !== request.projectId)
      return failure('PROJECT_MISMATCH', 'The source instruction belongs to another project.');
    if (instruction.arena !== request.arena)
      return failure('ARENA_MISMATCH', 'The source instruction belongs to another arena.');
    if (instruction.expectedWorkingRevision !== request.expectedWorkingRevision)
      return failure('STALE_WORKING_REVISION', 'The source instruction targets another revision.');
    if (
      instruction.authorizedOperation === undefined ||
      canonicalize(instruction.authorizedOperation) !== canonicalize(validation.operation)
    )
      return failure(
        'OPERATION_EXCEEDS_USER_INSTRUCTION',
        'The requested operation exceeds the source user instruction.',
      );
    return this.apply(
      project,
      validation.operation,
      validation.diff,
      'user-directed-agent',
      this.ports.ids.next('change'),
      instruction.id,
    );
  }

  private apply(
    project: ProductProject,
    operation: WorkingOperation,
    diff: WorkingChangeDiff,
    origin: WorkingChangeOrigin,
    changeId: string,
    instructionReference?: string,
    proposalId?: string,
  ): OperationResult {
    const mutation = applyWorkingOperation(
      project,
      diff.projectId,
      diff.arena,
      diff.fromRevision,
      operation,
      {
        changeId,
        origin,
        ...(instructionReference === undefined ? {} : { instructionReference }),
        ...(proposalId === undefined ? {} : { proposalId }),
      },
      this.ports.clock.now(),
    );
    if (!mutation.ok) {
      const code = mutation.error.code as OperationErrorCode;
      return failure(code, mutation.error.message);
    }
    this.ports.projects.putActive(mutation.value.project);
    const workingState = mutation.value.project.arenas[diff.arena].workingState!;
    return {
      ok: true,
      data: {
        kind: 'working-change-applied',
        replayed: false,
        projectRevision: mutation.value.project.revision,
        workingRevision: workingState.revision,
        diff,
        lineage: workingState.lineage!,
      },
    };
  }

  private idempotent(key: string, input: unknown, run: () => OperationResult): OperationResult {
    const fingerprint = canonicalize(input);
    const prior = this.ports.idempotency.get(key);
    if (prior !== undefined)
      return prior.fingerprint === fingerprint
        ? replay(prior.result)
        : failure('IDEMPOTENCY_CONFLICT', 'The idempotency key has conflicting operation input.');
    const result = run();
    if (result.ok) this.ports.idempotency.put(key, { fingerprint, result });
    return result;
  }
}
