'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Toaster } from 'sonner';
import { CircleCheck } from 'lucide-react';
import { Orbit } from '../product/components/atelier/Atelier';
import {
  canonicalProjectsDirectory,
  ProjectsWorkspace,
  type ProjectsDirectoryPort,
} from '../product/components/ProjectsWorkspace';
import { WebVppShell } from './web-vpp-shell';

/**
 * Where the product begins once someone is signed in.
 *
 * Projects is the home screen; opening one replaces it with the workspace for
 * that project, and leaving the workspace comes back here. Both hosts render
 * this same entry, so "the product" means the same thing in a browser tab and
 * in the desktop window.
 */
const OPEN_PROJECT_KEY = 'vpp-open-project-id';

/** Reading the open project is a tab-session concern, so a lost tab is harmless. */
const readOpenProject = (): string | null => {
  try {
    const value = window.sessionStorage.getItem(OPEN_PROJECT_KEY);
    return value === null || value.length === 0 ? null : value;
  } catch {
    return null;
  }
};

const rememberOpenProject = (projectId: string | null): void => {
  try {
    if (projectId === null) window.sessionStorage.removeItem(OPEN_PROJECT_KEY);
    else window.sessionStorage.setItem(OPEN_PROJECT_KEY, projectId);
  } catch {
    /* a workspace without session storage still works; it just always starts home */
  }
};

export const ProductEntry = ({
  accountActions,
  directory = canonicalProjectsDirectory(),
}: {
  readonly accountActions?: ReactNode;
  readonly directory?: ProjectsDirectoryPort;
}) => {
  const [projectId, setProjectId] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);

  useEffect(() => {
    setProjectId(readOpenProject());
    setRestored(true);
  }, []);

  const openProject = useCallback((next: string) => {
    rememberOpenProject(next);
    setProjectId(next);
  }, []);

  const closeProject = useCallback(() => {
    rememberOpenProject(null);
    setProjectId(null);
  }, []);

  if (!restored)
    return (
      <main className="web-loading-screen" aria-live="polite">
        <div className="entry-state">
          <span className="entry-state-emblem" aria-hidden="true">
            <Orbit r={34} state="thinking" dot={4} quietRing />
          </span>
          <p className="entry-state-wait">Opening VibeProductPal…</p>
        </div>
      </main>
    );

  if (projectId === null)
    return (
      <>
        <ProjectsWorkspace
          directory={directory}
          onOpenProject={openProject}
          accountActions={accountActions}
        />
        <Toaster
          position="top-center"
          closeButton={false}
          icons={{ success: <CircleCheck aria-hidden="true" /> }}
          toastOptions={{ unstyled: true, classNames: { toast: 'atelier-toast' } }}
        />
      </>
    );

  return (
    <WebVppShell
      key={projectId}
      projectId={projectId}
      projectName="Untitled project"
      accountActions={accountActions}
      onOpenProjects={closeProject}
      onNewProject={async () => {
        const created = await directory.create();
        openProject(created);
      }}
    />
  );
};
