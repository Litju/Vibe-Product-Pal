import { describe, expect, it } from 'vitest';
import { createProject } from '@vibeproductpal/domain';
import type {
  CanonicalProjectRecord,
  ProjectAuthorityRepository,
  ProjectRepository,
  ProjectRepositoryPersistOptions,
  ProjectRepositoryResult,
  ProjectRole,
} from '../src/index';
import { ProjectDirectoryService, projectDisplayName, summarizeProject } from '../src/index';

/**
 * The person's own projects, decided in one place.
 *
 * These assertions are about identity and reach: what a project is called, who
 * may change that, and what may never happen by accident. Storage is a map here
 * because every host implements the same two ports behind it.
 */
const CREATED_AT = '2026-01-01T00:00:00.000Z';

const withBrief = (
  record: CanonicalProjectRecord,
  decisions: readonly { readonly id: string; readonly value: string }[],
): CanonicalProjectRecord => ({
  ...record,
  project: {
    ...record.project,
    arenas: {
      ...record.project.arenas,
      Brainstorm: {
        ...record.project.arenas.Brainstorm,
        workingRevision: 1,
        workingState: {
          revision: 1,
          updatedAt: CREATED_AT,
          origin: 'user-manual',
          payload: { decisions },
        },
      },
    },
  },
});

const recordFor = (projectId: string): CanonicalProjectRecord => ({
  project: createProject(projectId, CREATED_AT),
  artifacts: {},
  history: [],
});

class MemoryDirectory implements ProjectRepository, ProjectAuthorityRepository {
  public readonly records = new Map<string, CanonicalProjectRecord>();
  public readonly roles = new Map<string, ProjectRole>();

  public read = async (
    projectId: string,
  ): Promise<ProjectRepositoryResult<CanonicalProjectRecord | null>> => ({
    ok: true,
    value: this.records.get(projectId) ?? null,
  });

  public persist = async (
    record: CanonicalProjectRecord,
    options?: ProjectRepositoryPersistOptions,
  ): Promise<ProjectRepositoryResult<true>> => {
    const stored = this.records.get(record.project.projectId);
    if (stored !== options?.expectedCanonicalRecord)
      return { ok: false, error: { code: 'CONFLICT', message: 'The project changed.' } };
    this.records.set(record.project.projectId, record);
    return { ok: true, value: true };
  };

  public createProjectWithOwner = async (
    record: CanonicalProjectRecord,
    ownerSubject: string,
  ): Promise<ProjectRepositoryResult<true>> => {
    this.records.set(record.project.projectId, record);
    this.roles.set(`${record.project.projectId}|${ownerSubject}`, 'owner');
    return { ok: true, value: true };
  };

  public projectRole = async (projectId: string, userSubject: string) =>
    this.roles.get(`${projectId}|${userSubject}`) ?? null;

  public listProjects = async (userSubject: string) =>
    [...this.roles.keys()]
      .filter((key) => key.endsWith(`|${userSubject}`))
      .map((key) => key.slice(0, key.lastIndexOf('|')));

  public deleteProject = async (projectId: string): Promise<ProjectRepositoryResult<true>> => {
    this.records.delete(projectId);
    for (const key of [...this.roles.keys()])
      if (key.startsWith(`${projectId}|`)) this.roles.delete(key);
    return { ok: true, value: true };
  };
}

const owner = { subject: 'person-1' };

const seeded = () => {
  const repository = new MemoryDirectory();
  const service = new ProjectDirectoryService(repository, {
    now: () => '2026-08-20T12:00:00.000Z',
  });
  return { repository, service };
};

describe('project directory', () => {
  it('calls a project what the person wrote, never what the system minted', () => {
    const untouched = recordFor('project-8f3c9a');
    expect(projectDisplayName(untouched)).toEqual({ name: 'Untitled project', untitled: true });

    const briefed = withBrief(untouched, [
      { id: 'product-direction', value: 'A shared route log for climbing partners.' },
      { id: 'problem', value: 'Route notes get lost between sessions.' },
    ]);
    expect(projectDisplayName(briefed)).toEqual({
      name: 'A shared route log for climbing partners.',
      untitled: false,
    });

    // An explicit name outranks the brief, and the brief becomes the subtitle.
    const named = { ...briefed, library: { name: 'Belay Log' } };
    expect(projectDisplayName(named).name).toBe('Belay Log');
    expect(summarizeProject(named, 'owner').description).toBe(
      'A shared route log for climbing partners.',
    );
    expect(summarizeProject(briefed, 'owner').description).toBe(
      'Route notes get lost between sessions.',
    );
  });

  it('summarizes the stage and the moment a project was last touched', () => {
    const record = recordFor('project-1');
    const summary = summarizeProject(record, 'owner');
    expect(summary).toMatchObject({
      projectId: 'project-1',
      stage: record.project.activeArena,
      createdAt: CREATED_AT,
      archivedAt: null,
      role: 'owner',
    });
  });

  it('lists only the person own projects, most recently touched first', async () => {
    const { repository, service } = seeded();
    await repository.createProjectWithOwner(recordFor('project-older'), owner.subject);
    await repository.createProjectWithOwner(recordFor('project-newer'), owner.subject);
    await repository.createProjectWithOwner(recordFor('project-theirs'), 'person-2');
    repository.records.set('project-newer', {
      ...repository.records.get('project-newer')!,
      project: {
        ...repository.records.get('project-newer')!.project,
        updatedAt: '2026-08-19T00:00:00.000Z',
      },
    });

    const listed = await service.listFor(owner);
    expect(listed.map((project) => project.projectId)).toEqual(['project-newer', 'project-older']);
  });

  it('renames a project without advancing a canonical revision', async () => {
    const { repository, service } = seeded();
    await repository.createProjectWithOwner(recordFor('project-1'), owner.subject);
    const before = repository.records.get('project-1')!.project.revision;

    const renamed = await service.rename('project-1', owner, '  Belay   Log  ');
    expect(renamed.ok && renamed.value.name).toBe('Belay Log');
    // Naming is not a product decision; nothing downstream of an arena moves.
    expect(repository.records.get('project-1')!.project.revision).toBe(before);
    expect(repository.records.get('project-1')!.library?.name).toBe('Belay Log');
  });

  it('refuses an empty or oversized name', async () => {
    const { repository, service } = seeded();
    await repository.createProjectWithOwner(recordFor('project-1'), owner.subject);

    expect(await service.rename('project-1', owner, '   ')).toMatchObject({
      ok: false,
      error: { code: 'INVALID_NAME' },
    });
    expect(await service.rename('project-1', owner, 'x'.repeat(81))).toMatchObject({
      ok: false,
      error: { code: 'INVALID_NAME' },
    });
  });

  it('archives a project and brings it back without losing anything', async () => {
    const { repository, service } = seeded();
    await repository.createProjectWithOwner(recordFor('project-1'), owner.subject);

    const archived = await service.setArchived('project-1', owner, true);
    expect(archived.ok && archived.value.archivedAt).toBe('2026-08-20T12:00:00.000Z');
    expect(repository.records.has('project-1')).toBe(true);

    const restored = await service.setArchived('project-1', owner, false);
    expect(restored.ok && restored.value.archivedAt).toBeNull();
    expect(repository.records.get('project-1')!.library?.archivedAt).toBeUndefined();
  });

  it('reconciles a rename and archival of the same project without losing either change', async () => {
    const { repository, service } = seeded();
    await repository.createProjectWithOwner(recordFor('project-1'), owner.subject);
    const results = await Promise.all([
      service.rename('project-1', owner, 'Belay Log'),
      service.setArchived('project-1', owner, true),
    ]);
    expect(results.every((result) => result.ok)).toBe(true);
    expect(repository.records.get('project-1')?.library).toEqual({
      name: 'Belay Log',
      archivedAt: '2026-08-20T12:00:00.000Z',
    });
  });

  it('deletes a project only for its owner, and never for a stranger', async () => {
    const { repository, service } = seeded();
    await repository.createProjectWithOwner(recordFor('project-1'), owner.subject);
    repository.roles.set('project-1|person-2', 'editor');

    expect(await service.delete('project-1', { subject: 'person-3' })).toMatchObject({
      ok: false,
      error: { code: 'PROJECT_NOT_FOUND' },
    });
    expect(await service.delete('project-1', { subject: 'person-2' })).toMatchObject({
      ok: false,
      error: { code: 'PROJECT_FORBIDDEN' },
    });
    expect(repository.records.has('project-1')).toBe(true);

    expect(await service.delete('project-1', owner)).toEqual({ ok: true, value: true });
    expect(repository.records.has('project-1')).toBe(false);
    expect(await service.listFor(owner)).toEqual([]);
  });

  it('refuses to rename or archive a project the person cannot reach', async () => {
    const { service } = seeded();
    expect(await service.rename('project-missing', owner, 'Anything')).toMatchObject({
      ok: false,
      error: { code: 'PROJECT_NOT_FOUND' },
    });
    expect(await service.setArchived('project-missing', owner, true)).toMatchObject({
      ok: false,
      error: { code: 'PROJECT_NOT_FOUND' },
    });
  });

  it('refuses a viewer the ability to rename', async () => {
    const { repository, service } = seeded();
    await repository.createProjectWithOwner(recordFor('project-1'), owner.subject);
    repository.roles.set('project-1|person-viewer', 'viewer');

    expect(await service.rename('project-1', { subject: 'person-viewer' }, 'Theirs')).toMatchObject(
      {
        ok: false,
        error: { code: 'PROJECT_FORBIDDEN' },
      },
    );
  });
});
