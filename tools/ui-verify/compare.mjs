/**
 * Design fidelity check: each Atelier board next to the live app.
 *
 *   CHROME_PATH=… node compare.mjs [filter]
 *
 * For every board with a scenario it
 *   1. reproduces the state in the running app through the canonical API and
 *      real clicks, at the board's viewport;
 *   2. renders the SVG board;
 *   3. writes out/compare/<board>.png (app | design) and <board>-overlay.png;
 *   4. measures every text that appears in both and reports position deltas.
 *
 * Text geometry is the precise part: a string's box in the DOM is compared
 * with the same string's box in the SVG. Content that differs by nature
 * (Product Pal's words, seeded names) simply does not match and is ignored.
 */
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { analyse, anchorPairs, anchoredDiff, checkExpectations, domSnapshot, structureDiff, svgSnapshot, verdictFor } from './fidelity.mjs';
import { DATA, EXPECT } from './boards.mjs';
import {
  PARTS,
  PROSPECTIVE,
  command,
  resetProjects,
  seedDesignStory,
  seedFullBrief,
  seedGarden,
  seedPlanSaved,
  seedPreviewReady,
  seedPreviewStory,
  seedProjectsHome,
  seedReadingList,
  seedStructureStory,
  seedTurns,
  seedUntil,
} from './seeds.mjs';
import {
  ScenarioError,
  boardsDir,
  createProject,
  ensureDir,
  launch,
  mustClick,
  newPage,
  openHome,
  openProject,
  origin,
  outDir,
  preflight,
  seedRouteLog,
  selectArena,
  settle,
  sleep,
  until,
  withoutToasts,
  workspace,
} from './lib.mjs';

const out = ensureDir(join(outDir, 'compare'));
const filter = process.argv[2] ?? '';
/** VIEWPORT=768x1024 captures the scenarios at another size instead of comparing. */
const viewport = process.env.VIEWPORT ? [null, ...process.env.VIEWPORT.split('x').map(Number)] : null;

/* ------------------------------------------------------------ scenarios */
const hideDevOverlay = (page) =>
  page.addStyleTag({ content: 'nextjs-portal, [data-nextjs-toast], #__next-build-watcher { display: none !important; }' });

/** Clicks the first element matching `selector` whose text includes `text`; throws if there is none. */
const clickItem = async (page, selector, text, label = `"${text}"`) => {
  await until(
    page,
    (css, words) => [...document.querySelectorAll(css)].some((node) => node.textContent.includes(words)),
    `${label} to be on screen`,
    { args: [selector, text], timeout: 30_000 },
  );
  await page.evaluate((css, words) => [...document.querySelectorAll(css)].find((node) => node.textContent.includes(words)).click(), selector, text);
  await settle(page, 300);
};

/**
 * The scenario's own proof that it reached the state the board draws, before
 * anything is captured. Failing here is a scenario error (the comparison
 * would be meaningless), never a visual verdict.
 */
const shows = (page, selector, label, { text, count, timeout = 60_000 } = {}) =>
  until(
    page,
    (css, words, wanted) => {
      const nodes = [...document.querySelectorAll(css)].filter((node) => node.getClientRects().length > 0);
      const matching = words === null ? nodes : nodes.filter((node) => node.textContent.includes(words));
      return wanted === null ? matching.length > 0 : matching.length === wanted;
    },
    label,
    { args: [selector, text ?? null, count ?? null], timeout },
  );

const openMenuOf = async (page, cardText) => {
  await until(
    page,
    (words) => [...document.querySelectorAll('.project-card')].some((card) => card.textContent.includes(words)),
    `the card "${cardText}"`,
    { args: [cardText], timeout: 30_000 },
  );
  await page.evaluate((words) => [...document.querySelectorAll('.project-card')].find((card) => card.textContent.includes(words)).querySelector('.projects-row-menu-trigger').click(), cardText);
  await shows(page, '.menu-popup .menu-item', 'the card menu to open');
};

/** Phones have no rail: Product Pal's composer lives in the sheet the ask bar opens. */
const isNarrow = (page) => page.evaluate(() => document.querySelector('.vpp-web-shell')?.getAttribute('data-layout') === 'narrow');
/**
 * Product Pal as the layout offers it: the rail when it is open; otherwise
 * the phone's ask bar opens a sheet and the medium layout's margin tab opens
 * a drawer. Returns whether a sheet or drawer had to be opened.
 */
const openPal = async (page) => {
  const form = await page.evaluate(() => {
    const composer = document.querySelector('#product-pal-composer');
    if (composer !== null && composer.getClientRects().length > 0) return 'rail';
    if (document.querySelector('.pal-askbar-button') !== null) return 'ask-bar';
    if (document.querySelector('.pal-margin-tab button[aria-label="Open Product Pal"]') !== null) return 'margin';
    return 'none';
  });
  if (form === 'rail') return false;
  if (form === 'ask-bar') await page.click('.pal-askbar-button');
  else if (form === 'margin') await page.click('.pal-margin-tab button[aria-label="Open Product Pal"]');
  else throw new ScenarioError('Product Pal is not offered in any form (no rail, ask bar or margin tab)');
  await shows(page, '.product-pal-drawer-open', 'the Product Pal sheet or drawer');
  return true;
};
const focusComposer = async (page) => {
  await openPal(page);
  await shows(page, '#product-pal-composer', 'the composer');
  await page.focus('#product-pal-composer');
};

const projectsHome = async (page) => {
  await seedProjectsHome();
  await openHome(page);
  await shows(page, '.project-card', 'the four seeded projects', { count: 4 });
};

const SCENARIOS = {
  '30-projects': async (page) => {
    await projectsHome(page);
    await page.hover('.project-card');
    await sleep(400);
  },
  '31-projects-menu': async (page) => {
    await projectsHome(page);
    await page.click('.projects-row-menu-trigger');
    await shows(page, '.menu-popup .menu-item', 'the card menu to open', { count: 3 });
    await page.hover('.menu-item');
  },
  '32-projects-rename': async (page) => {
    await projectsHome(page);
    await page.click('.projects-row-menu-trigger');
    await shows(page, '.menu-popup .menu-item', 'the card menu to open', { count: 3 });
    await clickItem(page, '.menu-item', 'Rename');
    await shows(page, '#projects-rename-input', 'the rename dialog');
    await page.evaluate(() => {
      const input = document.querySelector('#projects-rename-input');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'Route log for climbing partners');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await until(page, () => document.querySelector('#projects-rename-input')?.value === 'Route log for climbing partners', 'the new name in the field', { timeout: 10_000 });
  },
  '33-projects-delete': async (page) => {
    await projectsHome(page);
    await page.click('.projects-row-menu-trigger');
    await shows(page, '.menu-popup .menu-item', 'the card menu to open', { count: 3 });
    await clickItem(page, '.menu-item', 'Delete');
    await shows(page, '[role="dialog"], [role="alertdialog"]', 'the delete confirmation', { text: 'Delete' });
  },
  '34-projects-archived': async (page) => {
    await seedProjectsHome();
    await seedReadingList();
    await openHome(page);
    // Archive the reading list from its own menu, then look at the archive.
    await openMenuOf(page, 'A reading list');
    await clickItem(page, '.menu-item', 'Archive');
    await shows(page, '.project-card', 'the reading list to leave the active list', { count: 4 });
    await page.evaluate(() => document.querySelectorAll('.projects-controls .segmented button')[1].click());
    await shows(page, '.project-card[data-archived="true"]', 'the archived reading list', { count: 1, text: 'A reading list' });
    await page.hover('.project-card');
    page.keepToasts = true;
  },
  '36-projects-loading': async (page) => {
    await page.goto(origin, { waitUntil: 'networkidle2' });
    await page.evaluate(() => sessionStorage.removeItem('vpp-open-project-id'));
    await page.setRequestInterception(true);
    page.on('request', (request) => (request.url().endsWith('/api/projects') && request.method() === 'GET' ? undefined : request.continue()));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await shows(page, '.projects-skeleton', 'the loading skeleton');
    await sleep(800);
  },
  '37-projects-error': async (page) => {
    await page.goto(origin, { waitUntil: 'networkidle2' });
    await page.evaluate(() => sessionStorage.removeItem('vpp-open-project-id'));
    await page.setRequestInterception(true);
    page.on('request', (request) =>
      request.url().endsWith('/api/projects') && request.method() === 'GET'
        ? request.respond({ status: 500, contentType: 'application/json', body: '{}' })
        : request.continue(),
    );
    await page.reload({ waitUntil: 'networkidle2' });
    await shows(page, '.projects-alert', 'the load error');
  },
  '35-projects-empty': async (page) => {
    await resetProjects();
    await openHome(page);
    await shows(page, '.projects-empty', 'the empty studio');
  },
  '40-plan-fresh': async (page) => {
    const id = await createProject();
    await openProject(page, id);
    await shows(page, '.ledger-entry', 'the eight plan lines', { count: 8 });
  },
  '41-plan-conversation': async (page) => {
    const id = await seedGarden();
    await openProject(page, id);
    await shows(page, '.ledger-entry', 'the eight plan lines', { count: 8 });
  },
  '42-plan-edit-line': async (page) => {
    const id = await seedGarden();
    await openProject(page, id);
    await shows(page, '.ledger-entry', 'the eight plan lines', { count: 8 });
    await page.evaluate(() => document.querySelectorAll('.ledger-entry')[3].querySelector('button[aria-label="Write"]').click());
    await shows(page, '.decision-editor-input', 'the line editor');
    await page.type('.decision-editor-input', 'One place that remembers the garden, so this season builds on the last');
  },
  '43-plan-review': async (page) => {
    const id = await seedFullBrief();
    await seedTurns(id, 'Brainstorm', [['product-pal', 'Every line is written. Saving the plan makes it the input for Structure — you can reopen it later, and nothing downstream changes until you do.']]);
    await openProject(page, id);
    await mustClick(page, 'Review plan');
    await shows(page, '.review-spread', 'the review spread');
  },
  '44-plan-saved': async (page) => {
    // Saved the way a person saves it: review, then Save plan.
    const id = await seedFullBrief();
    await seedTurns(id, 'Brainstorm', [
      ['user', 'That reads right. Save it.'],
      ['product-pal', 'Your plan is saved as revision 9. When you start Structure I’ll derive the first parts and connections from it — nothing is created until you ask.'],
    ]);
    await openProject(page, id);
    await mustClick(page, 'Review plan');
    await mustClick(page, 'Save plan');
    await shows(page, '.atelier-toast', 'the "Plan saved" toast', { text: 'Plan saved' });
    await shows(page, 'nav[aria-label="Project steps"] [data-arena="System"][data-state="frontier"]', 'Structure to become the next step');
    await page.hover('.stage-bar .button-accent');
    await shows(page, '.tooltip', 'the Start Structure tooltip');
    page.keepToasts = true;
  },
  '50-structure-not-started': async (page) => {
    const id = await seedPlanSaved();
    await seedTurns(id, 'System', [['product-pal', 'Ask me to compose the structure and I’ll propose parts, connections and the rules between them — as a proposal you review on the canvas.']]);
    await openProject(page, id);
    await selectArena(page, 'Structure');
    await shows(page, '.system-empty-state', 'the not-started structure');
    await focusComposer(page);
    await page.keyboard.type('Compose a structure from the plan');
  },
  '51-structure-proposal': async (page) => {
    const id = await seedPlanSaved();
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      if (request.url().endsWith(`/api/projects/${id}/system-proposal`) && request.method() === 'GET')
        return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ proposal: { draft: { components: PARTS }, prospective: PROSPECTIVE } }) });
      return request.continue();
    });
    await openProject(page, id);
    await selectArena(page, 'Structure');
    await shows(page, '.system-component-node.is-proposed', 'the four proposed parts', { count: 4 });
    await shows(page, '.system-architecture-proposal', 'the proposal sheet');
    await sleep(600);
  },
  '53-structure-pal-unavailable': async (page) => {
    const id = await seedStructureStory();
    await page.setRequestInterception(true);
    page.on('request', (request) => (/health/u.test(request.url()) ? request.abort() : request.continue()));
    await openProject(page, id);
    await selectArena(page, 'Structure');
    await shows(page, '.react-flow__node', 'the four parts', { count: 4 });
    await clickItem(page, '.react-flow__node', 'Route log API');
    await shows(page, '.system-inspector', 'the inspector for Route log API', { text: 'Route log API' });
    // The banner lives in Product Pal: the rail, or its sheet or drawer.
    if (await openPal(page)) {
      await shows(page, '.runtime-status-copy', 'the unavailable banner');
      return;
    }
    await shows(page, '.runtime-status-copy', 'the unavailable banner');
    // The board edits the description: its field has focus.
    await page.evaluate(() => document.querySelector('.system-inspector textarea').focus());
    await page.hover('.graph-toolbar button[aria-label="Add a database"]');
    await shows(page, '.tooltip', 'the tool tooltip', { text: 'Add a database' });
  },
  '60-design-not-started': async (page) => {
    const id = await seedUntil('Design');
    await seedTurns(id, 'Design', [['product-pal', 'Once the screens exist I can rearrange them, restyle a whole screen, or add what a part needs — always as a change you can see first.']]);
    await openProject(page, id);
    await selectArena(page, 'Design');
    await shows(page, '.design-empty-state', 'the not-started design');
  },
  '70-preview-not-started': async (page) => {
    const id = await seedPreviewReady();
    await seedTurns(id, 'Product', [['product-pal', 'After the build I can change the source for you — each change arrives as a diff you apply or leave.']]);
    await openProject(page, id);
    await selectArena(page, 'Preview');
    await shows(page, '.preview-empty-state', 'the not-started preview');
  },
  '52-structure-canvas': async (page) => {
    const id = await seedStructureStory();
    await openProject(page, id);
    await selectArena(page, 'Structure');
    await shows(page, '.react-flow__node', 'the four parts', { count: 4 });
    await clickItem(page, '.react-flow__node', 'Route log API');
    await shows(page, '.system-inspector', 'the inspector for Route log API', { text: 'Route log API' });
    // The board edits the description: its field has focus.
    await page.evaluate(() => document.querySelector('.system-inspector textarea').focus());
    // Phones: the inspector opens over the canvas and its tool palette.
    if (await isNarrow(page)) return;
    await page.hover('.graph-toolbar button[aria-label="Add a database"]');
    await shows(page, '.tooltip', 'the tool tooltip', { text: 'Add a database' });
  },
  '61-design-editor': async (page) => {
    const id = await seedDesignStory();
    await openProject(page, id);
    await selectArena(page, 'Design');
    await until(page, () => [...document.querySelectorAll('.design-object')].some((n) => n.getAttribute('aria-label') === 'Log a route'), 'the "Log a route" item on the artboard');
    await page.evaluate(() => [...document.querySelectorAll('.design-object')].find((n) => n.getAttribute('aria-label') === 'Log a route').click());
    await shows(page, '.design-inspector', 'the inspector for Log a route', { text: 'Log a route' });
    const summary = await page.evaluateHandle(() => [...document.querySelectorAll('.layer-row')].find((row) => row.textContent.includes('Summary')));
    if (summary.asElement() === null) throw new ScenarioError('the Summary layer row is not listed');
    await summary.asElement().hover();
    await sleep(300);
  },
  '62-design-focus-multiselect': async (page) => {
    const id = await seedDesignStory();
    await openProject(page, id);
    await selectArena(page, 'Design');
    // Folding to the margin is a wide-layout control: phones have no rail,
    // and the medium layout starts with Product Pal in the margin.
    const rail = await page.evaluate(() => document.querySelector('button[aria-label="Fold Product Pal into the margin"]') !== null);
    if (rail) {
      await mustClick(page, 'Fold Product Pal into the margin');
      await shows(page, '.vpp-web-shell[data-pal="folded"]', 'Product Pal folded');
    }
    const click = async (name, shift) => {
      const handle = await page.evaluateHandle((label) => [...document.querySelectorAll('.design-object')].find((n) => n.getAttribute('aria-label') === label) ?? null, name);
      if (handle.asElement() === null) throw new ScenarioError(`"${name}" is not on the artboard`);
      if (shift) await page.keyboard.down('Shift');
      await handle.asElement().click();
      if (shift) await page.keyboard.up('Shift');
      await sleep(200);
    };
    await click('Heading', false);
    await click('Summary', true);
    await shows(page, '.design-selection-member', 'two selected items', { count: 2 });
    await page.hover('.design-toolbar button[aria-label="Align left"]');
    await shows(page, '.tooltip', 'the Align left tooltip', { text: 'Align left' });
  },
  '71-preview-live': async (page) => {
    const id = await seedPreviewStory();
    await openProject(page, id);
    await selectArena(page, 'Preview');
    await shows(page, '.product-source-preview-frame', 'the live preview', { timeout: 120_000 });
    await clickItem(page, '.prototype-screen-switch button', 'Code');
    await clickItem(page, '.code-studio-commandbar button', 'Run checks');
    await shows(page, '.product-build-state[data-verification="passed"]', 'a verified prototype', { timeout: 240_000 });
    await clickItem(page, '.prototype-screen-switch button', 'Preview');
    await shows(page, '.product-source-preview-frame', 'the verified live preview');
  },
  '72-preview-code': async (page) => {
    const id = await seedPreviewStory();
    // The board's tabs: App.tsx and styles.css changed (saved edits), product.ts open.
    for (const path of ['src/styles.css', 'src/App.tsx']) {
      const file = (await workspace(id, 'Product')).artifact.source.files.find((item) => item.path === path);
      const extra = path === 'src/App.tsx' ? "\nexport const a: number = 'a';\nexport const b: number = 'b';\n" : '\n';
      await command(id, 'Product', { action: 'save', files: [{ path, patch: file.content + extra }] }, `edit-${path}`, 'prototype');
    }
    await openProject(page, id);
    await selectArena(page, 'Preview');
    await clickItem(page, '.prototype-screen-switch button', 'Code');
    await shows(page, '.cm-content', 'the code editor');
    for (const name of ['styles.css', 'product.ts']) {
      await until(page, (file) => [...document.querySelectorAll('.source-file')].some((node) => node.textContent.trim() === file), `${name} in the file tree`, { args: [name] });
      await page.evaluate((file) => [...document.querySelectorAll('.source-file')].find((node) => node.textContent.trim() === file).click(), name);
      await shows(page, '.source-tab.is-active', `${name} open`, { text: name });
    }
    // Tab order as drawn: App.tsx, styles.css, product.ts; App.tsx active.
    await clickItem(page, '.source-tab', 'App.tsx');
    await shows(page, '.source-tab.is-active', 'App.tsx active', { text: 'App.tsx' });
    await until(page, () => [...document.querySelectorAll('.source-tab')].map((tab) => tab.textContent.trim().replace(/\s.*$/u, '')).join(',').startsWith('App.tsx'), 'the tabs in the board’s order');
    await clickItem(page, '.code-studio-commandbar button', 'Run checks');
    await shows(page, '.product-build-state[data-verification="failed"]', 'two reported type errors', { text: '2 problems', timeout: 240_000 });
  },
  '80-export-prepare': async (page) => {
    const id = await seedRouteLog();
    await seedTurns(id, 'Export', [['product-pal', 'Everything upstream is saved. Check the files and I can walk you through what each one is for before you confirm.']]);
    await openProject(page, id);
    await selectArena(page, 'Export');
    await shows(page, '.readiness-row', 'the four readiness rows', { count: 4 });
  },
  '81-export-ready': async (page) => {
    const id = await seedRouteLog();
    await seedTurns(id, 'Export', [
      ['user', 'What is the .vpp folder?'],
      ['product-pal', 'It’s the record of how the app was made: each saved step, the provenance of every change, and SHA256SUMS so anyone can verify the files match the manifest.\n\nChoose “App files only” to leave it out.'],
    ]);
    await openProject(page, id);
    await selectArena(page, 'Export');
    await mustClick(page, 'Check files');
    // Checking runs on the server; on a slow machine it takes a while.
    await mustClick(page, 'Confirm files', { timeout: 180_000 });
    await shows(page, 'button[form="export-form"]:not(:disabled)', 'Export files to become available', { timeout: 60_000 });
  },
  '23-entry-opening': async (page) => {
    const id = await seedRouteLog();
    await page.goto(origin, { waitUntil: 'networkidle2' });
    await page.evaluate((projectId) => sessionStorage.setItem('vpp-open-project-id', projectId), id);
    await page.setRequestInterception(true);
    page.on('request', (request) => (/\/workspace\//u.test(request.url()) ? undefined : request.continue()));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await shows(page, '.entry-state-wait', 'the opening state');
    // The orbit's entrance settles before the capture.
    await sleep(1500);
  },
  '24-entry-open-failed': async (page) => {
    const id = await seedRouteLog();
    await page.goto(origin, { waitUntil: 'networkidle2' });
    await page.evaluate((projectId) => sessionStorage.setItem('vpp-open-project-id', projectId), id);
    await page.setRequestInterception(true);
    page.on('request', (request) =>
      /\/workspace\//u.test(request.url())
        ? request.respond({ status: 500, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'UNAVAILABLE', message: 'The project store did not answer.' } }) })
        : request.continue(),
    );
    await page.reload({ waitUntil: 'networkidle2' });
    await shows(page, '.entry-state-title', 'the open failure', { text: 'could not be opened' });
  },
  '82-export-saved': async (page) => {
    const id = await seedRouteLog();
    await seedTurns(id, 'Export', [['product-pal', 'Saved. If you reopen any step, the export will say it’s out of date rather than pretend otherwise.']]);
    // A folder the browser can write to, so the saved state is the folder one.
    await page.evaluateOnNewDocument(() => {
      const file = () => ({ createWritable: async () => ({ write: async () => undefined, close: async () => undefined }) });
      const missing = () => Promise.reject(new DOMException('Not found', 'NotFoundError'));
      const directory = () => ({
        getDirectoryHandle: async () => directory(),
        getFileHandle: (_name, options) => (options?.create ? Promise.resolve(file()) : missing()),
      });
      window.showDirectoryPicker = async () => directory();
    });
    await openProject(page, id);
    await selectArena(page, 'Export');
    await mustClick(page, 'Check files');
    await mustClick(page, 'Confirm files', { timeout: 180_000 });
    await mustClick(page, 'Export files', { timeout: 60_000 });
    await shows(page, '.export-saved', 'the saved export', { text: 'Export saved.', timeout: 120_000 });
    await shows(page, '.atelier-toast', 'the "Export saved" toast', { text: 'Export saved' });
    page.keepToasts = true;
  },
  '20-entry-sign-in': async (page) => {
    await page.goto(`${origin}/?auth=1`, { waitUntil: 'networkidle2' });
    await shows(page, '.auth-card', 'the sign-in card');
    await page.type('#auth-email', 'gabriela@studio.example');
    await page.type('#auth-password', 'correct-horse-staple');
  },
  '21-entry-create-account': async (page) => {
    await page.goto(`${origin}/?auth=1`, { waitUntil: 'networkidle2' });
    await shows(page, '.auth-card', 'the sign-in card');
    await mustClick(page, 'Create account');
    await shows(page, '#auth-name', 'the create-account form');
    await page.type('#auth-name', 'Gabriela Ortiz');
    await page.type('#auth-email', 'gabriela@studio.example');
    await page.type('#auth-password', 'correct-horse-staple');
    await page.type('#auth-password-confirmation', 'different-horse');
    await page.evaluate(() => document.querySelector('.auth-form button[type="submit"]').click());
    await shows(page, '.field-error[role="alert"]', 'the mismatch error');
    await page.focus('#auth-password-confirmation');
  },
  '22-entry-account-security': async (page) => {
    await projectsHome(page);
    await mustClick(page, 'Account');
    await shows(page, '[role="dialog"]', 'the account dialog', { text: 'Security' });
  },
  '91-narrow-plan': async (page) => {
    const id = await seedGarden();
    await openProject(page, id);
    await shows(page, '.ledger-entry', 'the eight plan lines', { count: 8 });
    // The ask bar is the phone's way to Product Pal (other sizes have a rail or margin tab).
    if (await isNarrow(page)) await shows(page, '.pal-askbar-button', 'the ask bar');
  },
  '92-narrow-pal-sheet': async (page) => {
    const id = await seedGarden();
    await openProject(page, id);
    // The sheet on a phone; the rail or the margin drawer at other sizes.
    await openPal(page);
    await shows(page, '.pal-context-line', 'the context line', { text: '5 of 8 written' });
    await sleep(400);
  },
  '90-narrow-projects': async (page) => {
    await projectsHome(page);
  },
  '93-medium-structure': async (page) => {
    const id = await seedStructureStory();
    await openProject(page, id);
    await selectArena(page, 'Structure');
    await shows(page, '.react-flow__node', 'the four parts', { count: 4 });
  },
};

/* ------------------------------------------------------------ compose */
const compose = async (browser, appPath, designPath, outPath, overlayPath, width, height) => {
  const page = await browser.newPage();
  await page.setViewport({ width: width * 2 + 24, height });
  const a = readFileSync(appPath).toString('base64');
  const b = readFileSync(designPath).toString('base64');
  await page.setContent(`<body style="margin:0;background:#333;display:flex;gap:24px"><img src="data:image/png;base64,${a}"><img src="data:image/png;base64,${b}"></body>`);
  await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
  await page.screenshot({ path: outPath });
  await page.setViewport({ width, height });
  await page.setContent(`<body style="margin:0;position:relative"><img src="data:image/png;base64,${b}" style="position:absolute;inset:0"><img src="data:image/png;base64,${a}" style="position:absolute;inset:0;mix-blend-mode:difference"></body>`);
  await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
  await page.screenshot({ path: overlayPath });
  await page.close();
};

await preflight();
const browser = await launch();
const report = {};
let failing = 0;
let fatal = null;
try {
  for (const [board, entry] of Object.entries(SCENARIOS)) {
    if (filter && !new RegExp(filter, 'u').test(board)) continue;
    if (fatal !== null) {
      report[board] = { status: 'NOT RUN', reason: `stopped after the error in ${fatal}` };
      continue;
    }
    const setup = typeof entry === 'function' ? entry : entry.setup;
    const data = DATA[board] ?? {};
    const expectations = EXPECT[board] ?? [];
    const svg = readFileSync(join(boardsDir, `${board}.svg`), 'utf8');
    const [, w, h] = viewport ?? svg.match(/width="(\d+)" height="(\d+)"/u).map(Number);
    const page = await newPage(browser, w, h);
    try {
      await setup(page);
      await hideDevOverlay(page);
      if (!page.keepToasts) await withoutToasts(page);
      await settle(page, page.keepToasts ? 200 : 700);
      if (process.env.EVAL) console.log(JSON.stringify(await page.evaluate(process.env.EVAL)));
      if (viewport) {
        // Another size: there is no board to compare with, but what is wrong
        // at any size still is — cut text, collisions, escapes, errors.
        await page.screenshot({ path: join(out, `${board}@${w}x${h}.png`) });
        const snapshot = await page.evaluate(domSnapshot);
        const ignoredErrors = data.expectedErrors ?? [];
        const anomalies = {
          clipped: snapshot.clipped,
          spills: snapshot.spills,
          collisions: snapshot.collisions,
          escapes: snapshot.escapes,
          sideways: snapshot.sideways,
          errors: page.errors.filter((error) => !ignoredErrors.some((pattern) => pattern.test(error))),
        };
        const verdict = verdictFor({ texts: { missing: [], moved: [], styled: [], cut: [] }, controls: { missing: [], kind: [], state: [] }, panels: { missing: [] } }, { missing: [], extra: [], share: { missing: 0 } }, anomalies, [], undefined, [], data.allow ?? []);
        if (!verdict.pass) failing += 1;
        report[board] = { status: verdict.pass ? 'PASS' : 'FAIL', viewport: `${w}x${h}`, reasons: verdict.reasons, allowed: verdict.allowed, anomalies };
        console.log(`${verdict.pass ? 'PASS' : 'FAIL'}  ${board} @${w}x${h}  (no board at this size: clipping, collisions, escapes and errors only)`);
        for (const reason of verdict.reasons) console.log(`      - ${reason}`);
        for (const reason of verdict.allowed) console.log(`      · allowed: ${reason}`);
        continue;
      }
      const appPath = join(out, `${board}-app.png`);
      await page.screenshot({ path: appPath });
      const dom = await page.evaluate(domSnapshot);
      const expected = await checkExpectations(page, expectations);

      const designPage = await newPage(browser, w, h);
      await designPage.goto(pathToFileURL(join(boardsDir, `${board}.svg`)).href, { waitUntil: 'load' });
      await designPage.evaluate(() => document.fonts.ready);
      const designPath = join(out, `${board}-design.png`);
      await designPage.screenshot({ path: designPath });
      const design = await designPage.evaluate(svgSnapshot);
      await designPage.close();

      await compose(browser, appPath, designPath, join(out, `${board}.png`), join(out, `${board}-overlay.png`), w, h);
      const analysis = analyse(dom, design, data);
      const structure = await structureDiff(browser, readFileSync(appPath), readFileSync(designPath), w, h, data.regions ?? [], join(out, `${board}-heat.png`));
      const pairs = anchorPairs(dom, design, data.anchors);
      const anchors = [
        ...pairs.filter((pair) => pair.unmatched).map((pair) => ({ name: pair.name, unmatched: true })),
        ...(await anchoredDiff(browser, readFileSync(appPath), readFileSync(designPath), w, h, pairs.filter((pair) => !pair.unmatched))),
      ];
      const ignoredErrors = data.expectedErrors ?? [];
      const anomalies = {
        clipped: dom.clipped,
        spills: dom.spills,
        collisions: dom.collisions,
        escapes: dom.escapes,
        sideways: dom.sideways,
        errors: page.errors.filter((error) => !ignoredErrors.some((pattern) => pattern.test(error))),
      };
      const verdict = verdictFor(analysis, structure, anomalies, expected, undefined, anchors, data.allow ?? []);
      if (!verdict.pass) failing += 1;
      report[board] = {
        status: verdict.pass ? 'PASS' : 'FAIL',
        pass: verdict.pass,
        reasons: verdict.reasons,
        dataRegions: (data.regions ?? []).map(([x, y, rw, rh, why]) => ({ box: [x, y, rw, rh], why })),
        dataTexts: (data.texts ?? []).map(String),
        texts: { ...analysis.texts, total: design.texts.length },
        controls: { ...analysis.controls, total: design.controls.length },
        panels: { ...analysis.panels, total: design.panels.length },
        structure,
        anchors,
        anomalies,
        expectations: expected,
        allowed: verdict.allowed,
      };
      const t = analysis.texts;
      console.log(
        `${verdict.pass ? 'PASS' : 'FAIL'}  ${board}  texts ${t.matched}/${design.texts.length - t.data} in place ${t.matched - t.moved.length}` +
          ` · controls ${analysis.controls.matched}/${design.controls.length - analysis.controls.data}` +
          ` · surfaces ${analysis.panels.matched}/${design.panels.length - analysis.panels.data}` +
          ` · structure missing ${(structure.share.missing * 100).toFixed(1)}% extra ${(structure.share.extra * 100).toFixed(1)}%` +
          ` · states ${expected.filter((item) => item.ok).length}/${expected.length}` +
          (anchors.length ? ` · components ${anchors.filter((item) => !item.unmatched && item.missing <= 0.25).length}/${anchors.length}` : ''),
      );
      for (const reason of verdict.reasons) console.log(`      - ${reason}`);
      for (const reason of verdict.allowed) console.log(`      · allowed: ${reason}`);
    } catch (error) {
      // The state could not be reproduced: a seed was refused, a control never
      // became available, the server did not answer. That is not a visual
      // verdict about the board, and every later board would be suspect too.
      fatal = board;
      const kind = error instanceof ScenarioError ? 'the scenario could not reach the board’s state' : 'unexpected error';
      report[board] = { status: 'ERROR', pass: false, error: `${error?.name}: ${error?.message}` };
      await page.screenshot({ path: join(out, `${board}-error.png`) }).catch(() => undefined);
      console.log(`ERROR ${board}: ${kind} — ${error?.name}: ${String(error?.message).slice(0, 400)}\n      This is not a visual verdict; the run stops here.`);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}
writeFileSync(join(out, `report${filter ? `-${filter.replace(/[^a-z0-9]+/giu, '_')}` : ''}.json`), JSON.stringify(report, null, 2));
const statuses = Object.values(report).map((entry) => entry.status);
const count = (status) => statuses.filter((item) => item === status).length;
for (const [board, entry] of Object.entries(report)) if (entry.status === 'NOT RUN') console.log(`NOT RUN ${board}`);
if (!viewport) {
  console.log(
    `\n${count('PASS')} of ${statuses.length} boards pass fidelity · ${count('FAIL')} fail · ${count('ERROR')} could not be reproduced · ${count('NOT RUN')} not run`,
  );
  process.exitCode = count('ERROR') + count('NOT RUN') > 0 || statuses.length === 0 ? 2 : failing === 0 ? 0 : 1;
} else {
  console.log(`\n${count('PASS')} of ${statuses.length} states clean at ${process.env.VIEWPORT} · ${count('FAIL')} with anomalies · ${count('ERROR')} could not be reproduced · ${count('NOT RUN')} not run`);
  process.exitCode = count('ERROR') + count('NOT RUN') > 0 || statuses.length === 0 ? 2 : failing === 0 ? 0 : 1;
}
