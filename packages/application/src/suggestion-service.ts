import {
  parseSuggestionCommand,
  type CompletedSuggestionCandidate,
  type OperationResult,
  type SuggestionCommand,
  type SuggestionErrorCode,
  type SuggestionResult,
} from '@vibeproductpal/contracts';
import {
  canonicalize,
  createProductPalSuggestion,
  isTerminalSuggestionState,
  sameSuggestionTarget,
  suggestionTargetExists,
  transitionProductPalSuggestion,
  type JsonValue,
  type ProductPalSuggestion,
  type ProductProject,
  type SuggestionPreview,
  type SuggestionState,
  type WorkingOperation,
} from '@vibeproductpal/domain';
import { ProductPalOperationService } from './operation-service';
import type { ProductPalSuggestionPorts } from './ports';

const failure = (code: SuggestionErrorCode, message: string): SuggestionResult => ({
  ok: false,
  error: { code, message },
});

const success = (
  kind: 'suggestion-suppressed' | 'suggestion-staged' | 'suggestion-updated' | 'suggestion-applied',
  suggestion?: ProductPalSuggestion,
  operationResult?: OperationResult,
): SuggestionResult => ({
  ok: true,
  data: {
    kind,
    replayed: false,
    ...(suggestion === undefined ? {} : { suggestion }),
    ...(operationResult === undefined ? {} : { operationResult }),
  },
});

const replay = (result: SuggestionResult): SuggestionResult =>
  result.ok ? { ...result, data: { ...result.data, replayed: true } } : result;

const currentObject = (project: ProductProject): Readonly<Record<string, JsonValue>> => {
  const payload = project.arenas[project.activeArena].workingState?.payload;
  return payload !== null && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as Readonly<Record<string, JsonValue>>)
    : {};
};

const previewFor = (
  project: ProductProject,
  suggestion: ProductPalSuggestion,
  now: string,
): SuggestionPreview => {
  if (suggestion.kind === 'arena-transition') {
    const target = suggestion.target;
    return {
      target,
      fromRevision: suggestion.expectedWorkingRevision,
      toRevision: suggestion.expectedWorkingRevision,
      consequenceSummary:
        target.type === 'transition'
          ? `Recommend ${target.from} to ${target.to}; no arena transition will be executed.`
          : 'Recommend an arena transition; no arena transition will be executed.',
      generatedAt: now,
    };
  }
  if (suggestion.kind === 'snapshot-readiness')
    return {
      target: suggestion.target,
      fromRevision: suggestion.expectedWorkingRevision,
      toRevision: suggestion.expectedWorkingRevision,
      consequenceSummary: 'Recommend snapshot review; no snapshot will be accepted.',
      generatedAt: now,
    };
  const operation = suggestion.proposedOperations[0]!;
  const prior = currentObject(project)[operation.target.field];
  return {
    target: suggestion.target,
    fromRevision: suggestion.expectedWorkingRevision,
    toRevision: suggestion.expectedWorkingRevision + 1,
    before: prior === undefined ? { exists: false } : { exists: true, value: prior },
    after: { exists: true, value: operation.value },
    consequenceSummary: `Set working field "${operation.target.field}" in ${suggestion.arena}; working revision advances from ${suggestion.expectedWorkingRevision} to ${suggestion.expectedWorkingRevision + 1}.`,
    generatedAt: now,
  };
};

const isRecommendation = (candidate: CompletedSuggestionCandidate): boolean =>
  candidate.kind === 'snapshot-readiness' || candidate.kind === 'arena-transition';

export class ProductPalSuggestionService {
  public constructor(
    private readonly ports: ProductPalSuggestionPorts,
    private readonly operations: ProductPalOperationService,
  ) {}

  public execute(input: unknown): SuggestionResult {
    const parsed = parseSuggestionCommand(input);
    if (!parsed.ok) return failure(parsed.error.code, parsed.error.message);
    const command = parsed.command;
    const fingerprint = canonicalize(command);
    const prior = this.ports.idempotency.get(command.idempotencyKey);
    if (prior !== undefined)
      return prior.fingerprint === fingerprint
        ? replay(prior.result)
        : failure('IDEMPOTENCY_CONFLICT', 'The idempotency key has conflicting suggestion input.');
    const result = this.dispatch(command);
    this.ports.idempotency.put(command.idempotencyKey, { fingerprint, result });
    return result;
  }

  public async executeWithArtifactPatch(input: unknown): Promise<SuggestionResult> {
    const parsed = parseSuggestionCommand(input);
    if (!parsed.ok) return failure(parsed.error.code, parsed.error.message);
    const command = parsed.command;
    const fingerprint = canonicalize(command);
    const prior = this.ports.idempotency.get(command.idempotencyKey);
    if (prior !== undefined)
      return prior.fingerprint === fingerprint
        ? replay(prior.result)
        : failure('IDEMPOTENCY_CONFLICT', 'The idempotency key has conflicting suggestion input.');
    if (command.type !== 'confirm-suggestion') return this.execute(input);
    const project = this.ports.projects.getActive();
    if (project === undefined) return failure('UNKNOWN_PROJECT', 'No active project exists.');
    const suggestion = this.ports.suggestions.get(command.suggestionId);
    if (suggestion === undefined)
      return failure('UNKNOWN_SUGGESTION', 'The suggestion does not exist.');
    const identity = this.validateIdentity(project, suggestion, command);
    if (identity !== undefined) return identity;
    return this.confirmWithArtifactPatch(project, suggestion, command, fingerprint);
  }

  private dispatch(command: SuggestionCommand): SuggestionResult {
    if (command.type === 'stage-agent-suggestion') {
      if (command.completion === 'partial') return success('suggestion-suppressed');
      return this.stage(command.candidate as CompletedSuggestionCandidate);
    }
    const project = this.ports.projects.getActive();
    if (project === undefined) return failure('UNKNOWN_PROJECT', 'No active project exists.');
    const suggestion = this.ports.suggestions.get(command.suggestionId);
    if (suggestion === undefined)
      return failure('UNKNOWN_SUGGESTION', 'The suggestion does not exist.');
    const identity = this.validateIdentity(project, suggestion, command);
    if (identity !== undefined) return identity;
    if (command.type === 'preview-suggestion') return this.preview(project, suggestion);
    if (command.type === 'edit-suggestion')
      return this.edit(project, suggestion, command.proposedOperations);
    if (command.type === 'confirm-suggestion') return this.confirm(project, suggestion, command);
    if (command.type === 'reject-suggestion')
      return this.move(suggestion, 'rejected', command.reason ?? 'Rejected by the user.');
    if (command.type === 'dismiss-suggestion')
      return this.move(suggestion, 'dismissed', 'Dismissed without rejecting the idea.');
    if (command.type === 'cancel-suggestion')
      return this.move(suggestion, 'canceled', 'Suggestion canceled.');
    if (command.type === 'supersede-suggestion')
      return this.supersede(suggestion, command.replacementSuggestionId);
    return this.reconcile(project, suggestion);
  }

  private stage(candidate: CompletedSuggestionCandidate): SuggestionResult {
    const project = this.ports.projects.getActive();
    if (project === undefined) return failure('UNKNOWN_PROJECT', 'No active project exists.');
    if (candidate.projectId !== project.projectId)
      return failure('PROJECT_MISMATCH', 'The suggestion belongs to another project.');
    if (candidate.arena !== project.activeArena)
      return failure('ARENA_MISMATCH', 'The suggestion belongs to another arena.');
    const workingRevision = project.arenas[candidate.arena].workingRevision;
    if (candidate.expectedWorkingRevision !== workingRevision)
      return failure('STALE_WORKING_REVISION', 'The suggestion targets a stale working revision.');
    if (!suggestionTargetExists(project, candidate.arena, candidate.target))
      return failure('UNKNOWN_TARGET', 'The suggestion target does not exist.');
    const recommendation = isRecommendation(candidate);
    if (
      (candidate.kind === 'arena-transition' && candidate.target.type !== 'transition') ||
      (candidate.kind === 'snapshot-readiness' && candidate.target.type !== 'arena') ||
      (recommendation && candidate.proposedOperations.length !== 0)
    )
      return failure(
        'OPERATION_NOT_AUTHORIZED',
        'Snapshot and transition suggestions are recommendation-only.',
      );
    if (!recommendation) {
      if (
        candidate.proposedOperations.length !== 1 ||
        candidate.sourceAgentProposalId === undefined
      )
        return failure(
          'INVALID_SUGGESTION_OPERATION',
          'A consequential suggestion requires one S04 agent proposal operation.',
        );
      const proposal = this.ports.agentProposals.get(candidate.sourceAgentProposalId);
      if (
        proposal === undefined ||
        proposal.projectId !== candidate.projectId ||
        proposal.arena !== candidate.arena ||
        proposal.expectedWorkingRevision !== candidate.expectedWorkingRevision ||
        canonicalize(proposal.operation) !== canonicalize(candidate.proposedOperations[0])
      )
        return failure(
          'SUGGESTION_CONFLICT',
          'The completed suggestion does not match its S04 agent-operation proposal.',
        );
    }
    const suggestion = createProductPalSuggestion(
      {
        id: this.ports.ids.next('suggestion'),
        ...(candidate.sourceAgentProposalId === undefined
          ? {}
          : { sourceAgentProposalId: candidate.sourceAgentProposalId }),
        projectId: candidate.projectId,
        arena: candidate.arena,
        expectedWorkingRevision: candidate.expectedWorkingRevision,
        kind: candidate.kind,
        target: candidate.target,
        title: candidate.title,
        summary: candidate.summary,
        rationale: candidate.rationale,
        evidence: candidate.evidence,
        proposedOperations: candidate.proposedOperations,
        expiresOnRevisionChange: candidate.expiresOnRevisionChange,
      },
      this.ports.clock.now(),
    );
    this.ports.suggestions.put(suggestion);
    return success('suggestion-staged', suggestion);
  }

  private validateIdentity(
    project: ProductProject,
    suggestion: ProductPalSuggestion,
    command: Exclude<SuggestionCommand, { type: 'stage-agent-suggestion' }>,
  ): SuggestionResult | undefined {
    if (command.projectId !== project.projectId || suggestion.projectId !== project.projectId)
      return failure('PROJECT_MISMATCH', 'The suggestion command belongs to another project.');
    if (
      command.arena !== project.activeArena ||
      suggestion.arena !== project.activeArena ||
      command.arena !== suggestion.arena
    )
      return failure('ARENA_MISMATCH', 'The suggestion command belongs to another arena.');
    if (command.expectedWorkingRevision !== suggestion.expectedWorkingRevision)
      return failure('STALE_WORKING_REVISION', 'The command targets another suggestion revision.');
    return undefined;
  }

  private requireCurrent(
    project: ProductProject,
    suggestion: ProductPalSuggestion,
  ): SuggestionResult | undefined {
    if (project.arenas[suggestion.arena].workingRevision !== suggestion.expectedWorkingRevision)
      return failure('STALE_WORKING_REVISION', 'The suggestion targets a stale working revision.');
    if (!suggestionTargetExists(project, suggestion.arena, suggestion.target))
      return failure('TARGET_REMOVED', 'The suggestion target was removed.');
    return undefined;
  }

  private preview(project: ProductProject, suggestion: ProductPalSuggestion): SuggestionResult {
    const current = this.requireCurrent(project, suggestion);
    if (current !== undefined) return current;
    const transitioned = transitionProductPalSuggestion(
      suggestion,
      'previewed',
      this.ports.clock.now(),
      { preview: previewFor(project, suggestion, this.ports.clock.now()) },
    );
    return this.persistTransition(transitioned);
  }

  private edit(
    project: ProductProject,
    suggestion: ProductPalSuggestion,
    operations: readonly WorkingOperation[],
  ): SuggestionResult {
    const current = this.requireCurrent(project, suggestion);
    if (current !== undefined) return current;
    if (
      suggestion.kind === 'snapshot-readiness' ||
      suggestion.kind === 'arena-transition' ||
      operations.length !== 1
    )
      return failure('INVALID_SUGGESTION_OPERATION', 'The edited operation is invalid.');
    const transitioned = transitionProductPalSuggestion(
      suggestion,
      'edited',
      this.ports.clock.now(),
      { proposedOperations: operations },
    );
    return this.persistTransition(transitioned);
  }

  private confirm(
    project: ProductProject,
    suggestion: ProductPalSuggestion,
    command: Extract<SuggestionCommand, { type: 'confirm-suggestion' }>,
  ): SuggestionResult {
    if (isTerminalSuggestionState(suggestion.state))
      return failure('LATE_CONFIRMATION', `Cannot confirm a ${suggestion.state} suggestion.`);
    if (suggestion.kind === 'snapshot-readiness' || suggestion.kind === 'arena-transition')
      return failure(
        'OPERATION_NOT_AUTHORIZED',
        'A recommendation cannot accept a snapshot or transition an arena.',
      );
    const currentRevision = project.arenas[suggestion.arena].workingRevision;
    if (currentRevision !== suggestion.expectedWorkingRevision) {
      if (!suggestion.expiresOnRevisionChange)
        return failure('STALE_WORKING_REVISION', 'The suggestion targets a stale revision.');
      return this.move(suggestion, 'expired', 'Working revision changed before confirmation.');
    }
    if (!suggestionTargetExists(project, suggestion.arena, suggestion.target))
      return this.move(suggestion, 'conflicted', 'Suggestion target was removed.');
    if (suggestion.proposedOperations.length !== 1)
      return this.move(suggestion, 'conflicted', 'Suggestion operation is no longer valid.');
    const confirmed = transitionProductPalSuggestion(
      suggestion,
      'confirmed',
      this.ports.clock.now(),
      { reason: 'Confirmed by the user.' },
    );
    if (!confirmed.ok) return failure(confirmed.error.code, confirmed.error.message);
    const operationResult = this.operations.applyApprovedAgentOperation({
      type: 'apply-approved-agent-operation',
      commandId: `${command.commandId}:apply`,
      idempotencyKey: command.idempotencyKey,
      projectId: suggestion.projectId,
      arena: suggestion.arena,
      expectedWorkingRevision: suggestion.expectedWorkingRevision,
      suggestionId: suggestion.id,
      operation: suggestion.proposedOperations[0]!,
    });
    if (!operationResult.ok) {
      const conflicted = transitionProductPalSuggestion(
        confirmed.value,
        operationResult.error.code === 'STALE_WORKING_REVISION' ? 'expired' : 'conflicted',
        this.ports.clock.now(),
        { reason: operationResult.error.message },
      );
      return this.persistTransition(conflicted);
    }
    const applied = transitionProductPalSuggestion(
      confirmed.value,
      'applied',
      this.ports.clock.now(),
      { reason: 'Applied once through the S04 operation boundary.' },
    );
    if (!applied.ok) return failure(applied.error.code, applied.error.message);
    this.ports.suggestions.put(applied.value);
    return success('suggestion-applied', applied.value, operationResult);
  }

  private async confirmWithArtifactPatch(
    project: ProductProject,
    suggestion: ProductPalSuggestion,
    command: Extract<SuggestionCommand, { type: 'confirm-suggestion' }>,
    fingerprint: string,
  ): Promise<SuggestionResult> {
    if (isTerminalSuggestionState(suggestion.state))
      return failure('LATE_CONFIRMATION', `Cannot confirm a ${suggestion.state} suggestion.`);
    if (suggestion.kind === 'snapshot-readiness' || suggestion.kind === 'arena-transition')
      return failure(
        'OPERATION_NOT_AUTHORIZED',
        'A recommendation cannot accept a snapshot or transition an arena.',
      );
    if (this.ports.artifactPatchConfirmation === undefined)
      return failure('SUGGESTION_CONFLICT', 'The canonical confirmation boundary is unavailable.');
    const currentRevision = project.arenas[suggestion.arena].workingRevision;
    if (currentRevision !== suggestion.expectedWorkingRevision) {
      if (!suggestion.expiresOnRevisionChange)
        return failure('STALE_WORKING_REVISION', 'The suggestion targets a stale revision.');
      const expired = transitionProductPalSuggestion(
        suggestion,
        'expired',
        this.ports.clock.now(),
        { reason: 'Working revision changed before confirmation.' },
      );
      return expired.ok
        ? this.commitConfirmationResult(expired.value, command, fingerprint)
        : failure(expired.error.code, expired.error.message);
    }
    if (!suggestionTargetExists(project, suggestion.arena, suggestion.target)) {
      const conflicted = transitionProductPalSuggestion(
        suggestion,
        'conflicted',
        this.ports.clock.now(),
        { reason: 'Suggestion target was removed.' },
      );
      return conflicted.ok
        ? this.commitConfirmationResult(conflicted.value, command, fingerprint)
        : failure(conflicted.error.code, conflicted.error.message);
    }
    if (suggestion.proposedOperations.length !== 1) {
      const conflicted = transitionProductPalSuggestion(
        suggestion,
        'conflicted',
        this.ports.clock.now(),
        { reason: 'Suggestion operation is no longer valid.' },
      );
      return conflicted.ok
        ? this.commitConfirmationResult(conflicted.value, command, fingerprint)
        : failure(conflicted.error.code, conflicted.error.message);
    }
    const confirmed = transitionProductPalSuggestion(
      suggestion,
      'confirmed',
      this.ports.clock.now(),
      { reason: 'Confirmed by the user.' },
    );
    if (!confirmed.ok) return failure(confirmed.error.code, confirmed.error.message);
    const applied = transitionProductPalSuggestion(
      confirmed.value,
      'applied',
      this.ports.clock.now(),
      { reason: 'Applied once through the canonical artifact patch boundary.' },
    );
    if (!applied.ok) return failure(applied.error.code, applied.error.message);
    const operationResult = await this.ports.artifactPatchConfirmation.run({
      applyArtifact: () =>
        this.operations.applyApprovedAgentOperationWithArtifactPatch({
          type: 'apply-approved-agent-operation',
          commandId: `${command.commandId}:apply`,
          idempotencyKey: command.idempotencyKey,
          projectId: suggestion.projectId,
          arena: suggestion.arena,
          expectedWorkingRevision: suggestion.expectedWorkingRevision,
          suggestionId: suggestion.id,
          operation: suggestion.proposedOperations[0]!,
        }),
      commitSuggestion: (artifactResult) => {
        this.ports.suggestions.put(applied.value);
        const result = success('suggestion-applied', applied.value, artifactResult);
        this.ports.idempotency.put(command.idempotencyKey, { fingerprint, result });
        return result;
      },
    });
    if (operationResult.ok)
      return {
        ...operationResult.suggestion,
        data: {
          ...operationResult.suggestion.data,
          ...(operationResult.operationResult === undefined
            ? {}
            : { operationResult: operationResult.operationResult }),
        },
      };
    if (
      operationResult.artifactResult !== undefined &&
      !operationResult.artifactResult.ok &&
      operationResult.artifactResult.error.code === 'STALE_WORKING_REVISION'
    ) {
      const expired = transitionProductPalSuggestion(
        suggestion,
        'expired',
        this.ports.clock.now(),
        { reason: 'Working revision changed before confirmation.' },
      );
      return expired.ok
        ? this.commitConfirmationResult(expired.value, command, fingerprint)
        : failure(expired.error.code, expired.error.message);
    }
    return failure('SUGGESTION_CONFLICT', 'The canonical artifact mutation was rejected.');
  }

  private async commitConfirmationResult(
    suggestion: ProductPalSuggestion,
    command: Extract<SuggestionCommand, { type: 'confirm-suggestion' }>,
    fingerprint: string,
  ): Promise<SuggestionResult> {
    const committed = await this.ports.artifactPatchConfirmation!.commitSuggestion({
      commitSuggestion: () => {
        this.ports.suggestions.put(suggestion);
        const result = success('suggestion-updated', suggestion);
        this.ports.idempotency.put(command.idempotencyKey, { fingerprint, result });
        return result;
      },
    });
    return committed.ok
      ? committed.suggestion
      : failure('SUGGESTION_CONFLICT', 'The suggestion transition could not be committed.');
  }

  private supersede(
    suggestion: ProductPalSuggestion,
    replacementSuggestionId: string,
  ): SuggestionResult {
    const replacement = this.ports.suggestions.get(replacementSuggestionId);
    if (
      replacement === undefined ||
      replacement.projectId !== suggestion.projectId ||
      replacement.arena !== suggestion.arena ||
      !sameSuggestionTarget(replacement.target, suggestion.target) ||
      isTerminalSuggestionState(replacement.state)
    )
      return failure('SUGGESTION_CONFLICT', 'The replacement suggestion is not compatible.');
    return this.move(
      suggestion,
      'superseded',
      `Superseded by ${replacementSuggestionId}.`,
      replacementSuggestionId,
    );
  }

  private reconcile(project: ProductProject, suggestion: ProductPalSuggestion): SuggestionResult {
    if (
      suggestion.expiresOnRevisionChange &&
      project.arenas[suggestion.arena].workingRevision !== suggestion.expectedWorkingRevision
    )
      return this.move(suggestion, 'expired', 'Working revision changed.');
    if (!suggestionTargetExists(project, suggestion.arena, suggestion.target))
      return this.move(suggestion, 'conflicted', 'Suggestion target was removed.');
    return failure('SUGGESTION_NOT_STALE', 'The suggestion remains current and target-valid.');
  }

  private move(
    suggestion: ProductPalSuggestion,
    state: SuggestionState,
    reason: string,
    supersededBySuggestionId?: string,
  ): SuggestionResult {
    const transitioned = transitionProductPalSuggestion(suggestion, state, this.ports.clock.now(), {
      reason,
      ...(supersededBySuggestionId === undefined ? {} : { supersededBySuggestionId }),
    });
    return this.persistTransition(transitioned);
  }

  private persistTransition(
    transition: ReturnType<typeof transitionProductPalSuggestion>,
  ): SuggestionResult {
    if (!transition.ok) return failure(transition.error.code, transition.error.message);
    this.ports.suggestions.put(transition.value);
    return success('suggestion-updated', transition.value);
  }
}
