import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { closestCenter, DndContext, type DragEndEvent } from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  useSortable,
  horizontalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  AppWindow,
  Check,
  ExternalLink,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleX,
  FileCode,
  FileJson,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  GitCompare,
  Hash,
  Lock,
  Pencil,
  Play,
  RotateCw,
  Search,
  Square,
  Trash2,
  TriangleAlert,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  acceptedRevisionLabel,
  at,
  Mark,
  Segmented,
  StageActions,
  StageLine,
  StageStatus,
  stageStatusFrom,
} from '../components/atelier/Atelier';
import {
  sha256Text,
  validateWorkspacePath,
  type ProductSourceFileV1,
  type WorkspaceOperation,
} from '@vibeproductpal/domain';
import type { ProductArenaSession, ProductSessionSnapshot } from './arena-sessions';
import {
  isFullStackProduct,
  notBuiltLines,
  planStatusFor,
  verificationHeadline,
} from './app-status';
import { CodeMirrorSourceEditor } from './CodeMirrorSourceEditor';
import { buildWorkspaceTree, type WorkspaceTreeNode } from './workspace-tree';

const escapeStyle = (value: string) => value.replaceAll('</style', '<\\/style');
const previewDocument = (files: readonly ProductSourceFileV1[], nonce: number): string => {
  const product = files.find((file) => file.path === 'src/product.ts')?.content ?? '';
  const marker = 'export const product = ';
  const start = product.indexOf(marker);
  const strictEnd = product.lastIndexOf(' as unknown as ProductModel;');
  const end = strictEnd >= 0 ? strictEnd : product.lastIndexOf(' as ProductModel;');
  let model: unknown = { screens: [], nodes: [] };
  try {
    if (start >= 0 && end > start) model = JSON.parse(product.slice(start + marker.length, end));
  } catch {
    /* diagnostics report malformed source */
  }
  const css = escapeStyle(files.find((file) => file.path === 'src/styles.css')?.content ?? '');
  return `<!doctype html><html><head><meta charset="utf-8"><style>${css}html,body,#root{width:100%;height:100%;overflow:hidden}.app-shell{transform-origin:top left}</style></head><body><div id="root"></div><script>const model=${JSON.stringify(model)};let screen=model.screens?.[0];const root=document.getElementById('root');function draw(){root.textContent='';const nodes=(model.nodes||[]).filter(n=>n.screenId===screen?.id);const map=new Map((model.nodes||[]).map(n=>[n.id,n]));const rootNode=nodes.find(n=>n.id===screen?.rootNodeId);const shell=document.createElement('main');shell.className='app-shell';shell.setAttribute('aria-label','Live product preview');if(rootNode?.backgroundColor)shell.style.background=rootNode.backgroundColor;for(const n of nodes.filter(n=>n.kind!=='Screen').sort((a,b)=>a.order-b.order)){let x=n.x,y=n.y,p=n.parentId?map.get(n.parentId):null,seen=new Set;while(p&&!seen.has(p.id)){seen.add(p.id);x+=p.x;y+=p.y;p=p.parentId?map.get(p.parentId):null}const el=document.createElement(n.kind==='Button'?'button':'div');el.className='product-node product-node--'+n.kind.toLowerCase();Object.assign(el.style,{left:x+'px',top:y+'px',width:n.width+'px',height:n.height+'px',color:n.color||'',background:n.backgroundColor||'',fontSize:n.fontSize?n.fontSize+'px':'',fontWeight:n.fontWeight||'',borderRadius:n.borderRadius?n.borderRadius+'px':'',opacity:n.opacity??1});el.textContent=n.text||(n.kind==='Image'?'Image':'');if(n.kind==='Button'){el.type='button';el.onclick=()=>{if(n.action?.type==='navigate'){screen=model.screens.find(s=>s.id===n.action.targetScreenId)||screen;draw();return}el.setAttribute('aria-pressed','true');el.textContent=(n.text||'Action')+' ✓'}}shell.appendChild(el)}root.appendChild(shell);const width=rootNode?.width||1024,height=rootNode?.height||768;const scale=Math.min(innerWidth/width,innerHeight/height);shell.style.transform='scale('+scale+')'}draw();window.addEventListener('resize',draw);window.__vppPreview=${nonce};<\/script></body></html>`;
};

type ThumbnailNode = {
  readonly id: string;
  readonly screenId: string;
  readonly parentId: string | null;
  readonly order?: number;
  readonly kind: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly text?: string;
  readonly color?: string;
  readonly backgroundColor?: string;
  readonly fontSize?: number;
  readonly fontWeight?: number;
  readonly borderRadius?: number;
  readonly visible?: boolean;
};

/**
 * The saved design's first screen, drawn small: what "Build Prototype" will
 * turn into an app. Read from the accepted Design snapshot, never from the
 * working copy, so it shows exactly what the build will use.
 */
const SavedDesignThumbnail = ({
  project,
  style,
}: {
  readonly project: ProductSessionSnapshot['project'];
  readonly style: React.CSSProperties;
}) => {
  const design = project.arenas?.Design;
  const snapshot = design?.acceptedSnapshots.find(
    (item) => item.id === design.currentAcceptedSnapshotId,
  );
  const payload = snapshot?.payload as
    | {
        readonly screens?: readonly { readonly id: string; readonly rootNodeId: string }[];
        readonly nodes?: readonly ThumbnailNode[];
      }
    | undefined;
  const screen = payload?.screens?.[0];
  const nodes = (payload?.nodes ?? []).filter((node) => node.screenId === screen?.id);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const origin = (node: ThumbnailNode) => {
    let x = node.x;
    let y = node.y;
    const seen = new Set<string>();
    for (
      let parent = node.parentId === null ? undefined : byId.get(node.parentId);
      parent !== undefined && !seen.has(parent.id);
      parent = parent.parentId === null ? undefined : byId.get(parent.parentId)
    ) {
      seen.add(parent.id);
      x += parent.x;
      y += parent.y;
    }
    return { x, y };
  };
  const root = screen === undefined ? undefined : byId.get(screen.rootNodeId);
  return (
    <span className="mini-screen" aria-hidden="true" style={style}>
      <span
        className="mini-screen-plane"
        style={{ background: root?.backgroundColor ?? '#0d0f11' }}
      >
        {nodes
          .filter((node) => node.kind !== 'Screen' && node.visible !== false)
          .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
          .map((node) => {
            const at = origin(node);
            return (
              <span
                key={node.id}
                className="mini-screen-node"
                style={{
                  left: at.x,
                  top: at.y,
                  width: node.width,
                  height: node.height,
                  color: node.color,
                  background: node.backgroundColor,
                  borderRadius: node.borderRadius,
                  fontSize: node.fontSize ?? 14,
                  fontWeight: node.fontWeight,
                }}
              >
                {node.text}
              </span>
            );
          })}
      </span>
    </span>
  );
};

const fileIcon = (path: string): LucideIcon =>
  path.endsWith('.css')
    ? Hash
    : path.endsWith('.json')
      ? FileJson
      : path.endsWith('.md')
        ? FileText
        : FileCode;

/** The route the preview opens on: the first screen of the generated model. */
const firstRoute = (files: readonly ProductSourceFileV1[]): string => {
  const product = files.find((file) => file.path === 'src/product.ts')?.content ?? '';
  const match = /"route":\s*"([^"]*)"/u.exec(product);
  return match?.[1] ?? '/';
};

const SortableSourceTab = ({
  path,
  active,
  changed,
  onOpen,
}: {
  readonly path: string;
  readonly active: boolean;
  readonly changed: boolean;
  readonly onOpen: () => void;
}) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: path,
  });
  const Icon = fileIcon(path);
  return (
    <button
      ref={setNodeRef}
      type="button"
      className={active ? 'source-tab is-active' : 'source-tab'}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.55 : 1,
      }}
      {...attributes}
      {...listeners}
      onClick={onOpen}
    >
      <Icon aria-hidden="true" />
      {path.split('/').at(-1)}
      {/* One trailing slot on every tab, so tabs keep their width as they change. */}
      <span className="source-tab-slot">
        {changed ? (
          <span className="source-tab-changed" aria-label="changed" />
        ) : active ? (
          <X className="source-tab-close" aria-hidden="true" />
        ) : null}
      </span>
    </button>
  );
};

const CHECK_STATUS_WORDS = {
  'not-run': 'Not run',
  running: 'Running',
  passed: 'Passed',
  failed: 'Failed',
} as const;

/**
 * The full-stack app's own preview. It is the running app, served by the
 * sandbox on its own origin, never the mock drawn from the source. Starting
 * can take minutes, so progress is said out loud and stop stays available.
 */
export const FullStackPreview = ({
  preview,
  outOfDateWithPlan,
  checksFailed,
  planArenas,
  gaps,
  regeneration,
  regenerating,
  onStart,
  onSetUp,
  onStop,
  onRegenerate,
  onCheck,
}: {
  readonly preview: ProductSessionSnapshot['appPreview'];
  readonly outOfDateWithPlan: boolean;
  readonly checksFailed: boolean;
  readonly planArenas: readonly ('System' | 'Design')[];
  readonly gaps: readonly string[];
  readonly regeneration: ProductSessionSnapshot['regeneration'];
  readonly regenerating: boolean;
  readonly onStart: (action: 'start' | 'restart') => void;
  readonly onSetUp: () => void;
  readonly onStop: () => void;
  readonly onRegenerate: () => void;
  /** Confirms with the server that the app shown here is still running. */
  readonly onCheck: () => void;
}) => {
  const running = preview.status === 'running' && preview.url !== null;
  // The server says the app answers; only the frame's own load says it is on screen.
  const [shownUrl, setShownUrl] = useState<string | null>(null);
  const shown = running && shownUrl === preview.url;
  const check = useRef(onCheck);
  useEffect(() => {
    check.current = onCheck;
  });
  // Opening this view reloads the frame, so ask at once, after a source change, and then regularly.
  useEffect(() => {
    if (!running) {
      setShownUrl(null);
      return undefined;
    }
    check.current();
    const timer = setInterval(() => check.current(), 15_000);
    return () => clearInterval(timer);
  }, [running, preview.outOfDate]);
  const starting = preview.status === 'starting';
  const stopping = preview.status === 'stopping';
  const busy = starting || stopping;
  // The server names this one cause, because here the person can fix it from this page.
  const needsSetUp =
    preview.status === 'failed' && (preview.error ?? '').includes('runtime-image-missing');
  const planWords = planArenas
    .map((arena) => (arena === 'System' ? 'System' : 'Design'))
    .join(' and ');
  return (
    <section
      className="canvas-well-shell product-dominant-preview app-preview-shell"
      aria-label="Working app preview"
    >
      <div className="well preview-well">
        <div className="preview-browser-bar">
          <span className="preview-address">
            <Lock aria-hidden="true" />
            <span className="mono">
              {running
                ? preview.url
                : preview.status === 'unknown'
                  ? 'An app may be running'
                  : 'The app is not running'}
            </span>
          </span>
          <span className="runtime-live-state" role="status">
            <span className="live-dot" aria-hidden="true" />
            {preview.status === 'preparing'
              ? 'Setting up'
              : starting
                ? 'Starting'
                : stopping
                  ? 'Stopping'
                  : running
                    ? shown
                      ? 'Running'
                      : 'Opening'
                    : preview.status === 'unknown'
                      ? 'Not known'
                      : preview.status === 'failed' || preview.status === 'ended'
                        ? 'Not running'
                        : 'Stopped'}
          </span>
          {running || starting || preview.status === 'unknown' ? (
            <button type="button" className="button button-sm" disabled={stopping} onClick={onStop}>
              <Square aria-hidden="true" />
              Stop the app
            </button>
          ) : null}
          {running ? (
            <>
              <button
                type="button"
                className="button button-sm"
                disabled={busy}
                onClick={() => onStart('restart')}
              >
                <RotateCw aria-hidden="true" />
                Restart the app
              </button>
              <a
                className="button button-sm"
                href={preview.url ?? undefined}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExternalLink aria-hidden="true" />
                Open in new tab
              </a>
            </>
          ) : null}
        </div>

        {preview.error !== null && running ? (
          <div className="alert canvas-alert" role="alert">
            <CircleX aria-hidden="true" />
            <div>
              <strong>The app is still running</strong>
              <span>{preview.error}</span>
            </div>
          </div>
        ) : null}

        {preview.outOfDate && running ? (
          <div className="alert canvas-alert" role="status">
            <TriangleAlert aria-hidden="true" />
            <div>
              <strong>The running app is out of date</strong>
              <span>The source changed after this app started. Restart it to see the change.</span>
            </div>
          </div>
        ) : null}

        {outOfDateWithPlan ? (
          <div className="alert canvas-alert" role="alert">
            <TriangleAlert aria-hidden="true" />
            <div>
              <strong>This app is behind the approved plan</strong>
              <span>
                The {planWords} changed after this app was built. Rebuilding keeps any hand edits
                that do not conflict and names the files it could not merge.
              </span>
            </div>
            <button
              type="button"
              className="button button-sm"
              disabled={regenerating}
              onClick={onRegenerate}
            >
              <RotateCw aria-hidden="true" />
              {regenerating ? 'Rebuilding…' : 'Rebuild from the new plan'}
            </button>
          </div>
        ) : checksFailed ? (
          <div className="alert canvas-alert" role="status">
            <CircleAlert aria-hidden="true" />
            <div>
              <strong>Some checks failed</strong>
              <span>
                If an earlier version of this product made the app, rebuilding can fix that. It
                keeps your hand edits and names the files it could not merge.
              </span>
            </div>
            <button
              type="button"
              className="button button-sm"
              disabled={regenerating}
              onClick={onRegenerate}
            >
              <RotateCw aria-hidden="true" />
              {regenerating ? 'Rebuilding…' : 'Rebuild from the same plan'}
            </button>
          </div>
        ) : null}

        {regeneration !== null && regeneration.conflicts.length > 0 ? (
          <div className="alert canvas-alert" role="status">
            <CircleAlert aria-hidden="true" />
            <div>
              <strong>
                Your edits were kept in {regeneration.conflicts.length} file
                {regeneration.conflicts.length === 1 ? '' : 's'}
              </strong>
              <span>
                The plan also changed these files, so your version stays. Check them against the new
                plan:
              </span>
              <ul className="regen-conflicts">
                {regeneration.conflicts.map((path) => (
                  <li key={path} className="mono">
                    {path}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}

        <div className="product-preview-viewport app-preview-viewport">
          {running ? (
            <>
              {shown ? null : (
                <p className="app-preview-opening" role="status">
                  Opening the app…
                </p>
              )}
              <iframe
                key={preview.url ?? 'app'}
                className="product-source-preview-frame"
                title="Running app"
                src={preview.url ?? undefined}
                sandbox="allow-scripts allow-forms allow-same-origin"
                onLoad={() => setShownUrl(preview.url)}
              />
            </>
          ) : starting ? (
            <div className="app-preview-empty" role="status">
              <progress aria-label="Starting the app" />
              <p>
                Installing, building and starting the app. This can take a few minutes. You can stop
                it at any time.
              </p>
            </div>
          ) : preview.status === 'preparing' ? (
            <div className="app-preview-empty" role="status">
              <progress aria-label="Setting up this computer" />
              <p>
                Downloading what apps need to run. This happens once and can take a few minutes.
              </p>
            </div>
          ) : needsSetUp ? (
            <div className="app-preview-empty">
              <p>
                Apps run in an isolated container. This computer needs a one-time download of about
                100 MB before the first one can start.
              </p>
              <button type="button" className="button button-accent" onClick={onSetUp}>
                Set up this computer
              </button>
            </div>
          ) : preview.status === 'failed' || preview.status === 'ended' ? (
            <div className="app-preview-empty">
              <div className="alert" role="alert">
                <CircleX aria-hidden="true" />
                <div>
                  <strong>
                    {preview.status === 'ended' ? 'The app stopped' : 'The app did not start'}
                  </strong>
                  <span>{preview.error ?? 'Try again.'}</span>
                </div>
              </div>
              <button type="button" className="button" onClick={() => onStart('start')}>
                <Play aria-hidden="true" />
                {preview.status === 'ended' ? 'Start the app again' : 'Try again'}
              </button>
            </div>
          ) : (
            <div className="app-preview-empty">
              {preview.error !== null ? <p role="status">{preview.error}</p> : null}
              <p>Start the app to try it in a browser. It runs from your current source.</p>
              <button
                type="button"
                className="button button-accent"
                onClick={() => onStart('start')}
              >
                <Play aria-hidden="true" />
                Start the app
              </button>
            </div>
          )}
        </div>
      </div>

      {gaps.length === 0 ? null : (
        <details className="app-gaps" open={gaps.length <= 3}>
          <summary>
            <ChevronRight aria-hidden="true" />
            <span>Not built</span>
            <span className="chip">{gaps.length}</span>
          </summary>
          <ul>
            {gaps.map((gap, index) => (
              <li key={`${index}-${gap}`}>{gap}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
};

export const ProductWorkspace = ({
  session,
  onFocusChange,
}: {
  readonly session: ProductArenaSession;
  /** Which view is up and which file is open, so Product Pal's context can name it. */
  readonly onFocusChange?: (focus: {
    readonly view: 'preview' | 'source';
    readonly file: string;
  }) => void;
}) => {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [activePath, setActivePath] = useState('src/App.tsx');
  const [openPaths, setOpenPaths] = useState<readonly string[]>(['src/App.tsx']);
  const [previewNonce, setPreviewNonce] = useState(1);
  const [sourceQuery, setSourceQuery] = useState('');
  const [changedOnly, setChangedOnly] = useState(false);
  const [closedFolders, setClosedFolders] = useState<ReadonlySet<string>>(new Set());
  const [newPath, setNewPath] = useState('');
  const [renameTo, setRenameTo] = useState('');
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [fileNotice, setFileNotice] = useState<string | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  const [view, setView] = useState<'preview' | 'source'>('preview');
  useEffect(() => {
    onFocusChange?.({ view, file: activePath });
  }, [activePath, onFocusChange, view]);
  useEffect(() => headingRef.current?.focus(), []);
  const source = state.artifact?.source;
  const activeFile = source?.files.find((file) => file.path === activePath) ?? source?.files[0];
  const matches = (file: ProductSourceFileV1) =>
    (!changedOnly || state.sourceDrafts.has(file.path) || file.origin !== 'materialized') &&
    (sourceQuery.trim() === '' ||
      file.path.toLowerCase().includes(sourceQuery.trim().toLowerCase()) ||
      file.content.toLowerCase().includes(sourceQuery.trim().toLowerCase()));
  const visibleFiles = (source?.files ?? []).filter(matches);
  const issuesFor = (path: string) => state.diagnostics.filter((item) => item.file === path).length;
  const draft =
    activeFile === undefined ? '' : (state.sourceDrafts.get(activeFile.path) ?? activeFile.content);

  const previewSource = useMemo(
    () => previewDocument(source?.files ?? [], previewNonce),
    [source?.files, previewNonce],
  );
  const errorText =
    state.sourceSaveError ?? state.lastError?.replace(/^[A-Z0-9_]+:\s*/u, '') ?? null;
  const problems = state.diagnostics.length;
  const requirements = state.requirements ?? null;
  const saveStatus =
    state.sourceSaveError ??
    (state.verification === 'running'
      ? 'Running app checks…'
      : state.sourceDrafts.size > 0
        ? 'Saving app files…'
        : (state.lastError ?? state.lastOutcome));
  const workingRevision = state.project.arenas?.Product?.workingRevision;
  const status = stageStatusFrom(state.lastOutcome, state.lastError);
  const fullStack = isFullStackProduct(state.artifact);
  const planStatus = planStatusFor(state.artifact?.implementation, state.project);
  const verificationLabel = verificationHeadline(
    state.verification,
    state.checkProfile,
    problems,
    requirements,
    planStatus.behind,
  );
  const gapLines = notBuiltLines(state.artifact?.implementation?.gaps);

  if (state.artifact === null || source === undefined)
    return (
      <div className="product-workspace canvas-arena arena-fallback">
        <header className="arena-header canvas-arena-header">
          <p className="overline">Step IV of V · Preview</p>
          <p className="arena-title">Try the prototype</p>
          <p className="arena-subtitle">Nothing built yet — your saved design is the input</p>
        </header>
        <section className="canvas-well-shell" aria-labelledby="preview-empty-title">
          <div className="well well-dots-fine canvas-empty preview-empty-state" role="alert">
            <SavedDesignThumbnail project={state.project} style={at(-330, 96)} />
            <p className="derivation-caption" aria-hidden="true" style={at(-330, 259.7)}>
              Saved design
              {acceptedRevisionLabel(state.project, 'Design') === null
                ? ''
                : ` · ${acceptedRevisionLabel(state.project, 'Design')}`}
            </p>
            <span
              className="derivation-arrow"
              aria-hidden="true"
              style={at(-110, 172, { width: 70 })}
            />
            <span className="ghost-files" aria-hidden="true" style={at(-20, 100)}>
              {['src/App.tsx', 'src/product.ts', 'src/styles.css', 'tests/product.test.ts'].map(
                (path) => {
                  const Icon = fileIcon(path);
                  return (
                    <span key={path}>
                      <Icon aria-hidden="true" />
                      {path}
                    </span>
                  );
                },
              )}
            </span>
            <h1
              id="preview-empty-title"
              ref={headingRef}
              tabIndex={-1}
              className="empty-title"
              style={at(-300, 311.4, { width: 600 })}
            >
              Build the prototype.
            </h1>
            <p className="empty-body" style={at(-235, 355.9, { width: 470 })}>
              Turns your saved design into a working React + TypeScript app with a live preview,
              editable source and checks.
            </p>
            <div
              className="empty-actions empty-actions-single"
              style={at(-300, 450, { width: 600 })}
            >
              <button
                className="button button-accent button-lg"
                type="button"
                onClick={() => session.initialize()}
              >
                <Play aria-hidden="true" />
                Build Prototype
              </button>
            </div>
          </div>
        </section>
        <StageStatus>
          <StageLine
            mark="open"
            text={`Design saved${acceptedRevisionLabel(state.project, 'Design') === null ? '' : ` · ${acceptedRevisionLabel(state.project, 'Design')}`} — prototype not built`}
          />
        </StageStatus>
      </div>
    );

  const openFile = (path: string) => {
    setActivePath(path);
    setView('source');
    setOpenPaths((current) => (current.includes(path) ? current : [...current, path].slice(-5)));
  };
  const currentFiles = (): readonly ProductSourceFileV1[] =>
    session.getSnapshot().artifact?.source?.files ?? [];
  /**
   * Saves one file change through the save command. Open editor text is flushed
   * first, so the base hash names the bytes the person is looking at.
   */
  const saveFileChange = async (
    build: (files: readonly ProductSourceFileV1[]) => WorkspaceOperation | string,
  ): Promise<boolean> => {
    if (session.applyWorkspaceOperations === undefined) {
      setFileNotice('File changes are not available here.');
      return false;
    }
    if (!(await session.flushSourceEdits())) {
      setFileNotice('Save your open edits before changing files.');
      return false;
    }
    const built = build(currentFiles());
    if (typeof built === 'string') {
      setFileNotice(built);
      return false;
    }
    const outcome = await session.applyWorkspaceOperations([built]);
    if (!outcome.ok) {
      const reason = session.getSnapshot().lastError ?? 'The file change was not saved.';
      setFileNotice(reason.replace(/^[A-Z0-9_]+:\s*/u, ''));
      return false;
    }
    setFileNotice(null);
    return true;
  };
  const createFile = async () => {
    const path = newPath.trim();
    const saved = await saveFileChange((files) => {
      const valid = validateWorkspacePath(path);
      if (!valid.ok) return valid.error.message;
      if (files.some((file) => file.path === path)) return `${path} already exists.`;
      return { type: 'create', path, content: '' };
    });
    if (saved) {
      setNewPath('');
      openFile(path);
    }
  };
  const renameFile = async (from: string) => {
    const to = renameTo.trim();
    const saved = await saveFileChange((files) => {
      if (to === from) return 'Choose a different name.';
      const valid = validateWorkspacePath(to);
      if (!valid.ok) return valid.error.message;
      const current = files.find((file) => file.path === from);
      if (current === undefined) return `${from} is no longer in the app.`;
      if (files.some((file) => file.path === to)) return `${to} already exists.`;
      return { type: 'rename', path: from, to, baseSha256: sha256Text(current.content) };
    });
    if (saved) {
      setRenameTo('');
      setOpenPaths((current) => current.map((path) => (path === from ? to : path)));
      setActivePath(to);
    }
  };
  const deleteFile = async (path: string) => {
    const saved = await saveFileChange((files) => {
      const current = files.find((file) => file.path === path);
      if (current === undefined) return `${path} is no longer in the app.`;
      return { type: 'delete', path, baseSha256: sha256Text(current.content) };
    });
    setPendingDelete(null);
    if (!saved) return;
    setOpenPaths((current) => current.filter((item) => item !== path));
    const remaining = currentFiles();
    if (remaining.length > 0 && activePath === path) setActivePath(remaining[0]!.path);
  };
  const renderTree = (
    nodes: readonly WorkspaceTreeNode<ProductSourceFileV1>[],
    depth: number,
  ): React.ReactNode =>
    nodes.map((node) => {
      if (node.kind === 'file') return fileRow(node.file, depth);
      const closed = closedFolders.has(node.path);
      return (
        <li key={`folder:${node.path}`}>
          <button
            type="button"
            className="source-file source-folder"
            style={{ '--depth': depth } as React.CSSProperties}
            aria-expanded={!closed}
            onClick={() =>
              setClosedFolders((current) => {
                const next = new Set(current);
                if (next.has(node.path)) next.delete(node.path);
                else next.add(node.path);
                return next;
              })
            }
          >
            {closed ? (
              <ChevronRight className="source-folder-chevron" aria-hidden="true" />
            ) : (
              <ChevronDown className="source-folder-chevron" aria-hidden="true" />
            )}
            {closed ? <Folder aria-hidden="true" /> : <FolderOpen aria-hidden="true" />}
            <span className="source-file-name">{node.name}</span>
          </button>
          {closed ? null : <ol>{renderTree(node.children, depth + 1)}</ol>}
        </li>
      );
    });
  const fileRow = (file: ProductSourceFileV1, depth: number) => {
    const Icon = fileIcon(file.path);
    const issues = issuesFor(file.path);
    return (
      <li key={file.path}>
        <button
          type="button"
          className={activeFile?.path === file.path ? 'source-file is-active' : 'source-file'}
          style={{ '--depth': depth } as React.CSSProperties}
          aria-current={activeFile?.path === file.path ? 'true' : undefined}
          onClick={() => openFile(file.path)}
        >
          <Icon aria-hidden="true" />
          <span className="source-file-name">{file.path.split('/').at(-1)}</span>
          {issues > 0 ? <span className="source-file-issues">{issues}</span> : null}
          {state.sourceDrafts.has(file.path) || file.origin !== 'materialized' ? (
            <span className="source-file-changed" aria-label="changed" />
          ) : null}
        </button>
      </li>
    );
  };

  return (
    <div className="product-workspace product-source-workbench canvas-arena" data-view={view}>
      <header className="arena-header canvas-arena-header">
        <p className="overline">Step IV of V · Preview</p>
        <h1 ref={headingRef} tabIndex={-1} className="arena-title">
          Try the prototype
        </h1>
        <p className="arena-subtitle">
          {view === 'preview'
            ? 'A working React + TypeScript app, built from your saved design'
            : 'Edit the source; the preview rebuilds as you type'}
        </p>
        <div className="arena-header-tools">
          <span
            className="chip product-build-state"
            role="status"
            data-verification={state.verification}
          >
            {state.verification === 'passed' ? (
              <Mark kind="confirmed" r={4.5} />
            ) : state.verification === 'failed' ? (
              <CircleX aria-hidden="true" />
            ) : (
              <Mark kind="open" r={4.5} />
            )}
            {verificationLabel}
          </span>
          <Segmented
            label="App views"
            className="prototype-screen-switch"
            value={view}
            onChange={setView}
            items={[
              { value: 'preview', label: 'Preview', icon: <AppWindow aria-hidden="true" /> },
              { value: 'source', label: 'Code', icon: <FileCode aria-hidden="true" /> },
            ]}
          />
        </div>
      </header>
      {errorText && (
        <div className="alert canvas-alert" role="alert">
          <CircleAlert aria-hidden="true" />
          <div>
            <strong>Change not saved</strong>
            <span>{errorText}</span>
          </div>
        </div>
      )}
      {view === 'preview' && fullStack ? (
        <FullStackPreview
          preview={state.appPreview}
          outOfDateWithPlan={planStatus.behind}
          checksFailed={
            state.verification === 'failed' && state.artifact.implementation !== undefined
          }
          planArenas={planStatus.arenas}
          gaps={gapLines}
          regeneration={state.regeneration}
          regenerating={regenerating}
          onStart={(action) => {
            session.startAppPreview(action);
          }}
          onSetUp={() => {
            session.setUpComputer();
          }}
          onStop={() => {
            session.startAppPreview('stop');
          }}
          onRegenerate={() => {
            setRegenerating(true);
            void session.regenerateProduct().finally(() => setRegenerating(false));
          }}
          onCheck={() => {
            void session.checkAppPreview();
          }}
        />
      ) : view === 'preview' ? (
        <section
          className="canvas-well-shell product-dominant-preview"
          aria-label="Working app preview"
          data-preview-document-size={previewSource.length}
        >
          <div className="well preview-well">
            <div className="preview-browser-bar">
              <button
                type="button"
                className="icon-button"
                aria-label="Reload preview"
                onClick={() => setPreviewNonce((value) => value + 1)}
              >
                <RotateCw aria-hidden="true" />
              </button>
              <span className="preview-address">
                <Lock aria-hidden="true" />
                <span className="mono">preview · {firstRoute(source.files)}</span>
              </span>
              <span className="runtime-live-state">
                <span className="live-dot" aria-hidden="true" />
                Interactive
              </span>
            </div>
            <div className="product-preview-viewport">
              <iframe
                key={previewNonce}
                className="product-source-preview-frame"
                title="Interactive app preview"
                srcDoc={previewSource}
                sandbox="allow-scripts"
              />
            </div>
          </div>
        </section>
      ) : (
        <section className="product-ide-screen" aria-label="App IDE">
          <aside className="product-source-tree side-panel panel-plane" aria-label="App files">
            <div className="side-panel-heading">
              <h2 className="overline">Files · {source.files.length}</h2>
              <button
                type="button"
                className="chip source-changed-toggle"
                aria-pressed={changedOnly}
                onClick={() => setChangedOnly((current) => !current)}
              >
                <GitCompare aria-hidden="true" />
                {changedOnly ? 'All files' : 'Changed'}
              </button>
            </div>
            <label className="panel-search input-with-icon">
              <span className="screen-reader-only">Search project source</span>
              <Search aria-hidden="true" />
              <input
                className="input"
                type="search"
                value={sourceQuery}
                placeholder="Search files and source"
                onChange={(event) => setSourceQuery(event.currentTarget.value)}
              />
            </label>
            <form
              className="source-file-form"
              aria-label="New app file"
              onSubmit={(event) => {
                event.preventDefault();
                if (newPath.trim() !== '') void createFile();
              }}
            >
              <label className="screen-reader-only" htmlFor="new-app-file">
                New file path
              </label>
              <input
                id="new-app-file"
                className="input"
                value={newPath}
                placeholder="src/features/new-file.tsx"
                onChange={(event) => setNewPath(event.currentTarget.value)}
              />
              <button type="submit" className="button button-sm" disabled={newPath.trim() === ''}>
                <FilePlus aria-hidden="true" />
                Create file
              </button>
            </form>
            <ol className="source-tree">{renderTree(buildWorkspaceTree(visibleFiles), 0)}</ol>
            {activeFile !== undefined ? (
              <div className="source-file-actions" aria-label="Selected file">
                <form
                  className="source-file-form"
                  aria-label="Rename file"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (renameTo.trim() !== '') void renameFile(activeFile.path);
                  }}
                >
                  <label className="screen-reader-only" htmlFor="rename-app-file">
                    Rename {activeFile.path} to
                  </label>
                  <input
                    id="rename-app-file"
                    className="input"
                    value={renameTo}
                    placeholder={activeFile.path}
                    onChange={(event) => setRenameTo(event.currentTarget.value)}
                  />
                  <button
                    type="submit"
                    className="button button-sm"
                    disabled={renameTo.trim() === ''}
                  >
                    <Pencil aria-hidden="true" />
                    Rename
                  </button>
                </form>
                {pendingDelete === activeFile.path ? (
                  <div role="group" aria-label="Confirm deletion" className="source-file-confirm">
                    <span>Delete {activeFile.path}?</span>
                    <button
                      type="button"
                      className="button button-sm"
                      onClick={() => void deleteFile(activeFile.path)}
                    >
                      <Trash2 aria-hidden="true" />
                      Delete file
                    </button>
                    <button
                      type="button"
                      className="button button-sm"
                      onClick={() => setPendingDelete(null)}
                    >
                      Keep file
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="button button-sm"
                    onClick={() => setPendingDelete(activeFile.path)}
                  >
                    <Trash2 aria-hidden="true" />
                    Delete file
                  </button>
                )}
              </div>
            ) : null}
            {fileNotice !== null ? (
              <p role="status" className="source-file-notice">
                {fileNotice}
              </p>
            ) : null}
          </aside>

          <section className="product-code-panel well" aria-label="Focused source editor">
            <DndContext
              collisionDetection={closestCenter}
              onDragEnd={({ active, over }: DragEndEvent) => {
                if (over === null || active.id === over.id) return;
                setOpenPaths((current) => {
                  const from = current.indexOf(String(active.id));
                  const to = current.indexOf(String(over.id));
                  return from < 0 || to < 0 ? current : arrayMove([...current], from, to);
                });
              }}
            >
              <SortableContext items={[...openPaths]} strategy={horizontalListSortingStrategy}>
                <div className="source-tabs" aria-label="Open source files">
                  {openPaths.map((path) => (
                    <SortableSourceTab
                      key={path}
                      path={path}
                      active={path === activeFile?.path}
                      changed={
                        state.sourceDrafts.has(path) ||
                        source.files.find((file) => file.path === path)?.origin !== 'materialized'
                      }
                      onOpen={() => openFile(path)}
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
            <div className="source-editor-meta code-studio-commandbar" aria-label="Code tools">
              <span className="source-breadcrumb mono">
                {(activeFile?.path ?? '').split('/').map((part, index, parts) => (
                  <span key={`${part}-${index}`}>
                    {index > 0 ? <ChevronRight aria-hidden="true" /> : null}
                    <span className={index === parts.length - 1 ? 'is-current' : ''}>{part}</span>
                  </span>
                ))}
              </span>
              <span className="source-save-state" role="status">
                {saveStatus}
              </span>
              <button
                type="button"
                className="button button-sm"
                disabled={state.accepting || state.verification === 'running'}
                onClick={() => session.runChecks()}
              >
                <Play aria-hidden="true" />
                Run checks
              </button>
            </div>
            <CodeMirrorSourceEditor
              key={activeFile?.path ?? 'empty-source'}
              value={draft}
              readOnly={state.accepting}
              ariaLabel={`Edit ${activeFile?.path ?? 'source'}`}
              onChange={(value) => {
                if (activeFile !== undefined) session.stageSourceEdit(activeFile.path, value);
              }}
              onSave={(value) => {
                if (activeFile !== undefined) session.stageSourceEdit(activeFile.path, value);
                void session.flushSourceEdits();
              }}
            />
            <section className="product-bottom-panel" aria-label="App issues">
              <header>
                <h2 className="overline">Problems · {problems}</h2>
                <span>{problems > 0 ? 'from the last check' : verificationLabel}</span>
              </header>
              {state.checkSteps.length === 0 ? null : (
                <ol className="check-steps" aria-label="Checks that ran">
                  {state.checkSteps.map((step) => (
                    <li key={step.task} data-status={step.status}>
                      {step.status === 'passed' ? (
                        <CircleCheck aria-hidden="true" />
                      ) : step.status === 'failed' ? (
                        <CircleX aria-hidden="true" />
                      ) : (
                        <Mark kind="open" r={4.5} />
                      )}
                      <span>{step.label}</span>
                      <span className="check-step-status">{CHECK_STATUS_WORDS[step.status]}</span>
                    </li>
                  ))}
                </ol>
              )}
              <ol>
                {problems === 0 ? (
                  <li className={state.verification === 'passed' ? 'success-text' : undefined}>
                    {state.verification === 'passed' ? (
                      <>
                        <CircleCheck aria-hidden="true" />
                        {state.checkProfile === 'app'
                          ? `${verificationLabel}. No problems found.`
                          : 'Types checked. No type problems found. The app was not built or run.'}
                      </>
                    ) : state.verification === 'stale' ? (
                      'Source changed. Run checks again.'
                    ) : state.verification === 'not-checked' ? (
                      'Run checks to see issues.'
                    ) : (
                      saveStatus
                    )}
                  </li>
                ) : (
                  state.diagnostics.map((item, index) => (
                    <li
                      key={`${item.file}-${index}`}
                      className="diagnostic-row"
                      data-severity={item.severity}
                    >
                      {item.severity === 'error' ? (
                        <CircleX aria-hidden="true" />
                      ) : (
                        <TriangleAlert aria-hidden="true" />
                      )}
                      <strong>{item.severity === 'error' ? 'Error' : 'Warning'}</strong>
                      <button type="button" className="mono" onClick={() => openFile(item.file)}>
                        {item.file}
                      </button>
                      <span>{item.message}</span>
                    </li>
                  ))
                )}
              </ol>
            </section>
          </section>
        </section>
      )}

      <StageStatus>
        <StageLine
          mark={problems > 0 ? 'unresolved' : status.mark}
          text={
            problems > 0 && status.mark !== 'spinner'
              ? `${problems} problem${problems === 1 ? '' : 's'} from the last check`
              : status.text
          }
          {...(workingRevision === undefined || status.mark === 'spinner'
            ? {}
            : { revision: `working r${workingRevision}` })}
        />
      </StageStatus>
      <StageActions>
        <button
          className="button"
          type="button"
          disabled={!state.canAccept}
          onClick={() => session.acceptSnapshot()}
        >
          <Check aria-hidden="true" />
          Save preview
        </button>
      </StageActions>
    </div>
  );
};
