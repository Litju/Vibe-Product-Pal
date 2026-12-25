import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ChevronDown,
  CircleAlert,
  Copy,
  FileCode,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  FolderOutput,
  Hash,
  LayoutGrid,
  ListChecks,
  Check,
  Package,
  RotateCw,
  Square,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import { PRESENTATION_ARENAS } from '../components/JourneyRail';
import {
  Mark,
  Rosette,
  Spinner,
  StageActions,
  StageLine,
  StageStatus,
  type MarkKind,
} from '../components/atelier/Atelier';
import type {
  ExportMaterializationProfile,
  ExportArenaSession,
  ProductArenaSession,
} from './arena-sessions';
import { buildWorkspaceTree, type WorkspaceTreeNode } from './workspace-tree';

const PROFILE_LABELS: Readonly<Record<ExportMaterializationProfile, string>> = {
  'complete-project': 'Complete app',
  'clean-source': 'App files only',
};

const fileIcon = (path: string): LucideIcon =>
  path.endsWith('.css')
    ? Hash
    : path.endsWith('.json')
      ? FileJson
      : path.endsWith('.md') || path.endsWith('.txt') || path.startsWith('.gitignore')
        ? FileText
        : FileCode;

const bytes = (content: string): number => new TextEncoder().encode(content).length;
const sizeLabel = (value: number): string =>
  value < 1024
    ? `${value} B`
    : value < 10 * 1024
      ? `${(value / 1024).toFixed(1)} KB`
      : `${Math.round(value / 1024)} KB`;
const shortHash = (value: string): string => value.replace(/^sha256:/u, '').slice(0, 8);
const manifestHashLabel = (value: string): string => {
  const hex = value.replace(/^sha256:/u, '');
  return hex.length > 12 ? `${hex.slice(0, 8)}…${hex.slice(-4)}` : hex;
};

type RowState = 'done' | 'todo' | 'blocked' | 'working';

const ReadinessRow = ({
  state,
  title,
  detail,
  action,
}: {
  readonly state: RowState;
  readonly title: string;
  readonly detail: string;
  readonly action?: React.ReactNode;
}) => {
  const mark: MarkKind =
    state === 'done' ? 'confirmed' : state === 'blocked' ? 'unresolved' : 'open';
  return (
    <li className="readiness-row" data-state={state}>
      {state === 'working' ? <Spinner size={16} /> : <Mark kind={mark} r={8} />}
      <span>
        <strong>{title}</strong>
        <small>{detail}</small>
      </span>
      {action}
    </li>
  );
};

/** The app started in Preview goes on running here, so it must also be possible to stop it here. */
const RunningAppNotice = ({ product }: { readonly product: ProductArenaSession }) => {
  const { appPreview } = useSyncExternalStore(
    product.subscribe,
    product.getSnapshot,
    product.getSnapshot,
  );
  useEffect(() => {
    void product.findRunningApp();
    const timer = setInterval(() => void product.findRunningApp(), 15_000);
    return () => clearInterval(timer);
  }, [product]);
  const stopping = appPreview.status === 'stopping';
  const unknown = appPreview.status === 'unknown';
  if (appPreview.status !== 'running' && !stopping && !unknown) return null;
  return (
    <div className="alert canvas-alert" role="status">
      <TriangleAlert aria-hidden="true" />
      <div>
        <strong>{unknown ? 'Your app may still be running' : 'Your app is still running'}</strong>
        <span>
          {appPreview.error ??
            'It was started in Preview and uses this project’s sandbox. Exporting does not need it.'}
        </span>
      </div>
      <button
        type="button"
        className="button button-sm"
        disabled={stopping}
        onClick={() => product.startAppPreview('stop')}
      >
        <Square aria-hidden="true" />
        {stopping ? 'Stopping…' : 'Stop the app'}
      </button>
    </div>
  );
};

export const ExportWorkspace = ({
  session,
  product,
  onOpenProjects,
}: {
  readonly session: ExportArenaSession;
  readonly product: ProductArenaSession;
  readonly onOpenProjects?: (() => void) | undefined;
}) => {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [destination, setDestination] = useState('VibeProductPal-V1-Export');
  const [overwrite, setOverwrite] = useState(false);
  const [profile, setProfile] = useState<ExportMaterializationProfile>('complete-project');
  const [saved, setSaved] = useState<{ readonly folder: string; readonly written: boolean } | null>(
    null,
  );
  const [copied, setCopied] = useState(false);
  // Writing a folder takes a moment; it is one export, not one per click.
  const [writing, setWriting] = useState(false);
  useEffect(() => headingRef.current?.focus(), []);
  const canonicalProfile = state.package?.artifact.materializationProfile;
  useEffect(() => {
    if (canonicalProfile !== undefined) setProfile(canonicalProfile);
  }, [canonicalProfile]);

  const arenas = state.project.arenas;
  const upstream = PRESENTATION_ARENAS.filter((arena) => arena !== 'Export');
  const acceptedArenas = upstream.filter(
    (arena) => arenas[arena].currentAcceptedSnapshotId !== undefined,
  );
  const accepted = acceptedArenas.length === upstream.length;
  const unresolvedImpacts = PRESENTATION_ARENAS.filter(
    (arena) => arenas[arena].downstreamStatus !== 'current',
  );
  const packageMatchesProfile = state.package?.artifact.materializationProfile === profile;
  const buildReady = state.package !== null && packageMatchesProfile;
  const releaseReady = accepted && buildReady && unresolvedImpacts.length === 0;
  const acceptedExportSnapshot = arenas.Export.acceptedSnapshots.find(
    (snapshot) => snapshot.id === arenas.Export.currentAcceptedSnapshotId,
  );
  const exportAccepted =
    packageMatchesProfile &&
    acceptedExportSnapshot?.sourceWorkingRevision === arenas.Export.workingRevision;
  const readinessText = !accepted
    ? `${acceptedArenas.length} of ${upstream.length} product steps are saved.`
    : unresolvedImpacts.length > 0
      ? 'A product step changed after it was saved. Review it before exporting.'
      : !buildReady
        ? 'Check the selected files to prepare this export.'
        : !exportAccepted
          ? 'The files are checked. Confirm them to unlock export.'
          : 'Everything is ready to export.';
  const errorText = state.lastError?.replace(/^[A-Z0-9_]+:\s*/u, '') ?? null;
  const preparing = state.lastOutcome === 'Preparing the files…';
  const files = state.package?.files ?? [];
  const totalBytes = useMemo(
    () => files.reduce((sum, file) => sum + bytes(file.content), 0),
    [files],
  );
  const tree = useMemo(() => buildWorkspaceTree(files), [files]);
  /** Every folder at any depth, with the files it holds; names are the path segments. */
  const renderPackageTree = (
    nodes: readonly WorkspaceTreeNode<{
      readonly path: string;
      readonly content: string;
      readonly sha256: string;
    }>[],
  ): React.ReactNode =>
    nodes.map((node) => {
      if (node.kind === 'file') {
        const Icon = fileIcon(node.path);
        return (
          <li key={node.path}>
            <Icon aria-hidden="true" />
            <code>{node.name}</code>
            <span className="package-hash">{shortHash(node.file.sha256)}</span>
            <span className="package-size">{sizeLabel(bytes(node.file.content))}</span>
          </li>
        );
      }
      return (
        <li key={`folder:${node.path}`} className="package-folder">
          <span className="package-folder-name">
            <ChevronDown className="package-folder-chevron" aria-hidden="true" />
            <FolderOpen aria-hidden="true" />
            {node.name}
          </span>
          <ul>{renderPackageTree(node.children)}</ul>
        </li>
      );
    });
  const canExport = releaseReady && exportAccepted && destination.trim() !== '';
  const folderName =
    destination
      .trim()
      .replace(/[^A-Za-z0-9._-]+/gu, '-')
      .replace(/^-+|-+$/gu, '') || 'VibeProductPal-Export';

  if (saved !== null)
    return (
      <div className="export-workspace canvas-arena">
        <header className="arena-header canvas-arena-header">
          <p className="overline">Step V of V · Export</p>
          <h1 ref={headingRef} tabIndex={-1} className="arena-title">
            Export the app
          </h1>
          <p className="arena-subtitle">
            {saved.written ? 'Written to a folder you chose' : 'Downloaded as one package file'}
          </p>
        </header>
        <RunningAppNotice product={product} />
        <section className="canvas-well-shell export-saved-shell" aria-label="Export saved">
          <div className="panel-plane export-saved">
            <span className="export-seal" aria-hidden="true">
              <Rosette
                states={Array.from({ length: 8 }, () => 'confirmed' as const)}
                r={54}
                inner={0.7}
                label={false}
              />
              <span className="export-seal-check">
                <Check />
              </span>
            </span>
            <h2>Export saved.</h2>
            <p>
              {saved.written
                ? `Your app is in ${saved.folder} — ${files.length} files, with SHA256SUMS so anyone can verify them. It runs on its own: install, then start it.`
                : `This browser cannot write folders, so the ${files.length} files were downloaded together as ${saved.folder}.vpp-export.json.`}
            </p>
            {saved.written ? (
              <div className="export-commands well">
                <code>
                  $ cd {saved.folder}
                  {'\n'}$ pnpm install &amp;&amp; pnpm dev
                </code>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={copied ? 'Copied' : 'Copy the commands'}
                  onClick={() => {
                    void navigator.clipboard
                      ?.writeText(`cd ${saved.folder}\npnpm install && pnpm dev`)
                      .then(() => setCopied(true))
                      .catch(() => undefined);
                  }}
                >
                  {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                </button>
              </div>
            ) : null}
            <div className="workspace-actions">
              {onOpenProjects === undefined ? null : (
                <button type="button" className="button button-lg" onClick={onOpenProjects}>
                  <LayoutGrid aria-hidden="true" />
                  Back to projects
                </button>
              )}
              <button
                type="button"
                className="button button-quiet button-lg"
                onClick={() => setSaved(null)}
              >
                <RotateCw aria-hidden="true" />
                Export again
              </button>
            </div>
          </div>
        </section>
        <StageStatus>
          <StageLine mark="confirmed" text="Export saved · this is the last step" />
        </StageStatus>
      </div>
    );

  return (
    <div className="export-workspace canvas-arena">
      <header className="arena-header canvas-arena-header">
        <p className="overline">Step V of V · Export</p>
        <h1 ref={headingRef} tabIndex={-1} className="arena-title">
          Export the app
        </h1>
        <p className="arena-subtitle">
          Choose the files, confirm readiness, then write them to a folder
        </p>
      </header>
      <RunningAppNotice product={product} />

      {errorText && (
        <div className="alert canvas-alert" role="alert">
          <CircleAlert aria-hidden="true" />
          <div>
            <strong>Not ready yet</strong>
            <span>{errorText}</span>
          </div>
        </div>
      )}
      <p className="sr-announcement" role="status" aria-live="polite">
        {state.lastOutcome}
      </p>

      <div className="export-body">
        <form
          id="export-form"
          className="export-main export-decision-sheet"
          onSubmit={(event) => {
            event.preventDefault();
            const folder = folderName;
            const written =
              typeof (window as { showDirectoryPicker?: unknown }).showDirectoryPicker ===
              'function';
            if (writing) return;
            setWriting(true);
            void session
              .materialize(destination.trim(), overwrite)
              .then((ok) => {
                if (!ok) return;
                setSaved({ folder, written });
                toast.success('Export saved');
              })
              .finally(() => setWriting(false));
          }}
        >
          <section className="export-section panel-plane" aria-labelledby="export-format-title">
            <header className="export-section-heading">
              <span className="export-section-number" aria-hidden="true">
                i.
              </span>
              <p className="overline">What</p>
              <h2 id="export-format-title">Choose the export</h2>
            </header>
            <div className="export-format-options">
              <button
                type="button"
                className={profile === 'complete-project' ? 'is-selected' : ''}
                aria-pressed={profile === 'complete-project'}
                onClick={() => setProfile('complete-project')}
              >
                <span className="format-radio" aria-hidden="true" />
                <strong>Complete app</strong>
                <span>App files, tests, docs and the .vpp record.</span>
                <Package className="format-icon" aria-hidden="true" />
              </button>
              <button
                type="button"
                className={profile === 'clean-source' ? 'is-selected' : ''}
                aria-pressed={profile === 'clean-source'}
                onClick={() => setProfile('clean-source')}
              >
                <span className="format-radio" aria-hidden="true" />
                <strong>App files only</strong>
                <span>Just what is needed to run the app.</span>
                <FileCode className="format-icon" aria-hidden="true" />
              </button>
            </div>
          </section>

          <section
            className="export-section export-readiness panel-plane"
            aria-labelledby="export-readiness-title"
          >
            <header className="export-section-heading">
              <span className="export-section-number" aria-hidden="true">
                ii.
              </span>
              <p className="overline">Readiness</p>
              <h2 id="export-readiness-title">
                {exportAccepted ? 'Ready to export' : 'Finish the check'}
              </h2>
              <p id="export-readiness-description" className="screen-reader-only">
                {readinessText}
              </p>
            </header>
            <ol className="readiness-rows">
              <ReadinessRow
                state={accepted ? 'done' : 'todo'}
                title={accepted ? 'Every step is saved' : 'Save every step'}
                detail={`Plan, Structure, Design and Preview · ${acceptedArenas.length} of ${upstream.length}`}
              />
              <ReadinessRow
                state={unresolvedImpacts.length === 0 ? 'done' : 'blocked'}
                title={
                  unresolvedImpacts.length === 0 ? 'Nothing changed since' : 'A step changed since'
                }
                detail={
                  unresolvedImpacts.length === 0
                    ? 'No step was edited after it was saved'
                    : 'A product step changed after it was saved — review it before exporting'
                }
              />
              <ReadinessRow
                state={preparing ? 'working' : buildReady ? 'done' : 'todo'}
                title={buildReady ? 'Files checked' : 'Check the files'}
                detail={
                  buildReady
                    ? `${files.length} files · manifest hashed`
                    : `Prepare the package for “${PROFILE_LABELS[profile]}”`
                }
                action={
                  <button
                    className={buildReady ? 'button button-quiet button-sm' : 'button button-sm'}
                    type="button"
                    onClick={() => session.prepare(undefined, profile)}
                  >
                    {buildReady ? (
                      <RotateCw aria-hidden="true" />
                    ) : (
                      <ListChecks aria-hidden="true" />
                    )}
                    {buildReady ? 'Check again' : 'Check files'}
                  </button>
                }
              />
              <ReadinessRow
                state={exportAccepted ? 'done' : 'todo'}
                title={exportAccepted ? 'Files confirmed' : 'Confirm the files'}
                detail={
                  exportAccepted && acceptedExportSnapshot !== undefined
                    ? `Accepted as export revision ${acceptedExportSnapshot.sourceWorkingRevision}`
                    : 'Unlocks the export'
                }
                action={
                  exportAccepted ? undefined : (
                    <button
                      className="button button-sm"
                      type="button"
                      disabled={!buildReady || exportAccepted}
                      onClick={() => session.acceptSnapshot()}
                    >
                      <Check aria-hidden="true" />
                      Confirm files
                    </button>
                  )
                }
              />
            </ol>
          </section>

          <section
            className="export-section export-destination panel-plane"
            aria-labelledby="export-destination-title"
          >
            <header className="export-section-heading">
              <span className="export-section-number" aria-hidden="true">
                iii.
              </span>
              <p className="overline">Destination</p>
              <h2 id="export-destination-title">Choose the folder</h2>
            </header>
            <div className="export-destination-fields">
              <label className="field" htmlFor="export-destination">
                Folder name
                <span className="input-with-icon">
                  <Folder aria-hidden="true" />
                  <input
                    id="export-destination"
                    value={destination}
                    onChange={(event) => setDestination(event.currentTarget.value)}
                  />
                </span>
              </label>
              <label className="toggle">
                <input
                  type="checkbox"
                  role="switch"
                  checked={overwrite}
                  onChange={(event) => setOverwrite(event.currentTarget.checked)}
                />
                Replace existing files
              </label>
            </div>
            <p className="export-destination-note">
              You pick where it goes when you export. Nothing is overwritten unless you allow it.
            </p>
          </section>
        </form>

        <aside className="export-manifest panel-plane" aria-labelledby="export-manifest-title">
          <header className="export-manifest-heading" data-checked={state.package !== null}>
            <p className="overline">Manifest</p>
            {state.package === null ? (
              <>
                <h2 id="export-manifest-title">Not checked yet</h2>
                <p>
                  Check the files and the exact list — every path, size and SHA-256 — appears here
                  before anything is written.
                </p>
              </>
            ) : (
              <>
                <h2 id="export-manifest-title">
                  {files.length} files · {sizeLabel(totalBytes)}
                </h2>
                <span className="chip export-manifest-profile">
                  {PROFILE_LABELS[state.package.artifact.materializationProfile]}
                </span>
                <p className="export-manifest-hash">
                  manifest{' '}
                  <code>sha256:{manifestHashLabel(state.package.artifact.manifestHash)}</code>
                </p>
              </>
            )}
          </header>
          {state.package === null ? (
            <div className="export-manifest-skeleton" aria-hidden="true">
              {Array.from({ length: 9 }, (_, index) => (
                <span
                  key={index}
                  style={{
                    width: `calc(100% - ${(index % 3) * 40}px)`,
                    opacity: 0.5 - index * 0.04,
                  }}
                />
              ))}
            </div>
          ) : (
            <details className="export-technical-details" open>
              <summary className="screen-reader-only">
                Technical details · {files.length} files
              </summary>
              <ul className="package-tree" tabIndex={0} aria-label="Files to be written">
                {renderPackageTree(tree)}
              </ul>
            </details>
          )}
        </aside>
      </div>

      <StageStatus>
        <StageLine
          mark={
            preparing || writing
              ? 'spinner'
              : exportAccepted && releaseReady
                ? 'confirmed'
                : unresolvedImpacts.length > 0
                  ? 'unresolved'
                  : 'open'
          }
          text={
            writing
              ? 'Writing the files…'
              : preparing
                ? 'Checking the files…'
                : readinessText.replace(/\.$/u, '')
          }
        />
      </StageStatus>
      <StageActions>
        <button
          className="button button-accent"
          type="submit"
          form="export-form"
          aria-describedby="export-readiness-description"
          disabled={!canExport || writing}
        >
          Export files
          <FolderOutput aria-hidden="true" />
        </button>
      </StageActions>
    </div>
  );
};
