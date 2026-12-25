import type { ProductPalPersistenceV1 } from '@vibeproductpal/contracts';
import {
  type RequirementCoverage,
  createProject,
  sha256CanonicalJson,
  type JsonValue,
  type ProductProject,
} from '@vibeproductpal/domain';

export interface CanonicalProjectRecord {
  readonly project: ProductProject;
  readonly artifacts: Readonly<Record<string, JsonValue>>;
  readonly history: readonly JsonValue[];
  readonly productPal?: ProductPalPersistenceV1;
  readonly pendingArchitectureProposal?: PendingArchitectureProposal;
  /** Durable command receipts. They are part of the complete record, not workspace UI state. */
  readonly commandReceipts?: readonly CanonicalCommandReceipt[];
  /**
   * How this project appears in the person's own list of projects.
   *
   * It is deliberately not part of the domain project: renaming a project or
   * putting it away changes nothing the arenas depend on, and must not advance
   * a canonical revision the way a product decision does. It travels with the
   * record so every host stores it the one way it already stores everything.
   */
  readonly library?: ProjectLibraryEntry;
  /** What the last checks found, so the answer survives a reload. One per check. */
  readonly checkReceipts?: readonly CheckReceipt[];
  /**
   * When someone last asked for the app to stop, in milliseconds. Every server can read it, also
   * before the project has a sandbox, so a start that is under way anywhere gives up.
   */
  readonly appStoppedAt?: number;
}

/** One finished check, bound to the exact source and plan it was about. */
export interface CheckReceipt {
  readonly task: string;
  readonly ok: boolean;
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly finishedAt: string;
  readonly sourceFingerprint: string;
  readonly specFingerprint: string | null;
  readonly requirements?: RequirementCoverage;
}

export interface PendingArchitectureProposal {
  readonly id: string;
  readonly principalSubject: string;
  readonly sourceFingerprint: string;
  readonly draft: JsonValue;
  readonly prospective: JsonValue;
  readonly proposedAt: string;
  /** The message it was made for. Nobody has seen it before the next one. */
  readonly instructionId?: string;
}

export interface ProjectLibraryEntry {
  /** The name the person gave this project, or absent while it is unnamed. */
  readonly name?: string;
  /** When the person put this project away, or absent while it is active. */
  readonly archivedAt?: string;
}

export interface CanonicalCommandReceipt {
  readonly idempotencyKey: string;
  readonly fingerprint: string;
  readonly result: JsonValue;
}

export type ProjectRepositoryErrorCode =
  | 'NOT_FOUND'
  | 'INVALID_DATA'
  | 'CONFLICT'
  | 'STORAGE_FAILURE'
  | 'UNSAFE_PATH';

export interface ProjectRepositoryFailure {
  readonly code: ProjectRepositoryErrorCode;
  readonly message: string;
}

export type ProjectRepositoryResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ProjectRepositoryFailure };

export interface ProjectRepositoryPersistOptions {
  /** The canonical row revision observed before the mutation started. */
  readonly expectedRevision: number;
  /** The canonical fingerprint observed beside `expectedRevision`. */
  readonly expectedFingerprint: string;
  /** The complete record observed before a same-revision persistence operation. */
  readonly expectedCanonicalRecord?: CanonicalProjectRecord;
}

/** The persistence port for the canonical project aggregate. */
export interface ProjectRepository {
  readonly read: (
    projectId: string,
  ) => Promise<ProjectRepositoryResult<CanonicalProjectRecord | null>>;
  readonly persist: (
    record: CanonicalProjectRecord,
    options?: ProjectRepositoryPersistOptions,
  ) => Promise<ProjectRepositoryResult<true>>;
}

export type CanonicalProjectFailureStage = 'project' | 'revision' | 'persistence';
export type CanonicalProjectFailureCode =
  | 'PROJECT_MISMATCH'
  | 'EXPECTED_REVISION_MISMATCH'
  | 'PROJECT_NOT_FOUND'
  | 'STALE_BASE_REVISION'
  | 'STALE_BASE_FINGERPRINT'
  | 'STALE_PROJECT_REVISION'
  | 'REVISION_ADVANCE_INVALID'
  | 'SAME_REVISION_CONFLICT'
  | 'REPOSITORY_FAILURE';

export interface CanonicalProjectFailure {
  readonly code: CanonicalProjectFailureCode;
  readonly stage: CanonicalProjectFailureStage;
  readonly message: string;
}

export type CanonicalProjectResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: CanonicalProjectFailure };

export interface CanonicalProjectCommitInput {
  readonly projectId: string;
  readonly project: ProductProject;
  readonly artifacts: Readonly<Record<string, JsonValue>>;
  readonly history: readonly JsonValue[];
  readonly baseRevision: number;
  readonly baseFingerprint: string;
  readonly expectedRevision: number;
  readonly commandReceipt?: CanonicalCommandReceipt;
  readonly consumeArchitectureProposalId?: string;
}

export interface CanonicalProjectCommit {
  readonly record: CanonicalProjectRecord;
  readonly canonicalRevision: number;
  readonly changed: boolean;
}

export interface CanonicalProjectServiceOptions {
  readonly now: () => string;
  readonly createProductPal: (projectId: string) => ProductPalPersistenceV1;
}

const success = <T>(value: T): CanonicalProjectResult<T> => ({ ok: true, value });
const failure = <T = never>(
  stage: CanonicalProjectFailureStage,
  code: CanonicalProjectFailureCode,
  message: string,
): CanonicalProjectResult<T> => ({ ok: false, error: { code, stage, message } });

const repositoryFailure = <T>(error: ProjectRepositoryFailure): CanonicalProjectResult<T> =>
  error.code === 'CONFLICT'
    ? failure('revision', 'STALE_PROJECT_REVISION', 'The canonical project changed concurrently.')
    : failure('persistence', 'REPOSITORY_FAILURE', error.message);

/**
 * Fingerprints the same canonical boundary used by the desktop bridge.
 * Product Pal memory is intentionally excluded: it is persisted with the
 * record, but it does not participate in renderer snapshot CAS.
 */
export const canonicalProjectFingerprint = (record: CanonicalProjectRecord): string => {
  const result = sha256CanonicalJson({
    project: record.project,
    artifacts: record.artifacts,
    history: record.history,
  });
  return result.ok ? result.value : '';
};

/** Fingerprints the complete durable record, including Product Pal memory. */
export const canonicalProjectRecordFingerprint = (record: CanonicalProjectRecord): string => {
  const result = sha256CanonicalJson(record);
  return result.ok ? result.value : '';
};

const defaultRecord = (
  projectId: string,
  options: CanonicalProjectServiceOptions,
): CanonicalProjectRecord => ({
  project: createProject(projectId, options.now()),
  artifacts: { brainstorm: null, system: null, design: null, product: null },
  history: [],
  productPal: options.createProductPal(projectId),
});

export class CanonicalProjectService {
  public constructor(
    private readonly repository: ProjectRepository,
    private readonly options: CanonicalProjectServiceOptions,
  ) {}

  /** Creates an unpersisted canonical aggregate for an atomic owner bootstrap. */
  public create(projectId: string): CanonicalProjectRecord {
    return defaultRecord(projectId, this.options);
  }

  public async read(
    projectId: string,
  ): Promise<CanonicalProjectResult<CanonicalProjectRecord | null>> {
    try {
      const result = await this.repository.read(projectId);
      return result.ok ? success(result.value) : repositoryFailure(result.error);
    } catch {
      return failure(
        'persistence',
        'REPOSITORY_FAILURE',
        'The canonical project repository could not be read.',
      );
    }
  }

  public async open(projectId: string): Promise<CanonicalProjectResult<CanonicalProjectRecord>> {
    const loaded = await this.read(projectId);
    if (!loaded.ok) return loaded;
    if (loaded.value !== null) {
      if (loaded.value.productPal !== undefined) return success(loaded.value);
      const hydrated = {
        ...loaded.value,
        productPal: this.options.createProductPal(projectId),
      };
      try {
        const migrated = await this.repository.persist(hydrated, {
          expectedRevision: loaded.value.project.revision,
          expectedFingerprint: canonicalProjectFingerprint(loaded.value),
          expectedCanonicalRecord: loaded.value,
        });
        return migrated.ok ? success(hydrated) : repositoryFailure(migrated.error);
      } catch {
        return failure(
          'persistence',
          'REPOSITORY_FAILURE',
          'The canonical project migration could not be persisted.',
        );
      }
    }

    const created = defaultRecord(projectId, this.options);
    try {
      const persisted = await this.repository.persist(created);
      return persisted.ok ? success(created) : repositoryFailure(persisted.error);
    } catch {
      return failure(
        'persistence',
        'REPOSITORY_FAILURE',
        'The new canonical project could not be persisted.',
      );
    }
  }

  public async commit(
    input: CanonicalProjectCommitInput,
  ): Promise<CanonicalProjectResult<CanonicalProjectCommit>> {
    if (input.projectId !== input.project.projectId)
      return failure(
        'project',
        'PROJECT_MISMATCH',
        'The commit project does not match its payload.',
      );
    if (input.expectedRevision !== input.project.revision)
      return failure(
        'revision',
        'EXPECTED_REVISION_MISMATCH',
        'The commit expected revision does not match its payload.',
      );

    const loaded = await this.read(input.projectId);
    if (!loaded.ok) return loaded;
    if (loaded.value === null)
      return failure('project', 'PROJECT_NOT_FOUND', 'The project does not exist.');
    const current = loaded.value;

    if (input.baseRevision !== current.project.revision)
      return failure('revision', 'STALE_BASE_REVISION', 'The commit base revision is stale.');
    if (input.baseFingerprint !== canonicalProjectFingerprint(current))
      return failure('revision', 'STALE_BASE_FINGERPRINT', 'The commit base record is stale.');
    if (current.project.revision > input.project.revision)
      return failure(
        'revision',
        'STALE_PROJECT_REVISION',
        'The commit contains a stale project revision.',
      );

    if (
      input.consumeArchitectureProposalId !== undefined &&
      current.pendingArchitectureProposal?.id !== input.consumeArchitectureProposalId
    )
      return failure(
        'revision',
        'STALE_PROJECT_REVISION',
        'The pending architecture proposal changed.',
      );
    const existingReceipt =
      input.commandReceipt === undefined
        ? undefined
        : current.commandReceipts?.find(
            (receipt) => receipt.idempotencyKey === input.commandReceipt?.idempotencyKey,
          );
    if (
      existingReceipt !== undefined &&
      input.commandReceipt !== undefined &&
      existingReceipt.fingerprint !== input.commandReceipt.fingerprint
    )
      return failure(
        'revision',
        'SAME_REVISION_CONFLICT',
        'The idempotency key already names a different command.',
      );
    const commandReceipts =
      input.commandReceipt === undefined || existingReceipt !== undefined
        ? current.commandReceipts
        : [...(current.commandReceipts ?? []), input.commandReceipt];
    const record: CanonicalProjectRecord = {
      project: input.project,
      artifacts: input.artifacts,
      history: input.history,
      productPal: current.productPal ?? this.options.createProductPal(input.projectId),
      ...(input.consumeArchitectureProposalId !== undefined ||
      current.pendingArchitectureProposal === undefined
        ? {}
        : {
            pendingArchitectureProposal: current.pendingArchitectureProposal,
          }),
      ...(current.library === undefined ? {} : { library: current.library }),
      ...(current.checkReceipts === undefined ? {} : { checkReceipts: current.checkReceipts }),
      ...(current.appStoppedAt === undefined ? {} : { appStoppedAt: current.appStoppedAt }),
      ...(commandReceipts === undefined ? {} : { commandReceipts }),
    };
    if (current.project.revision === input.project.revision) {
      const currentRecord: CanonicalProjectRecord = {
        ...current,
        productPal: current.productPal ?? this.options.createProductPal(input.projectId),
      };
      const currentFingerprint = canonicalProjectFingerprint(currentRecord);
      const requestFingerprint = canonicalProjectFingerprint(record);
      if (
        currentFingerprint === '' ||
        requestFingerprint === '' ||
        currentFingerprint !== requestFingerprint
      )
        return failure(
          'revision',
          'SAME_REVISION_CONFLICT',
          'The commit conflicts with the current project revision.',
        );
      return success({
        record: currentRecord,
        canonicalRevision: current.project.revision,
        changed: false,
      });
    }
    if (input.project.revision !== current.project.revision + 1)
      return failure(
        'revision',
        'REVISION_ADVANCE_INVALID',
        'The commit must advance the canonical revision exactly once.',
      );

    try {
      const persisted = await this.repository.persist(record, {
        expectedRevision: current.project.revision,
        expectedFingerprint: canonicalProjectFingerprint(current),
        expectedCanonicalRecord: current,
      });
      if (!persisted.ok) return repositoryFailure(persisted.error);
      return success({
        record,
        canonicalRevision: record.project.revision,
        changed: true,
      });
    } catch {
      return failure(
        'persistence',
        'REPOSITORY_FAILURE',
        'The canonical project mutation could not be persisted.',
      );
    }
  }

  public async updateProductPal(
    projectId: string,
    update: (value: ProductPalPersistenceV1) => ProductPalPersistenceV1,
  ): Promise<CanonicalProjectResult<CanonicalProjectRecord>> {
    return this.updateMetadata(projectId, (current) => ({
      ...current,
      productPal: update(current.productPal ?? this.options.createProductPal(projectId)),
    }));
  }

  public async updateArchitectureProposal(
    projectId: string,
    update: (record: CanonicalProjectRecord) => PendingArchitectureProposal | undefined,
  ): Promise<CanonicalProjectResult<CanonicalProjectRecord>> {
    return this.updateMetadata(projectId, (current) => {
      const proposal = update(current);
      const { pendingArchitectureProposal: _previous, ...record } = current;
      return proposal === undefined ? record : { ...record, pendingArchitectureProposal: proposal };
    });
  }

  public async recordCheck(
    projectId: string,
    receipt: CheckReceipt,
  ): Promise<CanonicalProjectResult<CanonicalProjectRecord>> {
    return this.updateMetadata(projectId, (current) => ({
      ...current,
      checkReceipts: [
        ...(current.checkReceipts ?? []).filter(({ task }) => task !== receipt.task),
        receipt,
      ],
    }));
  }

  public async recordAppStop(
    projectId: string,
    at: number,
  ): Promise<CanonicalProjectResult<CanonicalProjectRecord>> {
    return this.updateMetadata(projectId, (current) => ({
      ...current,
      appStoppedAt: Math.max(at, current.appStoppedAt ?? 0),
    }));
  }

  private async updateMetadata(
    projectId: string,
    update: (record: CanonicalProjectRecord) => CanonicalProjectRecord,
  ): Promise<CanonicalProjectResult<CanonicalProjectRecord>> {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const loaded = await this.read(projectId);
      if (!loaded.ok) return loaded;
      if (loaded.value === null)
        return failure('project', 'PROJECT_NOT_FOUND', 'The project does not exist.');
      const current = loaded.value;
      let next: CanonicalProjectRecord;
      try {
        next = update(current);
      } catch {
        return failure(
          'revision',
          'STALE_PROJECT_REVISION',
          'The project changed before the update could be saved.',
        );
      }
      try {
        const persisted = await this.repository.persist(next, {
          expectedRevision: current.project.revision,
          expectedFingerprint: canonicalProjectFingerprint(current),
          expectedCanonicalRecord: current,
        });
        if (persisted.ok) return success(next);
        if (persisted.error.code !== 'CONFLICT') return repositoryFailure(persisted.error);
      } catch {
        return failure(
          'persistence',
          'REPOSITORY_FAILURE',
          'Product Pal memory could not be persisted.',
        );
      }
    }
    return failure(
      'revision',
      'STALE_PROJECT_REVISION',
      'Product Pal memory changed concurrently and could not be reconciled.',
    );
  }
}
