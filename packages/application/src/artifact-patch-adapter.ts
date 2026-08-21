import type { ArtifactPatch, ArtifactRef, ArenaId } from '@vibeproductpal/contracts';
import {
  isWorkingOperation,
  type Arena,
  type JsonValue,
  type WorkingOperation,
} from '@vibeproductpal/domain';
import type {
  ArtifactPatchFailure,
  ArtifactPatchResult,
  ArtifactPatchService,
} from './artifact-patch-service';
import type { OperationResult, SuggestionResult } from '@vibeproductpal/contracts';

export type ArtifactPatchAdapterOrigin =
  | { readonly kind: 'manual' }
  | { readonly kind: 'user-directed-agent'; readonly sourceUserInstructionId: string }
  | { readonly kind: 'approved-agent'; readonly suggestionId: string };

export interface ArtifactPatchArtifactIdentity {
  readonly artifactId: string;
  readonly artifactType: string;
  readonly schemaVersion: number;
  readonly target: ArtifactRef;
  readonly references: readonly ArtifactRef[];
}

export interface ArtifactPatchOperationInput {
  readonly commandId: string;
  readonly idempotencyKey: string;
  readonly projectId: string;
  readonly arena: Arena;
  readonly expectedWorkingRevision: number;
  readonly operation: WorkingOperation;
  readonly origin: ArtifactPatchAdapterOrigin;
}

export interface ArtifactPatchOperationAdapterPorts {
  readonly service: ArtifactPatchService<JsonValue>;
  readonly artifacts: Readonly<Partial<Record<Arena, ArtifactPatchArtifactIdentity>>>;
}

export interface ArtifactPatchOperationAdapterPort {
  readonly apply: (input: ArtifactPatchOperationInput) => Promise<ArtifactPatchResult<JsonValue>>;
}

const ARENA_IDS: Readonly<Record<Arena, ArenaId>> = {
  Brainstorm: 'brainstorm',
  System: 'system',
  Design: 'design',
  Product: 'product',
  Export: 'export',
};

const isStableId = (value: string): boolean => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);

const isAdapterOrigin = (value: unknown): value is ArtifactPatchAdapterOrigin => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const origin = value as Record<string, unknown>;
  if (origin.kind === 'manual') return Object.keys(origin).length === 1;
  if (origin.kind === 'user-directed-agent')
    return (
      Object.keys(origin).length === 2 &&
      typeof origin.sourceUserInstructionId === 'string' &&
      isStableId(origin.sourceUserInstructionId)
    );
  if (origin.kind === 'approved-agent')
    return (
      Object.keys(origin).length === 2 &&
      typeof origin.suggestionId === 'string' &&
      isStableId(origin.suggestionId)
    );
  return false;
};

const patchFailure = (
  code: ArtifactPatchFailure['code'],
  message: string,
): ArtifactPatchResult => ({
  ok: false,
  error: { code, message },
});

const patchIds = (
  input: ArtifactPatchOperationInput,
):
  | { readonly ok: true; readonly patchId: string; readonly idempotencyKey: string }
  | { readonly ok: false; readonly result: ArtifactPatchResult } => {
  const patchId = `s04-${input.commandId}`;
  const idempotencyKey = `s04-${input.idempotencyKey}`;
  if (!isStableId(patchId) || !isStableId(idempotencyKey))
    return {
      ok: false,
      result: patchFailure(
        'MALFORMED_PATCH',
        'The S04 command identifiers cannot be translated into a patch identity.',
      ),
    };
  return { ok: true, patchId, idempotencyKey };
};

export class ArtifactPatchOperationAdapter implements ArtifactPatchOperationAdapterPort {
  public constructor(private readonly ports: ArtifactPatchOperationAdapterPorts) {}

  public apply(input: ArtifactPatchOperationInput): Promise<ArtifactPatchResult<JsonValue>> {
    if (
      input === null ||
      typeof input !== 'object' ||
      !isWorkingOperation(input.operation) ||
      !isAdapterOrigin(input.origin)
    )
      return Promise.resolve(
        patchFailure(
          'MALFORMED_PATCH',
          'The S04 adapter input is not a supported authority shape.',
        ),
      );
    const identity = this.ports.artifacts[input.arena];
    if (identity === undefined)
      return Promise.resolve(
        patchFailure('ARTIFACT_NOT_FOUND', 'No canonical artifact is configured for the arena.'),
      );
    const ids = patchIds(input);
    if (!ids.ok) return Promise.resolve(ids.result);
    const patch: ArtifactPatch = {
      patchId: ids.patchId,
      idempotencyKey: ids.idempotencyKey,
      projectId: input.projectId,
      arena: ARENA_IDS[input.arena],
      artifactId: identity.artifactId,
      artifactType: identity.artifactType,
      schemaVersion: identity.schemaVersion,
      expectedWorkingRevision: input.expectedWorkingRevision,
      target: { ...identity.target },
      references: identity.references.map((reference) => ({ ...reference })),
      origin: input.origin,
      operations: [
        {
          type: 'set',
          path:
            input.arena === 'System' && input.operation.target.field === 'system'
              ? []
              : [{ type: 'key', key: input.operation.target.field }],
          value: input.operation.value,
        },
      ],
    };
    return this.ports.service.execute(patch);
  }
}

export interface ArtifactPatchStateBoundary {
  readonly capture: () => unknown;
  readonly restore: (snapshot: unknown) => void;
}

export interface ArtifactPatchConfirmationInput {
  readonly applyArtifact: () => Promise<OperationResult>;
  readonly commitSuggestion: (artifactResult: OperationResult) => SuggestionResult;
}

export type ArtifactPatchConfirmationResult =
  | {
      readonly ok: true;
      readonly operationResult?: OperationResult;
      readonly suggestion: SuggestionResult & { readonly ok: true };
    }
  | {
      readonly ok: false;
      readonly error: {
        readonly code: 'ARTIFACT_PATCH_FAILED' | 'SUGGESTION_COMMIT_FAILED';
        readonly message: string;
      };
      readonly artifactResult?: OperationResult;
    };

export interface ArtifactPatchConfirmationUnit {
  readonly run: (input: ArtifactPatchConfirmationInput) => Promise<ArtifactPatchConfirmationResult>;
  readonly commitSuggestion: (input: {
    readonly commitSuggestion: () => SuggestionResult;
  }) => Promise<ArtifactPatchConfirmationResult>;
}

const confirmationFailure = (
  code: 'ARTIFACT_PATCH_FAILED' | 'SUGGESTION_COMMIT_FAILED',
  message: string,
  artifactResult?: OperationResult,
): ArtifactPatchConfirmationResult => ({
  ok: false,
  error: { code, message },
  ...(artifactResult === undefined ? {} : { artifactResult }),
});

export class InMemoryArtifactPatchConfirmationUnit implements ArtifactPatchConfirmationUnit {
  public constructor(private readonly state: ArtifactPatchStateBoundary) {}

  public async commitSuggestion(input: {
    readonly commitSuggestion: () => SuggestionResult;
  }): Promise<ArtifactPatchConfirmationResult> {
    const snapshot = this.state.capture();
    try {
      const suggestionResult = input.commitSuggestion();
      if (!suggestionResult.ok) {
        this.state.restore(snapshot);
        return confirmationFailure('SUGGESTION_COMMIT_FAILED', suggestionResult.error.message);
      }
      return { ok: true, suggestion: suggestionResult };
    } catch {
      this.state.restore(snapshot);
      return confirmationFailure(
        'SUGGESTION_COMMIT_FAILED',
        'The suggestion confirmation commit failed before artifact mutation.',
      );
    }
  }

  public async run(
    input: ArtifactPatchConfirmationInput,
  ): Promise<ArtifactPatchConfirmationResult> {
    const snapshot = this.state.capture();
    let artifactResult: OperationResult;
    try {
      artifactResult = await input.applyArtifact();
    } catch {
      this.state.restore(snapshot);
      return confirmationFailure(
        'ARTIFACT_PATCH_FAILED',
        'The canonical artifact patch failed before confirmation commit.',
      );
    }
    if (!artifactResult.ok) {
      this.state.restore(snapshot);
      return confirmationFailure(
        'ARTIFACT_PATCH_FAILED',
        artifactResult.error.message,
        artifactResult,
      );
    }
    try {
      const suggestionResult = input.commitSuggestion(artifactResult);
      if (!suggestionResult.ok) {
        this.state.restore(snapshot);
        return confirmationFailure('SUGGESTION_COMMIT_FAILED', suggestionResult.error.message);
      }
      return { ok: true, operationResult: artifactResult, suggestion: suggestionResult };
    } catch {
      this.state.restore(snapshot);
      return confirmationFailure(
        'SUGGESTION_COMMIT_FAILED',
        'The suggestion confirmation commit failed after the artifact patch.',
      );
    }
  }
}
