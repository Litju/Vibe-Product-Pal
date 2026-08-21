import { describe, expect, it } from 'vitest';
import {
  ArtifactPatchOperationAdapter,
  ArtifactPatchService,
  InMemoryArtifactPatchConfirmationUnit,
  ProductPalOperationService,
  ProductPalSuggestionService,
  repositoryFailure,
  repositoryOk,
  type ArtifactRepository,
  type ArtifactRepositoryResult,
} from '@vibeproductpal/application';
import { createArtifactSchemaKey } from '@vibeproductpal/contracts';
import type {
  AcceptedArenaSnapshot,
  ArtifactCodec,
  ArtifactEnvelope,
  ArtifactSchemaKey,
  JsonValue,
  SuggestionResult,
  WorkingArtifactDraft,
} from '@vibeproductpal/contracts';
import {
  createProductPalSuggestion,
  createProject,
  transitionProductPalSuggestion,
  type ProductPalSuggestion,
  type ProductProject,
  type WorkingOperation,
} from '@vibeproductpal/domain';

const now = '2026-08-04T12:00:00.000Z';
const operation = (value: JsonValue = 'Updated'): WorkingOperation => ({
  type: 'set-working-field',
  target: { type: 'working-field', field: 'summary' },
  value,
});

const codec: ArtifactCodec<JsonValue> = {
  artifactType: 'test.artifact',
  arena: 'brainstorm',
  schemaVersion: 1,
  decode: (value) => ({ ok: true, value: value as JsonValue }),
  encode: (value) => value,
};
const schemaKey = createArtifactSchemaKey(codec);

const initialArtifact = (): ArtifactEnvelope<JsonValue> => ({
  artifactId: 'artifact-1',
  projectId: 'p1',
  arena: 'brainstorm',
  artifactType: codec.artifactType,
  schemaVersion: 1,
  workingRevision: 0,
  payload: { summary: 'Original' },
  upstreamSnapshotIds: [],
  lineage: [],
  unresolvedItems: [],
  validation: {
    status: 'valid',
    blockingIssueIds: [],
    warningIssueIds: [],
    policyVersion: 'test-policy',
  },
  createdAt: now,
  updatedAt: now,
});

class InMemoryArtifactRepository implements ArtifactRepository {
  public current = initialArtifact();
  public reads = 0;
  public saves = 0;
  public failSave = false;

  public async getWorking<TPayload extends JsonValue>(
    _key: ArtifactSchemaKey<TPayload>,
    _projectId: string,
  ): Promise<ArtifactRepositoryResult<ArtifactEnvelope<TPayload>>> {
    this.reads += 1;
    return repositoryOk(this.current as ArtifactEnvelope<TPayload>);
  }

  public async saveWorking<TPayload extends JsonValue>(
    _key: ArtifactSchemaKey<TPayload>,
    draft: WorkingArtifactDraft<TPayload>,
    expectedRevision: number,
  ): Promise<ArtifactRepositoryResult<ArtifactEnvelope<TPayload>>> {
    if (this.failSave)
      return repositoryFailure({
        code: 'STORAGE_FAILURE',
        operation: 'saveWorking',
        retryable: false,
        message: 'Injected save failure.',
      });
    if (expectedRevision !== this.current.workingRevision)
      return repositoryFailure({
        code: 'STALE_REVISION',
        artifactId: this.current.artifactId,
        expectedRevision,
        currentRevision: this.current.workingRevision,
        message: 'The artifact revision is stale.',
      });
    const next = {
      ...draft,
      workingRevision: expectedRevision + 1,
    } as ArtifactEnvelope<TPayload>;
    this.current = structuredClone(next) as ArtifactEnvelope<JsonValue>;
    this.saves += 1;
    return repositoryOk(next);
  }

  public async getSnapshot<TPayload extends JsonValue>(
    _key: ArtifactSchemaKey<TPayload>,
    _projectId: string,
    _snapshotId: string,
  ): Promise<ArtifactRepositoryResult<AcceptedArenaSnapshot<TPayload>>> {
    return repositoryFailure({
      code: 'NOT_FOUND',
      entity: 'snapshot',
      id: 'missing',
      message: 'Snapshot is outside this fixture.',
    });
  }

  public async saveSnapshot<TPayload extends JsonValue>(
    _key: ArtifactSchemaKey<TPayload>,
    _snapshot: AcceptedArenaSnapshot<TPayload>,
  ): Promise<ArtifactRepositoryResult<AcceptedArenaSnapshot<TPayload>>> {
    return repositoryFailure({
      code: 'STORAGE_FAILURE',
      operation: 'saveSnapshot',
      retryable: false,
      message: 'Snapshot is outside this fixture.',
    });
  }
}

interface FixtureState {
  failSuggestionCommit: boolean;
  failSuggestionIdempotency: boolean;
  approvedCalls: number;
  suggestionIdempotencyWrites: number;
  suggestionWrites: number;
}

const artifactIdentity = {
  Brainstorm: {
    artifactId: 'artifact-1',
    artifactType: codec.artifactType,
    schemaVersion: 1,
    target: { projectId: 'p1', arena: 'brainstorm' as const, artifactId: 'artifact-1' },
    references: [],
  },
};

const createFixture = () => {
  const repository = new InMemoryArtifactRepository();
  const patchIdempotency = new Map<string, { fingerprint: string; result: never }>();
  const state: FixtureState = {
    failSuggestionCommit: false,
    failSuggestionIdempotency: false,
    approvedCalls: 0,
    suggestionIdempotencyWrites: 0,
    suggestionWrites: 0,
  };
  const patchService = new ArtifactPatchService<JsonValue>({
    activeProjectId: 'p1',
    schemaKey,
    repository,
    clock: { now: () => now },
    ids: { next: (kind) => `${kind}-1` },
    idempotency: {
      get: (key) => patchIdempotency.get(key) as never,
      put: (key, record) => patchIdempotency.set(key, record as never),
      delete: (key) => patchIdempotency.delete(key),
    },
    authority: {
      verifyUserDirected: ({ patch }) =>
        patch.origin.kind === 'user-directed-agent' &&
        patch.origin.sourceUserInstructionId === 'user-1'
          ? { ok: true }
          : { ok: false, error: { code: 'ORIGIN_NOT_AUTHORIZED', message: 'Wrong instruction.' } },
      verifyApproved: ({ patch }) => {
        state.approvedCalls += 1;
        return patch.origin.kind === 'approved-agent' &&
          patch.origin.suggestionId === 'suggestion-1'
          ? { ok: true }
          : { ok: false, error: { code: 'ORIGIN_NOT_AUTHORIZED', message: 'Wrong suggestion.' } };
      },
    },
  });
  const adapter = new ArtifactPatchOperationAdapter({
    service: patchService,
    artifacts: artifactIdentity,
  });
  let project: ProductProject = createProject('p1', now);
  const suggestions = new Map<string, ProductPalSuggestion>();
  const suggestionIdempotency = new Map<
    string,
    { fingerprint: string; result: SuggestionResult }
  >();
  const operationIdempotency = new Map<string, never>();
  const operationService = new ProductPalOperationService({
    clock: { now: () => now },
    ids: { next: (kind) => `${kind}-1` },
    projects: {
      getActive: () => project,
      putActive: (next) => {
        project = next;
      },
    },
    instructions: { get: () => undefined },
    proposals: { get: () => undefined, put: () => undefined },
    idempotency: {
      get: (key) => operationIdempotency.get(key) as never,
      put: (key, record) => operationIdempotency.set(key, record as never),
    },
    artifactPatch: adapter,
  });
  const staged = createProductPalSuggestion(
    {
      id: 'suggestion-1',
      projectId: 'p1',
      arena: 'Brainstorm',
      expectedWorkingRevision: 0,
      kind: 'artifact-change',
      target: { type: 'arena' },
      title: 'Improve summary',
      summary: 'Set the summary.',
      rationale: 'The current summary is incomplete.',
      evidence: [{ type: 'working-state', referenceId: 'working', summary: 'Current state.' }],
      proposedOperations: [operation()],
      expiresOnRevisionChange: true,
    },
    now,
  );
  const previewed = transitionProductPalSuggestion(staged, 'previewed', now, {
    preview: {
      target: staged.target,
      fromRevision: 0,
      toRevision: 1,
      consequenceSummary: 'Set the summary.',
      generatedAt: now,
    },
  });
  if (!previewed.ok) throw new Error('Fixture suggestion did not preview.');
  suggestions.set(staged.id, previewed.value);
  const stateBoundary = {
    capture: () =>
      structuredClone({
        artifact: repository.current,
        reads: repository.reads,
        saves: repository.saves,
        patchIdempotency: [...patchIdempotency.entries()],
        suggestion: suggestions.get(staged.id),
        suggestionIdempotency: [...suggestionIdempotency.entries()],
      }),
    restore: (snapshot: unknown) => {
      const value = snapshot as {
        artifact: ArtifactEnvelope<JsonValue>;
        reads: number;
        saves: number;
        patchIdempotency: [string, { fingerprint: string; result: never }][];
        suggestion?: ProductPalSuggestion;
        suggestionIdempotency: [string, { fingerprint: string; result: SuggestionResult }][];
      };
      repository.current = value.artifact;
      repository.reads = value.reads;
      repository.saves = value.saves;
      patchIdempotency.clear();
      value.patchIdempotency.forEach(([key, record]) => patchIdempotency.set(key, record));
      if (value.suggestion === undefined) suggestions.delete(staged.id);
      else suggestions.set(staged.id, value.suggestion);
      suggestionIdempotency.clear();
      value.suggestionIdempotency.forEach(([key, record]) =>
        suggestionIdempotency.set(key, record),
      );
    },
  };
  const suggestionService = new ProductPalSuggestionService(
    {
      clock: { now: () => now },
      ids: { next: (kind) => `${kind}-1` },
      projects: { getActive: () => project, putActive: (next) => (project = next) },
      agentProposals: { get: () => undefined, put: () => undefined },
      suggestions: {
        get: (id) => suggestions.get(id),
        put: (suggestion) => {
          state.suggestionWrites += 1;
          if (state.failSuggestionCommit) throw new Error('Injected suggestion failure.');
          suggestions.set(suggestion.id, suggestion);
        },
      },
      idempotency: {
        get: (key) => suggestionIdempotency.get(key),
        put: (key, record) => {
          state.suggestionIdempotencyWrites += 1;
          suggestionIdempotency.set(key, record);
          if (state.failSuggestionIdempotency) throw new Error('Injected idempotency failure.');
        },
      },
      artifactPatchConfirmation: new InMemoryArtifactPatchConfirmationUnit(stateBoundary),
    },
    operationService,
  );
  return {
    adapter,
    repository,
    patchIdempotency,
    suggestions,
    suggestionIdempotency,
    state,
    stateBoundary,
    service: suggestionService,
    setActiveRevision: (revision: number) => {
      project = {
        ...project,
        arenas: {
          ...project.arenas,
          Brainstorm: { ...project.arenas.Brainstorm, workingRevision: revision },
        },
      };
    },
    confirm: (overrides: Record<string, unknown> = {}) => ({
      type: 'confirm-suggestion',
      commandId: 'confirm-1',
      idempotencyKey: 'confirm-key-1',
      projectId: 'p1',
      arena: 'Brainstorm',
      suggestionId: 'suggestion-1',
      expectedWorkingRevision: 0,
      ...overrides,
    }),
  };
};

describe('VPP-B10-02B S04/S05 artifact patch adapter', () => {
  it('is consumed from the application package root and translates one manual operation', async () => {
    const context = createFixture();
    const result = await context.adapter.apply({
      commandId: 'manual-1',
      idempotencyKey: 'manual-key-1',
      projectId: 'p1',
      arena: 'Brainstorm',
      expectedWorkingRevision: 0,
      operation: operation('Manual'),
      origin: { kind: 'manual' },
    });
    expect(result).toMatchObject({
      ok: true,
      data: {
        value: { workingRevision: 1, payload: { summary: 'Manual' } },
        lineage: { origin: 'user-manual', patchId: 's04-manual-1' },
      },
    });
    expect(context.repository.saves).toBe(1);
    expect(context.repository.current.lineage).toHaveLength(1);
  });

  it('confirms an edited suggestion exactly once through the canonical patch service', async () => {
    const context = createFixture();
    const edited = await context.service.execute({
      type: 'edit-suggestion',
      commandId: 'edit-1',
      idempotencyKey: 'edit-key-1',
      projectId: 'p1',
      arena: 'Brainstorm',
      suggestionId: 'suggestion-1',
      expectedWorkingRevision: 0,
      proposedOperations: [operation('Edited')],
    });
    expect(edited).toMatchObject({ ok: true, data: { suggestion: { state: 'edited' } } });
    const preview = await context.service.execute({
      type: 'preview-suggestion',
      commandId: 'preview-1',
      idempotencyKey: 'preview-key-1',
      projectId: 'p1',
      arena: 'Brainstorm',
      suggestionId: 'suggestion-1',
      expectedWorkingRevision: 0,
    });
    expect(preview).toMatchObject({ ok: true, data: { suggestion: { state: 'previewed' } } });
    const first = await context.service.executeWithArtifactPatch(context.confirm());
    const suggestionWritesBeforeReplay = context.state.suggestionWrites;
    const replay = await context.service.executeWithArtifactPatch(context.confirm());
    expect(first).toMatchObject({
      ok: true,
      data: { kind: 'suggestion-applied', replayed: false, suggestion: { state: 'applied' } },
    });
    expect(replay).toMatchObject({
      ok: true,
      data: { kind: 'suggestion-applied', replayed: true, suggestion: { state: 'applied' } },
    });
    expect(context.repository.current.payload).toEqual({ summary: 'Edited' });
    expect(context.repository.current.workingRevision).toBe(1);
    expect(context.repository.current.lineage).toHaveLength(1);
    expect(context.repository.saves).toBe(1);
    expect(context.suggestionIdempotency.size).toBe(3);
    expect([...context.patchIdempotency.keys()]).toEqual(['s04-confirm-key-1']);
    expect(context.state.approvedCalls).toBe(1);
    expect(context.state.suggestionIdempotencyWrites).toBe(3);
    expect(context.state.suggestionWrites).toBeGreaterThan(0);
    expect(context.state.suggestionWrites).toBe(suggestionWritesBeforeReplay);
  });

  it('revalidates user-directed authority at the canonical patch boundary', async () => {
    const context = createFixture();
    const result = await context.adapter.apply({
      commandId: 'user-directed-1',
      idempotencyKey: 'user-directed-key-1',
      projectId: 'p1',
      arena: 'Brainstorm',
      expectedWorkingRevision: 0,
      operation: operation('User-directed'),
      origin: { kind: 'user-directed-agent', sourceUserInstructionId: 'wrong-instruction' },
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'ORIGIN_NOT_AUTHORIZED' } });
    expect(context.repository.saves).toBe(0);
    expect(context.repository.current.lineage).toHaveLength(0);
    expect(context.patchIdempotency.size).toBe(0);
  });

  it('revalidates approved suggestion identity and preserves the exact patch ids', async () => {
    const context = createFixture();
    const rejected = await context.adapter.apply({
      commandId: 'approved-1',
      idempotencyKey: 'approved-key-1',
      projectId: 'p1',
      arena: 'Brainstorm',
      expectedWorkingRevision: 0,
      operation: operation('Rejected'),
      origin: { kind: 'approved-agent', suggestionId: 'wrong-suggestion' },
    });
    expect(rejected).toMatchObject({ ok: false, error: { code: 'ORIGIN_NOT_AUTHORIZED' } });
    expect(context.repository.saves).toBe(0);
    const accepted = await context.adapter.apply({
      commandId: 'approved-1',
      idempotencyKey: 'approved-key-1',
      projectId: 'p1',
      arena: 'Brainstorm',
      expectedWorkingRevision: 0,
      operation: operation('Approved'),
      origin: { kind: 'approved-agent', suggestionId: 'suggestion-1' },
    });
    expect(accepted).toMatchObject({
      ok: true,
      data: { patchId: 's04-approved-1', value: { payload: { summary: 'Approved' } } },
    });
    expect([...context.patchIdempotency.keys()]).toEqual(['s04-approved-key-1']);
    expect(context.repository.current.lineage).toHaveLength(1);
  });

  it('rejects conflicting confirmation replay without reading or mutating canonical state', async () => {
    const context = createFixture();
    expect(await context.service.executeWithArtifactPatch(context.confirm())).toMatchObject({
      ok: true,
    });
    const before = structuredClone({
      artifact: context.repository.current,
      suggestion: context.suggestions.get('suggestion-1'),
      patchIdempotency: [...context.patchIdempotency.entries()],
      suggestionIdempotency: [...context.suggestionIdempotency.entries()],
      reads: context.repository.reads,
      saves: context.repository.saves,
    });
    const conflict = await context.service.executeWithArtifactPatch(
      context.confirm({ commandId: 'confirm-conflict' }),
    );
    expect(conflict).toMatchObject({ ok: false, error: { code: 'IDEMPOTENCY_CONFLICT' } });
    expect({
      artifact: context.repository.current,
      suggestion: context.suggestions.get('suggestion-1'),
      patchIdempotency: [...context.patchIdempotency.entries()],
      suggestionIdempotency: [...context.suggestionIdempotency.entries()],
      reads: context.repository.reads,
      saves: context.repository.saves,
    }).toEqual(before);
  });

  it('expires a confirmation when the artifact revision is stale without artifact mutation', async () => {
    const context = createFixture();
    context.setActiveRevision(1);
    const before = structuredClone({
      artifact: context.repository.current,
      suggestion: context.suggestions.get('suggestion-1'),
      patchIdempotency: [...context.patchIdempotency.entries()],
      suggestionIdempotency: [...context.suggestionIdempotency.entries()],
      reads: context.repository.reads,
      saves: context.repository.saves,
    });
    const result = await context.service.executeWithArtifactPatch(context.confirm());
    expect(result).toMatchObject({ ok: true, data: { suggestion: { state: 'expired' } } });
    expect(context.repository.current).toEqual(before.artifact);
    expect(context.repository.current.lineage).toHaveLength(0);
    expect(context.suggestions.get('suggestion-1')?.state).toBe('expired');
    expect(context.repository.reads).toBe(0);
    expect(context.state.approvedCalls).toBe(0);
  });

  it('rejects a non-expiring stale confirmation without changing any state', async () => {
    const current = createFixture();
    const suggestion = current.suggestions.get('suggestion-1')!;
    current.suggestions.set('suggestion-1', {
      ...suggestion,
      expectedWorkingRevision: 1,
      expiresOnRevisionChange: false,
    });
    const before = structuredClone({
      artifact: current.repository.current,
      suggestion: current.suggestions.get('suggestion-1'),
      patchIdempotency: [...current.patchIdempotency.entries()],
      suggestionIdempotency: [...current.suggestionIdempotency.entries()],
      reads: current.repository.reads,
      saves: current.repository.saves,
    });
    const result = await current.service.executeWithArtifactPatch(
      current.confirm({ expectedWorkingRevision: 1 }),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'STALE_WORKING_REVISION' } });
    expect({
      artifact: current.repository.current,
      suggestion: current.suggestions.get('suggestion-1'),
      patchIdempotency: [...current.patchIdempotency.entries()],
      suggestionIdempotency: [...current.suggestionIdempotency.entries()],
      reads: current.repository.reads,
      saves: current.repository.saves,
    }).toEqual(before);
  });

  it('conflicts on a removed target without entering the artifact adapter', async () => {
    const context = createFixture();
    const suggestion = context.suggestions.get('suggestion-1')!;
    context.suggestions.set('suggestion-1', {
      ...suggestion,
      target: { type: 'artifact', artifactId: 'removed-artifact' },
    });
    const before = structuredClone({
      artifact: context.repository.current,
      suggestion: context.suggestions.get('suggestion-1'),
      patchIdempotency: [...context.patchIdempotency.entries()],
      suggestionIdempotency: [...context.suggestionIdempotency.entries()],
      reads: context.repository.reads,
      saves: context.repository.saves,
    });
    const result = await context.service.executeWithArtifactPatch(context.confirm());
    expect(result).toMatchObject({ ok: true, data: { suggestion: { state: 'conflicted' } } });
    expect(context.repository.current).toEqual(before.artifact);
    expect(context.repository.saves).toBe(0);
    expect(context.patchIdempotency.size).toBe(0);
    expect(context.suggestions.get('suggestion-1')?.state).toBe('conflicted');
  });

  it('rolls back a pre-commit expiry transition when suggestion persistence fails', async () => {
    const context = createFixture();
    context.repository.current = { ...context.repository.current, workingRevision: 1 };
    context.state.failSuggestionCommit = true;
    const before = structuredClone({
      artifact: context.repository.current,
      suggestion: context.suggestions.get('suggestion-1'),
      patchIdempotency: [...context.patchIdempotency.entries()],
      suggestionIdempotency: [...context.suggestionIdempotency.entries()],
      reads: context.repository.reads,
      saves: context.repository.saves,
    });
    const result = await context.service.executeWithArtifactPatch(context.confirm());
    expect(result).toMatchObject({ ok: false, error: { code: 'SUGGESTION_CONFLICT' } });
    expect({
      artifact: context.repository.current,
      suggestion: context.suggestions.get('suggestion-1'),
      patchIdempotency: [...context.patchIdempotency.entries()],
      suggestionIdempotency: [...context.suggestionIdempotency.entries()],
      reads: context.repository.reads,
      saves: context.repository.saves,
    }).toEqual(before);
  });

  it('rolls back an async confirmation when the staged transition is invalid', async () => {
    const context = createFixture();
    const current = context.suggestions.get('suggestion-1')!;
    const confirmed = transitionProductPalSuggestion(current, 'confirmed', now, {
      reason: 'Injected prior confirmation.',
    });
    if (!confirmed.ok) throw new Error('Fixture confirmation transition failed.');
    context.suggestions.set('suggestion-1', confirmed.value);
    const before = structuredClone({
      artifact: context.repository.current,
      suggestion: context.suggestions.get('suggestion-1'),
      patchIdempotency: [...context.patchIdempotency.entries()],
      suggestionIdempotency: [...context.suggestionIdempotency.entries()],
      reads: context.repository.reads,
      saves: context.repository.saves,
    });
    const result = await context.service.executeWithArtifactPatch(context.confirm());
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'INVALID_SUGGESTION_TRANSITION' },
    });
    expect({
      artifact: context.repository.current,
      suggestion: context.suggestions.get('suggestion-1'),
      patchIdempotency: [...context.patchIdempotency.entries()],
      suggestionIdempotency: [...context.suggestionIdempotency.entries()],
      reads: context.repository.reads,
      saves: context.repository.saves,
    }).toEqual(before);
  });

  it('restores the logical unit when artifact application throws', async () => {
    const context = createFixture();
    const before = structuredClone({
      artifact: context.repository.current,
      suggestion: context.suggestions.get('suggestion-1'),
      patchIdempotency: [...context.patchIdempotency.entries()],
      suggestionIdempotency: [...context.suggestionIdempotency.entries()],
    });
    let commitCalled = false;
    const result = await new InMemoryArtifactPatchConfirmationUnit(context.stateBoundary).run({
      applyArtifact: async () => {
        context.repository.current = { ...context.repository.current, workingRevision: 1 };
        context.patchIdempotency.set('injected', {} as never);
        context.suggestions.set('suggestion-1', {
          ...context.suggestions.get('suggestion-1')!,
          state: 'confirmed',
        });
        throw new Error('Injected adapter throw.');
      },
      commitSuggestion: () => {
        commitCalled = true;
        return { ok: false, error: { code: 'SUGGESTION_CONFLICT', message: 'Not reached.' } };
      },
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'ARTIFACT_PATCH_FAILED' } });
    expect(commitCalled).toBe(false);
    expect({
      artifact: context.repository.current,
      suggestion: context.suggestions.get('suggestion-1'),
      patchIdempotency: [...context.patchIdempotency.entries()],
      suggestionIdempotency: [...context.suggestionIdempotency.entries()],
    }).toEqual(before);
  });

  it.each(['rejected', 'dismissed', 'expired', 'superseded', 'conflicted'] as const)(
    'rejects a %s suggestion without entering the artifact adapter',
    async (state) => {
      const context = createFixture();
      const current = context.suggestions.get('suggestion-1')!;
      const terminal = transitionProductPalSuggestion(current, state, now, {
        ...(state === 'superseded' ? { supersededBySuggestionId: 'replacement-1' } : {}),
      });
      if (!terminal.ok) throw new Error('Fixture terminal transition failed.');
      context.suggestions.set('suggestion-1', terminal.value);
      const result = await context.service.executeWithArtifactPatch(
        context.confirm({ commandId: `late-${state}`, idempotencyKey: `late-${state}-key` }),
      );
      expect(result).toMatchObject({ ok: false, error: { code: 'LATE_CONFIRMATION' } });
      expect(context.repository.saves).toBe(0);
      expect(context.repository.current.lineage).toHaveLength(0);
      expect(context.patchIdempotency.size).toBe(0);
    },
  );

  it.each([
    ['patch', 'save'],
    ['suggestion', 'suggestion'],
    ['suggestion-idempotency', 'idempotency'],
  ])('restores every state after injected %s failure', async (_name, point) => {
    const context = createFixture();
    if (point === 'save') context.repository.failSave = true;
    if (point === 'suggestion') context.state.failSuggestionCommit = true;
    if (point === 'idempotency') context.state.failSuggestionIdempotency = true;
    const before = structuredClone({
      artifact: context.repository.current,
      suggestion: context.suggestions.get('suggestion-1'),
      patchIdempotency: [...context.patchIdempotency.entries()],
      suggestionIdempotency: [...context.suggestionIdempotency.entries()],
      reads: context.repository.reads,
      saves: context.repository.saves,
    });
    const result = await context.service.executeWithArtifactPatch(context.confirm());
    expect(result).toMatchObject({ ok: false, error: { code: 'SUGGESTION_CONFLICT' } });
    expect({
      artifact: context.repository.current,
      suggestion: context.suggestions.get('suggestion-1'),
      patchIdempotency: [...context.patchIdempotency.entries()],
      suggestionIdempotency: [...context.suggestionIdempotency.entries()],
      reads: context.repository.reads,
      saves: context.repository.saves,
    }).toEqual(before);
    expect(context.repository.current.lineage).toHaveLength(0);
  });
});
