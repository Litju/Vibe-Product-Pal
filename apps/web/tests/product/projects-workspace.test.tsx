import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSummary } from '@vibeproductpal/application';
import {
  ProjectsWorkspace,
  relativeTime,
  type ProjectsDirectoryPort,
} from '../../src/product/components/ProjectsWorkspace';

/**
 * The Projects home, proven the way a person uses it.
 *
 * Every assertion here is about what someone can see and do: recognise their
 * own work by name, start something new, reopen what they were on, rename it,
 * put it away, and delete it deliberately. Nothing here asserts an id.
 */
const summary = (over: Partial<ProjectSummary> = {}): ProjectSummary => ({
  projectId: 'project-8f3c',
  name: 'A shared route log for climbing partners',
  untitled: false,
  description: 'Route notes live in scattered chats and get lost.',
  stage: 'Design',
  updatedAt: new Date(Date.now() - 3_600_000).toISOString(),
  createdAt: new Date(Date.now() - 86_400_000).toISOString(),
  archivedAt: null,
  role: 'owner',
  ...over,
});

const directoryOf = (
  initial: readonly ProjectSummary[],
): ProjectsDirectoryPort & {
  readonly state: { projects: ProjectSummary[] };
  readonly created: string[];
} => {
  const state = { projects: [...initial] };
  const created: string[] = [];
  return {
    state,
    created,
    list: async () => state.projects,
    create: async () => {
      const projectId = `project-new-${String(created.length + 1)}`;
      created.push(projectId);
      state.projects = [...state.projects, summary({ projectId, untitled: true })];
      return projectId;
    },
    rename: async (projectId, name) => {
      state.projects = state.projects.map((project) =>
        project.projectId === projectId ? { ...project, name, untitled: false } : project,
      );
    },
    setArchived: async (projectId, archived) => {
      state.projects = state.projects.map((project) =>
        project.projectId === projectId
          ? { ...project, archivedAt: archived ? new Date().toISOString() : null }
          : project,
      );
    },
    remove: async (projectId) => {
      state.projects = state.projects.filter((project) => project.projectId !== projectId);
    },
  };
};

const renderWorkspace = (
  projects: readonly ProjectSummary[],
  onOpenProject: (projectId: string) => void = () => undefined,
) => {
  const directory = directoryOf(projects);
  render(<ProjectsWorkspace directory={directory} onOpenProject={onOpenProject} />);
  return directory;
};

afterEach(cleanup);

describe('projects workspace', () => {
  it('PROJECTS_WORKSPACE presents the person their own projects, once', async () => {
    renderWorkspace([summary()]);

    expect(await screen.findByRole('heading', { name: 'Your projects' })).toBeTruthy();
    // MAIN_COUNT = 1, H1_COUNT = 1. The home screen is a landmark, not a second
    // application shell bolted beside the workspace.
    expect(document.querySelectorAll('main')).toHaveLength(1);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(screen.getByRole('list', { name: 'Your projects' })).toBeTruthy();
  });

  it('HUMAN_PROJECT_IDENTITY never shows a raw id as the project identity', async () => {
    renderWorkspace([summary()]);

    expect(await screen.findByText('A shared route log for climbing partners')).toBeTruthy();
    expect(screen.getByText('Route notes live in scattered chats and get lost.')).toBeTruthy();
    // Stage and last-touched sit beneath the name, in the product's own words.
    expect(screen.getByText('Design')).toBeTruthy();
    expect(screen.getByText('1 hour ago')).toBeTruthy();
    expect(document.body.textContent).not.toContain('project-8f3c');
  });

  it('names an unnamed project honestly rather than by identifier', async () => {
    renderWorkspace([summary({ untitled: true, name: 'Untitled project', description: null })]);

    expect(await screen.findByText('Untitled project')).toBeTruthy();
    expect(document.body.textContent).not.toContain('project-8f3c');
  });

  it('PROJECT_CREATE starts a project and opens it', async () => {
    const opened = vi.fn();
    const directory = renderWorkspace([summary()], opened);
    await screen.findByRole('heading', { name: 'Your projects' });

    await userEvent.click(screen.getByRole('button', { name: /New project/u }));

    await waitFor(() => expect(directory.created).toHaveLength(1));
    expect(opened).toHaveBeenCalledWith(directory.created[0]);
  });

  it('PROJECT_CREATE is the only thing offered when there is nothing yet', async () => {
    const opened = vi.fn();
    const directory = renderWorkspace([], opened);

    expect(await screen.findByText('Nothing here yet.')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Your projects' })).toBeNull();

    await userEvent.click(screen.getAllByRole('button', { name: /New project/u })[0]!);
    await waitFor(() => expect(opened).toHaveBeenCalledWith(directory.created[0]));
  });

  it('PROJECT_REOPEN opens the project that was chosen', async () => {
    const opened = vi.fn();
    renderWorkspace(
      [summary(), summary({ projectId: 'project-other', name: 'Second project' })],
      opened,
    );
    await screen.findByRole('heading', { name: 'Your projects' });

    const rows = await screen.findAllByRole('listitem');
    await userEvent.click(within(rows[1]!).getByRole('button', { name: 'Open' }));

    expect(opened).toHaveBeenCalledWith('project-other');
  });

  it('PROJECT_RENAME gives the project the name the person typed', async () => {
    const directory = renderWorkspace([summary()]);
    await screen.findByRole('heading', { name: 'Your projects' });

    await userEvent.click(
      await screen.findByRole('button', {
        name: 'More actions for A shared route log for climbing partners',
      }),
    );
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));

    const input = await screen.findByLabelText('Project name');
    await userEvent.clear(input);
    await userEvent.type(input, 'Belay Log');
    await userEvent.click(screen.getByRole('button', { name: 'Save name' }));

    await waitFor(() => expect(directory.state.projects[0]?.name).toBe('Belay Log'));
    expect(await screen.findByText('Belay Log')).toBeTruthy();
  });

  it('PROJECT_ARCHIVE_DELETE puts a project away and brings it back', async () => {
    const directory = renderWorkspace([summary()]);
    await screen.findByRole('heading', { name: 'Your projects' });

    await userEvent.click(
      await screen.findByRole('button', {
        name: 'More actions for A shared route log for climbing partners',
      }),
    );
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));

    await waitFor(() => expect(directory.state.projects[0]?.archivedAt).not.toBeNull());
    // Archived work is out of the way, not gone: it is one disclosure away.
    expect(await screen.findByRole('button', { name: 'Archived projects (1)' })).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Archived projects (1)' }));
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'More actions for A shared route log for climbing partners',
      }),
    );
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Restore' }));

    await waitFor(() => expect(directory.state.projects[0]?.archivedAt).toBeNull());
  });

  it('PROJECT_ARCHIVE_DELETE deletes only after the person confirms it', async () => {
    const directory = renderWorkspace([summary()]);
    await screen.findByRole('heading', { name: 'Your projects' });

    await userEvent.click(
      await screen.findByRole('button', {
        name: 'More actions for A shared route log for climbing partners',
      }),
    );
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete…' }));

    // Nothing is destroyed by opening the dialog, and backing out changes nothing.
    expect(await screen.findByText('Delete this project?')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Keep project' }));
    expect(directory.state.projects).toHaveLength(1);

    await userEvent.click(
      await screen.findByRole('button', {
        name: 'More actions for A shared route log for climbing partners',
      }),
    );
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete permanently' }));

    await waitFor(() => expect(directory.state.projects).toHaveLength(0));
    expect(await screen.findByText('Nothing here yet.')).toBeTruthy();
  });

  it('offers deletion only to the owner of a project', async () => {
    renderWorkspace([summary({ role: 'editor' })]);
    await screen.findByRole('heading', { name: 'Your projects' });

    await userEvent.click(
      await screen.findByRole('button', {
        name: 'More actions for A shared route log for climbing partners',
      }),
    );
    expect(await screen.findByRole('menuitem', { name: 'Delete…' })).toHaveAttribute(
      'data-disabled',
    );
  });

  it('says how long ago in words rather than a timestamp', () => {
    const now = Date.parse('2026-08-20T12:00:00.000Z');
    expect(relativeTime('2026-08-20T11:59:30.000Z', now)).toBe('Just now');
    expect(relativeTime('2026-08-20T11:45:00.000Z', now)).toBe('15 minutes ago');
    expect(relativeTime('2026-08-20T09:00:00.000Z', now)).toBe('3 hours ago');
    expect(relativeTime('2026-08-18T12:00:00.000Z', now)).toBe('2 days ago');
    expect(relativeTime('2026-07-20T12:00:00.000Z', now)).toBe('4 weeks ago');
    expect(relativeTime('not a date', now)).toBe('Recently');
  });
});
