import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { closestCenter, DndContext, type DragEndEvent } from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  useSortable,
  horizontalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { motion, useMotionValue, useSpring } from 'motion/react';
import type { ProductSourceFileV1 } from '@vibeproductpal/domain';
import type { ProductArenaSession } from './arena-sessions';
import { CodeMirrorSourceEditor } from './CodeMirrorSourceEditor';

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

const SortableSourceTab = ({
  path,
  active,
  onOpen,
}: {
  readonly path: string;
  readonly active: boolean;
  readonly onOpen: () => void;
}) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: path,
  });
  return (
    <button
      ref={setNodeRef}
      type="button"
      className={active ? 'is-active' : undefined}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.55 : 1,
      }}
      {...attributes}
      {...listeners}
      onClick={onOpen}
    >
      {path.split('/').at(-1)}
    </button>
  );
};

export const ProductWorkspace = ({ session }: { readonly session: ProductArenaSession }) => {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [activePath, setActivePath] = useState('src/App.tsx');
  const [openPaths, setOpenPaths] = useState<readonly string[]>(['src/App.tsx']);
  const [draft, setDraft] = useState('');
  const [previewNonce, setPreviewNonce] = useState(1);
  const [sourceQuery, setSourceQuery] = useState('');
  const [changedOnly, setChangedOnly] = useState(false);
  const workbenchRef = useRef<HTMLDivElement>(null);
  const scrollProgress = useMotionValue(0);
  const screenProgress = useSpring(scrollProgress, { stiffness: 240, damping: 32 });
  const [activeScreen, setActiveScreen] = useState<'preview' | 'source'>('preview');
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => headingRef.current?.focus(), []);
  const source = state.artifact?.source;
  const activeFile = source?.files.find((file) => file.path === activePath) ?? source?.files[0];
  const visibleFiles = (source?.files ?? [])
    .filter((file) => file.path.startsWith('src/'))
    .filter(
      (file) =>
        (!changedOnly || file.origin !== 'materialized') &&
        (sourceQuery.trim() === '' ||
          file.path.toLowerCase().includes(sourceQuery.trim().toLowerCase()) ||
          file.content.toLowerCase().includes(sourceQuery.trim().toLowerCase())),
    );
  useEffect(() => {
    setDraft(activeFile?.content ?? '');
  }, [activeFile?.path, activeFile?.content]);
  useEffect(
    () => () => {
      if (saveTimer.current !== null) clearTimeout(saveTimer.current);
    },
    [],
  );
  /*
   * The arena is two full screens in one scroller. Tracking which one is in view lets
   * the switcher say where you are and take you to the other in one click.
   */
  useEffect(() => {
    const node = workbenchRef.current;
    if (node === null) return;
    const onScroll = () => {
      setActiveScreen(node.scrollTop > node.clientHeight * 0.4 ? 'source' : 'preview');
      scrollProgress.set(node.scrollTop / Math.max(1, node.scrollHeight - node.clientHeight));
    };
    onScroll();
    node.addEventListener('scroll', onScroll, { passive: true });
    return () => node.removeEventListener('scroll', onScroll);
  }, [scrollProgress]);

  const showScreen = (screen: 'preview' | 'source') => {
    const node = workbenchRef.current;
    node?.scrollTo({ top: screen === 'preview' ? 0 : node.clientHeight, behavior: 'smooth' });
  };

  const previewSource = useMemo(
    () => previewDocument(source?.files ?? [], previewNonce),
    [source?.files, previewNonce],
  );
  const errorText = state.lastError?.replace(/^[A-Z0-9_]+:\s*/u, '') ?? null;

  if (state.artifact === null || source === undefined)
    return (
      <div className="arena-fallback">
        <section className="placeholder-card" role="alert">
          <h1 ref={headingRef} tabIndex={-1}>
            Preview is not ready yet.
          </h1>
          <p>Your saved design is the input. Building the prototype turns it into a working app.</p>
          <div className="workspace-actions">
            <button
              className="button button-accent"
              type="button"
              onClick={() => session.initialize()}
            >
              Build Prototype
            </button>
          </div>
        </section>
      </div>
    );

  const openFile = (path: string) => {
    setActivePath(path);
    setOpenPaths((current) => (current.includes(path) ? current : [...current, path].slice(-5)));
  };
  return (
    <div className="product-workspace product-source-workbench">
      <header className="product-v1-header">
        <div>
          <h1 ref={headingRef} tabIndex={-1}>
            Try the app.
          </h1>
          <p>Edit the app and see the result here.</p>
        </div>
        <div className="product-build-state">
          <span
            className={
              state.diagnostics.some((item) => item.severity === 'error')
                ? 'status-dot status-error'
                : 'status-dot'
            }
          />
          {state.diagnostics.length === 0
            ? 'Ready'
            : `${state.diagnostics.length} issue${state.diagnostics.length === 1 ? '' : 's'}`}
        </div>
      </header>
      {errorText && (
        <div className="brainstorm-alert" role="alert">
          <strong>Change not saved</strong>
          <span>{errorText}</span>
        </div>
      )}
      <nav className="prototype-screen-switch" aria-label="App views">
        <motion.span
          className="prototype-scroll-progress"
          aria-hidden="true"
          style={{ scaleX: screenProgress }}
        />
        <button
          type="button"
          aria-pressed={activeScreen === 'preview'}
          onClick={() => showScreen('preview')}
        >
          Preview
        </button>
        <button
          type="button"
          aria-pressed={activeScreen === 'source'}
          onClick={() => showScreen('source')}
        >
          Code
        </button>
      </nav>
      <div className="product-workbench-layout" ref={workbenchRef}>
        <section
          className="product-dominant-preview"
          aria-label="Working app preview"
          data-preview-document-size={previewSource.length}
        >
          <div className="preview-browser-bar">
            <div className="preview-controls">
              <button
                type="button"
                aria-label="Reload preview"
                onClick={() => setPreviewNonce((value) => value + 1)}
              >
                ↻
              </button>
              <span className="preview-address">Preview</span>
            </div>
            <span className="runtime-live-state">
              <span className="status-dot" />
              Interactive
            </span>
          </div>
          <div className="product-preview-viewport" aria-label="Working app preview">
            <iframe
              key={previewNonce}
              className="product-source-preview-frame"
              title="Interactive app preview"
              srcDoc={previewSource}
              sandbox="allow-scripts"
            />
          </div>
        </section>

        <section className="product-ide-screen" aria-label="App IDE">
          <aside className="product-source-tree side-panel" aria-label="App files">
            <div className="side-panel-heading">
              <div>
                <h2>Files</h2>
              </div>
              <span className="panel-count">{source.files.length}</span>
            </div>
            <ol>
              {visibleFiles.map((file) => {
                const depth = file.path.split('/').length - 1;
                return (
                  <li key={file.path}>
                    <button
                      type="button"
                      className={
                        activeFile?.path === file.path ? 'source-file is-active' : 'source-file'
                      }
                      style={{ paddingLeft: 10 + depth * 11 }}
                      onClick={() => openFile(file.path)}
                    >
                      <span>
                        {file.language === 'tsx'
                          ? '◇'
                          : file.language === 'css'
                            ? '#'
                            : file.language === 'json'
                              ? '{}'
                              : '·'}
                      </span>
                      <span className="source-file-name">{file.path.split('/').at(-1)}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </aside>

          <section className="product-code-panel" aria-label="Focused source editor">
            <div className="code-studio-commandbar" aria-label="Code tools">
              <label>
                <span className="screen-reader-only">Search project source</span>
                <input
                  type="search"
                  value={sourceQuery}
                  placeholder="Search files and source"
                  onChange={(event) => setSourceQuery(event.currentTarget.value)}
                />
              </label>
              <button
                type="button"
                aria-pressed={changedOnly}
                onClick={() => setChangedOnly((current) => !current)}
              >
                {changedOnly ? 'All files' : 'Changed files'}
              </button>
              <button
                type="button"
                onClick={() => {
                  session.runChecks();
                  setPreviewNonce((value) => value + 1);
                }}
              >
                Run checks
              </button>
              <strong>Changes update the preview</strong>
            </div>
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
                      onOpen={() => openFile(path)}
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
            <div className="source-editor-meta">
              <span>{activeFile?.path}</span>
            </div>
            <CodeMirrorSourceEditor
              key={activeFile?.path ?? 'empty-source'}
              value={draft}
              ariaLabel={`Edit ${activeFile?.path ?? 'source'}`}
              onChange={(value) => {
                setDraft(value);
                if (activeFile !== undefined && value !== activeFile.content) {
                  if (saveTimer.current !== null) clearTimeout(saveTimer.current);
                  saveTimer.current = setTimeout(() => {
                    session.editSource(activeFile.path, value);
                    setPreviewNonce((current) => current + 1);
                  }, 450);
                }
              }}
              onSave={() => {
                if (saveTimer.current !== null) clearTimeout(saveTimer.current);
                saveTimer.current = null;
                if (activeFile !== undefined) session.editSource(activeFile.path, draft);
                setPreviewNonce((value) => value + 1);
              }}
            />
            <div className="source-editor-actions">
              <span className="source-save-state" role="status">
                {state.lastError ?? state.lastOutcome}
              </span>
            </div>
            <section className="product-bottom-panel" aria-label="App issues">
              <ol>
                {state.diagnostics.length === 0 ? (
                  <li className="success-text">No issues found.</li>
                ) : (
                  state.diagnostics.map((item, index) => (
                    <li key={`${item.file}-${index}`}>
                      <strong>{item.severity}</strong>
                      <button type="button" onClick={() => openFile(item.file)}>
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
      </div>

      <footer className="product-v1-footer">
        <p>{state.lastOutcome}</p>
        <div className="workspace-actions">
          <button className="quiet-button" type="button" onClick={() => session.acceptSnapshot()}>
            Save preview
          </button>
        </div>
      </footer>
    </div>
  );
};
