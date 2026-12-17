'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Menu } from '@base-ui/react/menu';
import { motion, useReducedMotion } from 'motion/react';
import { toast } from 'sonner';
import {
  Archive,
  ArchiveRestore,
  ArrowRight,
  CircleAlert,
  History,
  MoreHorizontal,
  PenLine,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { BrandMark, Orbit, ROMAN, Rosette, Segmented } from './atelier/Atelier';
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

/** Mid-sentence ("Updated just now"), the time reads in lower case. */
const sentenceCase = (value: string): string => value.charAt(0).toLowerCase() + value.slice(1);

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
  const renameInputRef = useRef<HTMLInputElement>(null);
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
      if (archivedNext)
        toast.success('Project archived', {
          icon: <Archive aria-hidden="true" />,
          action: {
            label: 'Undo',
            onClick: () => void commitArchived(project, false),
          },
        });
      else toast.success(`${project.name} restored`);
    });

  const commitDelete = (projectId: string) =>
    guard(async () => {
      await directory.remove(projectId);
      setDeleting(null);
      await refresh();
      toast.success('Project deleted');
    });

  const row = (project: ProjectSummary) => {
    const stageIndex = STAGE_ORDER.indexOf(project.stage);
    const archivedRow = project.archivedAt !== null;
    return (
      <li key={project.projectId} className="projects-row project-card" data-archived={archivedRow}>
        <button
          type="button"
          className="projects-row-open"
          onClick={() => onOpenProject(project.projectId)}
        >
          <span className="project-card-journey" aria-hidden="true">
            {ROMAN.map((numeral, index) => (
              <span
                key={numeral}
                data-state={
                  index < stageIndex ? 'accepted' : index === stageIndex ? 'current' : 'locked'
                }
              >
                {numeral}
              </span>
            ))}
          </span>
          <span className="projects-row-stage">{STAGE_LABELS[project.stage]}</span>
          <span className="projects-row-identity">
            <span className="projects-row-name" data-untitled={project.untitled}>
              {project.name}
            </span>
            {project.description === null ? null : (
              <span className="projects-row-description">{project.description}</span>
            )}
          </span>
          <span className="projects-row-meta">
            {archivedRow ? <Archive aria-hidden="true" /> : <History aria-hidden="true" />}
            <span>{archivedRow ? 'Archived\u00a0·\u00a0' : 'Updated\u00a0'}</span>
            <span className="projects-row-updated">
              {sentenceCase(
                relativeTime(
                  archivedRow ? (project.archivedAt ?? project.updatedAt) : project.updatedAt,
                ),
              )}
            </span>
          </span>
        </button>
        <div className="projects-row-actions">
          <button
            type="button"
            className="projects-open-button"
            onClick={() => onOpenProject(project.projectId)}
          >
            Open
            <ArrowRight aria-hidden="true" />
          </button>
        </div>
        <Menu.Root>
          <Menu.Trigger
            className="icon-button projects-row-menu-trigger"
            aria-label={`More actions for ${project.name}`}
          >
            <MoreHorizontal aria-hidden="true" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner
              className="menu-positioner projects-menu-positioner"
              sideOffset={6}
              align="end"
              alignOffset={-28}
            >
              <Menu.Popup className="menu-popup projects-menu-popup">
                <Menu.Item
                  className="menu-item projects-menu-item"
                  onClick={() =>
                    setRenaming({
                      projectId: project.projectId,
                      name: project.untitled ? '' : project.name,
                    })
                  }
                >
                  <PenLine aria-hidden="true" />
                  Rename
                </Menu.Item>
                <Menu.Item
                  className="menu-item projects-menu-item"
                  onClick={() => void commitArchived(project, project.archivedAt === null)}
                >
                  {project.archivedAt === null ? (
                    <Archive aria-hidden="true" />
                  ) : (
                    <ArchiveRestore aria-hidden="true" />
                  )}
                  {project.archivedAt === null ? 'Archive' : 'Restore'}
                </Menu.Item>
                <Menu.Separator className="menu-separator" />
                <Menu.Item
                  className="menu-item menu-item-danger projects-menu-item projects-menu-item-danger"
                  disabled={project.role !== 'owner'}
                  onClick={() => setDeleting({ projectId: project.projectId, name: project.name })}
                >
                  <Trash2 aria-hidden="true" />
                  Delete…
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      </li>
    );
  };

  const list = showArchived ? archived : active;

  return (
    <div className="projects-page">
      <header className="app-header projects-header-bar">
        <span className="brand-lockup">
          <BrandMark />
        </span>
        <span className="wordmark">
          Vibe<span>Product</span>Pal
        </span>
        <div className="header-actions">{accountActions}</div>
      </header>
      <main className="projects-workspace">
        <motion.div
          className="projects-frame"
          initial={reducedMotion ? false : { opacity: 0, y: 10 }}
          animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
          transition={reducedMotion ? { duration: 0 } : { duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
        >
          {/* With nothing to list, the empty composition is the page; the
              heading stays for assistive technology. */}
          <header
            className="projects-header"
            data-empty={
              projects !== null && failure === null && active.length === 0 && archived.length === 0
            }
          >
            <div className="projects-title">
              <p className="overline">Your studio</p>
              <h1 ref={headingRef} tabIndex={-1}>
                Your projects
              </h1>
              <p className="projects-subtitle">Each one an idea on its way to a working app.</p>
            </div>
            <button
              type="button"
              className="button button-accent button-lg"
              disabled={busy}
              onClick={() => void createProject()}
            >
              <Plus aria-hidden="true" />
              New project
            </button>
          </header>

          {failure === null ? null : (
            <div className="alert projects-alert" role="alert">
              <CircleAlert aria-hidden="true" />
              <div>
                <strong>{failure}</strong>
                <span>
                  Nothing was changed. Check your connection, then try again — your work is stored
                  safely.
                </span>
              </div>
              <button
                type="button"
                className="button button-sm alert-action"
                onClick={() => void refresh()}
              >
                Try again
              </button>
            </div>
          )}

          {projects === null ? (
            failure === null ? (
              <>
                <div className="projects-controls" aria-hidden="true">
                  <div className="segmented">
                    <button type="button" aria-pressed="true" tabIndex={-1}>
                      Active
                      <span className="segmented-count">{'\u00a0'}</span>
                    </button>
                    <button type="button" tabIndex={-1}>
                      Archived
                      <span className="segmented-count">{'\u00a0'}</span>
                    </button>
                  </div>
                  <span className="projects-sort">Most recently changed first</span>
                </div>
                <ol className="projects-grid projects-skeleton" aria-hidden="true">
                  {[0, 1, 2].map((index) => (
                    <li key={index} className="project-card-skeleton">
                      <span className="skeleton" style={{ width: 150, height: 10 }} />
                      <span
                        className="skeleton"
                        style={{ width: 'calc(100% - 46px)', height: 16, marginTop: 34 }}
                      />
                      <span
                        className="skeleton"
                        style={{ width: 'calc(100% - 106px)', height: 16, marginTop: 10 }}
                      />
                      <span
                        className="skeleton"
                        style={{
                          width: 'calc(100% - 16px)',
                          height: 10,
                          marginTop: 18,
                          background: 'var(--plane-3)',
                        }}
                      />
                      <span
                        className="skeleton"
                        style={{
                          width: 120,
                          height: 10,
                          marginTop: 'auto',
                          background: 'var(--plane-3)',
                        }}
                      />
                    </li>
                  ))}
                </ol>
                <p className="projects-state" aria-live="polite">
                  Loading your projects…
                </p>
              </>
            ) : null
          ) : active.length === 0 && archived.length === 0 ? (
            <div className="projects-empty">
              <span className="projects-empty-emblem" aria-hidden="true">
                <Rosette states={EMPTY_ROSETTE} r={56} label={false} />
                <Orbit r={16} />
              </span>
              <h2>Nothing here yet.</h2>
              <p>
                Start a project and describe what you want to make. Product Pal takes it from there
                — one accepted step at a time.
              </p>
              <button
                type="button"
                className="button button-accent button-lg"
                disabled={busy}
                onClick={() => void createProject()}
              >
                <Plus aria-hidden="true" />
                New project
              </button>
              <p className="projects-empty-journey" aria-hidden="true">
                {'Plan  ·  Structure  ·  Design  ·  Preview  ·  Export'}
              </p>
            </div>
          ) : (
            <>
              <div className="projects-controls">
                <Segmented
                  label="Show projects"
                  value={showArchived ? 'archived' : 'active'}
                  onChange={(value) => setShowArchived(value === 'archived')}
                  items={[
                    { value: 'active', label: 'Active', count: active.length },
                    {
                      value: 'archived',
                      label: 'Archived',
                      count: archived.length,
                      ariaLabel: `Archived projects (${String(archived.length)})`,
                    },
                  ]}
                />
                <span className="projects-sort">Most recently changed first</span>
              </div>
              {list.length === 0 ? (
                <p className="projects-state">
                  {showArchived
                    ? 'Nothing is archived.'
                    : 'Every project is archived. Restore one from Archived.'}
                </p>
              ) : (
                <ol
                  className="projects-list projects-grid"
                  aria-label={showArchived ? 'Archived projects' : 'Your projects'}
                >
                  {list.map(row)}
                </ol>
              )}
              {showArchived && archived.length > 0 ? (
                <p className="projects-archived-note">
                  Archived projects keep everything. Restore one from its menu to bring it back to
                  your studio.
                </p>
              ) : null}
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
              <Dialog.Popup
                className="projects-dialog"
                aria-label="Rename project"
                initialFocus={renameInputRef}
              >
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (renaming === null) return;
                    void commitRename(renaming.projectId, renaming.name);
                  }}
                >
                  <Dialog.Title className="projects-dialog-title">Rename project</Dialog.Title>
                  <Dialog.Close className="icon-button dialog-close" aria-label="Close">
                    <X aria-hidden="true" />
                  </Dialog.Close>
                  <Dialog.Description className="projects-dialog-description">
                    Give this project a name you will recognise later.
                  </Dialog.Description>
                  <div className="field projects-dialog-field">
                    <label className="projects-dialog-label" htmlFor="projects-rename-input">
                      Project name
                    </label>
                    <span className="input-counter">
                      <input
                        ref={renameInputRef}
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
                      <span className="input-counter-value" aria-hidden="true">
                        {(renaming?.name ?? '').length} / 80
                      </span>
                    </span>
                  </div>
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
              <Dialog.Popup
                className="projects-dialog projects-dialog-delete"
                aria-label="Delete project"
              >
                <p className="overline dialog-kicker">Cannot be undone</p>
                <Dialog.Title className="projects-dialog-title">Delete this project?</Dialog.Title>
                <Dialog.Description className="projects-dialog-description">
                  {deleting === null
                    ? ''
                    : `“${deleting.name}” and everything in it — the brief, structure, design and prototype — will be removed permanently.`}
                </Dialog.Description>
                <div className="projects-dialog-actions">
                  <button
                    type="button"
                    className="button button-danger danger-quiet-button"
                    disabled={busy}
                    onClick={() => {
                      if (deleting !== null) void commitDelete(deleting.projectId);
                    }}
                  >
                    <Trash2 aria-hidden="true" />
                    Delete permanently
                  </button>
                  <button
                    type="button"
                    className="button button-accent"
                    onClick={() => setDeleting(null)}
                  >
                    Keep project
                  </button>
                </div>
              </Dialog.Popup>
            </Dialog.Viewport>
          </Dialog.Portal>
        </Dialog.Root>
      </main>
    </div>
  );
};

const STAGE_ORDER: readonly ProjectSummary['stage'][] = [
  'Brainstorm',
  'System',
  'Design',
  'Product',
  'Export',
];
const EMPTY_ROSETTE = Array.from({ length: 8 }, () => 'open' as const);
