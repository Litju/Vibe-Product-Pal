export const ARENAS = ['Brainstorm', 'System', 'Design', 'Product', 'Export'] as const;

export type Arena = (typeof ARENAS)[number];
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  | JsonPrimitive
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };
export type WorkingChangeOrigin =
  | 'user-manual'
  | 'user-directed-agent'
  | 'agent-initiated-approved';

export interface WorkingFieldTarget {
  readonly type: 'working-field';
  readonly field: string;
}

export interface SetWorkingFieldOperation {
  readonly type: 'set-working-field';
  readonly target: WorkingFieldTarget;
  readonly value: JsonValue;
}

export type WorkingOperation = SetWorkingFieldOperation;

export interface WorkingChangeLineage {
  readonly changeId: string;
  readonly origin: WorkingChangeOrigin;
  readonly operation: WorkingOperation;
  readonly instructionReference?: string;
  readonly proposalId?: string;
}
export type DownstreamStatus =
  | 'current'
  | 'requires-review'
  | 'partially-invalidated'
  | 'invalidated';

export interface WorkingRevision {
  readonly revision: number;
  readonly updatedAt: string;
  readonly payload: JsonValue;
  readonly origin: WorkingChangeOrigin;
  readonly lineage?: WorkingChangeLineage;
}

export interface AcceptedSnapshot {
  readonly id: string;
  readonly projectId: string;
  readonly arena: Arena;
  readonly version: number;
  readonly sourceWorkingRevision: number;
  readonly acceptedAt: string;
  readonly payload: JsonValue;
  readonly origin: WorkingChangeOrigin;
  readonly dependencySnapshotIds: readonly string[];
}

export interface ArenaAuthorityState {
  readonly arena: Arena;
  readonly workingRevision: number;
  readonly workingState: WorkingRevision | null;
  readonly acceptedSnapshots: readonly AcceptedSnapshot[];
  readonly currentAcceptedSnapshotId?: string;
  readonly dependencySnapshotIds: readonly string[];
  readonly downstreamStatus: DownstreamStatus;
}

export interface ProductProject {
  readonly projectId: string;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly activeArena: Arena;
  readonly arenas: Readonly<{ [A in Arena]: ArenaAuthorityState }>;
}

export type DomainErrorCode =
  | 'PROJECT_MISMATCH'
  | 'ARENA_LOCKED'
  | 'ARENA_MISMATCH'
  | 'STALE_WORKING_REVISION'
  | 'INVALID_WORKING_STATE'
  | 'INVALID_LINEAGE_ORIGIN'
  | 'INVALID_WORKING_OPERATION'
  | 'WORKING_STATE_REQUIRED'
  | 'PREDECESSOR_NOT_ACCEPTED'
  | 'INVALID_ARENA_TRANSITION'
  | 'INVALID_ARENA_REOPEN'
  | 'FINAL_ARENA'
  | 'SNAPSHOT_ID_CONFLICT';

export interface DomainError {
  readonly code: DomainErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number>>;
}

export type DomainResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: DomainError };

export interface ProjectMutation {
  readonly project: ProductProject;
  readonly changed: boolean;
}

export interface SnapshotMutation extends ProjectMutation {
  readonly snapshot: AcceptedSnapshot;
}

const ok = <T>(value: T): DomainResult<T> => ({ ok: true, value });
const fail = (
  code: DomainErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number>>,
): DomainResult<never> => ({
  ok: false,
  error: { code, message, ...(details === undefined ? {} : { details }) },
});

export const canonicalize = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`)
    .join(',')}}`;
};

const deepFreeze = <T>(value: T): T => {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested);
  }
  return value;
};

const cloneJson = (value: JsonValue): JsonValue => {
  if (Array.isArray(value)) return value.map(cloneJson);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, cloneJson(nested)]),
    );
  }
  return value;
};

export const isJsonValue = (
  value: unknown,
  ancestors = new WeakSet<object>(),
): value is JsonValue => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || ancestors.has(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return false;
  ancestors.add(value);
  const valid = Array.isArray(value)
    ? value.every((item) => isJsonValue(item, ancestors))
    : Object.values(value as Record<string, unknown>).every((item) => isJsonValue(item, ancestors));
  ancestors.delete(value);
  return valid;
};

export const isArena = (value: unknown): value is Arena =>
  typeof value === 'string' && (ARENAS as readonly string[]).includes(value);

export const isWorkingChangeOrigin = (value: unknown): value is WorkingChangeOrigin =>
  value === 'user-manual' ||
  value === 'user-directed-agent' ||
  value === 'agent-initiated-approved';

export const arenaIndex = (arena: Arena): number => ARENAS.indexOf(arena);
export const predecessorArena = (arena: Arena): Arena | null =>
  arenaIndex(arena) === 0 ? null : ARENAS[arenaIndex(arena) - 1]!;
export const successorArena = (arena: Arena): Arena | null =>
  arenaIndex(arena) === ARENAS.length - 1 ? null : ARENAS[arenaIndex(arena) + 1]!;

const emptyArena = (arena: Arena): ArenaAuthorityState => ({
  arena,
  workingRevision: 0,
  workingState: null,
  acceptedSnapshots: [],
  dependencySnapshotIds: [],
  downstreamStatus: 'current',
});

export const createProject = (projectId: string, now: string): ProductProject =>
  deepFreeze({
    projectId,
    revision: 0,
    createdAt: now,
    updatedAt: now,
    activeArena: 'Brainstorm',
    arenas: {
      Brainstorm: emptyArena('Brainstorm'),
      System: emptyArena('System'),
      Design: emptyArena('Design'),
      Product: emptyArena('Product'),
      Export: emptyArena('Export'),
    },
  });

const ensureProject = (project: ProductProject, projectId: string): DomainResult<ProductProject> =>
  project.projectId === projectId
    ? ok(project)
    : fail('PROJECT_MISMATCH', 'The command targets a different project.', {
        expectedProjectId: project.projectId,
        actualProjectId: projectId,
      });

const replaceArena = (
  project: ProductProject,
  state: ArenaAuthorityState,
  now: string,
): ProductProject =>
  deepFreeze({
    ...project,
    revision: project.revision + 1,
    updatedAt: now,
    arenas: { ...project.arenas, [state.arena]: state },
  });

export const currentAcceptedSnapshot = (
  project: ProductProject,
  arena: Arena,
): AcceptedSnapshot | null => {
  const state = project.arenas[arena];
  if (state.currentAcceptedSnapshotId === undefined) return null;
  return state.acceptedSnapshots.find(({ id }) => id === state.currentAcceptedSnapshotId) ?? null;
};

export const isWorkingOperation = (value: unknown): value is WorkingOperation => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const operation = value as Record<string, unknown>;
  if (
    operation.type !== 'set-working-field' ||
    operation.target === null ||
    typeof operation.target !== 'object' ||
    Array.isArray(operation.target) ||
    !isJsonValue(operation.value)
  )
    return false;
  const target = operation.target as Record<string, unknown>;
  return (
    Object.keys(operation).every((key) => ['type', 'target', 'value'].includes(key)) &&
    Object.keys(target).every((key) => ['type', 'field'].includes(key)) &&
    target.type === 'working-field' &&
    typeof target.field === 'string' &&
    /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(target.field)
  );
};

export const applyWorkingOperation = (
  project: ProductProject,
  projectId: string,
  arena: Arena,
  expectedWorkingRevision: number,
  operation: unknown,
  lineage: Omit<WorkingChangeLineage, 'operation'>,
  now: string,
): DomainResult<ProjectMutation> => {
  if (!isWorkingOperation(operation))
    return fail(
      'INVALID_WORKING_OPERATION',
      'Only a valid non-destructive set-working-field operation is supported.',
    );
  const current = project.arenas[arena]?.workingState?.payload;
  if (
    current !== undefined &&
    (current === null || typeof current !== 'object' || Array.isArray(current))
  )
    return fail('INVALID_WORKING_STATE', 'Working-field operations require object working state.');
  const payload =
    arena === 'System' && operation.target.field === 'system'
      ? operation.value
      : {
          ...((current ?? {}) as Readonly<Record<string, JsonValue>>),
          [operation.target.field]: operation.value,
        };
  const result = editArenaWorking(
    project,
    projectId,
    arena,
    payload,
    expectedWorkingRevision,
    lineage.origin,
    now,
  );
  if (!result.ok) return result;
  const state = result.value.project.arenas[arena];
  const workingState = deepFreeze({
    ...state.workingState!,
    lineage: deepFreeze({
      ...lineage,
      operation: deepFreeze({
        type: operation.type,
        target: { ...operation.target },
        value: cloneJson(operation.value),
      }),
    }),
  });
  return ok({
    changed: true,
    project: deepFreeze({
      ...result.value.project,
      arenas: {
        ...result.value.project.arenas,
        [arena]: { ...state, workingState },
      },
    }),
  });
};

export const editArenaWorking = (
  project: ProductProject,
  projectId: string,
  arena: Arena,
  payload: unknown,
  expectedWorkingRevision: number,
  origin: WorkingChangeOrigin,
  now: string,
): DomainResult<ProjectMutation> => {
  const identity = ensureProject(project, projectId);
  if (!identity.ok) return identity;
  if (arena !== project.activeArena)
    return fail('ARENA_LOCKED', 'Only the active arena may be edited.', {
      activeArena: project.activeArena,
      requestedArena: arena,
    });
  const state = project.arenas[arena];
  if (state.workingRevision !== expectedWorkingRevision)
    return fail('STALE_WORKING_REVISION', 'The working revision is stale.', {
      expectedWorkingRevision,
      actualWorkingRevision: state.workingRevision,
    });
  if (!isWorkingChangeOrigin(origin))
    return fail('INVALID_LINEAGE_ORIGIN', 'A recognized working-change origin is required.');
  if (!isJsonValue(payload))
    return fail('INVALID_WORKING_STATE', 'Working state must be finite, acyclic JSON data.');
  const nextRevision = state.workingRevision + 1;
  const workingState: WorkingRevision = deepFreeze({
    revision: nextRevision,
    updatedAt: now,
    payload: deepFreeze(cloneJson(payload)),
    origin,
  });
  const nextState: ArenaAuthorityState = {
    ...state,
    workingRevision: nextRevision,
    workingState,
  };
  return ok({ project: replaceArena(project, nextState, now), changed: true });
};

const snapshotIdExists = (project: ProductProject, snapshotId: string): boolean =>
  ARENAS.some((arena) =>
    project.arenas[arena].acceptedSnapshots.some(({ id }) => id === snapshotId),
  );

const markDownstreamForReview = (
  arenas: ProductProject['arenas'],
  upstream: Arena,
): ProductProject['arenas'] => {
  const next = { ...arenas };
  for (const arena of ARENAS.slice(arenaIndex(upstream) + 1)) {
    const state = next[arena];
    if (state.workingState !== null || state.acceptedSnapshots.length > 0) {
      next[arena] = { ...state, downstreamStatus: 'requires-review' };
    }
  }
  return next;
};

export const acceptArenaSnapshot = (
  project: ProductProject,
  projectId: string,
  arena: Arena,
  expectedWorkingRevision: number,
  snapshotId: string,
  now: string,
): DomainResult<SnapshotMutation> => {
  const identity = ensureProject(project, projectId);
  if (!identity.ok) return identity;
  if (arena !== project.activeArena)
    return fail('ARENA_LOCKED', 'Only the active arena may be accepted.', {
      activeArena: project.activeArena,
      requestedArena: arena,
    });
  const state = project.arenas[arena];
  if (state.workingRevision !== expectedWorkingRevision)
    return fail('STALE_WORKING_REVISION', 'The working revision is stale.', {
      expectedWorkingRevision,
      actualWorkingRevision: state.workingRevision,
    });
  if (state.workingState === null)
    return fail('WORKING_STATE_REQUIRED', 'A working revision is required before acceptance.', {
      arena,
    });
  const existing = currentAcceptedSnapshot(project, arena);
  if (existing?.sourceWorkingRevision === state.workingRevision)
    return ok({ project, snapshot: existing, changed: false });
  const predecessor = predecessorArena(arena);
  const predecessorSnapshot =
    predecessor === null ? null : currentAcceptedSnapshot(project, predecessor);
  if (predecessor !== null && predecessorSnapshot === null)
    return fail(
      'PREDECESSOR_NOT_ACCEPTED',
      'The predecessor arena must have an accepted snapshot.',
      {
        arena,
        predecessor,
      },
    );
  if (snapshotIdExists(project, snapshotId))
    return fail('SNAPSHOT_ID_CONFLICT', 'The snapshot ID already exists.', { snapshotId });
  const dependencySnapshotIds = predecessorSnapshot === null ? [] : [predecessorSnapshot.id];
  const snapshot: AcceptedSnapshot = deepFreeze({
    id: snapshotId,
    projectId,
    arena,
    version: state.acceptedSnapshots.length + 1,
    sourceWorkingRevision: state.workingRevision,
    acceptedAt: now,
    payload: deepFreeze(cloneJson(state.workingState.payload)),
    origin: state.workingState.origin,
    dependencySnapshotIds,
  });
  const nextState: ArenaAuthorityState = {
    ...state,
    acceptedSnapshots: [...state.acceptedSnapshots, snapshot],
    currentAcceptedSnapshotId: snapshot.id,
    dependencySnapshotIds,
    downstreamStatus: 'current',
  };
  let arenas = { ...project.arenas, [arena]: nextState };
  if (existing !== null && canonicalize(existing.payload) !== canonicalize(snapshot.payload)) {
    arenas = markDownstreamForReview(arenas, arena);
  }
  return ok({
    project: deepFreeze({
      ...project,
      revision: project.revision + 1,
      updatedAt: now,
      arenas,
    }),
    snapshot,
    changed: true,
  });
};

export const advanceArena = (
  project: ProductProject,
  projectId: string,
  from: Arena,
  to: Arena,
  predecessorSnapshotId: string,
  now: string,
): DomainResult<ProjectMutation> => {
  const identity = ensureProject(project, projectId);
  if (!identity.ok) return identity;
  if (from !== project.activeArena)
    return fail('ARENA_MISMATCH', 'The transition must start from the active arena.', {
      activeArena: project.activeArena,
      from,
    });
  const expected = successorArena(from);
  if (expected === null) return fail('FINAL_ARENA', 'Export is the final arena.');
  if (to !== expected)
    return fail('INVALID_ARENA_TRANSITION', 'Arena progression is forward by exactly one step.', {
      from,
      to,
      expected,
    });
  const accepted = currentAcceptedSnapshot(project, from);
  if (
    accepted === null ||
    accepted.id !== predecessorSnapshotId ||
    accepted.sourceWorkingRevision !== project.arenas[from].workingRevision
  )
    return fail(
      'PREDECESSOR_NOT_ACCEPTED',
      'The current working revision must be accepted by the referenced predecessor snapshot.',
      { from },
    );
  return ok({
    project: deepFreeze({
      ...project,
      revision: project.revision + 1,
      updatedAt: now,
      activeArena: to,
    }),
    changed: true,
  });
};

export const reopenArena = (
  project: ProductProject,
  projectId: string,
  from: Arena,
  to: Arena,
  now: string,
): DomainResult<ProjectMutation> => {
  const identity = ensureProject(project, projectId);
  if (!identity.ok) return identity;
  if (from !== project.activeArena)
    return fail('ARENA_MISMATCH', 'The reopen must start from the active arena.', {
      activeArena: project.activeArena,
      from,
    });
  if (arenaIndex(to) >= arenaIndex(from))
    return fail('INVALID_ARENA_REOPEN', 'Only an earlier arena may be reopened.', { from, to });
  return ok({
    project: deepFreeze({
      ...project,
      revision: project.revision + 1,
      updatedAt: now,
      activeArena: to,
      arenas: markDownstreamForReview(project.arenas, to),
    }),
    changed: true,
  });
};
