import type { DesignSceneArtifactV1 } from '../design-scene';
import type {
  GeneratedFile,
  ImplementationGap,
  ImplementationSpecV1,
} from '../implementation-spec';
import { ACCESS_CSS, accessClientFiles } from './access-client';
import { swap } from './access-server';
import { apiModule } from './client-entity';
import {
  APP_ERROR_BOUNDARY_TSX,
  APP_LINK_TSX,
  FEEDBACK_TSX,
  FIELD_INPUT_TSX,
  FORMS_TS,
  NOT_FOUND_TSX,
  ROUTER_TS,
  USE_REFERENCE_OPTIONS_TS,
} from './client-runtime';
import { compileScreens, GapLog, type ScreenCompilation } from './client-screens';
import { escapeHtml, literal } from './client-util';

const BASE_CSS = String.raw`*,
*::before,
*::after {
  box-sizing: border-box;
}

html,
body {
  margin: 0;
}

body {
  background: var(--vpp-bg);
  color: var(--vpp-text);
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 16px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

img,
svg,
video {
  max-width: 100%;
  height: auto;
}

:focus-visible {
  outline: 3px solid var(--vpp-focus);
  outline-offset: 2px;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}

.skip-link {
  position: absolute;
  left: 8px;
  top: -48px;
  padding: 8px 12px;
  background: var(--vpp-surface);
  color: var(--vpp-text);
  z-index: 1;
}

.skip-link:focus {
  top: 8px;
}

.app {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
}

.app-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--vpp-border);
}

.app-brand {
  margin-right: auto;
  color: var(--vpp-text);
  font-weight: 600;
  text-decoration: none;
}

.app-nav {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}

.app-nav a {
  color: var(--vpp-text);
}

.screen {
  width: 100%;
  max-width: 100%;
  margin: 0 auto;
}

.screen:focus {
  outline: none;
}

.button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 44px;
  max-width: 100%;
  padding: 10px 16px;
  border: 1px solid var(--vpp-border);
  border-radius: var(--vpp-radius);
  background: var(--vpp-surface);
  color: var(--vpp-text);
  font: inherit;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
}

.button.primary {
  border-color: transparent;
  background: var(--vpp-accent);
  color: var(--vpp-accent-text);
}

.button.danger {
  color: var(--vpp-danger);
}

.button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  min-width: 0;
}

.field-checkbox {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
}

.input {
  width: 100%;
  max-width: 100%;
  min-height: 44px;
  padding: 8px 12px;
  border: 1px solid var(--vpp-border);
  border-radius: 8px;
  background: var(--vpp-surface);
  color: var(--vpp-text);
  font: inherit;
}

.hint {
  margin: 0;
  color: var(--vpp-muted);
  font-size: 0.875rem;
}

.field-error {
  margin: 0;
  color: var(--vpp-danger);
  font-size: 0.875rem;
  font-weight: 600;
}

.status {
  color: var(--vpp-muted);
}

.alert {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px;
  border: 1px solid var(--vpp-danger);
  border-radius: var(--vpp-radius);
}

.actions,
.row-actions,
.confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.confirm p {
  flex-basis: 100%;
  margin: 0;
}

.entity-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: 100%;
  max-width: 40rem;
}

.entity-form h2,
.detail h2 {
  margin: 0;
  font-size: 1.25rem;
}

.collection {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.table-wrap {
  max-width: 100%;
  overflow-x: auto;
}

.data-table {
  width: 100%;
  border-collapse: collapse;
}

.data-table th,
.data-table td {
  min-width: 7rem;
  padding: 10px 12px;
  border-bottom: 1px solid var(--vpp-border);
  text-align: left;
  vertical-align: top;
  overflow-wrap: normal;
}

.data-table th {
  color: var(--vpp-muted);
  font-size: 0.875rem;
  font-weight: 600;
  white-space: nowrap;
  overflow-wrap: normal;
}

.pager {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.metric-value {
  margin: 0;
  font-size: 2rem;
  font-weight: 600;
}

.detail dl {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  margin: 0;
}

.detail-row dt {
  color: var(--vpp-muted);
  font-weight: 600;
}

.detail-row dd {
  margin: 0 0 8px;
}

.flow-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: var(--vpp-gap);
  min-width: 0;
  max-width: 100%;
}

.flow-row > * {
  min-width: 0;
}

@media (max-width: 640px) {
  .data-table thead {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }

  .data-table,
  .data-table tbody,
  .data-table tr,
  .data-table td {
    display: block;
    width: 100%;
  }

  .data-table tr {
    margin-bottom: 12px;
    padding: 8px 12px;
    border: 1px solid var(--vpp-border);
    border-radius: var(--vpp-radius);
  }

  .data-table td {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    padding: 6px 0;
    border: 0;
  }

  .data-table td::before {
    content: attr(data-label);
    color: var(--vpp-muted);
    font-weight: 600;
    white-space: nowrap;
  }

  .flow-row {
    flex-direction: column;
  }

  .flow-row > * {
    flex: 1 1 auto !important;
    width: 100% !important;
    max-width: 100% !important;
  }
}

@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
`;

const MAIN_TSX = String.raw`import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import './styles.css';

const container = document.getElementById('root');
if (container === null) throw new Error('The page has no #root element.');

createRoot(container).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
`;

const compile = (spec: ImplementationSpecV1, design: DesignSceneArtifactV1) => {
  const gaps = new GapLog();
  const compiled: ScreenCompilation = compileScreens(spec, design, gaps);
  return { compiled, gaps: gaps.gaps };
};

const openAppSource = (productName: string, compiled: ScreenCompilation): string => {
  const screenImports = compiled.routes.map(
    (route) =>
      'import { ' +
      route.component +
      " } from './" +
      route.file.replace(/^src\//, '').replace(/\.tsx$/, '') +
      "';",
  );
  const routeEntries = compiled.routes.map(
    (route) =>
      '  { path: ' +
      literal(route.path) +
      ', title: ' +
      literal(route.title) +
      ', Screen: ' +
      route.component +
      ' },',
  );
  const managementLinks = compiled.management.map(
    (link) => '  { to: ' + literal(link.path) + ', label: ' + literal(link.label) + ' },',
  );
  return [
    "import type { ReactElement } from 'react';",
    "import { useEffect, useRef } from 'react';",
    "import { AppLink } from './components/AppLink';",
    "import { NotFound } from './components/NotFound';",
    "import { goBack, useLocation } from './router';",
    ...screenImports,
    '',
    '// Generated from the accepted Design. Each screen lives in src/screens and each entity in src/entities.',
    '',
    'const PRODUCT_NAME = ' + literal(productName) + ';',
    '',
    'interface Route {',
    '  readonly path: string;',
    '  readonly title: string;',
    '  readonly Screen: () => ReactElement;',
    '}',
    '',
    'const ROUTES: readonly Route[] = [',
    ...routeEntries,
    '];',
    '',
    'const MANAGEMENT_LINKS: readonly { readonly to: string; readonly label: string }[] = [',
    ...managementLinks,
    '];',
    '',
    'function decodePath(pathname: string): string {',
    '  try {',
    '    return decodeURI(pathname);',
    '  } catch {',
    '    return pathname;',
    '  }',
    '}',
    '',
    'function normalisePath(pathname: string): string {',
    '  const decoded = decodePath(pathname);',
    "  return decoded.length > 1 ? decoded.replace(/\\/+$/, '') : decoded;",
    '}',
    '',
    'export default function App() {',
    '  const location = useLocation();',
    '  const path = normalisePath(location.pathname);',
    '  const route = ROUTES.find((candidate) => candidate.path === path);',
    '  const previousPath = useRef(path);',
    '',
    '  useEffect(() => {',
    '    if (previousPath.current === path) return;',
    '    previousPath.current = path;',
    "    document.getElementById('main')?.focus();",
    '  }, [path]);',
    '',
    '  useEffect(() => {',
    "    document.title = (route === undefined ? 'Not found' : route.title) + ' · ' + PRODUCT_NAME;",
    '  }, [route]);',
    '',
    '  const Screen = route?.Screen;',
    '  return (',
    '    <div className="app">',
    '      <a className="skip-link" href="#main">Skip to content</a>',
    '      <header className="app-bar">',
    '        <AppLink to="/" className="app-brand">{PRODUCT_NAME}</AppLink>',
    '        {MANAGEMENT_LINKS.length === 0 ? null : (',
    '          <nav className="app-nav" aria-label="Screens">',
    '            {MANAGEMENT_LINKS.map((link) => (',
    '              <AppLink key={link.to} to={link.to}>{link.label}</AppLink>',
    '            ))}',
    '          </nav>',
    '        )}',
    '        <button type="button" className="button" onClick={goBack}>Back</button>',
    '      </header>',
    '      {Screen === undefined ? <NotFound path={path} /> : <Screen />}',
    '    </div>',
    '  );',
    '}',
    '',
  ].join('\n');
};

/** The same app behind the sign-in gate, with the pages for members and the account. */
const signedInAppSource = (source: string): string =>
  (
    [
      [
        "import { AppLink } from './components/AppLink';\n",
        "import { AccountPage } from './auth/Account';\nimport { AccountNav, Gate } from './auth/Gate';\nimport { MembersPage } from './auth/Members';\nimport { AppLink } from './components/AppLink';\n",
      ],
      [
        'const ROUTES: readonly Route[] = [\n',
        'const ROUTES: readonly Route[] = [\n  { path: "/auth/members", title: "Members", Screen: MembersPage },\n  { path: "/auth/account", title: "Account", Screen: AccountPage },\n',
      ],
      [
        'export default function App() {\n',
        'export default function App() {\n  return (\n    <Gate product={PRODUCT_NAME}>\n      <Screens />\n    </Gate>\n  );\n}\n\nfunction Screens() {\n',
      ],
      [
        '        <button type="button" className="button" onClick={goBack}>Back</button>\n',
        '        <AccountNav />\n        <button type="button" className="button" onClick={goBack}>Back</button>\n',
      ],
    ] as const
  ).reduce((text, [from, to]) => swap(text, from, to), source);

/** The design gaps a generated client cannot honour, with the reason for each. */
export function collectDesignGaps(
  spec: ImplementationSpecV1,
  design: DesignSceneArtifactV1,
): readonly ImplementationGap[] {
  return compile(spec, design).gaps;
}

/**
 * A React 19 + TypeScript client for the accepted Design, bound to the API the
 * spec describes. Pure and deterministic: the same inputs give the same files.
 */
export function generateClientFiles(
  spec: ImplementationSpecV1,
  design: DesignSceneArtifactV1,
): readonly GeneratedFile[] {
  const { compiled } = compile(spec, design);
  const productName = spec.productName;
  const { access } = spec.dataModel;
  const app = openAppSource(productName, compiled);
  const files: GeneratedFile[] = [
    {
      path: 'index.html',
      content: [
        '<!doctype html>',
        '<html lang="en">',
        '  <head>',
        '    <meta charset="UTF-8" />',
        '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
        '    <title>' + escapeHtml(productName) + '</title>',
        '  </head>',
        '  <body>',
        // Replaced on the first render, so a page still loading its script is never empty.
        '    <div id="root"><p role="status">Loading…</p></div>',
        '    <script type="module" src="/src/main.tsx"></script>',
        '  </body>',
        '</html>',
        '',
      ].join('\n'),
    },
    { path: 'src/main.tsx', content: MAIN_TSX },
    { path: 'src/App.tsx', content: access === undefined ? app : signedInAppSource(app) },
    { path: 'src/router.ts', content: ROUTER_TS },
    { path: 'src/api.ts', content: apiModule(spec.dataModel) },
    {
      path: 'src/styles.css',
      content:
        compiled.tokensCss +
        '\n' +
        BASE_CSS +
        (access === undefined ? '' : ACCESS_CSS) +
        '\n' +
        compiled.nodeCss,
    },
    { path: 'src/components/forms.ts', content: FORMS_TS },
    { path: 'src/components/FieldInput.tsx', content: FIELD_INPUT_TSX },
    { path: 'src/components/useReferenceOptions.ts', content: USE_REFERENCE_OPTIONS_TS },
    { path: 'src/components/AppErrorBoundary.tsx', content: APP_ERROR_BOUNDARY_TSX },
    { path: 'src/components/Feedback.tsx', content: FEEDBACK_TSX },
    { path: 'src/components/AppLink.tsx', content: APP_LINK_TSX },
    { path: 'src/components/NotFound.tsx', content: NOT_FOUND_TSX },
    ...(access === undefined ? [] : accessClientFiles(access)),
    ...compiled.files.map((file) => ({ path: file.path, content: file.content })),
  ];
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
