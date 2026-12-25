import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  acceptArenaSnapshot,
  advanceArena,
  BRIEF_LINE_IDS,
  applyDiscoveryChanges,
  applySystemOperation,
  createProject,
  editArenaWorking,
  reopenArena,
  sha256Text,
  systemPayloadAsJson,
  type Arena,
  type DiscoveryStamp,
  type JsonValue,
  type ProductDiscovery,
  type ProductProject,
  type ProductPrototypeArtifactV1,
  type SystemArchitectureDraft,
  type SystemPayloadV1,
} from '@vibeproductpal/domain';
import { parseProductPrototypeArtifact } from '@vibeproductpal/contracts';
import {
  CanonicalProjectService,
  SemanticApplicationService,
  type CanonicalProjectRecord,
  type ProjectRepository,
  type ProjectRepositoryResult,
} from '../src';
import { ProductPalMemoryServiceV1 } from '../src/product-pal-v1';

const projectId = 'fullstack-lifecycle';
const now = '2026-12-21T00:00:00.000Z';

class InMemoryRepository implements ProjectRepository {
  public record: CanonicalProjectRecord | null = null;
  public async read(): Promise<ProjectRepositoryResult<CanonicalProjectRecord | null>> {
    return { ok: true, value: this.record };
  }
  public async persist(record: CanonicalProjectRecord): Promise<ProjectRepositoryResult<true>> {
    this.record = record;
    return { ok: true, value: true };
  }
}

const must = <T>(result: { readonly ok: true; readonly value: T } | { readonly ok: false }): T => {
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.value;
};

const decision = (id: string, label: string, value: string) => ({
  id,
  label,
  value,
  status: 'Confirmed',
  lineage: [],
});

type Entity = NonNullable<SystemArchitectureDraft['dataModel']>['entities'][number];
const draft = (withNotes: boolean, more: readonly Entity[] = []): SystemArchitectureDraft => ({
  actors: [{ name: 'Office manager', summary: 'Runs the rooms.', traceIds: ['primary-user'] }],
  components: [
    { name: 'Web app', boundary: 'Screens.', kind: 'Client', traceIds: ['core-use-cases'] },
    { name: 'API', boundary: 'Rules.', kind: 'API', traceIds: ['core-use-cases'] },
    { name: 'Database', boundary: 'Rows.', kind: 'Database', traceIds: ['core-use-cases'] },
  ],
  dataModel: {
    entities: [
      ...more,
      {
        name: 'room',
        plural: 'rooms',
        label: 'Room',
        description: 'A bookable room.',
        operations: ['list', 'read', 'create', 'update', 'delete'],
        fields: [
          {
            name: 'name',
            label: 'Name',
            type: 'text',
            required: true,
            unique: true,
            maxLength: 60,
          },
          {
            name: 'capacity',
            label: 'Capacity',
            type: 'integer',
            required: true,
            min: 1,
            max: 200,
          },
          ...(withNotes
            ? [{ name: 'floor', label: 'Floor', type: 'integer' as const, required: false }]
            : []),
        ],
        invariants: [],
        traceIds: ['core-use-cases'],
      },
      {
        name: 'booking',
        plural: 'bookings',
        label: 'Booking',
        description: 'A reservation.',
        operations: ['list', 'read', 'create', 'update', 'delete'],
        fields: [
          {
            name: 'room_id',
            label: 'Room',
            type: 'reference',
            required: true,
            references: 'room',
            onDelete: 'restrict',
          },
          { name: 'title', label: 'Title', type: 'text', required: true, maxLength: 80 },
          { name: 'starts_at', label: 'Starts at', type: 'datetime', required: true },
          { name: 'ends_at', label: 'Ends at', type: 'datetime', required: true },
          {
            name: 'status',
            label: 'Status',
            type: 'enum',
            required: true,
            values: ['held', 'confirmed', 'cancelled'],
            defaultValue: 'held',
          },
        ],
        invariants: [
          {
            kind: 'ordered',
            id: 'range',
            left: 'starts_at',
            right: 'ends_at',
            message: 'A booking must end after it starts.',
          },
          {
            kind: 'no-overlap',
            id: 'free',
            start: 'starts_at',
            end: 'ends_at',
            scope: ['room_id'],
            ignoreWhen: { field: 'status', values: ['cancelled'] },
            message: 'That room is already booked then.',
          },
          {
            kind: 'transitions',
            id: 'flow',
            field: 'status',
            initial: 'held',
            allowed: [
              { from: 'held', to: 'confirmed' },
              { from: 'held', to: 'cancelled' },
              { from: 'confirmed', to: 'cancelled' },
            ],
            message: 'That status change is not allowed.',
          },
        ],
        traceIds: ['core-use-cases'],
      },
    ],
  },
});

const accept = (project: ProductProject, arena: Arena, id: string): ProductProject =>
  must(
    acceptArenaSnapshot(project, projectId, arena, project.arenas[arena].workingRevision, id, now),
  ).project;

const edit = (project: ProductProject, arena: Arena, payload: JsonValue): ProductProject =>
  must(
    editArenaWorking(
      project,
      projectId,
      arena,
      payload,
      project.arenas[arena].workingRevision,
      'user-directed-agent',
      now,
    ),
  ).project;

const compose = (
  project: ProductProject,
  withNotes: boolean,
  changeId: string,
  more: readonly Entity[] = [],
): ProductProject => {
  const composed = must(
    applySystemOperation(
      project.arenas.System.workingState!.payload,
      { type: 'compose-system-architecture', draft: draft(withNotes, more) },
      {
        projectId,
        changeId,
        revision: project.arenas.System.workingRevision,
        origin: 'user-directed-agent',
        at: now,
      },
    ),
  ) as SystemPayloadV1;
  return edit(project, 'System', systemPayloadAsJson(composed));
};

const setup = async (discovery?: ProductDiscovery, more?: Entity) => {
  const repository = new InMemoryRepository();
  const memory = new ProductPalMemoryServiceV1({ now: () => now });
  const canonical = new CanonicalProjectService(repository, {
    now: () => now,
    createProductPal: (id) => memory.create(id),
  });
  must(await canonical.open(projectId));
  const semantic = new SemanticApplicationService(canonical, { now: () => now });
  const begin = (
    project: ProductProject,
    from: Arena,
    to: 'System' | 'Design' | 'Product',
    snapshotId: string,
  ) => {
    const advanced = must(advanceArena(project, projectId, from, to, snapshotId, now)).project;
    if (advanced.arenas[to].workingState !== null) return advanced;
    const started = semantic.prepareArenaStart(advanced, to, now);
    if (!started.ok) throw new Error(started.error.message);
    return started.project;
  };
  let project = createProject(projectId, now);
  project = edit(project, 'Brainstorm', {
    decisions: [
      decision('product-direction', 'Direction', 'Roomly books meeting rooms without clashes.'),
      decision('primary-user', 'User', 'Office managers.'),
      decision('core-use-cases', 'Use cases', 'Add rooms and book them.'),
    ],
    directions: [],
    unresolvedItems: [],
    contradictions: [],
    ...(discovery === undefined ? {} : { discovery: discovery as unknown as JsonValue }),
  });
  project = begin(accept(project, 'Brainstorm', 'b-1'), 'Brainstorm', 'System', 'b-1');
  project = compose(project, false, 'change-1', more === undefined ? [] : [more]);
  project = begin(accept(project, 'System', 's-1'), 'System', 'Design', 's-1');
  project = begin(accept(project, 'Design', 'd-1'), 'Design', 'Product', 'd-1');
  const put = (next: ProductProject) => {
    repository.record = {
      ...repository.record!,
      project: { ...next, revision: next.revision + 1 },
    };
  };
  put(project);
  return { repository, semantic, begin, put };
};

const product = (repository: InMemoryRepository): ProductPrototypeArtifactV1 => {
  const parsed = parseProductPrototypeArtifact(
    repository.record!.project.arenas.Product.workingState!.payload,
  );
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value as unknown as ProductPrototypeArtifactV1;
};

const regenerate = (
  repository: InMemoryRepository,
  semantic: SemanticApplicationService,
  id: string,
) =>
  semantic.regenerateProduct({
    projectId,
    arena: 'Product',
    commandId: id,
    idempotencyKey: id,
    expectedWorkingRevision: repository.record!.project.arenas.Product.workingRevision,
    authority: { classification: 'user-directed', sourceUserInstructionId: 'message-1' },
  });

describe('a full-stack product built from its accepted upstream', () => {
  it('turns the accepted architecture and design into a real repository', async () => {
    const { repository } = await setup();
    const { source, implementation } = product(repository);
    expect(implementation).toMatchObject({
      profile: 'fullstack-hono-pglite.v1',
      upstream: { brainstormSnapshotId: 'b-1', systemSnapshotId: 's-1', designSnapshotId: 'd-1' },
    });
    const paths = new Set(source!.files.map(({ path }) => path));
    for (const path of [
      'server/app.ts',
      'server/routes/bookings.ts',
      'drizzle/0000_init.sql',
      'src/api.ts',
      'tests/api.test.ts',
      'pnpm-lock.yaml',
    ])
      expect(paths, path).toContain(path);
    // A trace that points at a missing file is worse than no trace.
    for (const trace of implementation!.traces)
      for (const path of trace.paths) expect(paths, `${trace.sourceId} -> ${path}`).toContain(path);
    for (const trace of implementation!.traces.filter(({ sourceKind }) => sourceKind === 'screen'))
      expect(trace.paths, trace.sourceId).toHaveLength(1);
  });

  it('exports deterministically, and can be written out for independent qualification', async () => {
    const { repository, semantic, put } = await setup();
    let project = accept(repository.record!.project, 'Product', 'p-1');
    project = must(advanceArena(project, projectId, 'Product', 'Export', 'p-1', now)).project;
    put(project);
    const configure = (id: string, materializationProfile: 'complete-project' | 'clean-source') =>
      semantic.configureExport({
        projectId,
        arena: 'Export',
        commandId: id,
        idempotencyKey: id,
        expectedWorkingRevision: repository.record!.project.arenas.Export.workingRevision,
        authority: { classification: 'user-directed', sourceUserInstructionId: 'message-1' },
        materializationProfile,
      });
    const first = await configure('export-1', 'complete-project');
    const second = await configure('export-2', 'complete-project');
    if (!first.success || !second.success) throw new Error(JSON.stringify([first, second]));
    expect(second.data!.files).toEqual(first.data!.files);
    expect(first.data!.files.some(({ path }) => path === 'server/index.ts')).toBe(true);
    for (const file of first.data!.files) expect(sha256Text(file.content)).toBe(file.sha256);

    const target = process.env.VPP_WRITE_GENERATED_APP;
    if (target !== undefined)
      for (const file of first.data!.files) {
        const path = join(target, file.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, file.content, 'utf8');
      }
  });

  it('takes the versioned requirements and their checks into the app and the export', async () => {
    const SAID = 'we meet every monday at the old school';
    const stamp: DiscoveryStamp = {
      authority: 'user',
      why: '',
      at: now,
      revision: 1,
      quote: SAID,
      instructionReference: 'message-1',
    };
    const { discovery } = must(
      applyDiscoveryChanges(
        undefined,
        [
          {
            type: 'add',
            kind: 'requirement',
            key: 'book',
            content: { text: 'Book a room', links: ['core-use-cases'] },
            stamp,
          },
          {
            type: 'add',
            kind: 'criterion',
            content: { text: 'A taken room is refused', links: ['book'] },
            stamp,
          },
          {
            type: 'add',
            kind: 'requirement',
            content: { text: 'Catering', scope: 'out' },
            stamp,
          },
        ],
        { lineIds: BRIEF_LINE_IDS },
      ),
    );
    const { repository, semantic, put } = await setup(discovery);
    const { implementation } = product(repository);
    expect(implementation?.requirements.at(-1)).toMatchObject({
      id: 'req-001',
      version: 1,
      criteria: [{ id: 'ac-001', text: 'A taken room is refused' }],
    });
    expect(JSON.stringify(implementation?.gaps)).not.toContain('Catering');
    let project = accept(repository.record!.project, 'Product', 'p-1');
    project = must(advanceArena(project, projectId, 'Product', 'Export', 'p-1', now)).project;
    put(project);
    const exported = await semantic.configureExport({
      projectId,
      arena: 'Export',
      commandId: 'export-1',
      idempotencyKey: 'export-1',
      expectedWorkingRevision: repository.record!.project.arenas.Export.workingRevision,
      authority: { classification: 'user-directed', sourceUserInstructionId: 'message-1' },
      materializationProfile: 'complete-project',
    });
    if (!exported.success) throw new Error(JSON.stringify(exported));
    const plan = exported.data!.files.find(({ path }) => path === '.vpp/brainstorm.json');
    const written = JSON.parse(plan!.content).discovery as ProductDiscovery;
    expect(written.items.map(({ id, content }) => [id, content])).toEqual(
      discovery.items.map(({ id, content }) => [id, content]),
    );
    // Who stands behind an item goes along. What they typed in the conversation does not.
    expect(JSON.stringify(discovery)).toContain(SAID);
    expect(plan!.content).not.toContain(SAID);
    expect(plan!.content).not.toContain('instructionReference');
  });

  it('exports an app whose own data has a quote and an authority', async () => {
    const { repository, semantic, put } = await setup(undefined, {
      name: 'saying',
      plural: 'sayings',
      label: 'Saying',
      description: 'What an authority said.',
      operations: ['list', 'read', 'create', 'update', 'delete'],
      fields: [
        { name: 'quote', label: 'Quote', type: 'text', required: true },
        { name: 'authority', label: 'Authority', type: 'text', required: true },
      ],
      invariants: [],
      traceIds: ['core-use-cases'],
      seed: [{ quote: 'Keep the park open', authority: 'The council' }],
    });
    let project = accept(repository.record!.project, 'Product', 'p-1');
    project = must(advanceArena(project, projectId, 'Product', 'Export', 'p-1', now)).project;
    put(project);
    const exported = await semantic.configureExport({
      projectId,
      arena: 'Export',
      commandId: 'export-own',
      idempotencyKey: 'export-own',
      expectedWorkingRevision: repository.record!.project.arenas.Export.workingRevision,
      authority: { classification: 'user-directed', sourceUserInstructionId: 'message-1' },
      materializationProfile: 'complete-project',
    });
    if (!exported.success) throw new Error(JSON.stringify(exported));
    const files = exported.data!.files.map(({ content }) => content).join('\n');
    expect(files).toContain('Keep the park open');
  });

  it('rebuilds what an earlier version generated from the same plan, and keeps hand edits', async () => {
    const { repository, semantic, put } = await setup();
    const change = (edit: (path: string, content: string) => object) => {
      const artifact = product(repository);
      const files = artifact.source!.files.map((file) => ({
        ...file,
        ...edit(file.path, file.content),
      }));
      const { project } = repository.record!;
      const area = project.arenas.Product;
      put({
        ...project,
        arenas: {
          ...project.arenas,
          Product: {
            ...area,
            workingState: {
              ...area.workingState!,
              payload: {
                ...artifact,
                source: { ...artifact.source!, files },
              } as unknown as JsonValue,
            },
          },
        },
      });
    };
    expect(await regenerate(repository, semantic, 'same')).toMatchObject({
      success: false,
      error: { code: 'CONFLICT' },
    });
    const { source } = product(repository);
    const errors = source!.files.find(({ path }) => path === 'server/errors.ts')!.content;
    change((path, content) =>
      path === 'server/errors.ts'
        ? { content: '// written by an earlier version\n' }
        : path === 'src/styles.css'
          ? { content: `${content}\n/* mine */\n`, origin: 'manual' }
          : {},
    );
    // Nobody knows what that version wrote of the edited file, so it is named.
    expect(await regenerate(repository, semantic, 'older')).toMatchObject({
      success: true,
      data: { conflicts: ['src/styles.css'] },
    });
    const rebuilt = new Map(product(repository).source!.files.map((file) => [file.path, file]));
    expect(rebuilt.get('server/errors.ts')!.content).toBe(errors);
    expect(rebuilt.get('src/styles.css')!.content).toContain('/* mine */');
  });

  it('follows a changed architecture without overwriting hand edits', async () => {
    const { repository, semantic, begin, put } = await setup();
    const original = product(repository);
    // A person edits one file the new architecture will change and one it will not.
    const edited = {
      ...original,
      source: {
        ...original.source!,
        files: original.source!.files.map((file) =>
          file.path === 'server/routes/rooms.ts' || file.path === 'README.md'
            ? { ...file, content: `${file.content}\n// kept by hand\n`, origin: 'manual' as const }
            : file,
        ),
      },
    };
    let project = edit(repository.record!.project, 'Product', edited as unknown as JsonValue);
    project = must(reopenArena(project, projectId, 'Product', 'System', now)).project;
    project = compose(project, true, 'change-2');
    project = accept(project, 'System', 's-2');
    project = begin(project, 'System', 'Design', 's-2');
    // The design itself did not change, so its original acceptance still stands.
    project = begin(accept(project, 'Design', 'd-2'), 'Design', 'Product', 'd-1');
    put(project);

    const result = await regenerate(repository, semantic, 'regenerate-1');
    if (!result.success) throw new Error(JSON.stringify(result));
    expect(result.data!.conflicts).toContain('server/routes/rooms.ts');
    const next = product(repository);
    const content = (path: string) =>
      next.source!.files.find((file) => file.path === path)!.content;
    expect(content('server/routes/rooms.ts')).toContain('// kept by hand');
    expect(content('README.md')).toContain('// kept by hand');
    expect(content('drizzle/0000_init.sql')).toContain('"floor"');
    expect(next.implementation!.upstream.systemSnapshotId).toBe('s-2');

    const again = await regenerate(repository, semantic, 'regenerate-2');
    expect(again).toMatchObject({ success: false, error: { code: 'CONFLICT' } });
  });

  it('has a generated test for every requirement, including navigation and forms', async () => {
    const { repository } = await setup();
    const { source, implementation } = product(repository);
    const tests = source!.files
      .filter(({ path }) => path.startsWith('tests/'))
      .map(({ content }) => content)
      .join('');
    const uncovered = implementation!.predicates.filter(({ id }) => !tests.includes(`[${id}]`));
    expect(uncovered.map(({ id }) => id)).toEqual([]);
  });

  it('regenerates untouched files even when an older generator wrote them differently', async () => {
    const { repository, semantic, begin, put } = await setup();
    const original = product(repository);
    const older = {
      ...original,
      source: {
        ...original.source!,
        files: original.source!.files.map((file) =>
          file.path === 'server/routes/rooms.ts'
            ? { ...file, content: `// written by an older version\n${file.content}` }
            : file,
        ),
      },
    };
    let project = edit(repository.record!.project, 'Product', older as unknown as JsonValue);
    project = must(reopenArena(project, projectId, 'Product', 'System', now)).project;
    project = accept(compose(project, true, 'change-3'), 'System', 's-2');
    project = begin(project, 'System', 'Design', 's-2');
    put(begin(accept(project, 'Design', 'd-2'), 'Design', 'Product', 'd-1'));
    const result = await regenerate(repository, semantic, 'regenerate-older');
    if (!result.success) throw new Error(JSON.stringify(result));
    expect(result.data!.conflicts).toEqual([]);
    expect(
      product(repository).source!.files.find(({ path }) => path === 'server/routes/rooms.ts')!
        .content,
    ).not.toContain('older version');
  });
});
