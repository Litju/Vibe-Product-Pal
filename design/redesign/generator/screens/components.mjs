/** Component sheets: every component, every state. */
import { C } from '../lib/tokens.mjs';
import { button, buttonWidth, checkbox, chip, chipWidth, iconButton, input, kbd, mark, numField, orbit, overline, p, plane, radio, segmented, slider, spinner, t, toggle, well } from '../lib/base.mjs';
import { caption, section, sheet } from '../lib/board.mjs';
import { alert, appHeader, arenaHeader, avatar, brandMark, dialog, menu, stageBar, stepper, tabs, toast, tooltip, wordmark } from '../lib/nav.mjs';
import { briefLine, browserBar, codeBlock, DESIGN_ICONS, diagnosticRow, edge, editorTabs, fileRow, floatingToolbar, KIND_ICONS, layerRow, projectCard, rosette, selection, systemNode, zoomControls } from '../lib/artifacts.mjs';
import { composer, contextLine, emptyConversation, jumpToLatest, marginTab, palHeader, palMessage, proposalCard, thinkingLine, unavailableBanner, userMessage, workLog } from '../lib/pal.mjs';
import { circle, clip, g, line, path, rect, text } from '../lib/svg.mjs';
import { icon } from '../lib/icons.mjs';
import { APP_TSX } from './preview.mjs';

const W = 1600;

/* ---------------------------------------------------------------- controls */
const controls = () => {
  const parts = [sheet(W, 1500, { kicker: 'Atelier · Components', title: 'Controls.', intro: 'One primary action per view, lit like vellum. Secondary controls are raised planes; quiet ones only appear as light when touched. Destructive actions wear a double rule — a printer’s border — never a colour.', index: '10' })];
  parts.push(section(64, 248, W - 128, 'Buttons', 'Kind × state · 36px default'));
  const kinds = [['primary', 'Start Design', 'arrow-right', 'right'], ['secondary', 'Save design', 'check', 'left'], ['quiet', 'Back to plan', 'arrow-left', 'left'], ['danger', 'Delete permanently', 'trash-2', 'left']];
  const states = ['default', 'hover', 'pressed', 'focus', 'disabled', 'loading'];
  states.forEach((s, j) => parts.push(text(300 + j * 214, 308, s, { font: 'mono', size: 11, fill: C.ink3 })));
  kinds.forEach(([kind, label, ic, side], i) => {
    const y = 330 + i * 64;
    parts.push(t(64, y + 23, kind, 'ui', { fill: C.ink }));
    states.forEach((s, j) => parts.push(button(300 + j * 214, y, s === 'loading' ? (kind === 'primary' ? 'Starting…' : 'Saving…') : label, { kind, state: s, icon: side === 'left' ? ic : undefined, iconRight: side === 'right' && s !== 'loading' ? ic : undefined })));
  });
  parts.push(section(64, 608, 720, 'Sizes', 'sm 30 · md 36 · lg 44'));
  parts.push(button(64, 668, 'Small', { kind: 'secondary', size: 'sm', icon: 'plus' }), button(170, 665, 'Default', { kind: 'secondary', icon: 'plus' }), button(292, 661, 'Large', { kind: 'primary', size: 'lg', icon: 'plus' }));
  parts.push(caption(64, 734, 'Labels are verbs for what happens: “Start Structure”, never “Next”.'));
  parts.push(section(836, 608, 700, 'Icon buttons', '32 · ghost, raised, solid, active, focus, disabled'));
  [['ghost', 'default'], ['ghost', 'hover'], ['raised', 'default'], ['solid', 'default'], ['ghost', 'active'], ['ghost', 'focus'], ['ghost', 'disabled']].forEach(([kind, state], i) => {
    parts.push(iconButton(836 + i * 96, 664, kind === 'solid' ? 'arrow-up' : 'panel-right', { kind, state, round: kind === 'solid' }));
    parts.push(text(836 + i * 96 + 16, 720, `${kind}${state === 'default' ? '' : ' · ' + state}`, { size: 11, fill: C.ink3, anchor: 'middle' }));
  });

  parts.push(section(64, 780, W - 128, 'Fields', 'Shallows: inputs sit below the surface'));
  const fw = 330;
  parts.push(input(64, 840, fw, { label: 'Default', placeholder: 'Find a part', icon: 'search' }));
  parts.push(input(64 + 360, 840, fw, { label: 'Focus', value: 'Route log API', state: 'focus' }));
  parts.push(input(64 + 720, 840, fw, { label: 'Error', value: '••••••••', error: 'Passwords do not match.' }));
  parts.push(input(64 + 1080, 840, fw, { label: 'Disabled', value: 'VibeProductPal-V1-Export', state: 'disabled' }));
  parts.push(input(64, 944, fw, { label: 'Select', value: 'API', chevron: true }));
  parts.push(input(64 + 360, 944, fw, { label: 'With hint', value: 'Route log for climbing partners', hint: 'Up to 80 characters.', suffix: '31 / 80' }));
  parts.push(input(64 + 720, 944, fw, { label: 'Textarea', value: 'Reads and writes one shared log. Refuses a stale write instead of merging it.', lines: 3 }));
  parts.push(input(64 + 1080, 944, fw, { label: 'Monospace', value: 'src/App.tsx', mono: true, icon: 'file-code' }));
  parts.push(overline(64, 1106, 'Inspector fields'));
  parts.push(numField(64, 1122, 140, 'X', 320), numField(214, 1122, 140, 'Y', 250), numField(364, 1122, 140, 'W', 180, { focus: true }), numField(514, 1122, 140, 'Opacity', '1.00'));

  parts.push(section(64, 1190, 720, 'Choice', 'Checkbox · radio · toggle'));
  parts.push(checkbox(64, 1246, true, 'Replace existing files'), checkbox(300, 1246, false, 'Locked'), checkbox(480, 1246, false, 'Focus', { state: 'focus' }));
  parts.push(radio(64, 1286, true, 'Complete app'), radio(300, 1286, false, 'App files only'));
  parts.push(toggle(64, 1326, true, 'Visible'), toggle(300, 1326, false, 'Locked'));
  parts.push(section(836, 1190, 700, 'Segmented · slider · keys', 'Views, filters and zoom'));
  parts.push(segmented(836, 1244, ['Preview', 'Code'], 0, { icons: ['app-window', 'file-code'] }));
  parts.push(segmented(1100, 1244, ['Active', 'Archived'], 1, { counts: [4, 1] }));
  parts.push(segmented(1316, 1244, ['None', 'Navigate'], 1));
  parts.push(slider(836, 1330, 320, 0.45, { label: 'Zoom', valueLabel: '100%' }));
  parts.push(kbd(1220, 1318, 'Enter'), text(1280, 1332, 'to send', { size: 12, fill: C.ink3 }), kbd(1350, 1318, 'Shift'), kbd(1398, 1318, 'Enter'), text(1458, 1332, 'new line', { size: 12, fill: C.ink3 }));
  parts.push(section(64, 1380, W - 128, 'Chips', 'Status, counts, context — 22px'));
  [['Ready · no issues', { mark: 'confirmed' }], ['2 problems', { icon: 'circle-x' }], ['Not applied yet', { mark: 'unresolved' }], ['Applied', { kind: 'solid', mark: 'confirmed' }], ['+4', {}], ['Complete app', { kind: 'filled' }], ['Changed', { icon: 'git-compare' }], ['2 selected', { kind: 'solid' }], ['Stopped · nothing changed', { icon: 'circle-stop' }]].forEach(([label, o], i, arr) => {
    const x = 64 + arr.slice(0, i).reduce((a, [l, oo]) => a + chipWidth(l, oo) + 12, 0);
    parts.push(chip(x, 1436, label, o));
  });
  return parts.join('');
};

/* -------------------------------------------------------------- navigation */
const navigation = () => {
  const parts = [sheet(W, 1640, { kicker: 'Atelier · Components', title: 'Navigation & chrome.', intro: 'The journey lives in the header as five Roman numerals joined by a rule. The rule is drawn solid as each step is accepted; a step ahead of the frontier is a dashed ring you cannot enter. Every artifact ends in one stage bar that names the next move.', index: '11' })];
  parts.push(section(64, 248, W - 128, 'Studio header', '56px · breadcrumb · journey · Pal and account'));
  parts.push(g({ transform: 'translate(80 300)' }, clip(0, 0, 1440, 56, 10, appHeader(1440, { projectName: 'A shared route log for climbing partners.', active: 1, frontier: 2, palOpen: true, hoverStep: 2 }))));
  parts.push(rect(80.5, 300.5, 1439, 55, { r: 10, stroke: C.line2 }));
  parts.push(caption(80, 382, 'Viewing II while III is the frontier — III is hovered. I is accepted (sealed badge). IV and V are locked.'));
  parts.push(g({ transform: 'translate(80 410)' }, clip(0, 0, 1440, 56, 10, appHeader(1440, { variant: 'projects' }))));
  parts.push(rect(80.5, 410.5, 1439, 55, { r: 10, stroke: C.line2 }));
  parts.push(caption(80, 492, 'Projects header: mark and wordmark, account on the right.'));

  parts.push(section(64, 530, W - 128, 'Journey stepper', 'States of a step'));
  const states = [[0, 0, 'Fresh project · I is the frontier'], [0, 1, 'Plan accepted · viewing I'], [2, 2, 'Viewing the frontier (III)'], [4, 4, 'Every step reachable · viewing V']];
  states.forEach(([a, f, label], i) => {
    const y = 590 + i * 56;
    parts.push(stepper(64, y, a, f, { anchor: 'start' }));
    parts.push(caption(720, y + 4, label));
  });
  parts.push(stepper(1100, 722, 1, 1, { anchor: 'start', activeOnly: true, connector: 14 }));
  parts.push(caption(1100, 760, 'Compact — medium and narrow widths'));
  const legend = [['active', 'Lit vellum disc, label in ink'], ['accepted', 'Raised disc + sealed badge'], ['frontier', 'Ink ring — reachable, not yet accepted'], ['locked', 'Dashed ring — cannot be entered']];
  legend.forEach(([n, d], i) => parts.push(text(1100, 590 + i * 22 - 8, `${n} — ${d}`, { size: 12, fill: C.ink3 })));

  parts.push(section(64, 830, 700, 'Arena header', 'Overline · serif title · one line of context'));
  parts.push(arenaHeader(64, 880, { step: 2, title: 'Design the screens', subtitle: '2 screens · 13 items · arrange the experience, then make it real' }));
  parts.push(section(836, 830, 700, 'Tabs', 'Underline, lit by the lamp'));
  parts.push(tabs(836, 888, [{ label: 'Session log', sub: '/' }, { label: 'Last week', sub: '/last-week' }, { label: 'Problems', count: 2 }], 0, { width: 700 }));

  parts.push(section(64, 1000, W - 128, 'Stage bar', 'The single progression control under every artifact'));
  const bars = [
    { status: '0 of 8 written', statusMark: 'open', secondary: [{ label: 'Review plan' }], primary: { label: 'Start Structure', state: 'disabled' } },
    { status: 'Saving…', statusMark: 'spinner', revision: 'working r22', secondary: [{ label: 'Save design', icon: 'check' }], primary: { label: 'Build Prototype' } },
    { status: 'Plan saved', statusMark: 'confirmed', revision: 'r9', primary: { label: 'Start Structure', state: 'hover' } },
  ];
  bars.forEach((b, i) => {
    parts.push(g({}, clip(64, 1050 + i * 80, 1000, 64, 10, stageBar(64, 1050 + i * 80, 1000, b)), rect(64.5, 1050.5 + i * 80, 999, 63, { r: 10, stroke: C.line2 })));
  });
  parts.push(p(1100, 1070, 'Left: where things stand, in words — never a bare spinner. Right: at most one quiet or secondary action and exactly one primary, named for what it does. When a step cannot advance, the primary stays visible and disabled, and its tooltip says why.', 'small', { width: 430, fill: C.ink2, lh: 20 }).svg);

  parts.push(section(64, 1300, 470, 'Menus', 'Project menu · card menu'));
  parts.push(menu(64, 1352, 220, [{ icon: 'layout-grid', label: 'All projects' }, { icon: 'plus', label: 'New project', hover: true }, { separator: true }, { icon: 'pen-line', label: 'Rename…' }]).svg);
  parts.push(menu(300, 1352, 210, [{ icon: 'pen-line', label: 'Rename' }, { icon: 'archive-restore', label: 'Restore' }, { separator: true }, { icon: 'trash-2', label: 'Delete…', danger: true }, { icon: 'trash-2', label: 'Delete… (not owner)', disabled: true }]).svg);
  parts.push(section(566, 1300, 470, 'Tooltips & toasts', 'Transient light'));
  parts.push(tooltip(660, 1360, 'Add a database'), tooltip(860, 1360, 'Write and confirm all eight lines first'));
  parts.push(toast(700, 1420, 'Structure ready'), toast(900, 1480, 'Project archived', { icon: 'archive', action: 'Undo' }), toast(700, 1540, 'Checking the files…', { icon: 'spinner' }));
  parts.push(section(1068, 1300, 468, 'Dialog', 'Modal plane over a blurred studio'));
  parts.push(dialog(1068, 1352, 468, 230, { title: 'Rename project', desc: 'Give this project a name you will recognise later.', close: true, body: (x, y, w) => input(x, y, w, { value: 'Route log for climbing partners', state: 'focus', caret: false }), actions: [{ label: 'Cancel', kind: 'quiet' }, { label: 'Save name', kind: 'primary' }] }));
  return parts.join('');
};

/* ---------------------------------------------------------------- feedback */
const feedback = () => {
  const parts = [sheet(W, 1260, { kicker: 'Atelier · Components', title: 'Feedback, progress & emptiness.', intro: 'An error is the brightest, most hatched thing on screen — never red. Empty states say what is missing and what starts it. Progress is shown in the product’s own units: brief lines sealed, steps accepted, files checked.', index: '12' })];
  parts.push(section(64, 248, 700, 'Alerts', 'Inline · error and notice'));
  parts.push(alert(64, 300, 700, { title: 'Change not applied', body: 'The workspace moved on while you were editing. Nothing was lost — reload the latest revision and try again.', action: 'Reload' }));
  parts.push(alert(64, 392, 700, { title: 'A step changed after it was saved', body: 'Design was edited after Export was prepared. Review it before exporting.', tone: 'notice' }));
  parts.push(section(836, 248, 700, 'Brief rosette', 'Eight lines, eight segments'));
  [[Array(8).fill('open'), 'Fresh'], [['confirmed', 'confirmed', 'active', 'open', 'open', 'rejected', 'open', 'unresolved'], 'In progress'], [Array(8).fill('confirmed'), 'Every line sealed']].forEach(([st, label], i) => {
    parts.push(rosette(900 + i * 210, 360, 48, st, { count: st.filter((s) => s !== 'open' && s !== 'active').length }));
    parts.push(text(900 + i * 210, 436, label, { size: 12, fill: C.ink3, anchor: 'middle' }));
  });
  parts.push(section(64, 490, 700, 'Waiting', 'Orbit · spinner · skeleton'));
  parts.push(orbit(100, 560, 22), t(136, 556, 'Orbit', 'ui'), t(136, 574, 'Product Pal is working · loading a workspace', 'caption', { fill: C.ink3 }));
  parts.push(spinner(430, 548, 18, C.ink2), t(458, 556, 'Spinner', 'ui'), t(458, 574, 'A control is busy', 'caption', { fill: C.ink3 }));
  parts.push(g({ class: 'breathe' }, rect(64, 610, 320, 18, { r: 6, fill: C.plane4 }), rect(64, 638, 250, 12, { r: 5, fill: C.plane3 }), rect(64, 660, 280, 12, { r: 5, fill: C.plane3 })));
  parts.push(caption(400, 640, 'Skeleton — breathes at 2.4s'));
  parts.push(section(836, 490, 700, 'Readiness', 'Checklist rows'));
  [['confirmed', 'Every step is saved', 'Plan, Structure, Design and Preview · 4 of 4'], ['unresolved', 'A step changed since', 'Design was edited after it was saved'], ['open', 'Check the files', 'Prepare the package for “Complete app”']].forEach(([m, ti, d], i) => {
    const y = 548 + i * 44;
    parts.push(mark(852, y + 11, m, 8), text(874, y + 15, ti, { size: 13.5, weight: 600, fill: C.ink }), text(874, y + 33, d, { size: 12, fill: C.ink3 }));
  });
  parts.push(section(64, 720, W - 128, 'Empty states', 'What is missing, and the one thing that starts it'));
  const empties = [
    ['Nothing here yet.', 'Start a project and describe what you want to make.', 'New project', 'plus'],
    ['Build the product structure.', 'Your saved plan is the input. Nothing is created until you ask.', 'Start Structure', 'workflow'],
    ['Build the prototype.', 'Turns your saved design into a working app.', 'Build Prototype', 'play'],
  ];
  empties.forEach(([ti, body, action, ic], i) => {
    const x = 64 + i * 496;
    parts.push(well(x, 776, 472, 250, { pattern: 'p-dots-fine' }), rect(x, 776, 472, 250, { r: 14, fill: 'url(#g-spot)' }));
    parts.push(orbit(x + 236, 830, 16, { slow: true }));
    parts.push(text(x + 236, 888, ti, { font: 'serif', size: 23, fill: C.ink, anchor: 'middle' }));
    parts.push(p(x + 236, 914, body, 'small', { width: 340, fill: C.ink3, lh: 19, anchor: 'middle' }).svg);
    parts.push(button(x + 236, 960, action, { kind: 'primary', icon: ic, anchor: 'middle' }));
  });
  parts.push(section(64, 1070, W - 128, 'Diagnostics', 'From the last check — file and message, as the product reports them'));
  parts.push(diagnosticRow(64, 1122, 760, { severity: 'error', file: 'src/App.tsx', message: 'Property ‘ordr’ does not exist on type ‘ProductNode’.', active: true }));
  parts.push(diagnosticRow(64, 1160, 760, { severity: 'warning', file: 'src/styles.css', message: 'Unknown property ‘colr’ — the rule is ignored.' }));
  parts.push(g({}, icon('circle-check', 880, 1131, 15, { stroke: C.ink3 }), t(904, 1143, 'No issues found.', 'small', { fill: C.ink2 })));
  return parts.join('');
};

/* ------------------------------------------------------------- Product Pal */
const pal = () => {
  const parts = [sheet(W, 1900, { kicker: 'Atelier · Components', title: 'Product Pal, in the margin.', intro: 'Pal speaks like a scholar’s marginalia: its name and its thinking in Garamond italic, its answers in Inter for reading. What it did is a single work log, not three cards. What it proposes arrives hatched and dashed — and stays that way until you apply it.', index: '13' })];
  const col = 384;
  parts.push(section(64, 248, W - 128, 'Header & status', 'Ready · thinking · unavailable'));
  [['ready', undefined], ['thinking', 'Composing architecture'], ['unavailable', undefined]].forEach(([status, activity], i) => {
    const x = 64 + i * (col + 48);
    parts.push(rect(x, 300, col, 64, { r: 12, fill: C.plane, stroke: C.line }));
    parts.push(palHeader(x + 16, 300, col - 32, { status, activity, arena: 'Structure', bleed: 0 }));
  });
  parts.push(unavailableBanner(64 + 2 * (col + 48), 384, col));
  parts.push(contextLine(64, 400, 600, [{ icon: 'mouse-pointer-2', label: 'Route log API', strong: true }, { label: 'selected' }, { label: 'r12' }]));
  parts.push(caption(64, 424, 'Context line — what Pal is grounded in, stated once.'));

  parts.push(section(64, 460, W - 128, 'Messages', 'You · Pal · streaming · stopped · failed'));
  const mx = [64, 64 + col + 48, 64 + 2 * (col + 48)];
  parts.push(userMessage(mx[0], 512, col, 'Why does the API sit between the app and the session service?').svg);
  parts.push(palMessage(mx[0], 600, col, { time: 'just now', blocks: ['It keeps one shared log authoritative.', { list: ['The app never writes the store directly.', 'A stale write is refused, not merged.'] }] }).svg);
  parts.push(palMessage(mx[1], 512, col, { streaming: true, blocks: ['I’ve written the primary user and I’m drafting the problem from what you'] }).svg);
  parts.push(palMessage(mx[1], 640, col, { stopped: true, blocks: ['I was about to restyle the card, but'] }).svg);
  parts.push(palMessage(mx[2], 512, col, { failed: true }).svg);
  parts.push(palMessage(mx[2], 660, col, { blocks: [{ quote: 'One place that remembers the garden, so each season starts from the last one.' }] }).svg);
  parts.push(caption(mx[2], 750, 'Quoted suggestion — offered, never applied'));

  parts.push(section(64, 800, W - 128, 'Work log & thinking', 'What Pal dispatched, and how it resolved'));
  parts.push(workLog(mx[0], 852, col, [{ label: 'Inspected the brief', state: 'done', detail: 'inspect_workspace' }, { label: 'Updated primary user', state: 'done', detail: 'brainstorm_update' }, { label: 'Writing the problem', state: 'running', detail: 'brainstorm_update' }, { label: 'Open next step', state: 'queued', detail: 'navigate_arena' }]).svg);
  parts.push(workLog(mx[1], 852, col, [{ label: 'Prepared a fix', state: 'done', detail: 'prototype_patch', expanded: true, technical: 'prototype_patch', technicalDetail: 'src/App.tsx' }, { label: 'Prototype checks failed', state: 'failed', detail: 'prototype_run' }]).svg);
  parts.push(thinkingLine(mx[2], 856, col, 'Reading your saved plan…'));
  parts.push(caption(mx[2], 920, 'Thinking line — only while a turn runs'));
  parts.push(jumpToLatest(mx[2] + 80, 950));

  parts.push(section(64, 1020, W - 128, 'Proposals', 'Pending · applied'));
  const lines = [['-', '… .sort((a, b) => a.order - b.ordr);'], ['+', '… .sort((a, b) => a.order - b.order);']];
  parts.push(proposalCard(mx[0], 1072, col, { summary: 'Sort items by their real order field.', path: 'src/App.tsx', lines }).svg);
  parts.push(proposalCard(mx[1], 1072, col, { summary: 'Sort items by their real order field.', path: 'src/App.tsx', lines, applied: true }).svg);
  parts.push(p(mx[2], 1092, 'A proposal is inert until a person applies it. Pending: hatched head, dashed rule, “Not applied yet”. Applied: a solid raised card, sealed, with the revision it became. Keep reviewing leaves the change in the sandbox — nothing is thrown away.', 'small', { width: col, fill: C.ink2, lh: 20 }).svg);

  parts.push(section(64, 1380, W - 128, 'Composer', 'Ready · typing · working · disabled · retry'));
  parts.push(composer(mx[0], 1432, col, { placeholder: 'Ask about the structure…' }));
  parts.push(composer(mx[1], 1432, col, { value: 'Add an Auth part so only the pair can write', state: 'typing' }));
  parts.push(composer(mx[2], 1432, col, { state: 'working', workingLabel: 'Composing architecture…' }));
  parts.push(composer(mx[0], 1564, col, { state: 'disabled' }));
  parts.push(composer(mx[1], 1564, col, { placeholder: 'Ask about the structure…', retry: true }));
  parts.push(g({}, emptyConversation(mx[2], 1560, col, { title: 'Ask about the step you are on.', body: 'Tell Product Pal what to change, check or explain.' })));

  parts.push(section(64, 1720, 700, 'Folded & narrow', 'Margin tab · sheet handle'));
  parts.push(g({}, clip(64, 1770, 120, 110, 10, marginTab(64, 1770, 240, { unread: true }))));
  parts.push(caption(200, 1800, 'Margin tab — 56px. The dot means Pal has replied.'));
  parts.push(rect(520, 1784, 40, 4, { r: 2, fill: C.plane6 }), caption(580, 1792, 'Sheet handle — drag to dismiss'));
  return parts.join('');
};

/* ------------------------------------------------------------- artifacts */
const artifacts = () => {
  const parts = [sheet(W, 2020, { kicker: 'Atelier · Components', title: 'Canvases, rows & the work itself.', intro: 'The artifact of every step gets the room and the light. Canvases are shallows; the things placed on them are raised planes. Selection adds light; relationships dim what is not related.', index: '14' })];
  parts.push(section(64, 248, W - 128, 'Brief lines', 'Plan · every state a line can be in'));
  const lw = 700;
  let y = 300;
  [[{ label: 'Product direction', index: 'i.', value: 'A shared route log for climbing partners.', status: 'confirmed', source: 'by Product Pal' }], [{ label: 'Problem', index: 'iii.', value: 'What was planted, where and when lives in memory and old photos.', status: 'confirmed', pending: true }], [{ label: 'Value proposition', index: 'iv.', status: 'open', hover: true }], [{ label: 'Constraints and boundaries', index: 'vi.', value: 'Must sync with a smart irrigation system.', status: 'rejected', source: 'by you' }], [{ label: 'Open decisions', index: 'viii.', value: 'Whether one garden can be shared by two gardeners.', status: 'unresolved', source: 'reopened', hover: true }]].forEach(([o]) => {
    const r = briefLine(64, y, lw, o);
    parts.push(r.svg);
    y += r.h + 6;
  });
  const ed = briefLine(836, 300, lw, { label: 'Value proposition', index: 'iv.', value: 'One place that remembers the garden, so this season builds on the last', status: 'open', editing: true });
  parts.push(ed.svg, caption(836, 300 + ed.h + 18, 'Editing — the line opens in place; Save and confirm seals it.'));
  parts.push(caption(836, 300 + ed.h + 40, 'Hover reveals Edit / Reject / Reopen as raised icon buttons; a source note says who wrote it.'));

  parts.push(section(64, 720, W - 128, 'Structure parts', 'Raised on the canvas well'));
  parts.push(well(64, 772, W - 128, 270, { pattern: 'p-dots' }));
  const nodeStates = [['Client', 'Route log app', 'React', 'default'], ['API', 'Route log API', 'HTTP', 'hover'], ['Service', 'Session service', 'TypeScript', 'selected'], ['Database', 'Route store', 'SQLite', 'dimmed'], ['Auth', 'Pair sign-in', 'passkey', 'proposed']];
  nodeStates.forEach(([kind, name, tech, state], i) => {
    parts.push(systemNode(104 + i * 286, 812, { kind, name, tech, state, w: 208, links: 2 }));
    parts.push(text(104 + i * 286, 930, state, { font: 'mono', size: 11, fill: C.ink3 }));
  });
  parts.push(edge(104, 1000, 380, 970, { label: 'request' }), edge(420, 1000, 690, 970, { label: 'logs a route', active: true }), edge(730, 1000, 1000, 970, { label: 'proposed', proposed: true }), edge(1040, 1000, 1300, 970, { label: 'dimmed', dimmed: true }));
  parts.push(zoomControls(1486, 790));

  parts.push(section(64, 1080, 700, 'Toolbars', 'Floating palettes'));
  const kinds = ['Client', 'Service', 'API', 'Database', 'Auth', 'Worker', 'Queue', 'Storage', 'ExternalService', 'Boundary'];
  parts.push(floatingToolbar(64 + 312 - 10, 1132, kinds.map((k, i) => ({ icon: KIND_ICONS[k], label: k, active: i === 3 })), { title: 'Add part' }).svg);
  parts.push(floatingToolbar(64 + 312 + 40, 1196, [...['Frame', 'Container', 'Text', 'Button', 'Input', 'Image', 'Card'].map((k) => ({ icon: DESIGN_ICONS[k], label: k })), { separator: true }, { icon: 'align-start-vertical', label: 'Align left' }, { icon: 'align-center-vertical', label: 'Align center', disabled: true }, { icon: 'align-start-horizontal', label: 'Align top', disabled: true }, { separator: true }, { text: '100%' }], { title: 'Add' }).svg);
  parts.push(section(836, 1080, 700, 'Selection', 'Eight handles, a size tag'));
  parts.push(well(836, 1132, 700, 130, { pattern: 'p-grid8' }));
  parts.push(rect(1000, 1162, 180, 44, { r: 8, fill: '#e7e9ea' }), text(1090, 1189, 'Log a route', { size: 14, weight: 600, fill: '#0d0f11', anchor: 'middle' }));
  parts.push(selection(1000, 1162, 180, 44, { size: '180 × 44' }));
  parts.push(rect(1260, 1160, 200, 60, { r: 6, stroke: C.vellum, sw: 1.25, dash: '3 3' }), caption(1260, 1240, 'Multi-select bounds'));

  parts.push(section(64, 1300, 470, 'Layer rows', 'Design · tree'));
  [{ kind: 'Screen', label: 'Session log', depth: 0, expanded: true }, { kind: 'Container', label: 'Main content', depth: 1, expanded: true }, { kind: 'Text', label: 'Summary', depth: 2, hover: true }, { kind: 'Button', label: 'Log a route', depth: 2, selected: true }, { kind: 'Text', label: 'Route entry', depth: 3, locked: true }, { kind: 'Image', label: 'Wall photo', depth: 2, hidden: true }].forEach((r, i) => parts.push(layerRow(64, 1352 + i * 31, 300, r)));
  parts.push(section(566, 1300, 470, 'File rows', 'Preview · source tree'));
  [{ name: 'src', kind: 'folder', open: true }, { name: 'App.tsx', lang: 'tsx', depth: 1, active: true, changed: true, issues: 1 }, { name: 'styles.css', lang: 'css', depth: 1, changed: true }, { name: 'product.ts', lang: 'ts', depth: 1, hover: true }, { name: 'package.json', lang: 'json' }, { name: 'README.md', lang: 'md' }].forEach((r, i) => parts.push(fileRow(566, 1352 + i * 29, 300, r)));
  parts.push(section(1068, 1300, 468, 'Project cards', 'Default · hover · untitled'));
  parts.push(projectCard(1068, 1352, 468, 200, { name: 'Shift swaps for a small bakery team.', description: 'Six bakers trade early shifts over text messages.', stage: 1, updated: '2 hours ago', hover: true }));

  parts.push(section(64, 1580, W - 128, 'Editor', 'Tabs · monochrome syntax · browser chrome'));
  parts.push(well(64, 1632, 900, 300, { r: 14 }));
  parts.push(clip(64, 1632, 900, 300, 14, editorTabs(64, 1632, 900, [{ name: 'App.tsx', active: true, changed: true }, { name: 'styles.css', changed: true }, { name: 'product.ts' }]), rect(64, 1670, 900, 262, { fill: C.void }), codeBlock(64, 1682, 900, APP_TSX.slice(0, 11), { active: 4, error: 4, squiggle: [APP_TSX[3].indexOf('ordr'), APP_TSX[3].indexOf('ordr') + 4] })));
  parts.push(g({}, clip(1000, 1632, 536, 200, 14, rect(1000, 1632, 536, 200, { fill: '#0d0f11' }), browserBar(1000, 1632, 536, { address: 'preview · route-log · /last-week' }))), rect(1000.5, 1632.5, 535, 199, { r: 14, stroke: C.line2 }));
  parts.push(p(1000, 1866, 'Keywords carry weight, types carry light, strings and comments recede. No hue is needed to read code.', 'small', { width: 536, fill: C.ink2, lh: 20 }).svg);
  return parts.join('');
};

export const COMPONENT_BOARDS = [
  { file: '10-components-controls', group: 'Components', title: 'Controls', width: W, height: 1500, render: controls },
  { file: '11-components-navigation', group: 'Components', title: 'Navigation & chrome', width: W, height: 1640, render: navigation },
  { file: '12-components-feedback', group: 'Components', title: 'Feedback, progress & empty states', width: W, height: 1260, render: feedback },
  { file: '13-components-product-pal', group: 'Components', title: 'Product Pal', width: W, height: 1900, render: pal },
  { file: '14-components-artifacts', group: 'Components', title: 'Canvases, rows & editor', width: W, height: 2020, render: artifacts },
];

export { avatar, brandMark, wordmark, plane, circle, line, path, buttonWidth };
