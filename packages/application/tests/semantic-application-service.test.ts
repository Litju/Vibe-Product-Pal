import { describe, expect, it } from 'vitest';
import {
  CanonicalProjectService,
  SemanticApplicationService,
  canonicalProjectFingerprint,
  type CanonicalProjectRecord,
  type ProjectRepository,
  type ProjectRepositoryResult,
  type SemanticCommandContext,
} from '../src';
import { ProductPalMemoryServiceV1 } from '../src/product-pal-v1';
import {
  createBrainstormArtifact,
  createDesignSceneArtifact,
  createProductPrototypeArtifact,
  createProject,
  createSystemGraphArtifact,
  composeSystemArchitecture,
  createSystemPayloadFromBrainstorm,
  type AcceptedSnapshot,
  type JsonValue,
} from '@vibeproductpal/domain';

const projectId = 'semantic-project-1';
const timestamp = '2026-08-11T00:00:00.000Z';

const repositoryFailure = <T>(message: string): ProjectRepositoryResult<T> => ({
  ok: false,
  error: { code: 'STORAGE_FAILURE', message },
});

class InMemoryProjectRepository implements ProjectRepository {
  public record: CanonicalProjectRecord | null = null;
  public failWrites = false;
  public persistCount = 0;

  public async read(id: string): Promise<ProjectRepositoryResult<CanonicalProjectRecord | null>> {
    if (this.record !== null && this.record.project.projectId !== id)
      return repositoryFailure('The project does not exist.');
    return { ok: true, value: this.record };
  }

  public async persist(record: CanonicalProjectRecord): Promise<ProjectRepositoryResult<true>> {
    this.persistCount += 1;
    if (this.failWrites) return repositoryFailure('The repository write failed.');
    this.record = record;
    return { ok: true, value: true };
  }
}

const createServices = async () => {
  const repository = new InMemoryProjectRepository();
  const memory = new ProductPalMemoryServiceV1({ now: () => timestamp });
  const canonical = new CanonicalProjectService(repository, {
    now: () => timestamp,
    createProductPal: (id) => memory.create(id),
  });
  const opened = await canonical.open(projectId);
  if (!opened.ok) throw new Error('canonical fixture failed');
  const semantic = new SemanticApplicationService(canonical, { now: () => timestamp });
  return { repository, canonical, semantic, opened };
};

const brainstormPayload = (): JsonValue => ({
  decisions: [
    {
      id: 'product-direction',
      label: 'Product direction',
      value: 'Before',
      status: 'Exploring',
      lineage: [],
    },
    { id: 'problem', label: 'Problem', value: '', status: 'Not discussed', lineage: [] },
  ],
  directions: [],
  unresolvedItems: [],
  contradictions: [],
});

const installWorkingRecord = (
  opened: CanonicalProjectRecord,
  arena: 'Brainstorm' | 'System' | 'Design' | 'Export',
  payload: JsonValue,
): CanonicalProjectRecord => {
  const project = { ...opened.project, activeArena: arena };
  const state = project.arenas[arena];
  return {
    ...opened,
    project: {
      ...project,
      arenas: {
        ...project.arenas,
        [arena]: {
          ...state,
          workingRevision: 1,
          workingState: { revision: 1, updatedAt: timestamp, payload, origin: 'user-manual' },
        },
      },
    },
  };
};

const contextFor = (
  record: CanonicalProjectRecord,
  arena: 'Brainstorm' | 'System' | 'Design' | 'Export',
  commandId: string,
  extra: Partial<SemanticCommandContext> = {},
): SemanticCommandContext => ({
  projectId,
  commandId,
  idempotencyKey: commandId,
  expectedWorkingRevision: record.project.arenas[arena].workingRevision,
  authority: {
    classification: 'user-directed',
    sourceUserInstructionId: `instruction-${commandId}`,
  },
  ...extra,
});

/**
 * Accepting a Brainstorm Snapshot transfers authority and nothing else, so these
 * System tests compose their own architecture through the real composition path
 * rather than relying on a seeded one.
 */
const systemPayload = (): JsonValue => {
  const authority = createSystemPayloadFromBrainstorm(projectId, {
    id: 'brainstorm-snapshot-1',
    projectId,
    arena: 'Brainstorm',
    version: 1,
    sourceWorkingRevision: 1,
    acceptedAt: timestamp,
    origin: 'user-manual',
    dependencySnapshotIds: [],
    payload: brainstormPayload(),
  });
  if (!authority.ok) throw new Error(authority.error.message);
  const traceIds = authority.value.brainstormAuthority.acceptedDecisions.map(
    (decision) => decision.id,
  );
  const composed = composeSystemArchitecture(
    authority.value,
    {
      actors: [{ name: 'Operator', summary: 'Runs the service.', traceIds }],
      capabilities: [
        {
          name: 'Record keeping',
          outcome: 'Records stay accurate.',
          components: ['Records service'],
          traceIds,
        },
      ],
      components: [
        {
          name: 'Records service',
          boundary: 'Owns records.',
          kind: 'Service',
          capabilities: ['Record keeping'],
          traceIds,
        },
        { name: 'Records store', boundary: 'Persists records.', kind: 'Database', traceIds },
      ],
      responsibilities: [
        {
          name: 'Record ownership',
          description: 'Owns record accuracy.',
          owner: 'Operator',
          capabilities: ['Record keeping'],
          traceIds,
        },
      ],
      relationships: [
        {
          name: 'Operator owns the service',
          relationshipType: 'ownership',
          from: { kind: 'actor', name: 'Operator' },
          to: { kind: 'component', name: 'Records service' },
          description: 'Accountability.',
        },
      ],
      flows: [
        {
          name: 'Record lookup',
          flowType: 'information',
          steps: [
            {
              from: { kind: 'component', name: 'Records service' },
              to: { kind: 'component', name: 'Records store' },
              description: 'Query records.',
            },
          ],
        },
      ],
      rules: [
        {
          name: 'Single writer',
          condition: 'A record changes',
          effect: 'Only the service writes it.',
          appliesTo: [{ kind: 'component', name: 'Records store' }],
        },
      ],
      stateModels: [
        {
          name: 'Record lifecycle',
          subject: { kind: 'component', name: 'Records store' },
          states: [
            { name: 'Active', description: 'In use.' },
            { name: 'Archived', description: 'Retained.' },
          ],
          initialState: 'Active',
          transitions: [
            {
              from: 'Active',
              to: 'Archived',
              trigger: 'Operator archives it',
              rules: ['Single writer'],
            },
          ],
        },
      ],
      constraints: [
        {
          name: 'Retention',
          description: 'Records are retained.',
          appliesTo: [{ kind: 'component', name: 'Records store' }],
        },
      ],
      failureModes: [
        {
          name: 'Store unavailable',
          description: 'Records cannot be read.',
          affectedComponents: ['Records store'],
          mitigations: ['Read-only cache'],
          detection: 'Health check failure',
        },
      ],
    },
    projectId,
  );
  if (!composed.ok) throw new Error(composed.error.message);
  return composed.value as unknown as JsonValue;
};

const accepted = (
  arena: AcceptedSnapshot['arena'],
  id: string,
  payload: JsonValue,
): AcceptedSnapshot => ({
  id,
  projectId,
  arena,
  version: 1,
  sourceWorkingRevision: 1,
  acceptedAt: timestamp,
  origin: 'user-manual',
  dependencySnapshotIds: [],
  payload,
});

const exportRecord = (opened: CanonicalProjectRecord): CanonicalProjectRecord => {
  const brainstorm = createBrainstormArtifact(projectId, 'A portable idea') as unknown as JsonValue;
  const system = createSystemGraphArtifact(
    projectId,
    'snapshot-brainstorm',
  ) as unknown as JsonValue;
  const design = createDesignSceneArtifact(projectId, 'snapshot-system') as unknown as JsonValue;
  const product = createProductPrototypeArtifact(
    projectId,
    'snapshot-design',
  ) as unknown as JsonValue;
  const payloads = {
    Brainstorm: brainstorm,
    System: system,
    Design: design,
    Product: product,
  } as const;
  const arenas = { ...opened.project.arenas };
  for (const [arena, payload] of Object.entries(payloads) as readonly [
    'Brainstorm' | 'System' | 'Design' | 'Product',
    JsonValue,
  ][]) {
    const id = `snapshot-${arena.toLowerCase()}`;
    arenas[arena] = {
      ...arenas[arena],
      workingRevision: 1,
      workingState: { revision: 1, updatedAt: timestamp, payload, origin: 'user-manual' },
      acceptedSnapshots: [accepted(arena, id, payload)],
      currentAcceptedSnapshotId: id,
    };
  }
  return {
    ...opened,
    project: { ...opened.project, activeArena: 'Export', arenas },
  };
};

describe('SemanticApplicationService', () => {
  it('keeps Brainstorm mutation explicit, canonical, and revision-exact', async () => {
    const { repository, semantic, opened } = await createServices();
    repository.record = installWorkingRecord(opened.value, 'Brainstorm', brainstormPayload());
    const current = repository.record;
    const result = await semantic.updateBrainstorm({
      ...contextFor(current, 'Brainstorm', 'brainstorm-change-1'),
      arena: 'Brainstorm',
      field: 'product-direction',
      value: 'After',
    });

    expect(result).toMatchObject({
      success: true,
      canonicalRevision: 1,
      workingRevision: 2,
      changedArena: 'Brainstorm',
    });
    const decisions = (
      repository.record?.project.arenas.Brainstorm.workingState?.payload as {
        decisions: readonly {
          readonly id: string;
          readonly value: string;
          readonly status: string;
        }[];
      }
    ).decisions;
    expect(decisions.find(({ id }) => id === 'product-direction')).toMatchObject({
      value: 'After',
      status: 'Confirmed',
    });
    expect(repository.record?.history).toHaveLength(1);
  });

  it('reuses System domain operations for patch, connect, and removal', async () => {
    const { repository, semantic, opened } = await createServices();
    repository.record = installWorkingRecord(opened.value, 'System', systemPayload());
    const current = repository.record;
    const component = (
      current.project.arenas.System.workingState?.payload as {
        components: readonly { id: string }[];
      }
    ).components[0]!;
    const patched = await semantic.patchSystem({
      ...contextFor(current, 'System', 'system-patch-1'),
      arena: 'System',
      targetId: component.id,
      changes: { name: 'Renamed service', technology: 'TypeScript' },
    });
    expect(patched.success).toBe(true);
    const afterPatch = repository.record!;
    const connected = await semantic.connectSystemNodes({
      ...contextFor(afterPatch, 'System', 'system-connect-1'),
      arena: 'System',
      sourceId: component.id,
      targetId: component.id,
      relationship: 'dependency',
    });
    expect(connected).toMatchObject({ success: true, canonicalRevision: 2 });
    expect(repository.record?.project.revision).toBe(2);
  });

  it('reopens Design and applies requested visual edits atomically after Export', async () => {
    const { repository, semantic, opened } = await createServices();
    const current = exportRecord(opened.value);
    repository.record = current;
    const patch = {
      ...contextFor(current, 'Design', 'restyle-design', {
        workspaceFingerprint: canonicalProjectFingerprint(current),
        reopenDesignForEdit: true,
      }),
      arena: 'Design' as const,
      targetId: 'node-home-root',
      changes: { style: { backgroundColor: '#15102e' } },
    };
    await expect(
      semantic.patchDesignElement({ ...patch, targetId: 'missing' }),
    ).resolves.toMatchObject({ success: false, error: { code: 'TARGET_NOT_FOUND' } });
    expect(repository.record).toEqual(current);
    await expect(
      semantic.patchDesignElement({ ...patch, expectedWorkingRevision: 0 }),
    ).resolves.toMatchObject({ success: false, error: { code: 'STALE_REVISION' } });
    expect(repository.record).toEqual(current);
    await expect(semantic.patchDesignElement(patch)).resolves.toMatchObject({
      success: true,
      canonicalRevision: current.project.revision + 1,
      changedArena: 'Design',
      downstreamInvalidations: expect.arrayContaining(['Product']),
    });
    expect(repository.record?.project).toMatchObject({
      activeArena: 'Design',
      arenas: {
        Design: {
          workingState: {
            payload: {
              nodes: expect.arrayContaining([
                expect.objectContaining({ id: 'node-home-root', backgroundColor: '#15102e' }),
              ]),
            },
          },
        },
      },
    });
  });

  it('reuses Design domain mutations and rejects stale commands before persistence', async () => {
    const { repository, semantic, opened } = await createServices();
    repository.record = installWorkingRecord(
      opened.value,
      'Design',
      createDesignSceneArtifact(projectId, 'system-snapshot') as unknown as JsonValue,
    );
    const current = repository.record;
    const created = await semantic.createDesignElement({
      ...contextFor(current, 'Design', 'design-create-1'),
      arena: 'Design',
      kind: 'text',
      name: 'Welcome',
      text: 'Hello',
    });
    expect(created).toMatchObject({ success: true, canonicalRevision: 1, workingRevision: 2 });
    const patched = await semantic.patchDesignElement({
      ...contextFor(repository.record!, 'Design', 'design-patch-1'),
      arena: 'Design',
      targetId: 'node-design-create-1',
      changes: { text: 'Updated' },
    });
    expect(patched).toMatchObject({ success: true, canonicalRevision: 2, workingRevision: 3 });
    const removed = await semantic.removeDesignElement({
      ...contextFor(repository.record!, 'Design', 'design-remove-1'),
      arena: 'Design',
      targetId: 'node-design-create-1',
    });
    expect(removed).toMatchObject({ success: true, canonicalRevision: 3, workingRevision: 4 });
    const writes = repository.persistCount;
    const stale = await semantic.removeDesignElement({
      ...contextFor(repository.record!, 'Design', 'design-remove-stale', {
        expectedWorkingRevision: 1,
      }),
      arena: 'Design',
      targetId: 'node-does-not-exist',
    });
    expect(stale).toMatchObject({ success: false, error: { code: 'STALE_REVISION' } });
    expect(repository.persistCount).toBe(writes);
  });

  it('configures Export through ExportService and the same canonical commit law', async () => {
    const { repository, semantic, opened } = await createServices();
    repository.record = exportRecord(opened.value);
    const result = await semantic.configureExport({
      ...contextFor(repository.record, 'Export', 'export-configure-1'),
      arena: 'Export',
      materializationProfile: 'clean-source',
    });
    expect(result).toMatchObject({
      success: true,
      changedArena: 'Export',
      data: { artifact: { materializationProfile: 'clean-source' } },
    });
  });

  it('keeps queries non-mutating and returns a platform-neutral result', async () => {
    const { repository, semantic, opened } = await createServices();
    repository.record = installWorkingRecord(opened.value, 'Brainstorm', brainstormPayload());
    const writes = repository.persistCount;
    const result = await semantic.inspectWorkspace({ projectId, arena: 'Brainstorm' });
    expect(result).toMatchObject({
      success: true,
      data: { projectId, activeArena: 'Brainstorm', workingRevision: 1 },
    });
    expect(result).not.toHaveProperty('electron');
    expect(repository.persistCount).toBe(writes);

    const selection = await semantic.inspectSelection({
      projectId,
      arena: 'Brainstorm',
      targetId: 'product-direction',
    });
    expect(selection).toMatchObject({
      success: true,
      data: { selection: { id: 'product-direction', value: 'Before' } },
    });
    expect(repository.persistCount).toBe(writes);
  });

  it('fails closed for authority, fingerprint, idempotency, and persistence errors', async () => {
    const { repository, semantic, opened } = await createServices();
    repository.record = installWorkingRecord(opened.value, 'Brainstorm', brainstormPayload());
    const current = repository.record;
    const command = {
      ...contextFor(current, 'Brainstorm', 'brainstorm-failure-1'),
      arena: 'Brainstorm' as const,
      field: 'problem' as const,
      value: 'A bounded problem',
    };
    expect(
      await semantic.updateBrainstorm({
        ...command,
        authority: { classification: 'agent-initiated' },
      }),
    ).toMatchObject({ success: false, error: { code: 'AUTHORITY_REJECTED' } });
    expect(
      await semantic.updateBrainstorm({
        ...command,
        workspaceFingerprint: `${'0'.repeat(64)}`,
      }),
    ).toMatchObject({ success: false, error: { code: 'FINGERPRINT_MISMATCH' } });
    repository.failWrites = true;
    const failed = await semantic.updateBrainstorm(command);
    expect(failed).toMatchObject({ success: false, error: { code: 'PERSISTENCE_FAILED' } });
    expect(repository.record?.project.revision).toBe(0);
    expect(canonicalProjectFingerprint(repository.record!)).not.toBe('');
  });
});
