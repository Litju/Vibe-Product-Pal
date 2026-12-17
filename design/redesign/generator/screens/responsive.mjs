/** Narrow (430) and medium (1024) recompositions. */
import { C } from '../lib/tokens.mjs';
import { button, ground, iconButton, input, orbit, overline, p, plane, segmented, t, well } from '../lib/base.mjs';
import { appHeader, arenaHeader, avatar, brandMark, stageBar, stepper, veil } from '../lib/nav.mjs';
import { briefLine, edge, floatingToolbar, KIND_ICONS, projectCard, rosette, systemNode, zoomControls } from '../lib/artifacts.mjs';
import { composer, contextLine, marginTab, palHeader, palMessage, userMessage } from '../lib/pal.mjs';
import { fit, g, line, path, rect, text } from '../lib/svg.mjs';
import { icon } from '../lib/icons.mjs';
import { GARDEN } from './plan.mjs';
import { PROJECTS } from './projects.mjs';

const NW = 430;
const NH = 932;
const LABELS = ['Product direction', 'Primary user', 'Problem', 'Value proposition', 'Core use cases', 'Constraints and boundaries', 'Success signals', 'Open decisions'];
const ROMAN_LOWER = ['i.', 'ii.', 'iii.', 'iv.', 'v.', 'vi.', 'vii.', 'viii.'];

const narrowHeader = (name, o = {}) =>
  g(
    {},
    rect(0, 0, NW, 56, { fill: 'url(#g-panel)', filter: 'url(#sh-down)' }),
    line(0, 55.5, NW, 55.5, { stroke: C.line }),
    brandMark(16, 14),
    name ? g({}, text(56, 33, fit(name, 270, { size: 13.5, weight: 500 }), { size: 13.5, weight: 500, fill: C.ink }), icon('chevron-down', 56 + Math.min(270, 262) + 4, 21, 14, { stroke: C.ink3 })) : text(56, 34, 'VibeProductPal', { font: 'serif', size: 18, fill: C.ink }),
    avatar(NW - 46, 13, 30, 'G'),
  );

const stepStrip = (active, frontier) =>
  g({}, rect(0, 56, NW, 48, { fill: C.plane }), line(0, 103.5, NW, 103.5, { stroke: C.line }), stepper(NW / 2, 80, active, frontier, { activeOnly: true, connector: 14 }));

const projectsNarrow = () =>
  g(
    {},
    ground(NW, NH),
    overline(20, 96, 'Your studio'),
    text(20, 136, 'Your projects', { font: 'serif', size: 36, fill: C.ink, ls: -0.5 }),
    t(20, 162, 'Each one an idea on its way to a working app.', 'small', { fill: C.ink3 }),
    button(20, 184, 'New project', { kind: 'primary', size: 'lg', icon: 'plus', width: NW - 40 }),
    segmented(20, 244, ['Active', 'Archived'], 0, { counts: [4, 1] }),
    projectCard(20, 296, NW - 40, 236, PROJECTS[0]),
    projectCard(20, 548, NW - 40, 236, PROJECTS[1]),
    projectCard(20, 800, NW - 40, 236, PROJECTS[2]),
    narrowHeader(null),
  );

const planNarrow = (o = {}) => {
  const parts = [ground(NW, NH)];
  parts.push(rect(0, 104, NW, NH - 104, { fill: 'url(#g-panel)' }));
  parts.push(arenaHeader(20, 120, { step: 0, title: 'Shape the idea', subtitle: 'Eight lines every later step builds on.' }));
  parts.push(rosette(NW - 52, 166, 28, GARDEN.map((l) => (l.pending ? 'active' : l.status)), { count: 5 }));
  let cy = 224;
  GARDEN.slice(0, 6).forEach((l, i) => {
    const r = briefLine(8, cy, NW - 16, { index: ROMAN_LOWER[i], label: LABELS[i], ...l });
    parts.push(r.svg);
    cy += r.h + 2;
  });
  parts.push(rect(0, NH - 64 - 92, NW, 60, { fill: 'url(#g-fade-pal)' }));
  // Ask bar: a compact composer that opens the sheet.
  parts.push(g({ class: 'btn btn-secondary' }, plane(16, NH - 64 - 64, NW - 32, 52, { level: 3, r: 26, fill: 'url(#g-float)', stroke: C.line2 }), orbit(44, NH - 64 - 38, 9, { slow: true }), text(64, NH - 64 - 33, 'Ask Product Pal…', { size: 14, fill: C.ink3 }), rect(NW - 32 - 36, NH - 64 - 56, 36, 36, { r: 18, fill: C.plane5 }), icon('arrow-up', NW - 32 - 27, NH - 64 - 47, 18, { stroke: C.ink2 })));
  parts.push(stageBar(0, NH - 64, NW, { status: '3 open · 1 rejected', statusMark: 'unresolved', primary: { label: 'Start Structure', state: 'disabled' } }));
  parts.push(stepStrip(0, 0));
  parts.push(narrowHeader('A calm journal for home gardeners.'));
  return g({}, parts);
};

const palSheet = () => {
  const behind = planNarrow();
  const sy = 132;
  const parts = [veil(NW, NH, behind)];
  parts.push(rect(0, sy, NW, NH - sy + 20, { r: 24, fill: C.plane, filter: 'url(#sh-modal)' }));
  parts.push(line(24, sy + 0.5, NW - 24, sy + 0.5, { stroke: 'rgba(255,244,228,0.1)' }));
  parts.push(rect(NW / 2 - 20, sy + 10, 40, 4, { r: 2, fill: C.plane6 }));
  parts.push(palHeader(20, sy + 14, NW - 40, { status: 'thinking', activity: 'Writing the problem line', arena: 'Plan', close: true, bleed: 20 }));
  parts.push(contextLine(20, sy + 104, NW, [{ icon: 'scroll-text', label: 'Grounded in the brief', strong: true }, { label: '5 of 8 written' }]));
  let cy = sy + 132;
  const u = userMessage(20, cy, NW - 40, 'Vegetables mostly — balconies and small plots.');
  parts.push(u.svg);
  cy += u.h + 20;
  parts.push(
    palMessage(20, cy, NW - 40, {
      streaming: true,
      tools: [
        { label: 'Updated primary user', state: 'done', detail: 'brainstorm_update' },
        { label: 'Writing the problem', state: 'running', detail: 'brainstorm_update' },
      ],
      toolsTitle: 'Work · 1 of 2',
      blocks: ['I’ve written the primary user and I’m drafting the problem. One question first:', { list: ['Is it for one gardener, or a household sharing a plot?'] }],
    }).svg,
  );
  parts.push(composer(16, NH - 16 - 108, NW - 32, { state: 'working', workingLabel: 'Writing the problem line…' }));
  return g({}, parts);
};

/* --------------------------------------------------------------- medium */
const MW = 1024;
const MH = 768;
const mediumStructure = () => {
  const parts = [ground(MW, MH)];
  const aw = MW - 56;
  parts.push(arenaHeader(28, 56 + 20, { step: 1, title: 'Compose the structure', subtitle: '4 parts · 3 connections' }));
  parts.push(input(aw - 28 - 220, 56 + 40, 220, { placeholder: 'Find a part', icon: 'search' }));
  const wx = 20;
  const wy = 56 + 118;
  const ww = aw - 40;
  const wh = MH - wy - 64 - 16;
  parts.push(well(wx, wy, ww, wh, { pattern: 'p-dots' }));
  const NWd = 196;
  const P = { app: [60, 90], api: [400, 90], session: [400, 290], store: [60, 290] };
  parts.push(edge(wx + P.app[0] + NWd, wy + P.app[1] + 26, wx + P.api[0], wy + P.api[1] + 26, { label: 'logs a route' }));
  parts.push(edge(wx + P.session[0], wy + P.session[1] + 26, wx + P.store[0] + NWd, wy + P.store[1] + 26, { label: 'reads and writes' }));
  const vx = wx + P.api[0] + NWd / 2;
  parts.push(line(vx, wy + P.api[1] + 74, vx, wy + P.session[1] - 1, { stroke: C.ink3, sw: 1.2 }));
  parts.push(path(`M${vx - 4} ${wy + P.session[1] - 7}L${vx} ${wy + P.session[1] - 1}L${vx + 4} ${wy + P.session[1] - 7}`, { stroke: C.ink3, sw: 1.2 }));
  parts.push(rect(vx - 62, wy + (P.api[1] + 74 + P.session[1]) / 2 - 10, 124, 20, { r: 10, fill: C.plane3, stroke: C.line2 }), text(vx, wy + (P.api[1] + 74 + P.session[1]) / 2 + 3.5, 'builds the session', { font: 'mono', size: 10, fill: C.ink2, anchor: 'middle' }));
  parts.push(systemNode(wx + P.app[0], wy + P.app[1], { kind: 'Client', name: 'Route log app', tech: 'React', w: NWd, links: 1 }));
  parts.push(systemNode(wx + P.api[0], wy + P.api[1], { kind: 'API', name: 'Route log API', tech: 'HTTP', w: NWd, links: 2, state: 'hover' }));
  parts.push(systemNode(wx + P.session[0], wy + P.session[1], { kind: 'Service', name: 'Session service', tech: 'TypeScript', w: NWd, links: 2 }));
  parts.push(systemNode(wx + P.store[0], wy + P.store[1], { kind: 'Database', name: 'Route store', tech: 'SQLite', w: NWd, links: 1 }));
  parts.push(systemNode(wx + 680, wy + 190, { kind: 'Auth', name: 'Pair sign-in', tech: 'passkey', w: NWd, state: 'proposed' }));
  const kinds = ['Client', 'Service', 'API', 'Database', 'Auth', 'Worker', 'Queue', 'Storage', 'ExternalService', 'Boundary'];
  parts.push(floatingToolbar(wx + ww / 2, wy + wh - 62, kinds.map((k) => ({ icon: KIND_ICONS[k], label: k })), { title: 'Add part' }).svg);
  parts.push(zoomControls(wx + 14, wy + wh - 126));
  parts.push(stageBar(0, MH - 64, aw, { status: 'Product Pal proposed 1 part · review it in the margin', statusMark: 'unresolved', revision: 'working r12', primary: { label: 'Start Design' } }));
  parts.push(marginTab(aw, 56, MH - 56, { unread: true }));
  parts.push(appHeader(MW, { projectName: 'A shared route log for climbing partners.', active: 1, frontier: 1, palOpen: false, activeOnly: true, nameWidth: 170, connector: 18, stepperOffset: 40 }));
  return g({}, parts);
};

export const RESPONSIVE_BOARDS = [
  { file: '90-narrow-projects', group: 'Responsive', title: 'Narrow 430 · projects', width: NW, height: NH, render: projectsNarrow },
  { file: '91-narrow-plan', group: 'Responsive', title: 'Narrow 430 · plan with step strip', width: NW, height: NH, render: () => planNarrow() },
  { file: '92-narrow-pal-sheet', group: 'Responsive', title: 'Narrow 430 · Product Pal sheet', width: NW, height: NH, render: palSheet },
  { file: '93-medium-structure', group: 'Responsive', title: 'Medium 1024 · Pal folded to the margin', width: MW, height: MH, render: mediumStructure },
];

export { iconButton, p };
