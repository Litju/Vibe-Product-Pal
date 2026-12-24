import type {
  CanonicalProjectRecord,
  ProjectLibraryEntry,
  ProjectRepository,
} from './canonical-project-service';
import { canonicalProjectFingerprint } from './canonical-project-service';
import type {
  AuthenticatedPrincipal,
  ProjectAuthorityRepository,
  ProjectRole,
} from './project-authority';
import type { Arena, JsonValue } from '@vibeproductpal/domain';

/**
 * A project as it appears in the person's own list of projects.
 *
 * Everything here answers a question someone actually asks when looking at
 * their work: what is this, how far did it get, when did I last touch it. The
 * project id is present because the product needs it to open the project, never
 * because it is the project's identity.
 */
export interface ProjectSummary {
  readonly projectId: string;
  /** What to call this project. Never an id. */
  readonly name: string;
  /** True while the person has not named it and no direction has been written. */
  readonly untitled: boolean;
  /** One line about what the product is, when the brief says. */
  readonly description: string | null;
  /** The step the project is on. */
  readonly stage: Arena;
  readonly updatedAt: string;
  readonly createdAt: string;
  readonly archivedAt: string | null;
  readonly role: ProjectRole;
}

const MAXIMUM_NAME_LENGTH = 80;
const MAXIMUM_DESCRIPTION_LENGTH = 160;

const truncate = (value: string, limit: number): string =>
  value.length > limit ? `${value.slice(0, limit - 1).trimEnd()}…` : value;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** A single-line, bounded reading of free text a person wrote. */
const oneLine = (value: unknown, limit: number): string | null => {
  if (typeof value !== 'string') return null;
  const collapsed = value.replace(/\s+/gu, ' ').trim();
  return collapsed.length === 0 ? null : truncate(collapsed, limit);
};

const brainstormDecision = (record: CanonicalProjectRecord, id: string): string | null => {
  const payload: JsonValue | undefined = record.project.arenas.Brainstorm.workingState?.payload;
  if (!isRecord(payload) || !Array.isArray(payload.decisions)) return null;
  for (const decision of payload.decisions) {
    if (isRecord(decision) && decision.id === id) return oneLine(decision.value, 4_000);
  }
  return null;
};

/**
 * What to call a project, in the order a person would expect.
 *
 * The name they typed wins. Failing that, the product direction they wrote is
 * the truest name the project has. Failing both, the project is honestly
 * untitled -- which is a better answer than a generated identifier.
 */
export const projectDisplayName = (
  record: CanonicalProjectRecord,
): { readonly name: string; readonly untitled: boolean } => {
  const given = oneLine(record.library?.name, MAXIMUM_NAME_LENGTH);
  if (given !== null) return { name: given, untitled: false };
  const direction = brainstormDecision(record, 'product-direction');
  if (direction !== null)
    return { name: truncate(direction, MAXIMUM_NAME_LENGTH), untitled: false };
  return { name: 'Untitled project', untitled: true };
};

export const projectDescription = (record: CanonicalProjectRecord): string | null => {
  const direction = brainstormDecision(record, 'product-direction');
  const given = oneLine(record.library?.name, MAXIMUM_NAME_LENGTH);
  // When the direction is already serving as the name, showing it again below
  // is noise; the problem it solves is the more useful second line.
  if (given === null && direction !== null) {
    const problem = brainstormDecision(record, 'problem');
    return problem === null ? null : truncate(problem, MAXIMUM_DESCRIPTION_LENGTH);
  }
  const candidate = direction ?? brainstormDecision(record, 'problem');
  return candidate === null ? null : truncate(candidate, MAXIMUM_DESCRIPTION_LENGTH);
};

export const summarizeProject = (
  record: CanonicalProjectRecord,
  role: ProjectRole,
): ProjectSummary => {
  const { name, untitled } = projectDisplayName(record);
  return {
    projectId: record.project.projectId,
    name,
    untitled,
    description: projectDescription(record),
    stage: record.project.activeArena,
    updatedAt: record.project.updatedAt,
    createdAt: record.project.createdAt,
    archivedAt: record.library?.archivedAt ?? null,
    role,
  };
};

export type ProjectDirectoryErrorCode =
  | 'PROJECT_NOT_FOUND'
  | 'PROJECT_FORBIDDEN'
  | 'INVALID_NAME'
  | 'REPOSITORY_FAILURE';

export interface ProjectDirectoryFailure {
  readonly code: ProjectDirectoryErrorCode;
  readonly message: string;
}

export type ProjectDirectoryResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ProjectDirectoryFailure };

const fail = <T>(code: ProjectDirectoryErrorCode, message: string): ProjectDirectoryResult<T> => ({
  ok: false,
  error: { code, message },
});

/**
 * The person's own projects, and the few things they can do to one from
 * outside it: name it, put it away, bring it back, or delete it.
 *
 * None of these are product decisions, so none of them advance an arena or a
 * canonical revision the way a brief or a design change does. They are written
 * beside the record, through the same repository every host already uses, so
 * both hosts agree about what a project is called without either keeping a list
 * of its own.
 */
export class ProjectDirectoryService {
  public constructor(
    private readonly repository: ProjectRepository & ProjectAuthorityRepository,
    private readonly options: { readonly now: () => string } = {
      now: () => new Date().toISOString(),
    },
  ) {}

  public listFor = async (
    principal: AuthenticatedPrincipal,
  ): Promise<readonly ProjectSummary[]> => {
    if (principal.subject.trim().length === 0) return [];
    const projectIds = await this.repository.listProjects(principal.subject);
    const summaries: ProjectSummary[] = [];
    for (const projectId of projectIds) {
      const read = await this.repository.read(projectId);
      if (!read.ok || read.value === null) continue;
      const role = await this.repository.projectRole(projectId, principal.subject);
      if (role === null) continue;
      summaries.push(summarizeProject(read.value, role));
    }
    // Most recently touched first: the project someone is working on is the one
    // they are most likely to be looking for.
    return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  };

  public rename = async (
    projectId: string,
    principal: AuthenticatedPrincipal,
    name: string,
  ): Promise<ProjectDirectoryResult<ProjectSummary>> => {
    const trimmed = name.replace(/\s+/gu, ' ').trim();
    if (trimmed.length === 0) return fail('INVALID_NAME', 'A project name is required.');
    if (trimmed.length > MAXIMUM_NAME_LENGTH)
      return fail('INVALID_NAME', `A project name is at most ${MAXIMUM_NAME_LENGTH} characters.`);
    return this.updateLibrary(projectId, principal, (current) => ({ ...current, name: trimmed }));
  };

  public setArchived = async (
    projectId: string,
    principal: AuthenticatedPrincipal,
    archived: boolean,
  ): Promise<ProjectDirectoryResult<ProjectSummary>> =>
    this.updateLibrary(projectId, principal, (current) => {
      if (!archived) {
        const { archivedAt: _removed, ...rest } = current;
        return rest;
      }
      return { ...current, archivedAt: this.options.now() };
    });

  /** Null when this person may delete the project, otherwise why not. */
  public mayDelete = async (
    projectId: string,
    principal: AuthenticatedPrincipal,
  ): Promise<ProjectDirectoryResult<never> | null> => {
    const role = await this.repository.projectRole(projectId, principal.subject);
    if (role === null) return fail('PROJECT_NOT_FOUND', 'That project could not be found.');
    if (role !== 'owner')
      return fail('PROJECT_FORBIDDEN', 'Only the project owner can delete a project.');
    return null;
  };

  public delete = async (
    projectId: string,
    principal: AuthenticatedPrincipal,
  ): Promise<ProjectDirectoryResult<true>> => {
    const refused = await this.mayDelete(projectId, principal);
    if (refused !== null) return refused;
    const deleted = await this.repository.deleteProject(projectId);
    return deleted.ok
      ? { ok: true, value: true }
      : fail('REPOSITORY_FAILURE', deleted.error.message);
  };

  private updateLibrary = async (
    projectId: string,
    principal: AuthenticatedPrincipal,
    change: (current: ProjectLibraryEntry) => ProjectLibraryEntry,
  ): Promise<ProjectDirectoryResult<ProjectSummary>> => {
    const role = await this.repository.projectRole(projectId, principal.subject);
    if (role === null) return fail('PROJECT_NOT_FOUND', 'That project could not be found.');
    if (role === 'viewer') return fail('PROJECT_FORBIDDEN', 'An editor or owner role is required.');
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const read = await this.repository.read(projectId);
      if (!read.ok) return fail('REPOSITORY_FAILURE', read.error.message);
      if (read.value === null) return fail('PROJECT_NOT_FOUND', 'That project could not be found.');
      const record = read.value;
      const updated = { ...record, library: change(record.library ?? {}) };
      // Compare the complete record without advancing the product revision.
      const persisted = await this.repository.persist(updated, {
        expectedRevision: record.project.revision,
        expectedFingerprint: canonicalProjectFingerprint(record),
        expectedCanonicalRecord: record,
      });
      if (persisted.ok) return { ok: true, value: summarizeProject(updated, role) };
      if (persisted.error.code !== 'CONFLICT')
        return fail('REPOSITORY_FAILURE', persisted.error.message);
    }
    return fail('REPOSITORY_FAILURE', 'The project changed concurrently. Try again.');
  };
}
