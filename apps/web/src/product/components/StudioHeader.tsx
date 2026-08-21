import type { ReactNode } from 'react';
import { LayoutGrid, Plus } from 'lucide-react';
import type { RuntimeInfo } from '@vibeproductpal/contracts';
import { arenaLabel, type PresentationArena } from './JourneyRail';

/**
 * The header names the project in human terms and keeps the only global action
 * close by. Raw project ids stay internal; what the person sees is the product
 * direction they wrote, and where in the journey that project currently sits.
 */
export const StudioHeader = ({
  projectName,
  arena,
  onNewProject,
  onOpenProjects,
  accountActions,
}: {
  readonly runtime?: RuntimeInfo;
  readonly projectName: string;
  readonly arena?: PresentationArena;
  readonly revision?: number;
  readonly onNewProject: () => void | Promise<void>;
  /** Back to the person's own projects. Absent where there is nowhere to go back to. */
  readonly onOpenProjects?: () => void;
  readonly accountActions?: ReactNode;
}) => (
  <header className="app-header">
    <div className="brand-lockup">
      <div className="brand-mark" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <p className="brand-name">VibeProductPal</p>
    </div>
    <div className="active-project" aria-label="Active project">
      <strong className="active-project-name">{projectName}</strong>
      {arena === undefined ? null : (
        <span className="active-project-stage">{arenaLabel(arena)}</span>
      )}
    </div>
    <div className="header-actions">
      {onOpenProjects === undefined ? null : (
        <button
          className="header-new-project-button"
          type="button"
          onClick={onOpenProjects}
          title="Back to your projects"
          // Narrow layouts show the icon alone, so the name is stated here
          // rather than left to the label that a phone-sized header hides.
          aria-label="Back to your projects"
        >
          <LayoutGrid size={15} strokeWidth={1.8} aria-hidden="true" />
          <span>Projects</span>
        </button>
      )}
      <button
        className="header-new-project-button"
        type="button"
        onClick={() => void onNewProject()}
        title="Start a new project"
        aria-label="Start a new project"
      >
        <Plus size={15} strokeWidth={1.8} aria-hidden="true" />
        <span>New</span>
      </button>
      {accountActions === undefined ? null : (
        <div className="header-account-actions">{accountActions}</div>
      )}
    </div>
  </header>
);
