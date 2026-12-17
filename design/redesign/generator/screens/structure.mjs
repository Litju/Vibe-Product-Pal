/** II · Structure — the architecture canvas (React Flow), skinned in Atelier. */
import { C } from '../lib/tokens.mjs';
import { button, chip, iconButton, input, mark, overline, p, plane, t, well } from '../lib/base.mjs';
import { arenaHeader, stageBar, toast, tooltip } from '../lib/nav.mjs';
import { edge, floatingToolbar, inspectorGroup, inspectorHeading, KIND_ICONS, NODE_H, rosette, systemNode, zoomControls } from '../lib/artifacts.mjs';
import { composer, contextLine, palHeader, palMessage, unavailableBanner, userMessage } from '../lib/pal.mjs';
import { circle, fit, g, line, path, rect, text } from '../lib/svg.mjs';
import { icon } from '../lib/icons.mjs';
import { studio, W, H } from '../lib/shell.mjs';

const PROJECT = 'A shared route log for climbing partners.';
const NW = 196;

export const PARTS = [
  { id: 'app', kind: 'Client', name: 'Route log app', tech: 'React', x: 48, y: 120, links: 1 },
  { id: 'api', kind: 'API', name: 'Route log API', tech: 'HTTP', x: 392, y: 120, links: 2 },
  { id: 'session', kind: 'Service', name: 'Session service', tech: 'TypeScript', x: 392, y: 340, links: 2 },
  { id: 'store', kind: 'Database', name: 'Route store', tech: 'SQLite', x: 48, y: 340, links: 1 },
];
const LINKS = [
  ['app', 'api', 'logs a route'],
  ['api', 'session', 'builds the session'],
  ['session', 'store', 'reads and writes'],
];

/** Draw parts and links inside a well at (wx, wy). */
const graph = (wx, wy, o = {}) => {
  const byId = Object.fromEntries(PARTS.map((pt) => [pt.id, pt]));
  const related = new Set(o.selected ? [o.selected, ...LINKS.filter(([a, b]) => a === o.selected || b === o.selected).flat()] : []);
  const parts = [];
  LINKS.forEach(([a, b, label]) => {
    const A = byId[a];
    const B = byId[b];
    const active = o.selected && (a === o.selected || b === o.selected);
    const dimmed = o.selected && !active;
    if (A.y === B.y && B.x < A.x) parts.push(edge(wx + A.x, wy + A.y + 26, wx + B.x + NW, wy + B.y + 26, { label, active, dimmed, proposed: o.proposed }));
    else if (A.y === B.y) parts.push(edge(wx + A.x + NW, wy + A.y + 26, wx + B.x, wy + B.y + 26, { label, active, dimmed, proposed: o.proposed }));
    else if (A.x === B.x) {
      const x1 = wx + A.x + NW / 2;
      const d = `M${x1} ${wy + A.y + NODE_H}C${x1} ${wy + A.y + NODE_H + 60} ${x1} ${wy + B.y - 60} ${x1} ${wy + B.y}`;
      parts.push(path(d, { stroke: active ? C.ink2 : C.ink3, sw: active ? 1.6 : 1.2, dash: o.proposed ? '4 3' : undefined, opacity: dimmed ? 0.25 : undefined }));
      parts.push(path(`M${x1 - 4} ${wy + B.y - 7}L${x1} ${wy + B.y - 1}L${x1 + 4} ${wy + B.y - 7}`, { stroke: active ? C.ink2 : C.ink3, sw: 1.2, opacity: dimmed ? 0.25 : undefined }));
      const lw = label.length * 6.2 + 14;
      parts.push(g({ opacity: dimmed ? 0.25 : undefined }, rect(x1 - lw / 2, wy + (A.y + NODE_H + B.y) / 2 - 10, lw, 20, { r: 10, fill: C.plane3, stroke: C.line2 }), text(x1, wy + (A.y + NODE_H + B.y) / 2 + 3.5, label, { font: 'mono', size: 10, fill: C.ink2, anchor: 'middle' })));
    } else parts.push(edge(wx + A.x + NW, wy + A.y + 26, wx + B.x, wy + B.y + 26, { label, active, dimmed, proposed: o.proposed, labelDy: -2 }));
  });
  PARTS.forEach((pt) => {
    const state = o.proposed ? 'proposed' : o.selected === pt.id ? 'selected' : o.selected && !related.has(pt.id) ? 'dimmed' : o.hover === pt.id ? 'hover' : 'default';
    parts.push(systemNode(wx + pt.x, wy + pt.y, { ...pt, w: NW, state }));
  });
  return g({}, parts);
};

const header = (x, y, w, o = {}) =>
  g(
    {},
    arenaHeader(x + 32, y + 24, { step: 1, title: 'Compose the structure', subtitle: o.subtitle ?? '4 parts · 3 connections · built from your saved plan' }),
    o.search === false ? '' : input(x + w - 32 - 260, y + 46, 260, { placeholder: 'Find a part', icon: 'search' }),
  );

const palMargin = (x, y, w, h, o) =>
  g(
    {},
    palHeader(x + 20, y, w - 40, { status: o.status ?? 'ready', activity: o.activity, arena: 'Structure' }),
    contextLine(x + 20, y + 90, w, o.context ?? [{ icon: 'workflow', label: 'Grounded in the structure', strong: true }, { label: '4 parts' }, { label: 'r12' }]),
    line(x + 20, y + 106.5, x + w - 20, y + 106.5, { stroke: C.line }),
    o.body ? o.body(x + 20, y + 130, w - 40) : '',
    rect(x, y + h - 166, w, 36, { fill: 'url(#g-fade-pal)' }),
    composer(x + 20, y + h - 128, w - 40, o.composer ?? { placeholder: 'Ask about the structure…' }),
  );

/* ----------------------------------------------------------------- boards */
const notStarted = () =>
  studio({
    active: 1,
    frontier: 1,
    projectName: PROJECT,
    artifact: (x, y, w, h) => {
      const wx = x + 24;
      const wy = y + 132;
      const ww = w - 48;
      const wh = h - 132 - 64 - 20;
      const cx = wx + ww / 2;
      const parts = [header(x, y, w, { subtitle: 'Nothing composed yet — your saved plan is the input', search: false }), well(wx, wy, ww, wh, { pattern: 'p-dots' })];
      parts.push(rect(wx, wy, ww, wh, { r: 14, fill: 'url(#g-spot)' }));
      // The derivation, drawn: sealed plan → ghost parts.
      parts.push(rosette(cx - 210, wy + 170, 40, Array(8).fill('confirmed'), { count: 8 }));
      parts.push(text(cx - 210, wy + 238, 'Saved plan · r9', { size: 12, fill: C.ink3, anchor: 'middle' }));
      parts.push(path(`M${cx - 150} ${wy + 170}H${cx - 78}`, { stroke: C.ink3, dash: '2 4' }), path(`M${cx - 84} ${wy + 165}L${cx - 78} ${wy + 170}L${cx - 84} ${wy + 175}`, { stroke: C.ink3 }));
      [[-50, 110], [110, 110], [30, 200]].forEach(([dx, dy]) => parts.push(rect(cx + dx, wy + dy, 140, 48, { r: 10, fill: 'url(#p-hatch)', stroke: C.ink4, dash: '4 3' })));
      parts.push(path(`M${cx + 90} ${wy + 134}H${cx + 110}`, { stroke: C.ink4, dash: '2 3' }), path(`M${cx + 20} ${wy + 158}L${cx + 60} ${wy + 200}`, { stroke: C.ink4, dash: '2 3' }));
      parts.push(text(cx, wy + 320, 'Build the product structure.', { font: 'serif', size: 30, fill: C.ink, anchor: 'middle', ls: -0.3 }));
      parts.push(p(cx, wy + 352, 'Starting derives the first parts and connections from your saved plan. Nothing is created until you ask for it — and you can change every part afterwards.', 'body', { width: 480, fill: C.ink3, lh: 22, anchor: 'middle' }).svg);
      parts.push(button(cx + 6, wy + 432, 'Start Structure', { kind: 'primary', size: 'lg', icon: 'workflow' }));
      parts.push(button(cx - 6, wy + 432, 'Back to plan', { kind: 'quiet', size: 'lg', icon: 'arrow-left', anchor: 'end' }));
      parts.push(stageBar(x, y + h - 64, w, { status: 'Plan saved · r9 — structure not started', statusMark: 'open', primary: { label: 'Start Design', state: 'disabled' } }));
      return g({}, parts);
    },
    pal: (x, y, w, h) =>
      palMargin(x, y, w, h, {
        context: [{ icon: 'scroll-text', label: 'Grounded in the saved plan', strong: true }, { label: 'r9' }],
        body: (bx, by, bw) => palMessage(bx, by, bw, { blocks: ['Ask me to compose the structure and I’ll propose parts, connections and the rules between them — as a proposal you review on the canvas.'] }).svg,
        composer: { value: 'Compose a structure from the plan', state: 'typing' },
      }),
  });

const proposal = () =>
  studio({
    active: 1,
    frontier: 1,
    projectName: PROJECT,
    artifact: (x, y, w, h) => {
      const wx = x + 24;
      const wy = y + 132;
      const ww = w - 48;
      const wh = h - 132 - 64 - 20;
      const parts = [header(x, y, w, { subtitle: 'A proposal is waiting for your review — nothing has changed yet', search: false }), well(wx, wy, ww, wh, { pattern: 'p-dots' })];
      parts.push(graph(wx + 330, wy - 20, { proposed: true }));
      // Proposal sheet, docked inside the well.
      const sx = wx + 16;
      const sy = wy + 16;
      const sw = 330;
      const sh = wh - 32;
      parts.push(plane(sx, sy, sw, sh, { level: 3, r: 14, fill: 'url(#g-float)', stroke: C.line2 }));
      parts.push(rect(sx, sy, sw, 64, { r: 14, fill: 'url(#p-hatch)', opacity: 0.6 }), rect(sx, sy + 50, sw, 14, { fill: C.plane4, opacity: 0 }));
      parts.push(icon('git-compare', sx + 18, sy + 18, 15, { stroke: C.ink2 }));
      parts.push(overline(sx + 42, sy + 30, 'Proposed by Product Pal', { fill: C.ink2 }));
      parts.push(text(sx + 18, sy + 66, 'Review the structure', { font: 'serif', size: 22, weight: 500, fill: C.ink }));
      parts.push(p(sx + 18, sy + 90, 'Built from your plan. Ghosted parts on the canvas are the proposal — nothing is real until you save it.', 'small', { width: sw - 36, fill: C.ink3, lh: 18 }).svg);
      const sections = [
        ['Parts', 4, ['Route log app · Client', 'Route log API · API', 'Session service · Service', 'Route store · Database']],
        ['People and tools', 2, ['Climber', 'Climbing partner']],
        ['Connections', 3, ['logs a route', 'builds the session', 'reads and writes']],
        ['Rules', 1, ['A session belongs to exactly one pair']],
        ['What can go wrong', 1, ['Two partners edit the same route at once']],
      ];
      let cy = sy + 148;
      sections.forEach(([name, count, items], i) => {
        const open = i === 0;
        parts.push(line(sx + 18, cy - 0.5, sx + sw - 18, cy - 0.5, { stroke: C.line }));
        parts.push(icon(open ? 'chevron-down' : 'chevron-right', sx + 18, cy + 12, 13, { stroke: C.ink3 }));
        parts.push(text(sx + 38, cy + 23, name, { size: 13, weight: 600, fill: C.ink }));
        parts.push(chip(sx + sw - 18, cy + 8, `+${count}`, { anchor: 'end', kind: 'outline', font: 11 }));
        cy += 36;
        if (open)
          items.forEach((item) => {
            const [nm, kind] = item.split(' · ');
            parts.push(icon(KIND_ICONS[kind] ?? 'circle-dot', sx + 38, cy + 5, 13, { stroke: C.ink3 }));
            parts.push(text(sx + 58, cy + 16, nm, { size: 12.5, fill: C.ink2 }));
            parts.push(text(sx + sw - 18, cy + 16, kind ?? '', { size: 11.5, fill: C.ink4, anchor: 'end' }));
            cy += 26;
          });
        if (open) cy += 6;
      });
      const by = sy + sh - 58;
      parts.push(line(sx, by - 14.5, sx + sw, by - 14.5, { stroke: C.line }));
      parts.push(button(sx + 18, by, 'Save structure', { kind: 'primary', icon: 'check' }));
      parts.push(button(sx + 18 + 146, by, 'Dismiss', { kind: 'quiet' }));
      parts.push(zoomControls(wx + ww - 52, wy + wh - 126));
      parts.push(stageBar(x, y + h - 64, w, { status: 'Proposal pending · review before saving', statusMark: 'unresolved', primary: { label: 'Start Design', state: 'disabled' } }));
      return g({}, parts);
    },
    pal: (x, y, w, h) =>
      palMargin(x, y, w, h, {
        context: [{ icon: 'scroll-text', label: 'Grounded in the saved plan', strong: true }, { label: 'r9' }],
        body: (bx, by, bw) => {
          const u = userMessage(bx, by, bw, 'Compose a structure from the plan');
          const m = palMessage(bx, by + u.h + 20, bw, {
            time: 'just now',
            tools: [
              { label: 'Read the saved plan', state: 'done', detail: 'inspect_workspace' },
              { label: 'Composed architecture', state: 'done', detail: 'system.compose-architecture' },
            ],
            toolsTitle: 'Work · 2 of 2',
            blocks: ['I’ve proposed four parts and three connections. It’s ghosted on the canvas — save it to make it real, or tell me what to change first.'],
          });
          return g({}, u.svg, m.svg);
        },
      }),
  });

const canvas = (variant = {}) =>
  studio({
    active: 1,
    frontier: 1,
    projectName: PROJECT,
    artifact: (x, y, w, h) => {
      const wx = x + 24;
      const wy = y + 132;
      const ww = w - 48;
      const wh = h - 132 - 64 - 20;
      const parts = [header(x, y, w), well(wx, wy, ww, wh, { pattern: 'p-dots' })];
      parts.push(graph(wx, wy - 10, { selected: 'api' }));
      // Floating inspector
      const ix = wx + ww - 16 - 296;
      const iy = wy + 16;
      const iw = 296;
      const ih = wh - 32;
      parts.push(plane(ix, iy, iw, ih, { level: 3, r: 14, fill: 'url(#g-float)', stroke: C.line2 }));
      parts.push(inspectorHeading(ix + 18, iy + 14, iw - 36, 'Selected part · API', 'Route log API', { close: true }));
      let cy = iy + 70;
      parts.push(input(ix + 18, cy, iw - 36, { label: 'Name', value: 'Route log API' }));
      cy += 70;
      parts.push(input(ix + 18, cy, (iw - 46) / 2, { label: 'Kind', value: 'API', chevron: true }));
      parts.push(input(ix + 28 + (iw - 46) / 2, cy, (iw - 46) / 2, { label: 'Technology', value: 'HTTP' }));
      cy += 70;
      parts.push(input(ix + 18, cy, iw - 36, { label: 'What it does', value: 'Reads and writes one shared log.', lines: 2, state: 'focus', caret: false }));
      cy += 96;
      parts.push(input(ix + 18, cy, iw - 36, { label: 'Actions', placeholder: 'One action per line', lines: 2 }));
      cy += 98;
      parts.push(inspectorGroup(ix + 18, cy, iw - 36, 'Links · 2'));
      cy += 36;
      [['in', 'logs a route', 'from Route log app'], ['out', 'builds the session', 'to Session service']].forEach(([dir, name, other]) => {
        parts.push(rect(ix + 18, cy, iw - 36, 40, { r: 9, fill: C.plane2, stroke: C.line }));
        parts.push(icon(dir === 'in' ? 'arrow-right' : 'arrow-up-right', ix + 30, cy + 13, 14, { stroke: C.ink3 }));
        parts.push(text(ix + 52, cy + 17, name, { font: 'mono', size: 11, fill: C.ink }));
        parts.push(text(ix + 52, cy + 32, other, { size: 11.5, fill: C.ink3 }));
        cy += 46;
      });
      parts.push(button(ix + 18, iy + ih - 50, 'Remove part', { kind: 'danger', size: 'sm', icon: 'trash-2' }));
      // Floating add palette
      const kinds = ['Client', 'Service', 'API', 'Database', 'Auth', 'Worker', 'Queue', 'Storage', 'ExternalService', 'Boundary'];
      const tb = floatingToolbar(wx + (ww - 312) / 2, wy + wh - 62, kinds.map((k, i) => ({ icon: KIND_ICONS[k], label: k, active: i === 3 })), { title: 'Add part' });
      parts.push(tb.svg);
      parts.push(tooltip(wx + (ww - 312) / 2 - tb.w / 2 + 6 + 80 + 3 * 36 + 18, wy + wh - 96, 'Add a database'));
      parts.push(zoomControls(wx + 16, wy + wh - 126));
      parts.push(stageBar(x, y + h - 64, w, { status: 'All changes saved', statusMark: 'confirmed', revision: 'working r12', primary: { label: 'Start Design' } }));
      return g({}, parts);
    },
    pal: (x, y, w, h) =>
      variant.unavailable
        ? palMargin(x, y, w, h, {
            status: 'unavailable',
            context: [{ icon: 'mouse-pointer-2', label: 'Route log API', strong: true }, { label: 'selected' }],
            body: (bx, by, bw) =>
              g(
                {},
                unavailableBanner(bx, by, bw),
                p(bx, by + 92, 'No provider is configured, or it could not be reached. Everything on the canvas still works by hand — Product Pal only ever proposes.', 'small', { width: bw, fill: C.ink3, lh: 19 }).svg,
              ),
            composer: { state: 'disabled' },
          })
        : palMargin(x, y, w, h, {
        context: [{ icon: 'mouse-pointer-2', label: 'Route log API', strong: true }, { label: 'selected' }, { label: 'r12' }],
        body: (bx, by, bw) => {
          const u = userMessage(bx, by, bw, 'Why does the API sit between the app and the session service?');
          const m = palMessage(bx, by + u.h + 20, bw, {
            time: 'just now',
            tools: [{ label: 'Explained Route log API', state: 'done', detail: 'system.explain-element' }],
            toolsTitle: 'Work · 1 of 1',
            blocks: ['It keeps one shared log authoritative. The app never writes the store directly, so both partners see the same routes — and a failed write is refused rather than merged.', 'Want me to add an Auth part so only the pair can write?'],
          });
          return g({}, u.svg, m.svg);
        },
      }),
  });

export const STRUCTURE_BOARDS = [
  { file: '50-structure-not-started', group: 'II · Structure', title: 'Structure · not started', width: W, height: H, render: notStarted },
  { file: '51-structure-proposal', group: 'II · Structure', title: 'Structure · reviewing Product Pal’s proposal', width: W, height: H, render: proposal },
  { file: '52-structure-canvas', group: 'II · Structure', title: 'Structure · canvas, part selected', width: W, height: H, render: () => canvas() },
  { file: '53-structure-pal-unavailable', group: 'II · Structure', title: 'Structure · Product Pal unavailable', width: W, height: H, render: () => canvas({ unavailable: true }) },
];

export { toast, mark, circle, fit, iconButton };
