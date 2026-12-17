/** IV · Preview — the live prototype and its source workbench. */
import { C } from '../lib/tokens.mjs';
import { button, buttonWidth, chip, iconButton, input, overline, p, plane, segmented, segmentedWidth, spinner, t, well } from '../lib/base.mjs';
import { arenaHeader, stageBar, tooltip } from '../lib/nav.mjs';
import { browserBar, codeBlock, diagnosticRow, editorTabs, fileRow, routeLogScreen } from '../lib/artifacts.mjs';
import { composer, contextLine, palHeader, palMessage, proposalCard, userMessage } from '../lib/pal.mjs';
import { circle, clip, g, line, path, rect, text } from '../lib/svg.mjs';
import { icon } from '../lib/icons.mjs';
import { studio, W, H } from '../lib/shell.mjs';

const PROJECT = 'A shared route log for climbing partners.';

/* The prototype's real generated src/App.tsx (packages/domain/src/product-prototype.ts). */
export const APP_TSX = [
  "import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';",
  "import { product, type ProductNode } from './product';",
  '',
  'const ordered = (nodes: ProductNode[]) => [...nodes].sort((a, b) => a.order - b.ordr);',
  '',
  'export default function App() {',
  "  const [screenId, setScreenId] = useState(product.screens[0]?.id ?? '');",
  '  const screen = product.screens.find((item) => item.id === screenId) ?? product.screens[0];',
  '  const visible = product.nodes.filter((node) => node.screenId === screen?.id && node.visible !== false);',
  '  const root = visible.find((node) => node.id === screen?.rootNodeId);',
  '  const children = useMemo(() => {',
  '    const grouped = new Map<string, ProductNode[]>();',
  '    for (const node of visible) {',
  '      if (node.parentId === null) continue;',
  '      grouped.set(node.parentId, [...(grouped.get(node.parentId) ?? []), node]);',
  '    }',
  '    return grouped;',
  '  }, [visible]);',
  '',
  "  const renderNode = (node: ProductNode, parentLayout: ProductNode['layout']): ReactNode => {",
  "    const inFlow = parentLayout === 'row' || parentLayout === 'column';",
  '    const style: CSSProperties = {',
  "      position: inFlow ? 'relative' : 'absolute',",
];

const viewSwitch = (x, y, active) => segmented(x, y, ['Preview', 'Code'], active, { icons: ['app-window', 'file-code'], anchor: 'end' });

const header = (x, y, w, o = {}) =>
  g(
    {},
    arenaHeader(x + 32, y + 24, { step: 3, title: 'Try the prototype', subtitle: o.subtitle ?? 'A working React + TypeScript app, built from your saved design' }),
    viewSwitch(x + w - 32, y + 46, o.view ?? 0),
    o.build ?? chip(x + w - 32 - segmentedWidth(['Preview', 'Code'], { icons: ['app-window', 'file-code'] }) - 14, y + 52, 'Ready · no issues', { anchor: 'end', mark: 'confirmed' }),
  );

const palMargin = (x, y, w, h, o) =>
  g(
    {},
    palHeader(x + 20, y, w - 40, { status: o.status ?? 'ready', activity: o.activity, arena: 'Preview' }),
    contextLine(x + 20, y + 90, w, o.context),
    line(x + 20, y + 106.5, x + w - 20, y + 106.5, { stroke: C.line }),
    o.body ? o.body(x + 20, y + 130, w - 40) : '',
    rect(x, y + h - 166, w, 36, { fill: 'url(#g-fade-pal)' }),
    composer(x + 20, y + h - 128, w - 40, o.composer ?? { placeholder: 'Ask about the prototype…' }),
  );

/* ----------------------------------------------------------------- boards */
const notStarted = () =>
  studio({
    active: 3,
    frontier: 3,
    projectName: PROJECT,
    artifact: (x, y, w, h) => {
      const wx = x + 24;
      const wy = y + 132;
      const ww = w - 48;
      const wh = h - 132 - 64 - 20;
      const cx = wx + ww / 2;
      const parts = [arenaHeader(x + 32, y + 24, { step: 3, title: 'Try the prototype', subtitle: 'Nothing built yet — your saved design is the input' }), well(wx, wy, ww, wh, { pattern: 'p-dots-fine' }), rect(wx, wy, ww, wh, { r: 14, fill: 'url(#g-spot)' })];
      const shot = routeLogScreen(cx - 330, wy + 96, 0.2);
      parts.push(g({ opacity: 0.85 }, rect(cx - 330, wy + 96, 1024 * 0.2, 768 * 0.2, { r: 3, fill: '#000', filter: 'url(#sh-raised)' }), shot.svg));
      parts.push(text(cx - 330, wy + 272, 'Saved design · r23', { size: 12, fill: C.ink3 }));
      parts.push(path(`M${cx - 110} ${wy + 172}H${cx - 40}`, { stroke: C.ink3, dash: '2 4' }), path(`M${cx - 46} ${wy + 167}L${cx - 40} ${wy + 172}L${cx - 46} ${wy + 177}`, { stroke: C.ink3 }));
      ['src/App.tsx', 'src/product.ts', 'src/styles.css', 'tests/product.test.ts'].forEach((f, i) => {
        parts.push(rect(cx - 20, wy + 100 + i * 40, 250, 30, { r: 8, fill: 'url(#p-hatch)', stroke: C.ink4, dash: '4 3' }));
        parts.push(icon(f.endsWith('.css') ? 'hash' : 'file-code', cx - 8, wy + 108 + i * 40, 14, { stroke: C.ink4 }));
        parts.push(text(cx + 14, wy + 119.5 + i * 40, f, { font: 'mono', size: 11, fill: C.ink3 }));
      });
      parts.push(text(cx, wy + 340, 'Build the prototype.', { font: 'serif', size: 30, fill: C.ink, anchor: 'middle', ls: -0.3 }));
      parts.push(p(cx, wy + 372, 'Turns your saved design into a working React + TypeScript app with a live preview, editable source and checks.', 'body', { width: 470, fill: C.ink3, lh: 22, anchor: 'middle' }).svg);
      parts.push(button(cx, wy + 450, 'Build Prototype', { kind: 'primary', size: 'lg', icon: 'play', anchor: 'middle' }));
      parts.push(stageBar(x, y + h - 64, w, { status: 'Design saved · r23 — prototype not built', statusMark: 'open', primary: { label: 'Prepare Export', state: 'disabled' } }));
      return g({}, parts);
    },
    pal: (x, y, w, h) => palMargin(x, y, w, h, { context: [{ icon: 'frame', label: 'Grounded in the saved design', strong: true }, { label: 'r23' }], body: (bx, by, bw) => palMessage(bx, by, bw, { blocks: ['After the build I can change the source for you — each change arrives as a diff you apply or leave.'] }).svg }),
  });

const live = () =>
  studio({
    active: 3,
    frontier: 3,
    projectName: PROJECT,
    artifact: (x, y, w, h) => {
      const wx = x + 24;
      const wy = y + 132;
      const ww = w - 48;
      const wh = h - 132 - 64 - 20;
      const parts = [header(x, y, w), well(wx, wy, ww, wh, { r: 14 })];
      parts.push(clip(wx, wy, ww, wh, 14, browserBar(wx, wy, ww, { address: 'preview · route-log · /' })));
      const vx = wx + 1;
      const vy = wy + 44;
      const vw = ww - 2;
      const vh = wh - 45;
      const s = Math.min(vw / 1024, vh / 768);
      const sx = vx + (vw - 1024 * s) / 2;
      parts.push(rect(vx, vy, vw, vh, { fill: '#0d0f11' }));
      parts.push(clip(vx, vy, vw, vh, 0, routeLogScreen(sx, vy, s).svg));
      // cursor hovering the live button
      const bx = sx + 410 * s;
      const by = vy + 290 * s;
      parts.push(path(`M${bx} ${by}l0 16 4.5-4.2 3 6.6 2.6-1.2-3-6.4 6.1-.3z`, { fill: '#fff', stroke: '#000', sw: 1 }));
      parts.push(stageBar(x, y + h - 64, w, { status: 'Checks passed', statusMark: 'confirmed', revision: 'working r31', secondary: [{ label: 'Save preview', icon: 'check' }], primary: { label: 'Prepare Export' } }));
      return g({}, parts);
    },
    pal: (x, y, w, h) =>
      palMargin(x, y, w, h, {
        context: [{ icon: 'app-window', label: 'Live preview', strong: true }, { label: '11 files' }, { label: 'no issues' }],
        body: (bx, by, bw) => {
          const u = userMessage(bx, by, bw, 'Does “Log a route” go anywhere yet?');
          const m = palMessage(bx, by + u.h + 20, bw, {
            time: 'just now',
            tools: [{ label: 'Checked prototype', state: 'done', detail: 'prototype_inspect' }],
            toolsTitle: 'Work · 1 of 1',
            blocks: ['Yes — it navigates to Last week, as you set in Design. Try it in the preview: the button is live.'],
          });
          return g({}, u.svg, m.svg);
        },
      }),
  });

const code = () =>
  studio({
    active: 3,
    frontier: 3,
    projectName: PROJECT,
    artifact: (x, y, w, h) => {
      const top = y + 132;
      const bottom = y + h - 64 - 16;
      const parts = [header(x, y, w, { view: 1, subtitle: 'Edit the source; the preview rebuilds as you type', build: chip(x + w - 32 - segmentedWidth(['Preview', 'Code'], { icons: ['app-window', 'file-code'] }) - 14, y + 52, '2 problems', { anchor: 'end', icon: 'circle-x' }) })];
      // file tree
      const fx = x + 16;
      const fw = 224;
      parts.push(plane(fx, top, fw, bottom - top, { level: 1, r: 14, fill: 'url(#g-panel)', stroke: C.line }));
      parts.push(overline(fx + 16, top + 28, 'Files · 11'));
      parts.push(chip(fx + fw - 14, top + 12, 'Changed', { anchor: 'end', kind: 'outline', icon: 'git-compare', font: 11 }));
      parts.push(input(fx + 12, top + 44, fw - 24, { placeholder: 'Search files and source', icon: 'search', h: 32 }));
      const tree = [
        { name: 'src', kind: 'folder', open: true, depth: 0 },
        { name: 'App.tsx', lang: 'tsx', depth: 1, active: true, changed: true, issues: 1 },
        { name: 'main.tsx', lang: 'tsx', depth: 1 },
        { name: 'product.ts', lang: 'ts', depth: 1 },
        { name: 'styles.css', lang: 'css', depth: 1, changed: true, issues: 1 },
        { name: 'tests', kind: 'folder', open: true, depth: 0 },
        { name: 'product.test.ts', lang: 'ts', depth: 1 },
        { name: 'index.html', lang: 'html', depth: 0 },
        { name: 'package.json', lang: 'json', depth: 0 },
        { name: 'tsconfig.json', lang: 'json', depth: 0 },
        { name: 'vite.config.ts', lang: 'ts', depth: 0 },
        { name: 'README.md', lang: 'md', depth: 0 },
        { name: '.gitignore', lang: 'txt', depth: 0 },
      ];
      tree.forEach((row, i) => parts.push(fileRow(fx + 8, top + 88 + i * 29, fw - 16, row)));
      // editor
      const ex = fx + fw + 12;
      const ew = x + w - 16 - ex;
      const probH = 132;
      const eh = bottom - top;
      parts.push(well(ex, top, ew, eh, { r: 14 }));
      parts.push(
        clip(ex, top, ew, eh, 14,
          editorTabs(ex, top, ew, [{ name: 'App.tsx', active: true, changed: true }, { name: 'styles.css', changed: true }, { name: 'product.ts' }]),
          rect(ex, top + 38, ew, 34, { fill: C.well }),
          line(ex, top + 71.5, ex + ew, top + 71.5, { stroke: C.line }),
        ),
      );
      parts.push(text(ex + 16, top + 60, 'src', { font: 'mono', size: 11, fill: C.ink4 }), icon('chevron-right', ex + 40, top + 49, 12, { stroke: C.ink4 }), text(ex + 56, top + 60, 'App.tsx', { font: 'mono', size: 11, fill: C.ink2 }));
      parts.push(button(ex + ew - 12, top + 41, 'Run checks', { kind: 'secondary', size: 'sm', icon: 'play', anchor: 'end' }));
      parts.push(t(ex + ew - 12 - buttonWidth('Run checks', { size: 'sm', icon: 'play' }) - 14, top + 60, 'Saved · preview rebuilt', 'caption', { fill: C.ink3, anchor: 'end' }));
      const codeH = eh - 72 - probH;
      parts.push(clip(ex, top + 72, ew - 1, codeH, 0, rect(ex, top + 72, ew, codeH, { fill: C.void }), codeBlock(ex, top + 84, ew, APP_TSX.slice(0, Math.floor((codeH - 16) / 21)), { active: 4, error: 4, squiggle: [APP_TSX[3].indexOf('ordr'), APP_TSX[3].indexOf('ordr') + 4] })));
      parts.push(rect(ex + ew - 60, top + 72, 59, codeH, { fill: 'url(#g-fade-code)' }));
      // hover tooltip on the error
      parts.push(g({}, rect(ex + ew - 452, top + 72 + 12 + 4 * 21 + 4, 420, 54, { r: 10, fill: C.plane5, filter: 'url(#sh-float)', stroke: C.line2 }), icon('circle-x', ex + ew - 440, top + 72 + 12 + 4 * 21 + 14, 14, { stroke: C.ink }), text(ex + ew - 418, top + 72 + 12 + 4 * 21 + 25, 'Property ‘ordr’ does not exist on type ‘ProductNode’.', { size: 12, weight: 500, fill: C.ink }), text(ex + ew - 418, top + 72 + 12 + 4 * 21 + 43, 'Did you mean ‘order’?', { size: 12, fill: C.ink2 })));
      // problems panel
      const py = top + eh - probH;
      parts.push(line(ex, py + 0.5, ex + ew, py + 0.5, { stroke: C.line2 }));
      parts.push(rect(ex + 1, py + 1, ew - 2, probH - 2, { r: 0, fill: C.plane }));
      parts.push(rect(ex + 1, py + probH - 16, ew - 2, 15, { r: 13, fill: C.plane }));
      parts.push(overline(ex + 16, py + 26, 'Problems · 2'));
      parts.push(text(ex + ew - 16, py + 26, 'from the last check · 12s ago', { size: 11.5, fill: C.ink4, anchor: 'end' }));
      parts.push(diagnosticRow(ex + 8, py + 38, ew - 16, { severity: 'error', file: 'src/App.tsx', message: 'Property ‘ordr’ does not exist on type ‘ProductNode’. Did you mean ‘order’?', active: true }));
      parts.push(diagnosticRow(ex + 8, py + 74, ew - 16, { severity: 'warning', file: 'src/styles.css', message: 'Unknown property ‘colr’ — the rule is ignored.' }));
      parts.push(stageBar(x, y + h - 64, w, { status: '2 problems from the last check', statusMark: 'unresolved', revision: 'working r33', secondary: [{ label: 'Save preview', icon: 'check' }], primary: { label: 'Prepare Export' } }));
      return g({}, parts);
    },
    pal: (x, y, w, h) =>
      palMargin(x, y, w, h, {
        context: [{ icon: 'file-code', label: 'src/App.tsx', strong: true }, { label: '2 problems' }, { label: 'r33' }],
        body: (bx, by, bw) => {
          const u = userMessage(bx, by, bw, 'Fix the problems from the last check.');
          const m = palMessage(bx, by + u.h + 20, bw, {
            tools: [
              { label: 'Read the problems', state: 'done', detail: 'prototype_inspect' },
              { label: 'Prepared a fix', state: 'done', detail: 'prototype_patch' },
            ],
            toolsTitle: 'Work · 2 of 2',
            blocks: ['A one-letter typo in the sort. Here’s the fix — it stays in the sandbox until you apply it.'],
          });
          const pc = proposalCard(bx, by + u.h + 20 + m.h + 8, bw, {
            summary: 'Sort items by their real order field.',
            path: 'src/App.tsx',
            lines: [
              ['-', '… .sort((a, b) => a.order - b.ordr);'],
              ['+', '… .sort((a, b) => a.order - b.order);'],
            ],
          });
          return g({}, u.svg, m.svg, pc.svg);
        },
        composer: { placeholder: 'Ask about the source…' },
      }),
  });

export const PREVIEW_BOARDS = [
  { file: '70-preview-not-started', group: 'IV · Preview', title: 'Preview · not built', width: W, height: H, render: notStarted },
  { file: '71-preview-live', group: 'IV · Preview', title: 'Preview · live prototype', width: W, height: H, render: live },
  { file: '72-preview-code', group: 'IV · Preview', title: 'Preview · source workbench, problems & a proposed fix', width: W, height: H, render: code },
];

export { circle, spinner, tooltip, iconButton };
