import {
  parseSystemCommand,
  type AcceptSystemSnapshotCommand,
  type ApplyManualSystemOperationCommand,
  type SystemProductPalToolRequest,
} from '@vibeproductpal/contracts';
import type {
  ApplicationResult,
  OperationResult,
  SourceUserInstruction,
} from '@vibeproductpal/contracts';
import {
  SYSTEM_COLLECTIONS,
  applySystemOperation,
  createSystemPayloadFromBrainstorm,
  currentAcceptedSnapshot,
  parseSystemPayload,
  systemPayloadAsJson,
  systemReadiness,
  type AnySystemElement,
  type ExplainSystemElementRequest,
  type JsonValue,
  type ProductProject,
  type SystemCollection,
  type SystemErrorCode,
  type SystemPayloadV1,
  type SystemReference,
  type WorkingOperation,
} from '@vibeproductpal/domain';
import type { ActiveProjectStore, Clock, IdGenerator } from './ports';
import { ProductPalOperationService } from './operation-service';
import { ActiveProjectApplicationService } from './service';

export type SystemApplicationErrorCode =
  | SystemErrorCode
  | 'MALFORMED_SYSTEM_COMMAND'
  | 'NO_ACTIVE_PROJECT'
  | 'PROJECT_MISMATCH'
  | 'ARENA_MISMATCH'
  | 'STALE_WORKING_REVISION'
  | 'SYSTEM_NOT_INITIALIZED'
  | 'OPERATION_NOT_AUTHORIZED'
  | 'APPLICATION_FAILURE';

export type SystemApplicationResult<T = unknown> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly error: { readonly code: SystemApplicationErrorCode; readonly message: string };
    };

export interface SystemExplanation {
  readonly element: AnySystemElement;
  readonly inboundReferences: readonly SystemReference[];
  readonly outboundReferences: readonly SystemReference[];
  readonly brainstormDecisionIds: readonly string[];
}

export interface SystemServicePorts {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly projects: ActiveProjectStore;
  readonly recordInstruction: (instruction: SourceUserInstruction) => void;
}

const failure = (
  code: SystemApplicationErrorCode,
  message: string,
): SystemApplicationResult<never> => ({ ok: false, error: { code, message } });

const operationResult = (
  result: OperationResult,
): SystemApplicationResult<Extract<OperationResult, { ok: true }>['data']> =>
  result.ok
    ? { ok: true, data: result.data }
    : failure(result.error.code as SystemApplicationErrorCode, result.error.message);

const applicationResult = (
  result: ApplicationResult,
): SystemApplicationResult<Extract<ApplicationResult, { ok: true }>['data']> =>
  result.ok
    ? { ok: true, data: result.data }
    : failure(result.error.code as SystemApplicationErrorCode, result.error.message);

const currentSystem = (project: ProductProject): SystemApplicationResult<SystemPayloadV1> => {
  if (project.activeArena !== 'System')
    return failure('ARENA_MISMATCH', 'System is not the active arena.');
  const parsed = parseSystemPayload(project.arenas.System.workingState?.payload, project.projectId);
  return parsed.ok
    ? { ok: true, data: parsed.value }
    : failure(parsed.error.code, parsed.error.message);
};

const referencesFrom = (payload: SystemPayloadV1): readonly SystemReference[] => [
  ...payload.responsibilities.flatMap((item) => [item.owner, ...item.capabilityRefs]),
  ...payload.capabilities.flatMap((item) => item.componentRefs),
  ...payload.components.flatMap((item) => item.capabilityRefs),
  ...payload.relationships.flatMap((item) => [item.from, item.to]),
  ...payload.flows.flatMap((item) => item.steps.flatMap((step) => [step.from, step.to])),
  ...payload.rules.flatMap((item) => item.appliesTo),
  ...payload.stateModels.flatMap((item) => [
    item.subject,
    ...item.transitions.flatMap((transition) => transition.ruleRefs),
  ]),
  ...payload.constraints.flatMap((item) => item.appliesTo),
  ...payload.failureModes.flatMap((item) => item.affectedComponentRefs),
];

export class SystemArenaApplicationService {
  public constructor(
    private readonly ports: SystemServicePorts,
    private readonly projects: ActiveProjectApplicationService,
    private readonly operations: ProductPalOperationService,
  ) {}

  public initialize(projectId: string, commandId: string): SystemApplicationResult {
    const project = this.ports.projects.getActive();
    if (project === undefined) return failure('NO_ACTIVE_PROJECT', 'No active project exists.');
    if (project.projectId !== projectId)
      return failure('PROJECT_MISMATCH', 'System initialization targets another project.');
    if (project.activeArena !== 'System')
      return failure('ARENA_MISMATCH', 'System initialization requires the active System arena.');
    const existing = parseSystemPayload(project.arenas.System.workingState?.payload, projectId);
    const brainstorm = currentAcceptedSnapshot(project, 'Brainstorm');
    if (brainstorm === null)
      return failure('BRAINSTORM_AUTHORITY_MISMATCH', 'Accepted Brainstorm authority is required.');
    if (existing.ok) {
      // A System that already carries the current Brainstorm authority, or that
      // has any architecture in it, is the user's work and is left alone.
      const carriesCurrentAuthority =
        existing.value.brainstormAuthority.snapshotId === brainstorm.id;
      const hasArchitecture = SYSTEM_COLLECTIONS.some(
        (collection) => existing.value[collection].length > 0,
      );
      if (carriesCurrentAuthority || hasArchitecture)
        return { ok: true, data: { kind: 'system-already-initialized', project } };
      // Otherwise it is an empty System still pointing at an obsolete snapshot —
      // typically one created before the user accepted their brief. Re-deriving
      // is what makes the accepted decisions available to trace against.
    }
    const payload = createSystemPayloadFromBrainstorm(projectId, brainstorm);
    if (!payload.ok) return failure(payload.error.code, payload.error.message);
    return applicationResult(
      this.projects.execute({
        type: 'edit-arena-working',
        commandId,
        idempotencyKey: commandId,
        projectId,
        arena: 'System',
        expectedWorkingRevision: project.arenas.System.workingRevision,
        payload: systemPayloadAsJson(payload.value),
      }),
    );
  }

  public executeProductPal(input: unknown): SystemApplicationResult {
    const parsed = parseSystemCommand(input);
    if (!parsed.ok) return failure(parsed.error.code, parsed.error.message);
    if (parsed.command.type !== 'system-product-pal-tool')
      return failure('MALFORMED_SYSTEM_COMMAND', 'A System Product Pal tool request is required.');
    const command = parsed.command;
    if (command.payload.type === 'explain-system-element')
      return this.explain(command, command.payload);
    return this.mutate(command, command.payload, command.authority.classification);
  }

  public applyManual(input: unknown): SystemApplicationResult {
    const parsed = parseSystemCommand(input);
    if (!parsed.ok) return failure(parsed.error.code, parsed.error.message);
    if (parsed.command.type !== 'apply-manual-system-operation')
      return failure('MALFORMED_SYSTEM_COMMAND', 'A manual System operation is required.');
    return this.manual(parsed.command);
  }

  public acceptSnapshot(input: unknown): SystemApplicationResult {
    const parsed = parseSystemCommand(input);
    if (!parsed.ok) return failure(parsed.error.code, parsed.error.message);
    if (parsed.command.type !== 'accept-system-snapshot')
      return failure('MALFORMED_SYSTEM_COMMAND', 'A System acceptance command is required.');
    return this.accept(parsed.command);
  }

  public prepareOperation(
    command: ApplyManualSystemOperationCommand,
    origin: 'user-manual' | 'user-directed-agent' | 'agent-initiated-approved',
    instructionReference?: string,
    suggestionId?: string,
  ): SystemApplicationResult<WorkingOperation> {
    const next = this.nextPayload(
      command,
      command.operation,
      origin,
      instructionReference,
      suggestionId,
    );
    return next.ok
      ? {
          ok: true,
          data: {
            type: 'set-working-field',
            target: { type: 'working-field', field: 'system' },
            value: systemPayloadAsJson(next.data),
          },
        }
      : next;
  }

  private validateIdentity(
    command: Pick<
      SystemProductPalToolRequest | ApplyManualSystemOperationCommand | AcceptSystemSnapshotCommand,
      'projectId' | 'arena' | 'expectedWorkingRevision'
    >,
  ): SystemApplicationResult<{
    readonly project: ProductProject;
    readonly payload: SystemPayloadV1;
  }> {
    const project = this.ports.projects.getActive();
    if (project === undefined) return failure('NO_ACTIVE_PROJECT', 'No active project exists.');
    if (project.projectId !== command.projectId)
      return failure('PROJECT_MISMATCH', 'The System command targets another project.');
    if (project.activeArena !== 'System' || command.arena !== 'System')
      return failure('ARENA_MISMATCH', 'The System command targets another arena.');
    if (project.arenas.System.workingRevision !== command.expectedWorkingRevision)
      return failure('STALE_WORKING_REVISION', 'The System command targets a stale revision.');
    const payload = currentSystem(project);
    return payload.ok ? { ok: true, data: { project, payload: payload.data } } : payload;
  }

  private nextPayload(
    command: SystemProductPalToolRequest | ApplyManualSystemOperationCommand,
    operation: Exclude<SystemProductPalToolRequest['payload'], ExplainSystemElementRequest>,
    origin: 'user-manual' | 'user-directed-agent' | 'agent-initiated-approved',
    instructionReference?: string,
    suggestionId?: string,
  ): SystemApplicationResult<SystemPayloadV1> {
    const identity = this.validateIdentity(command);
    if (!identity.ok) return identity;
    const result = applySystemOperation(identity.data.payload, operation, {
      projectId: command.projectId,
      changeId: this.ports.ids.next('change'),
      revision: command.expectedWorkingRevision + 1,
      origin,
      ...(instructionReference === undefined ? {} : { instructionReference }),
      ...(suggestionId === undefined ? {} : { suggestionId }),
      at: this.ports.clock.now(),
    });
    return result.ok
      ? { ok: true, data: result.value }
      : failure(result.error.code, result.error.message);
  }

  private mutate(
    command: SystemProductPalToolRequest,
    operation: Exclude<SystemProductPalToolRequest['payload'], ExplainSystemElementRequest>,
    classification: 'user-directed' | 'agent-initiated',
  ): SystemApplicationResult {
    const sourceId = command.authority.sourceUserInstructionId;
    const next = this.nextPayload(
      command,
      operation,
      classification === 'user-directed' ? 'user-directed-agent' : 'agent-initiated-approved',
      sourceId,
    );
    if (!next.ok) return next;
    const workingOperation = {
      type: 'set-working-field' as const,
      target: { type: 'working-field' as const, field: 'system' },
      value: systemPayloadAsJson(next.data),
    };
    if (classification === 'user-directed' && sourceId !== undefined) {
      const source: SourceUserInstruction = {
        id: sourceId,
        projectId: command.projectId,
        arena: 'System',
        expectedWorkingRevision: command.expectedWorkingRevision,
        text: `Authorized System operation: ${operation.type}`,
        grounding: 'explicit',
        authorizedOperation: workingOperation,
      };
      this.ports.recordInstruction(source);
    }
    return operationResult(
      this.operations.executeToolRequest({
        toolCallId: command.toolCallId,
        projectId: command.projectId,
        arena: 'System',
        expectedWorkingRevision: command.expectedWorkingRevision,
        toolName: 'apply-working-operation',
        payload: workingOperation,
        authority: command.authority,
      }),
    );
  }

  private manual(command: ApplyManualSystemOperationCommand): SystemApplicationResult {
    const next = this.nextPayload(command, command.operation, 'user-manual');
    if (!next.ok) return next;
    return operationResult(
      this.operations.applyManualOperation({
        type: 'apply-manual-working-operation',
        commandId: command.commandId,
        idempotencyKey: command.idempotencyKey,
        projectId: command.projectId,
        arena: 'System',
        expectedWorkingRevision: command.expectedWorkingRevision,
        operation: {
          type: 'set-working-field',
          target: { type: 'working-field', field: 'system' },
          value: systemPayloadAsJson(next.data),
        },
      }),
    );
  }

  private explain(
    command: SystemProductPalToolRequest,
    request: ExplainSystemElementRequest,
  ): SystemApplicationResult<SystemExplanation> {
    const identity = this.validateIdentity(command);
    if (!identity.ok) return identity;
    const element = identity.data.payload[request.collection].find(
      (candidate) => candidate.id === request.elementId,
    );
    if (element === undefined)
      return failure('UNKNOWN_SYSTEM_ELEMENT', 'The System element does not exist.');
    const references = referencesFrom(identity.data.payload);
    return {
      ok: true,
      data: {
        element,
        inboundReferences: references.filter((reference) => reference.id === element.id),
        outboundReferences: references.filter((reference) =>
          'id' in element ? reference.id === element.id : false,
        ),
        brainstormDecisionIds: element.brainstormRefs,
      },
    };
  }

  private accept(command: AcceptSystemSnapshotCommand): SystemApplicationResult {
    const identity = this.validateIdentity(command);
    if (!identity.ok) return identity;
    const brainstorm = currentAcceptedSnapshot(identity.data.project, 'Brainstorm');
    if (brainstorm === null)
      return failure('BRAINSTORM_AUTHORITY_MISMATCH', 'Accepted Brainstorm authority is required.');
    const ready = systemReadiness(identity.data.payload, command.projectId, brainstorm.id);
    if (!ready.ok) return failure(ready.error.code, ready.error.message);
    return applicationResult(
      this.projects.execute({
        type: 'accept-arena-snapshot',
        commandId: command.commandId,
        idempotencyKey: command.idempotencyKey,
        projectId: command.projectId,
        arena: 'System',
        expectedWorkingRevision: command.expectedWorkingRevision,
      }),
    );
  }
}
