import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as listProjects, POST as createProject } from '../app/api/projects/route';
import {
  DELETE as deleteProject,
  PATCH as changeProject,
} from '../app/api/projects/[projectId]/route';
import { POST as postBrainstorm } from '../app/api/projects/[projectId]/commands/brainstorm/route';
import { serverPlatform } from '../src/server/platform';
import { resetWebDevelopmentState } from '../src/server/services';

/**
 * The Projects home, proven against the real routes.
 *
 * Whatever the browser shows on that screen has to come from here, so these
 * assertions are the contract between the two: a project a person can
 * recognise, rename, put away and delete, and an id that is never its identity.
 */
const headers = { 'x-vpp-dev-identity': 'gate3-local' };

const request = (
  url: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET',
  body?: Readonly<Record<string, unknown>>,
): NextRequest =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const params = (projectId: string) => ({ params: Promise.resolve({ projectId }) });

type Summary = {
  readonly projectId: string;
  readonly name: string;
  readonly untitled: boolean;
  readonly description: string | null;
  readonly stage: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly role: string;
};

const entries = async (): Promise<readonly Summary[]> => {
  const response = await listProjects(request('/api/projects'));
  expect(response.status).toBe(200);
  return (await response.json()).entries as readonly Summary[];
};

const newProject = async (): Promise<string> => {
  const created = await createProject(request('/api/projects', 'POST', {}));
  expect(created.status).toBe(201);
  return (await created.json()).project.projectId as string;
};

describe('projects directory routes', () => {
  beforeEach(() => resetWebDevelopmentState());

  it('PROJECT_CREATE mints a project and lists it as the person own', async () => {
    const projectId = await newProject();
    const listed = await entries();

    expect(listed.map((entry) => entry.projectId)).toContain(projectId);
    const created = listed.find((entry) => entry.projectId === projectId)!;
    expect(created).toMatchObject({ untitled: true, name: 'Untitled project', role: 'owner' });
    expect(created.stage).toBe('Brainstorm');
  });

  it('HUMAN_PROJECT_IDENTITY answers with the direction the person wrote', async () => {
    const projectId = await newProject();
    const written = await postBrainstorm(
      request(`/api/projects/${projectId}/commands/brainstorm`, 'POST', {
        field: 'product-direction',
        value: 'A shared route log for climbing partners.',
        expectedWorkingRevision: 1,
      }),
      params(projectId),
    );
    expect(written.status).toBe(200);

    const listed = await entries();
    const summary = listed.find((entry) => entry.projectId === projectId)!;
    expect(summary.name).toBe('A shared route log for climbing partners.');
    expect(summary.untitled).toBe(false);
  });

  it('PROJECT_RENAME keeps the name the person chose, over the brief', async () => {
    const projectId = await newProject();
    const renamed = await changeProject(
      request(`/api/projects/${projectId}`, 'PATCH', { name: 'Belay Log' }),
      params(projectId),
    );

    expect(renamed.status).toBe(200);
    expect((await renamed.json()).project.name).toBe('Belay Log');
    const summary = (await entries()).find((entry) => entry.projectId === projectId)!;
    expect(summary.name).toBe('Belay Log');
  });

  it('refuses a nameless rename rather than storing an empty title', async () => {
    const projectId = await newProject();
    const refused = await changeProject(
      request(`/api/projects/${projectId}`, 'PATCH', { name: '   ' }),
      params(projectId),
    );
    expect(refused.status).toBe(400);
  });

  it('PROJECT_ARCHIVE_DELETE archives, restores, and finally deletes', async () => {
    const projectId = await newProject();

    const archived = await changeProject(
      request(`/api/projects/${projectId}`, 'PATCH', { archived: true }),
      params(projectId),
    );
    expect(archived.status).toBe(200);
    expect(
      (await entries()).find((entry) => entry.projectId === projectId)!.archivedAt,
    ).not.toBeNull();

    const restored = await changeProject(
      request(`/api/projects/${projectId}`, 'PATCH', { archived: false }),
      params(projectId),
    );
    expect(restored.status).toBe(200);
    expect((await entries()).find((entry) => entry.projectId === projectId)!.archivedAt).toBeNull();

    const deleted = await deleteProject(
      request(`/api/projects/${projectId}`, 'DELETE'),
      params(projectId),
    );
    expect(deleted.status).toBe(200);
    expect((await entries()).map((entry) => entry.projectId)).not.toContain(projectId);
  });

  it('PROJECT_REOPEN finds a project again after it was created', async () => {
    const first = await newProject();
    const second = await newProject();

    const listed = (await entries()).map((entry) => entry.projectId);
    expect(listed).toContain(first);
    expect(listed).toContain(second);
  });

  it('refuses a change that names neither a new name nor an archived state', async () => {
    const projectId = await newProject();
    const refused = await changeProject(
      request(`/api/projects/${projectId}`, 'PATCH', { stage: 'Export' }),
      params(projectId),
    );
    expect(refused.status).toBe(400);
  });

  describe('deleting a project whose app runs', () => {
    afterEach(() => vi.restoreAllMocks());

    it('stops the app and ends its sandboxes first, and keeps the project when that fails', async () => {
      const projectId = await newProject();
      const sandbox = serverPlatform().executionSandbox!();
      const order: string[] = [];
      const stop = vi.spyOn(sandbox, 'stopApps').mockImplementation(async () => {
        throw new Error('The app container is still running.');
      });
      vi.spyOn(sandbox, 'stopPrototypeSession').mockImplementation(async (id) => {
        order.push(`ended ${id === projectId}`);
      });
      const refused = await deleteProject(
        request(`/api/projects/${projectId}`, 'DELETE'),
        params(projectId),
      );
      expect(refused.status).toBe(503);
      expect((await refused.json()).error.message).toMatch(/not deleted.*still running/u);
      expect((await entries()).map((entry) => entry.projectId)).toContain(projectId);

      stop.mockImplementation(async () => {
        order.push('stopped');
        return 1;
      });
      const deleted = await deleteProject(
        request(`/api/projects/${projectId}`, 'DELETE'),
        params(projectId),
      );
      expect(deleted.status).toBe(200);
      // Once more afterwards, for a sandbox that was opened in between.
      expect(order).toEqual(['stopped', 'ended true', 'stopped', 'ended true']);
      expect((await entries()).map((entry) => entry.projectId)).not.toContain(projectId);
    });
  });
});
