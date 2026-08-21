'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Menu } from '@base-ui/react/menu';
import { motion, useReducedMotion } from 'motion/react';
import { toast } from 'sonner';
import { Archive, ArchiveRestore, MoreHorizontal, PenLine, Plus, Trash2 } from 'lucide-react';
import type { ProjectSummary } from '@vibeproductpal/application';
import { canonicalRequestHeaders } from '../platform/canonical-request';

/**
 * The Projects home.
 *
 * This is where the product starts: the work someone already has, named the way
 * they would name it, with the one thing they came to do -- open it, or start
 * something new -- in reach. It is deliberately not a dashboard. There are no
 * tiles of numbers, no charts, no second navigation; it is the same typography,
 * spacing and monochromatic surfaces every arena uses, so arriving here and
 * opening a project feels like one product rather than two.
 */

const STAGE_LABELS: Readonly<Record<ProjectSummary['stage'], string>> = {
  Brainstorm: 'Plan',
  System: 'Structure',
  Design: 'Design',
  Product: 'Preview',
  Export: 'Export',
};

/** How long ago, said the way a person would say it. */
export const relativeTime = (value: string, now: number = Date.now()): string => {
  const then = Date.parse(value);
  if (Number.isNaN(then)) return 'Recently';
  const minutes = Math.floor((now - then) / 60_000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${String(minutes)} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${String(hours)} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${String(days)} day${days === 1 ? '' : 's'} ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${String(weeks)} week${weeks === 1 ? '' : 's'} ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${String(months)} month${months === 1 ? '' : 's'} ago`;
  const years = Math.floor(days / 365);
  return `${String(years)} year${years === 1 ? '' : 's'} ago`;
};

export interface ProjectsDirectoryPort {
  readonly list: () => Promise<readonly ProjectSummary[]>;
  readonly create: () => Promise<string>;
  readonly rename: (projectId: string, name: string) => Promise<void>;
  readonly setArchived: (projectId: string, archived: boolean) => Promise<void>;
  readonly remove: (projectId: string) => Promise<void>;
}

const summariesFrom = (value: unknown): readonly ProjectSummary[] =>
  Array.isArray(value)
    ? value.filter(
        (entry): entry is ProjectSummary =>
          entry !== null &&
          typeof entry === 'object' &&
          typeof (entry as ProjectSummary).projectId === 'string' &&
          typeof (entry as ProjectSummary).name === 'string',
      )
    : [];

const failureMessage = async (response: Response, fallback: string): Promise<string> => {
  try {
    const body = (await response.json()) as { error?: { message?: unknown } };
    return typeof body.error?.message === 'string' ? body.error.message : fallback;
  } catch {
    return fallback;
  }
};

/** The directory as the canonical application server answers it. */
export const canonicalProjectsDirectory = (): ProjectsDirectoryPort => ({
  list: async () => {
    const response = await fetch('/api/projects', {
      cache: 'no-store',
      headers: canonicalRequestHeaders(),
    });
    if (!response.ok) throw new Error('Your projects could not be loaded.');
    const body = (await response.json()) as { entries?: unknown };
    return summariesFrom(body.entries);
  },
  create: async () => {
    const response = await fetch('/api/projects', {
      method: 'POST',
      headers: canonicalRequestHeaders(),
      body: JSON.stringify({}),
    });
    if (!response.ok)
      throw new Error(await failureMessage(response, 'The project could not be created.'));
    const body = (await response.json()) as { project?: { projectId?: unknown } };
    const projectId = body.project?.projectId;
    if (typeof projectId !== 'string' || projectId.length === 0)
      throw new Error('Your workspace did not return a project.');
    return projectId;
  },
  rename: async (projectId, name) => {
    const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      headers: canonicalRequestHeaders(),
      body: JSON.stringify({ name }),
    });
    if (!response.ok)
      throw new Error(await failureMessage(response, 'The project could not be renamed.'));
  },
  setArchived: async (projectId, archived) => {
    const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      headers: canonicalRequestHeaders(),
      body: JSON.stringify({ archived }),
    });
    if (!response.ok)
      throw new Error(await failureMessage(response, 'The project could not be changed.'));
  },
  remove: async (projectId) => {
    const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE',
      headers: canonicalRequestHeaders(),
    });
    if (!response.ok)
      throw new Error(await failureMessage(response, 'The project could not be deleted.'));
  },
});

type PendingRename = { readonly projectId: string; readonly name: string };
type PendingDelete = { readonly projectId: string; readonly name: string };

export const ProjectsWorkspace = ({
  directory,
  onOpenProject,
  accountActions,
}: {
  readonly directory: ProjectsDirectoryPort;
  readonly onOpenProject: (projectId: string) => void;
  readonly accountActions?: ReactNode;
}) => {
  const [projects, setProjects] = useState<readonly ProjectSummary[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [renaming, setRenaming] = useState<PendingRename | null>(null);
  const [deleting, setDeleting] = useState<PendingDelete | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const reducedMotion = useReducedMotion();

  const refresh = useCallback(async () => {
    try {
      setProjects(await directory.list());
      setFailure(null);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Your projects could not be loaded.');
    }
  }, [directory]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const active = useMemo(
    () => (projects ?? []).filter((project) => project.archivedAt === null),
    [projects],
  );
  const archived = useMemo(
    () => (projects ?? []).filter((project) => project.archivedAt !== null),
    [projects],
  );

  const guard = async (work: () => Promise<void>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await work();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'That could not be done.';
      setFailure(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  const createProject = () =>
    guard(async () => {
      const projectId = await directory.create();
      toast.success('New project ready');
      onOpenProject(projectId);
    });

  const commitRename = (projectId: string, name: string) =>
    guard(async () => {
      await directory.rename(projectId, name);
      setRenaming(null);
      await refresh();
      toast.success('Project renamed');
    });

  const commitArchived = (project: ProjectSummary, archivedNext: boolean) =>
    guard(async () => {
      await directory.setArchived(project.projectId, archivedNext);
      await refresh();
      toast.success(archivedNext ? `${project.name} archived` : `${project.name} restored`);
    });

  const commitDelete = (projectId: string) =>
    guard(async () => {
      await directory.remove(projectId);
      setDeleting(null);
      await refresh();
      toast.success('Project deleted');
    });

  const row = (project: ProjectSummary) => (
    <li
      key={project.projectId}
      className="projects-row"
      data-archived={project.archivedAt !== null}
    >
      <button
        type="button"
        className="projects-row-open"
        onClick={() => onOpenProject(project.projectId)}
      >
        <span className="projects-row-identity">
          <span className="projects-row-name" data-untitled={project.untitled}>
            {project.name}
          </span>
          {project.description === null ? null : (
            <span className="projects-row-description">{project.description}</span>
          )}
        </span>
        <span className="projects-row-meta">
          <span className="projects-row-stage">{STAGE_LABELS[project.stage]}</span>
          <span aria-hidden="true">·</span>
          <span className="projects-row-updated">{relativeTime(project.updatedAt)}</span>
        </span>
      </button>
      <div className="projects-row-actions">
        <button
          type="button"
          className="button button-quiet projects-open-button"
          onClick={() => onOpenProject(project.projectId)}
        >
          Open
        </button>
        <Menu.Root>
          <Menu.Trigger
            className="icon-button projects-row-menu-trigger"
            aria-label={`More actions for ${project.name}`}
          >
            <MoreHorizontal size={16} aria-hidden="true" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner className="projects-menu-positioner" sideOffset={6} align="end">
              <Menu.Popup className="projects-menu-popup">
                <Menu.Item
                  className="projects-menu-item"
                  onClick={() =>
                    setRenaming({
                      projectId: project.projectId,
                      name: project.untitled ? '' : project.name,
                    })
                  }
                >
                  <PenLine size={15} aria-hidden="true" />
                  Rename
                </Menu.Item>
                <Menu.Item
                  className="projects-menu-item"
                  onClick={() => void commitArchived(project, project.archivedAt === null)}
                >
                  {project.archivedAt === null ? (
                    <Archive size={15} aria-hidden="true" />
                  ) : (
                    <ArchiveRestore size={15} aria-hidden="true" />
                  )}
                  {project.archivedAt === null ? 'Archive' : 'Restore'}
                </Menu.Item>
                <Menu.Item
                  className="projects-menu-item projects-menu-item-danger"
                  disabled={project.role !== 'owner'}
                  onClick={() => setDeleting({ projectId: project.projectId, name: project.name })}
                >
                  <Trash2 size={15} aria-hidden="true" />
                  Delete…
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      </div>
    </li>
  );

  return (
    <main className="projects-workspace">
      <motion.div
        className="projects-frame"
        initial={reducedMotion ? false : { opacity: 0, y: 10 }}
        animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
        transition={reducedMotion ? { duration: 0 } : { duration: 0.22, ease: 'easeOut' }}
      >
        <header className="projects-header">
          <div className="projects-title">
            <p className="eyebrow">VibeProductPal</p>
            <h1 ref={headingRef} tabIndex={-1}>
              Your projects
            </h1>
          </div>
          <div className="projects-header-actions">
            {accountActions}
            <button
              type="button"
              className="button button-accent"
              disabled={busy}
              onClick={() => void createProject()}
            >
              <Plus size={15} aria-hidden="true" />
              New project
            </button>
          </div>
        </header>

        {failure === null ? null : (
          <p className="projects-alert" role="alert">
            {failure}
          </p>
        )}

        {projects === null ? (
          <p className="projects-state" aria-live="polite">
            Loading your projects…
          </p>
        ) : active.length === 0 && archived.length === 0 ? (
          <div className="projects-empty">
            <h2>Nothing here yet.</h2>
            <p>
              Start a project and describe what you want to make. Product Pal takes it from there.
            </p>
            <button
              type="button"
              className="button button-accent"
              disabled={busy}
              onClick={() => void createProject()}
            >
              <Plus size={15} aria-hidden="true" />
              New project
            </button>
          </div>
        ) : (
          <>
            <ol className="projects-list" aria-label="Your projects">
              {active.map(row)}
            </ol>
            {archived.length === 0 ? null : (
              <section className="projects-archived">
                <button
                  type="button"
                  className="text-button"
                  aria-expanded={showArchived}
                  onClick={() => setShowArchived((open) => !open)}
                >
                  {showArchived
                    ? 'Hide archived projects'
                    : `Archived projects (${String(archived.length)})`}
                </button>
                {showArchived ? (
                  <ol className="projects-list" aria-label="Archived projects">
                    {archived.map(row)}
                  </ol>
                ) : null}
              </section>
            )}
          </>
        )}
      </motion.div>

      <Dialog.Root
        open={renaming !== null}
        onOpenChange={(open) => {
          if (!open) setRenaming(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className="projects-dialog-backdrop" />
          <Dialog.Viewport className="projects-dialog-viewport">
            <Dialog.Popup className="projects-dialog" aria-label="Rename project">
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (renaming === null) return;
                  void commitRename(renaming.projectId, renaming.name);
                }}
              >
                <Dialog.Title className="projects-dialog-title">Rename project</Dialog.Title>
                <Dialog.Description className="projects-dialog-description">
                  Give this project a name you will recognise later.
                </Dialog.Description>
                <label className="projects-dialog-label" htmlFor="projects-rename-input">
                  Project name
                </label>
                <input
                  id="projects-rename-input"
                  className="projects-dialog-input"
                  autoFocus
                  maxLength={80}
                  value={renaming?.name ?? ''}
                  onChange={(event) =>
                    setRenaming((current) =>
                      current === null ? current : { ...current, name: event.target.value },
                    )
                  }
                />
                <div className="projects-dialog-actions">
                  <button
                    type="button"
                    className="button button-quiet"
                    onClick={() => setRenaming(null)}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="button button-accent"
                    disabled={busy || (renaming?.name.trim() ?? '') === ''}
                  >
                    Save name
                  </button>
                </div>
              </form>
            </Dialog.Popup>
          </Dialog.Viewport>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className="projects-dialog-backdrop" />
          <Dialog.Viewport className="projects-dialog-viewport">
            <Dialog.Popup className="projects-dialog" aria-label="Delete project">
              <Dialog.Title className="projects-dialog-title">Delete this project?</Dialog.Title>
              <Dialog.Description className="projects-dialog-description">
                {deleting === null
                  ? ''
                  : `“${deleting.name}” and everything in it will be removed. This cannot be undone.`}
              </Dialog.Description>
              <div className="projects-dialog-actions">
                <button
                  type="button"
                  className="button button-quiet"
                  onClick={() => setDeleting(null)}
                >
                  Keep project
                </button>
                <button
                  type="button"
                  className="button danger-quiet-button"
                  disabled={busy}
                  onClick={() => {
                    if (deleting !== null) void commitDelete(deleting.projectId);
                  }}
                >
                  Delete permanently
                </button>
              </div>
            </Dialog.Popup>
          </Dialog.Viewport>
        </Dialog.Portal>
      </Dialog.Root>
    </main>
  );
};
