/** III · Design — layers, the lit artboard, and a contextual inspector. */
import { C } from '../lib/tokens.mjs';
import { button, chip, iconButton, input, numField, overline, p, plane, segmented, t, toggle, well } from '../lib/base.mjs';
import { arenaHeader, stageBar, tooltip } from '../lib/nav.mjs';
import { DESIGN_ICONS, floatingToolbar, inspectorGroup, inspectorHeading, layerRow, routeLogScreen, selection, systemNode } from '../lib/artifacts.mjs';
import { composer, contextLine, palHeader, palMessage, userMessage } from '../lib/pal.mjs';
import { circle, fit, g, line, path, rect, text } from '../lib/svg.mjs';
import { icon } from '../lib/icons.mjs';
import { studio, W, H } from '../lib/shell.mjs';

const PROJECT = 'A shared route log for climbing partners.';
const PAL_W = 360;

const LAYERS = [
  { kind: 'Screen', label: 'Session log', depth: 0, expanded: true },
  { kind: 'Navigation', label: 'Navigation', depth: 1, expanded: true },
  { kind: 'Text', label: 'Product name', depth: 2 },
  { kind: 'Text', label: 'Routes', depth: 2 },
  { kind: 'Container', label: 'Main content', depth: 1, expanded: true },
  { kind: 'Text', label: 'Eyebrow', depth: 2 },
  { kind: 'Text', label: 'Heading', depth: 2 },
  { kind: 'Text', label: 'Summary', depth: 2 },
  { kind: 'Button', label: 'Log a route', depth: 2 },
  { kind: 'Card', label: 'Last session', depth: 2, expanded: true },
  { kind: 'Text', label: 'Card title', depth: 3 },
  { kind: 'Text', label: 'Route entry', depth: 3, locked: true },
];

/** Left panel: screens, then the layer tree of the active screen. */
const layersPanel = (x, y, w, h, o = {}) => {
  const parts = [plane(x, y, w, h, { level: 1, r: 14, fill: 'url(#g-panel)', stroke: C.line })];
  parts.push(overline(x + 16, y + 28, 'Screens · 2'));
  parts.push(iconButton(x + w - 40, y + 12, 'plus', { size: 28 }));
  [['Session log', '/', true], ['Last week', '/last-week', false]].forEach(([name, route, active], i) => {
    const ry = y + 44 + i * 34;
    if (active) parts.push(rect(x + 8, ry, w - 16, 30, { r: 7, fill: C.plane4, stroke: C.line2 }));
    parts.push(icon('app-window', x + 18, ry + 8, 14, { stroke: active ? C.ink : C.ink3 }));
    parts.push(text(x + 40, ry + 19.5, name, { size: 12.5, weight: active ? 600 : 400, fill: active ? C.ink : C.ink2 }));
    parts.push(text(x + w - 18, ry + 19.5, route, { font: 'mono', size: 10.5, fill: C.ink4, anchor: 'end' }));
  });
  parts.push(line(x + 12, y + 124.5, x + w - 12, y + 124.5, { stroke: C.line }));
  parts.push(overline(x + 16, y + 150, 'Layers · Session log'));
  parts.push(input(x + 12, y + 164, w - 24, { placeholder: 'Find an item', icon: 'search', h: 32 }));
  LAYERS.forEach((layer, i) => parts.push(layerRow(x + 8, y + 206 + i * 31, w - 16, { ...layer, selected: o.selected?.includes(layer.label), hover: o.hover === layer.label })));
  return g({}, parts);
};

/** The inspector for one button. Lock and visibility live in its header. */
const inspector = (x, y, w, h) => {
  const parts = [plane(x, y, w, h, { level: 3, r: 14, fill: 'url(#g-float)', stroke: C.line2 })];
  parts.push(inspectorHeading(x + 16, y + 12, w - 32, 'Button · 1 selected', 'Log a route', { close: true }));
  parts.push(iconButton(x + w - 16 - 28 - 64, y + 14, 'eye', { size: 28 }), iconButton(x + w - 16 - 28 - 32, y + 14, 'lock-open', { size: 28 }));
  let cy = y + 62;
  const fw = (w - 32 - 8) / 2;
  parts.push(inspectorGroup(x + 16, cy, w - 32, 'Position & size'));
  cy += 32;
  parts.push(numField(x + 16, cy, fw, 'X', 320), numField(x + 24 + fw, cy, fw, 'Y', 250));
  cy += 38;
  parts.push(numField(x + 16, cy, fw, 'W', 180), numField(x + 24 + fw, cy, fw, 'H', 44));
  cy += 42;
  parts.push(inspectorGroup(x + 16, cy, w - 32, 'Content'));
  cy += 32;
  parts.push(input(x + 16, cy, w - 32, { value: 'Log a route', h: 32 }));
  cy += 38;
  parts.push(numField(x + 16, cy, fw, 'Size', 14), numField(x + 24 + fw, cy, fw, 'Weight', 600));
  cy += 42;
  parts.push(inspectorGroup(x + 16, cy, w - 32, 'Appearance'));
  cy += 32;
  const swatch = (sx, sy, sw, label, hex) => g({}, rect(sx, sy, sw, 32, { r: 7, fill: 'url(#g-well)', filter: 'url(#inset)', stroke: C.line2 }), rect(sx + 7, sy + 7, 18, 18, { r: 4, fill: hex, stroke: C.line3 }), text(sx + 32, sy + 20.5, label, { size: 11, weight: 500, fill: C.ink3 }), text(sx + sw - 10, sy + 20.5, hex, { font: 'mono', size: 11, fill: C.ink, anchor: 'end' }));
  parts.push(swatch(x + 16, cy, fw, 'Text', '#0d0f11'), swatch(x + 24 + fw, cy, fw, 'Fill', '#e7e9ea'));
  cy += 38;
  parts.push(numField(x + 16, cy, fw, 'Radius', 8), numField(x + 24 + fw, cy, fw, 'Opacity', '1.00'));
  cy += 42;
  parts.push(inspectorGroup(x + 16, cy, w - 32, 'Layout · free', { collapsed: true }));
  cy += 38;
  parts.push(inspectorGroup(x + 16, cy, w - 32, 'Interaction'));
  cy += 32;
  parts.push(segmented(x + 16, cy, ['None', 'Navigate'], 1, { itemW: (w - 38) / 2, h: 32 }));
  cy += 38;
  parts.push(input(x + 16, cy, w - 32, { value: 'Last week', icon: 'arrow-up-right', chevron: true, h: 32 }));
  parts.push(line(x, y + h - 52.5, x + w, y + h - 52.5, { stroke: C.line }));
  parts.push(button(x + 16, y + h - 42, 'Delete item', { kind: 'danger', size: 'sm', icon: 'trash-2' }));
  return g({}, parts);
};

/** Bottom palette: add items, align, zoom. */
const designToolbar = (cx, y, o = {}) => {
  const kinds = ['Frame', 'Container', 'Text', 'Button', 'Input', 'Image', 'Card'];
  return floatingToolbar(cx, y, [
    ...kinds.map((k) => ({ icon: DESIGN_ICONS[k], label: k, active: o.adding === k })),
    { separator: true },
    { icon: 'align-start-vertical', label: 'Align left', disabled: !o.multi, active: o.aligning === 'left' },
    { icon: 'align-center-vertical', label: 'Align center', disabled: !o.multi },
    { icon: 'align-start-horizontal', label: 'Align top', disabled: !o.multi },
    { separator: true },
    { text: o.zoom ?? '100%' },
  ], { title: 'Add' });
};

const screenEditor = (x, y, w, h, o = {}) => {
  const parts = [];
  parts.push(arenaHeader(x + 32, y + 24, { step: 2, title: 'Design the screens', subtitle: o.subtitle ?? '2 screens · 13 items · arrange the experience, then make it real' }));
  const top = y + 132;
  const bottom = y + h - 64 - 16;
  const lw = 232;
  parts.push(layersPanel(x + 16, top, lw, bottom - top, { selected: o.selected, hover: o.hoverLayer }));
  const wx = x + 16 + lw + 12;
  const ww = w - (wx - x) - 16;
  const wh = bottom - top;
  parts.push(well(wx, top, ww, wh, { pattern: 'p-dots-fine' }));
  const inspW = o.inspector ? 276 : 0;
  const areaW = ww - inspW - (o.inspector ? 32 : 0);
  const scale = Math.min((areaW - 56) / 1024, (wh - 150) / 768);
  const aw = 1024 * scale;
  const ah = 768 * scale;
  const ax = wx + 28 + (areaW - 56 - aw) / 2;
  const ay = top + 58 + (wh - 150 - ah) / 2;
  parts.push(rect(ax - 120, ay - 90, aw + 240, ah + 180, { fill: 'url(#g-spot)' }));
  parts.push(text(ax, ay - 12, 'Session log', { size: 11.5, weight: 600, fill: C.ink2 }), text(ax + aw, ay - 12, `1024 × 768 · ${Math.round(scale * 100)}%`, { font: 'mono', size: 10.5, fill: C.ink4, anchor: 'end' }));
  parts.push(rect(ax, ay, aw, ah, { r: 4, fill: '#000', filter: 'url(#sh-float)' }));
  const screen = routeLogScreen(ax, ay, scale, { hitAreas: true });
  parts.push(screen.svg);
  if (o.selectButton) {
    const [bx, by, bw, bh] = screen.boxes.button;
    parts.push(selection(bx, by, bw, bh, { size: '180 × 44' }));
  }
  if (o.multi) {
    const S = (v) => v * scale;
    parts.push(rect(ax + S(320) - 0.5, ay + S(96), S(560), S(78), { stroke: C.vellum, sw: 1.25 }));
    parts.push(rect(ax + S(320) - 0.5, ay + S(196), S(420), S(24), { stroke: C.vellum, sw: 1.25 }));
    parts.push(path(`M${ax + S(320) - 0.5} ${ay + S(60)}V${ay + S(250)}`, { stroke: C.vellum, sw: 1, dash: '3 3' }));
    parts.push(chip(ax + S(320) + S(560) + 8, ay + S(96), '2 selected', { kind: 'solid' }));
  }
  if (o.inspector) parts.push(inspector(wx + ww - inspW - 16, top + 16, inspW, wh - 32));
  const tb = designToolbar(wx + areaW / 2 + (o.inspector ? 0 : 0), bottom - 62, { multi: o.multi, aligning: o.multi ? 'left' : undefined, zoom: `${Math.round(scale * 100)}%` });
  parts.push(tb.svg);
  if (o.multi) parts.push(tooltip(wx + areaW / 2 - tb.w / 2 + 6 + 50 + 7 * 36 + 13 + 18, bottom - 96, 'Align left'));
  parts.push(stageBar(x, y + h - 64, w, o.stage ?? { status: 'All changes saved', statusMark: 'confirmed', revision: 'working r21', secondary: [{ label: 'Save design', icon: 'check' }], primary: { label: 'Build Prototype' } }));
  return g({}, parts);
};

const palMargin = (x, y, w, h, o) =>
  g(
    {},
    palHeader(x + 20, y, w - 40, { status: o.status ?? 'ready', arena: 'Design' }),
    contextLine(x + 20, y + 90, w, o.context),
    line(x + 20, y + 106.5, x + w - 20, y + 106.5, { stroke: C.line }),
    o.body ? o.body(x + 20, y + 130, w - 40) : '',
    rect(x, y + h - 166, w, 36, { fill: 'url(#g-fade-pal)' }),
    composer(x + 20, y + h - 128, w - 40, o.composer ?? { placeholder: 'Ask about this design…' }),
  );

/* ----------------------------------------------------------------- boards */
const notReady = () =>
  studio({
    active: 2,
    frontier: 2,
    projectName: PROJECT,
    palWidth: PAL_W,
    artifact: (x, y, w, h) => {
      const wx = x + 24;
      const wy = y + 132;
      const ww = w - 48;
      const wh = h - 132 - 64 - 20;
      const cx = wx + ww / 2;
      const parts = [arenaHeader(x + 32, y + 24, { step: 2, title: 'Design the screens', subtitle: 'Nothing laid out yet — your saved structure is the input' }), well(wx, wy, ww, wh, { pattern: 'p-dots-fine' })];
      parts.push(rect(wx, wy, ww, wh, { r: 14, fill: 'url(#g-spot)' }));
      parts.push(g({ transform: `translate(${cx - 330} ${wy + 96}) scale(0.72)` }, systemNode(0, 0, { kind: 'Client', name: 'Route log app', tech: 'React', w: 196 }), systemNode(0, 110, { kind: 'API', name: 'Route log API', tech: 'HTTP', w: 196 })));
      parts.push(path(`M${cx - 170} ${wy + 160}H${cx - 90}`, { stroke: C.ink3, dash: '2 4' }), path(`M${cx - 96} ${wy + 155}L${cx - 90} ${wy + 160}L${cx - 96} ${wy + 165}`, { stroke: C.ink3 }));
      parts.push(rect(cx - 60, wy + 80, 260, 170, { r: 8, fill: 'url(#p-hatch)', stroke: C.ink4, dash: '4 3' }));
      parts.push(rect(cx - 48, wy + 92, 60, 146, { r: 5, stroke: C.ink4, dash: '3 3' }), rect(cx + 22, wy + 92, 166, 40, { r: 5, stroke: C.ink4, dash: '3 3' }), rect(cx + 22, wy + 142, 100, 22, { r: 5, stroke: C.ink4, dash: '3 3' }));
      parts.push(text(cx - 60, wy + 270, 'Home · /', { font: 'mono', size: 10.5, fill: C.ink4 }));
      parts.push(text(cx, wy + 340, 'Lay out the screens.', { font: 'serif', size: 30, fill: C.ink, anchor: 'middle', ls: -0.3 }));
      parts.push(p(cx, wy + 372, 'Starting lays out a first Home screen from your saved structure. Move, resize and restyle anything — every change is saved as you go.', 'body', { width: 470, fill: C.ink3, lh: 22, anchor: 'middle' }).svg);
      parts.push(button(cx, wy + 450, 'Start Design', { kind: 'primary', size: 'lg', icon: 'frame', anchor: 'middle' }));
      parts.push(stageBar(x, y + h - 64, w, { status: 'Structure saved · r12 — design not started', statusMark: 'open', primary: { label: 'Build Prototype', state: 'disabled' } }));
      return g({}, parts);
    },
    pal: (x, y, w, h) => palMargin(x, y, w, h, { context: [{ icon: 'workflow', label: 'Grounded in the saved structure', strong: true }, { label: 'r12' }], body: (bx, by, bw) => palMessage(bx, by, bw, { blocks: ['Once the screens exist I can rearrange them, restyle a whole screen, or add what a part needs — always as a change you can see first.'] }).svg }),
  });

const editor = () =>
  studio({
    active: 2,
    frontier: 2,
    projectName: PROJECT,
    palWidth: PAL_W,
    artifact: (x, y, w, h) => screenEditor(x, y, w, h, { selected: ['Log a route'], selectButton: true, inspector: true, hoverLayer: 'Summary' }),
    pal: (x, y, w, h) =>
      palMargin(x, y, w, h, {
        context: [{ icon: 'mouse-pointer-2', label: 'Log a route', strong: true }, { label: 'Button' }, { label: 'r21' }],
        body: (bx, by, bw) => {
          const u = userMessage(bx, by, bw, 'Make the main action take you to last week’s routes.');
          const m = palMessage(bx, by + u.h + 20, bw, {
            time: 'just now',
            tools: [{ label: 'Inspected selection', state: 'done', detail: 'inspect_selection' }, { label: 'Updated design', state: 'done', detail: 'design_patch' }],
            toolsTitle: 'Work · 2 of 2',
            blocks: ['Done — “Log a route” now navigates to Last week. You can see it under Interaction in the inspector.'],
          });
          return g({}, u.svg, m.svg);
        },
      }),
  });

const focus = () =>
  studio({
    active: 2,
    frontier: 2,
    projectName: PROJECT,
    palMode: 'collapsed',
    unread: true,
    artifact: (x, y, w, h) =>
      screenEditor(x, y, w, h, {
        selected: ['Heading', 'Summary'],
        multi: true,
        subtitle: '2 selected · shift-click to add to the selection',
        stage: { status: 'Saving…', statusMark: 'spinner', revision: 'working r22', secondary: [{ label: 'Save design', icon: 'check' }], primary: { label: 'Build Prototype' } },
      }),
  });

export const DESIGN_BOARDS = [
  { file: '60-design-not-started', group: 'III · Design', title: 'Design · not started', width: W, height: H, render: notReady },
  { file: '61-design-editor', group: 'III · Design', title: 'Design · editor with inspector', width: W, height: H, render: editor },
  { file: '62-design-focus-multiselect', group: 'III · Design', title: 'Design · focus mode, multi-select & align', width: W, height: H, render: focus },
];

export { circle, fit, t };
