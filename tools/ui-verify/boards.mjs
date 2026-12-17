/**
 * Per-board declarations for the fidelity check.
 *
 * DATA[board]
 *   regions   [x, y, width, height, reason, kind?] — content that is data by
 *             nature. Positions and presence inside are not compared; how
 *             matching text is set (family, size, weight, colour) still is,
 *             unless kind is 'content' (the person's own screen or source).
 *   texts     patterns for strings that are data wherever they appear.
 *   anchors   components whose position is data but whose appearance is not:
 *             { text, box: [dx, dy, w, h] } relative to that text's box.
 *   allow     { match, why } — a documented, deliberate difference. Findings
 *             it matches are reported as allowed, with the reason.
 *   expectedErrors  console errors the scenario itself provokes.
 *
 * EXPECT[board]: components and states that must (or must not) be on screen.
 */

/* ------------------------------------------------------------- reasons */
const LIVE_TURN = 'a live model turn: the streaming reply and its work log come from tool events, which a recorded conversation cannot reproduce';
const CANVAS = 'parts sit where the project saved them and the canvas fits them to the window; each part is still compared as a component';
const ARTBOARD = "the artboard is the person's own screen, drawn from the saved design";
const PREVIEW = 'the live preview is the generated app';
const EDITOR = "the editor shows the prototype's real source";
const TIME = 'relative times and revision numbers come from the seeded project';

/* ---------------------------------------------------- shared allowances */
const NOT_STARTED_PRIMARY = {
  match: /control in another state: "(Start Design|Build Prototype|Prepare Export)" is enabled, board disabled|structure extra: region (8[89]\d|9\d\d),848,1\d\d,48/u,
  why: 'kept enabled: moving on from a step that is not started is existing behaviour pinned by the shell tests',
};
const CONTRAST = {
  match: /text set differently: "(r\d+|working r\d+|Plan|Structure|Design|Preview|Export)" \(colour rgb\(135, 128, 117\)≠#5f5a53\)/u,
  why: 'small ink-4 text lifted to #878075 so it meets WCAG AA 4.5:1 (flagged by axe)',
};
const PROVENANCE = {
  match: /text missing: "by (you|Product Pal)"/u,
  why: 'backend: lineage records every semantic write with one origin, so who wrote a line cannot be told yet',
};
const SAVING_NOTE = {
  match: /text missing: "Saving…"/u,
  why: 'a transient state the board freezes mid-save',
};
const PLAN_PLACEHOLDER = {
  match: /text missing: "Ask Product Pal…"/u,
  why: 'once a line is written the Plan composer names its subject, "Ask about the plan…", as board 43 does',
};
const UNTIMED_MESSAGE = {
  match: /text missing: "(just now|2 min ago)"|structure extra: region 13[5-9]\d,176,64,32/u,
  why: 'a recorded turn carries its own time',
};

/* ---------------------------------------------------------- geometry */
const PAL_MARGIN_TALK = [1056, 160, 384, 600];
const PROVENANCE_COLUMN = [430, 195, 118, 590, 'the notes column shows who wrote each line; lineage cannot tell yet (backend)'];
const PAL_STAGE_TALK = [560, 160, 880, 600];
const STRUCTURE_NODES = [24, 188, 690, 500];
const NODE_ANCHORS = ['Route log app', 'Route log API', 'Session service', 'Route store'].map((text) => ({ text, box: [-50, -27, 196, 74] }));

export const DATA = {
  '30-projects': { texts: [/^Updated (\d+ \w+ ago|yesterday|just now)$/u, /^(\d+ \w+ ago|yesterday|just now)$/u] },
  '31-projects-menu': { texts: [/^Updated (\d+ \w+ ago|yesterday|just now)$/u] },
  '32-projects-rename': { texts: [/^Updated (\d+ \w+ ago|yesterday|just now)$/u] },
  '33-projects-delete': { texts: [/^Updated (\d+ \w+ ago|yesterday|just now)$/u] },
  '34-projects-archived': { texts: [/^(\d+ \w+ ago|yesterday|just now)$/u, /^Archived · /u] },
  '36-projects-loading': {},
  '37-projects-error': { expectedErrors: [/status of 500/u] },
  '35-projects-empty': {},
  '40-plan-fresh': {
    allow: [
      {
        match: /text set differently: "Untitled project" \(italic true≠false\)/u,
        why: 'the board generator asks for italics (o.untitled) but drops them for sans text; untitled names are italic everywhere else (board 30)',
      },
    ],
  },
  '41-plan-conversation': {
    // The conversation is a live turn; the composer below it is compared,
    // except its live status line and Stop button.
    regions: [
      PROVENANCE_COLUMN,
      [...PAL_STAGE_TALK, LIVE_TURN],
      [690, 826, 620, 46, 'the composer shows a live turn: its status line and the Stop button'],
      [600, 60, 400, 40, 'the header status follows the live turn'],
      [672, 100, 128, 12, 'the SVG live status label extends below the declared header status region; the seed deliberately holds the DOM at Ready'],
    ],
    texts: [/working revision \d+/u],
    allow: [PROVENANCE, SAVING_NOTE, PLAN_PLACEHOLDER],
  },
  '42-plan-edit-line': {
    regions: [
      PROVENANCE_COLUMN,[...PAL_STAGE_TALK, LIVE_TURN]],
    allow: [PROVENANCE, SAVING_NOTE, PLAN_PLACEHOLDER],
  },
  '43-plan-review': {
    regions: [[560, 200, 330, 120, 'open questions are written by Product Pal’s tools, not by the brief editor the seed uses']],
    allow: [UNTIMED_MESSAGE],
    texts: [/^The plan becomes revision \d+/u],
  },
  '44-plan-saved': {
    regions: [PROVENANCE_COLUMN],
    texts: [/revision \d+/u, /^r\d+$/u],
    allow: [
      PROVENANCE,
      CONTRAST,
      PLAN_PLACEHOLDER,
      {
        match: /text missing: "Derives the first parts from your plan"|surface without a match: 3\d\d,796,2\d\d,26|structure missing: region 336,784,240,64/u,
        why: 'Start Structure opens the step; deriving parts is the Start action inside it, so the tooltip reads "Opens Structure with your saved plan"',
      },
    ],
  },
  '50-structure-not-started': { allow: [NOT_STARTED_PRIMARY, UNTIMED_MESSAGE], texts: [/^r\d+$/u, /· r\d+ —/u] },
  '51-structure-proposal': {
    regions: [
      [380, 204, 640, 480, CANVAS],
      [...PAL_MARGIN_TALK, LIVE_TURN],
    ],
    anchors: NODE_ANCHORS,
    allow: [NOT_STARTED_PRIMARY],
    texts: [/^r\d+$/u],
  },
  '52-structure-canvas': {
    regions: [
      [...STRUCTURE_NODES, CANVAS],
      [...PAL_MARGIN_TALK, LIVE_TURN],
    ],
    anchors: NODE_ANCHORS,
    texts: [/^(working )?r\d+$/u],
  },
  '53-structure-pal-unavailable': {
    regions: [[...STRUCTURE_NODES, CANVAS]],
    anchors: NODE_ANCHORS,
    texts: [/^(working )?r\d+$/u],
    expectedErrors: [/ERR_FAILED/u],
  },
  '60-design-not-started': { allow: [NOT_STARTED_PRIMARY, UNTIMED_MESSAGE], texts: [/^r\d+$/u, /· r\d+ —/u] },
  '61-design-editor': {
    allow: [{ match: /text missing: "250"/u, why: 'Y is where the seeded design puts the button (336); the board’s screen is laid out more tightly' }],
    regions: [
      [288, 322, 440, 330, ARTBOARD, 'content'],
      [...PAL_MARGIN_TALK, LIVE_TURN],
    ],
    texts: [/^(working )?r\d+$/u],
  },
  '62-design-focus-multiselect': {
    regions: [[493, 246, 643, 482, ARTBOARD, 'content']],
    texts: [/^(working )?r\d+$/u, /^Saving…$/u],
  },
  '70-preview-not-started': {
    regions: [[198, 284, 205, 154, 'the thumbnail is the saved design, drawn small', 'content']],
    allow: [NOT_STARTED_PRIMARY, UNTIMED_MESSAGE],
    texts: [/^r\d+$/u, /· r\d+ —/u, /^Saved design · r\d+$/u],
  },
  '71-preview-live': {
    regions: [
      [25, 232, 1006, 583, PREVIEW, 'content'],
      [150, 192, 360, 30, 'the address names the app; the generated app has no human name to show'],
      [...PAL_MARGIN_TALK, LIVE_TURN],
    ],
    allow: [{ match: /text missing: "preview · route-log · \/"/u, why: 'the address names the app; the generated app has no human name to show, so it reads "preview · /"' }],
    texts: [/^(working )?r\d+$/u, /^Checks passed$/u],
  },
  '72-preview-code': {
    allow: [{ match: /text out of place: "(index\.html|package\.json|README\.md|\.gitignore)"/u, why: 'root files are listed in the order the generated project holds them' }],
    regions: [
      [252, 260, 788, 428, EDITOR, 'content'],
      [253, 720, 786, 99, 'problems come from a check run on the board’s own broken source'],
      [...PAL_MARGIN_TALK, LIVE_TURN],
    ],
    texts: [/^(working )?r\d+$/u, /problems?$/u, /^PROBLEMS · \d+$/u, /^from the last check/u, /problems? from the last check$/u, /^Saved · preview rebuilt$/u],
  },
  '80-export-prepare': { texts: [/^r\d+$/u], allow: [UNTIMED_MESSAGE] },
  '81-export-ready': {
    regions: [
      [860, 256, 172, 460, 'sizes and hashes come from the generated files'],
      [636, 490, 224, 58, 'the board shows a selected manifest row; the manifest is a read-only list'],
    ],
    texts: [/^\d+ files · \d+ KB$/u, /^sha256:/u, /^Accepted as export revision \d+$/u, /^[0-9a-f]{8}$/u, /^\d+(\.\d)? (B|KB)$/u],
    allow: [
      UNTIMED_MESSAGE,
      { match: /text set differently: "App\.tsx"|surface without a match: 644,508,380,28/u, why: 'the board shows a selected manifest row; the manifest is a read-only list' },
      { match: /text out of place: "(index\.html|package\.json)"/u, why: 'file order comes from the generated project' },
    ],
  },
  '82-export-saved': { allow: [UNTIMED_MESSAGE] },
  '20-entry-sign-in': {
    expectedErrors: [/status of 500/u],
    texts: [/^•+( \|)?$/u],
    regions: [[552, 588, 330, 24, 'the masked password is as long as the one typed']],
  },
  '21-entry-create-account': { expectedErrors: [/status of 500/u], texts: [/^•+( \|)?$/u] },
  '22-entry-account-security': {
    // Exactly the page around the dialog (876,72 → 1416,334); everything in
    // the dialog, its close button and Add a passkey included, is compared.
    regions: [
      [0, 0, 876, 900, 'the page behind the scrim is board 30, compared there'],
      [876, 334, 564, 566, 'the page behind the scrim is board 30, compared there'],
      [1416, 0, 24, 334, 'the page behind the scrim is board 30, compared there'],
      [876, 0, 540, 72, 'the page behind the scrim is board 30, compared there'],
    ],
  },
  '23-entry-opening': {},
  '24-entry-open-failed': { expectedErrors: [/status of 500/u] },
  '90-narrow-projects': { texts: [/^Updated (\d+ \w+ ago|yesterday|just now)$/u] },
  '91-narrow-plan': {
    regions: [
      [300, 230, 130, 470, 'the notes column shows who wrote each line; lineage cannot tell yet (backend)'],
      [0, 700, 430, 96, 'the board stops drawing the brief after six lines; the app keeps listing them above the ask bar'],
    ],
    allow: [
      PROVENANCE,
      SAVING_NOTE,
      {
        match: /structure extra: region 1\d\d,880,1\d\d,48|control missing.*Review plan|text missing: "3 open · 1 rejected"/u,
        why: 'Review plan stays in the narrow stage bar: it is the only way to save the plan on a phone',
      },
    ],
  },
  '92-narrow-pal-sheet': {
    // The context line is compared as drawn (no region over it): at this
    // width the app must show what the board shows, whole.
    regions: [
      [0, 250, 430, 550, LIVE_TURN],
      [20, 862, 400, 50, 'the composer shows a live turn: its status line and the Stop button'],
      [40, 160, 300, 30, 'the header status follows the live turn'],
    ],
    allow: [PROVENANCE, PLAN_PLACEHOLDER],
  },
  '93-medium-structure': {
    regions: [
      [80, 174, 868, 430, CANVAS],
      [0, 704, 700, 64, 'the board shows a pending Product Pal proposal in the stage bar, which needs a live turn'],
    ],
    anchors: NODE_ANCHORS,
    texts: [/^(working )?r\d+$/u],
  },
};

/* ------------------------------------------------------- states on screen */
const visible = (selector, description, extra = {}) => ({ selector, description, ...extra });

export const EXPECT = {
  '30-projects': [visible('.project-card', 'four project cards', { count: 4 }), visible('.project-card:hover .projects-open-button', 'the hovered card offers Open')],
  '31-projects-menu': [visible('.menu-popup .menu-item', 'the card menu lists Rename, Archive and Delete', { count: 3 })],
  '32-projects-rename': [visible('#projects-rename-input:focus', 'the rename field has focus'), visible('.input-counter-value', 'the counter shows the length', { text: '31 / 80' })],
  '33-projects-delete': [visible('[role="dialog"], [role="alertdialog"]', 'the delete confirmation is open', { text: /Delete/u })],
  '34-projects-archived': [visible('.project-card[data-archived="true"]', 'one archived card', { count: 1 }), visible('.atelier-toast', 'the archive toast offers Undo', { text: /Undo/u })],
  '35-projects-empty': [visible('.projects-empty', 'the empty studio'), visible('.projects-grid', 'no card grid', { absent: true })],
  '36-projects-loading': [visible('.project-card-skeleton', 'three loading cards', { count: 3 })],
  '37-projects-error': [visible('.projects-alert', 'the load error', { text: /could not be loaded/u })],
  '40-plan-fresh': [
    visible('.ledger-entry[data-state="open"]', 'eight open lines', { count: 8 }),
    visible('.stage-bar .button-accent:disabled', 'Start Structure waits for the plan'),
    visible('.conversation-starter, .conversation-empty', 'the starter prompts'),
  ],
  '41-plan-conversation': [visible('.ledger-entry', 'eight lines', { count: 8 })],
  '42-plan-edit-line': [visible('.ledger-entry[data-editing="true"] textarea', 'one line open for editing', { count: 1 })],
  '43-plan-review': [visible('.review-spread', 'the review spread'), visible('.stage-bar .button-accent', 'no Start Structure while reviewing', { absent: true })],
  '44-plan-saved': [
    visible('nav[aria-label="Project steps"] [data-arena="System"][data-state="frontier"]', 'Structure is the frontier'),
    visible('.tooltip', 'the Start Structure tooltip', { text: /Opens Structure/u }),
  ],
  '50-structure-not-started': [visible('.system-empty-state', 'the not-started composition'), visible('#product-pal-composer', 'the typed request', { min: 1 })],
  '51-structure-proposal': [visible('.system-architecture-proposal', 'the proposal sheet'), visible('.system-component-node.is-proposed', 'four ghosted parts', { count: 4 })],
  '52-structure-canvas': [
    visible('.system-component-node.is-selected', 'one selected part', { count: 1 }),
    visible('.system-inspector', 'the inspector names it', { text: /Route log API/u }),
    visible('.system-component-node.is-dimmed', 'the unrelated part dimmed', { count: 1 }),
    visible('.tooltip', 'the hovered tool explains itself', { text: 'Add a database' }),
  ],
  '53-structure-pal-unavailable': [visible('.runtime-status-copy', 'the unavailable banner', { text: /unavailable/iu }), visible('#product-pal-composer:disabled', 'the composer is off')],
  '60-design-not-started': [visible('.design-empty-state', 'the not-started composition'), visible('.mini-node', 'two saved parts', { count: 2 })],
  '61-design-editor': [
    visible('.design-inspector', 'the inspector', { text: /Log a route/u }),
    visible('.design-size-tag', 'the size tag', { text: '180 × 44' }),
    visible('.layer-row-selected', 'the selected layer', { text: /Log a route/u }),
  ],
  '62-design-focus-multiselect': [
    visible('.design-inspector', 'no inspector for several items', { absent: true }),
    visible('.design-selection-member', 'two outlined items', { count: 2 }),
    visible('.design-selection-count', 'the count beside them', { text: '2 selected' }),
    visible('.vpp-web-shell[data-pal="folded"]', 'Product Pal folded to the margin'),
  ],
  '70-preview-not-started': [visible('.preview-empty-state', 'the not-started composition')],
  '71-preview-live': [visible('.product-source-preview-frame', 'the live preview'), visible('.prototype-screen-switch [aria-pressed="true"]', 'Preview chosen', { text: /Preview/u })],
  '72-preview-code': [
    visible('.cm-editor', 'the editor'),
    visible('.source-tab', 'three open tabs', { count: 3 }),
    visible('.source-tab.is-active', 'App.tsx active', { text: /App\.tsx/u }),
    visible('.source-tab .source-tab-changed', 'two changed tabs', { count: 2 }),
  ],
  '80-export-prepare': [visible('.readiness-row', 'four readiness rows', { count: 4 }), visible('.export-manifest-skeleton', 'the manifest not yet checked')],
  '81-export-ready': [visible('.package-tree li:not(.package-folder)', 'eighteen files in the manifest', { count: 18 }), visible('button[form="export-form"]:not(:disabled)', 'Export files ready')],
  '82-export-saved': [visible('.export-saved', 'the saved state', { text: /Export saved\./u }), visible('.export-commands', 'the commands to run it')],
  '20-entry-sign-in': [visible('.auth-card', 'the sign-in card'), visible('#auth-password', 'the password field')],
  '21-entry-create-account': [visible('.field-error[role="alert"]', 'the mismatch error', { text: /match/iu })],
  '22-entry-account-security': [visible('[role="dialog"]', 'the account dialog', { text: /Security/u })],
  '23-entry-opening': [visible('.entry-state-wait', 'the opening state')],
  '24-entry-open-failed': [visible('.entry-state-title', 'the failure', { text: /could not be opened/u })],
  '90-narrow-projects': [visible('.project-card', 'cards in one column', { min: 3 })],
  '91-narrow-plan': [visible('.pal-askbar-button', 'the ask bar'), visible('.studio-step-strip', 'the step strip')],
  '92-narrow-pal-sheet': [visible('.product-pal-drawer-open', 'the sheet is open')],
  '93-medium-structure': [visible('.pal-margin-tab', 'Product Pal in the margin'), visible('.pal-toggle', 'the header offers Product Pal')],
};
