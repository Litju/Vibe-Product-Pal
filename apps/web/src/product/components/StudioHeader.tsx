import type { ReactNode, Ref } from 'react';
import { Menu } from '@base-ui/react/menu';
import {
  ChevronDown,
  ChevronRight,
  LayoutGrid,
  PanelRight,
  PanelRightOpen,
  Plus,
} from 'lucide-react';
import type { RuntimeInfo } from '@vibeproductpal/contracts';
import { BrandMark } from './atelier/Atelier';
import { ArenaIconRail, type PresentationArena } from './JourneyRail';

/**
 * The studio header: the mark, where you are (Projects › this project), the
 * journey, and — on the right — Product Pal and the account. Raw project ids
 * stay internal; the project answers to the direction the person wrote.
 */
export const StudioHeader = ({
  projectName,
  untitled = false,
  arena,
  availableArena,
  onSelectArena,
  stepperVariant = 'full',
  onNewProject,
  onOpenProjects,
  accountActions,
  palToggle,
}: {
  readonly runtime?: RuntimeInfo;
  readonly projectName: string;
  readonly untitled?: boolean;
  readonly arena?: PresentationArena;
  readonly availableArena?: PresentationArena;
  readonly onSelectArena?: (arena: PresentationArena) => void;
  readonly stepperVariant?: 'full' | 'compact' | 'none';
  readonly revision?: number;
  readonly onNewProject: () => void | Promise<void>;
  /** Back to the person's own projects. Absent where there is nowhere to go back to. */
  readonly onOpenProjects?: () => void;
  readonly accountActions?: ReactNode;
  /** Present only on wide screens, where Product Pal can fold into the margin. */
  readonly palToggle?: { readonly open: boolean; readonly onToggle: () => void };
}) => (
  <header className="app-header studio-header">
    <div className="studio-header-start">
      <span className="brand-lockup">
        <BrandMark />
        <span className="screen-reader-only">VibeProductPal</span>
      </span>
      <nav className="studio-breadcrumb" aria-label="Breadcrumb">
        {onOpenProjects === undefined ? null : (
          <>
            <button
              type="button"
              className="studio-breadcrumb-projects"
              onClick={onOpenProjects}
              aria-label="Back to your projects"
            >
              Projects
            </button>
            <ChevronRight className="studio-breadcrumb-separator" size={14} aria-hidden="true" />
          </>
        )}
        <div className="active-project" aria-label="Active project">
          <Menu.Root>
            <Menu.Trigger
              className="active-project-trigger"
              aria-label={`Project menu: ${projectName}`}
            >
              <strong className="active-project-name" data-untitled={untitled}>
                {projectName}
              </strong>
              <ChevronDown size={14} aria-hidden="true" />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner className="menu-positioner" sideOffset={8} align="start">
                <Menu.Popup className="menu-popup" style={{ minWidth: 220 }}>
                  {onOpenProjects === undefined ? null : (
                    <Menu.Item className="menu-item" onClick={onOpenProjects}>
                      <LayoutGrid size={15} aria-hidden="true" />
                      All projects
                    </Menu.Item>
                  )}
                  <Menu.Item className="menu-item" onClick={() => void onNewProject()}>
                    <Plus size={15} aria-hidden="true" />
                    New project
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        </div>
      </nav>
    </div>
    {arena === undefined || stepperVariant === 'none' ? null : (
      <div className="studio-header-journey">
        <ArenaIconRail
          activeArena={arena}
          availableArena={availableArena ?? arena}
          onSelect={onSelectArena ?? (() => undefined)}
          variant={stepperVariant}
        />
      </div>
    )}
    <div className="header-actions">
      {palToggle === undefined ? null : (
        <button
          type="button"
          className="icon-button pal-toggle"
          aria-pressed={palToggle.open}
          aria-label={palToggle.open ? 'Fold Product Pal into the margin' : 'Open Product Pal'}
          title={palToggle.open ? 'Fold Product Pal into the margin' : 'Open Product Pal'}
          onClick={palToggle.onToggle}
        >
          {palToggle.open ? (
            <PanelRight aria-hidden="true" />
          ) : (
            <PanelRightOpen aria-hidden="true" />
          )}
        </button>
      )}
      {accountActions === undefined ? null : (
        <div className="header-account-actions">{accountActions}</div>
      )}
    </div>
  </header>
);

/** The account: the person's initial, lit on a raised disc. */
export const AccountAvatar = ({
  initial,
  buttonRef,
  expanded,
  onClick,
}: {
  readonly initial: string;
  readonly buttonRef?: Ref<HTMLButtonElement>;
  readonly expanded: boolean;
  readonly onClick: () => void;
}) => (
  <button
    ref={buttonRef}
    type="button"
    className="account-avatar auth-account-button"
    aria-label="Account"
    aria-haspopup="dialog"
    aria-expanded={expanded}
    onClick={onClick}
  >
    <span aria-hidden="true">{initial.slice(0, 1).toUpperCase()}</span>
  </button>
);
