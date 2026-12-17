/** V · Export — choose, confirm readiness, write to a folder. */
import { C } from '../lib/tokens.mjs';
import { button, chip, iconButton, input, mark, overline, p, plane, spinner, t, toggle, well } from '../lib/base.mjs';
import { arenaHeader, stageBar, toast } from '../lib/nav.mjs';
import { fileRow, rosette } from '../lib/artifacts.mjs';
import { composer, contextLine, palHeader, palMessage, userMessage } from '../lib/pal.mjs';
import { circle, clip, g, line, path, rect, text } from '../lib/svg.mjs';
import { icon } from '../lib/icons.mjs';
import { studio, W, H } from '../lib/shell.mjs';

const PROJECT = 'A shared route log for climbing partners.';

/* File paths are the real complete-project file plan from the seeded journey; sizes and hashes are illustrative. */
const MANIFEST = [
  ['', [['.gitignore', 'txt', '24 B', '3b18e512'], ['README.md', 'md', '1.2 KB', '9f04c2aa'], ['index.html', 'html', '318 B', 'c77d1e09'], ['package.json', 'json', '642 B', '51ab09fe'], ['tsconfig.json', 'json', '402 B', 'e2d94b13'], ['vite.config.ts', 'ts', '211 B', '0c6a7f35']]],
  ['src', [['main.tsx', 'tsx', '236 B', 'a41b8c70'], ['App.tsx', 'tsx', '4.1 KB', '7d2e91c4'], ['product.ts', 'ts', '6.8 KB', 'f0b3a526'], ['styles.css', 'css', '1.9 KB', '2c8e4d17']]],
  ['tests', [['product.test.ts', 'ts', '884 B', '6a9c03e1']]],
  ['.vpp', [['brainstorm.json', 'json', '2.3 KB', 'b7e1f4a0'], ['system.json', 'json', '3.0 KB', '4d2c9e81'], ['design.json', 'json', '5.6 KB', '8e07b3d2'], ['product.json', 'json', '14 KB', 'c3f5a169'], ['provenance.json', 'json', '1.1 KB', '19ad7e54'], ['manifest.json', 'json', '2.0 KB', 'e8b44c0f'], ['SHA256SUMS.txt', 'txt', '1.4 KB', 'd6a1e9b3']]],
];

const formatCard = (x, y, w, o) => {
  const h = 84;
  const sel = o.selected;
  return g(
    { class: 'card' },
    sel ? rect(x - 3, y - 3, w + 6, h + 6, { r: 15, fill: 'url(#g-halo)', opacity: 0.5 }) : '',
    rect(x, y, w, h, { r: 12, fill: sel ? 'url(#g-float)' : C.plane2, stroke: sel ? C.vellum : C.line2, sw: sel ? 1.25 : 1, filter: sel ? 'url(#sh-raised)' : undefined, cls: 'bg' }),
    circle(x + 24, y + 26, 7.5, { fill: C.well, stroke: sel ? C.vellum : C.line3 }),
    sel ? circle(x + 24, y + 26, 3.6, { fill: C.vellum }) : '',
    icon(o.icon, x + w - 34, y + 16, 18, { stroke: sel ? C.ink : C.ink3 }),
    text(x + 42, y + 31, o.title, { size: 14, weight: 600, fill: C.ink }),
    p(x + 42, y + 52, o.body, 'small', { width: w - 90, fill: C.ink3, lh: 18 }).svg,
  );
};

const sectionCard = (x, y, w, h, num, label, title) =>
  g(
    {},
    plane(x, y, w, h, { level: 1, r: 14, fill: 'url(#g-panel)', stroke: C.line }),
    text(x + 20, y + 34, num, { font: 'serif', italic: true, size: 20, fill: C.ink3 }),
    overline(x + 50, y + 23, label),
    text(x + 50, y + 44, title, { font: 'serif', size: 20, weight: 500, fill: C.ink }),
  );

/** readiness rows: [{state: done|todo|working|blocked, title, detail, action}] */
const readinessRow = (x, y, w, r) =>
  g(
    {},
    r.state === 'working' ? spinner(x, y + 3, 16, C.ink) : mark(x + 8, y + 11, r.state === 'done' ? 'confirmed' : r.state === 'blocked' ? 'unresolved' : 'open', 8),
    text(x + 30, y + 15, r.title, { size: 13.5, weight: 600, fill: r.state === 'todo' ? C.ink2 : C.ink }),
    text(x + 30, y + 33, r.detail, { size: 12, fill: C.ink3 }),
    r.action ? button(x + w, y, r.action.label, { kind: r.action.kind ?? 'secondary', size: 'sm', icon: r.action.icon, state: r.action.state, anchor: 'end' }) : '',
  );

const manifestPanel = (x, y, w, h, o = {}) => {
  const parts = [plane(x, y, w, h, { level: 1, r: 14, fill: 'url(#g-panel)', stroke: C.line })];
  parts.push(overline(x + 20, y + 30, 'Manifest'));
  if (!o.ready) {
    parts.push(text(x + 20, y + 58, 'Not checked yet', { font: 'serif', size: 20, weight: 500, fill: C.ink }));
    parts.push(p(x + 20, y + 84, 'Check the files and the exact list — every path, size and SHA-256 — appears here before anything is written.', 'small', { width: w - 40, fill: C.ink3, lh: 19 }).svg);
    for (let i = 0; i < 9; i += 1) parts.push(rect(x + 20, y + 140 + i * 30, w - 40 - (i % 3) * 40, 18, { r: 5, fill: C.plane3, opacity: 0.5 - i * 0.04 }));
    return g({}, parts);
  }
  parts.push(text(x + 20, y + 58, '18 files · 46 KB', { font: 'serif', size: 20, weight: 500, fill: C.ink }));
  parts.push(chip(x + w - 20, y + 14, 'Complete app', { anchor: 'end', kind: 'outline' }));
  parts.push(spans2(x + 20, y + 80, 'manifest ', 'sha256:e8b44c0f…91d2'));
  parts.push(line(x + 12, y + 96.5, x + w - 12, y + 96.5, { stroke: C.line }));
  let cy = y + 104;
  const rows = [];
  MANIFEST.forEach(([folder, files]) => {
    if (folder) {
      rows.push(fileRow(x + 8, cy, w - 16, { name: folder, kind: 'folder', open: true }));
      cy += 27;
    }
    files.forEach(([name, lang, size, sha]) => {
      rows.push(fileRow(x + 8, cy, w - 16, { name, lang, depth: folder ? 1 : 0, active: o.activeFile === name }));
      rows.push(text(x + w - 96, cy + 18.5, sha, { font: 'mono', size: 10, fill: C.ink4, anchor: 'end' }));
      rows.push(text(x + w - 20, cy + 18.5, size, { size: 11, fill: C.ink3, anchor: 'end' }));
      cy += 27;
    });
  });
  parts.push(clip(x, y + 98, w, h - 98 - 12, 0, rows));
  parts.push(rect(x + 1, y + h - 60, w - 2, 46, { fill: 'url(#g-fade-pal)' }));
  return g({}, parts);
};
const spans2 = (x, y, a, b) => g({}, text(x, y, a, { size: 11.5, fill: C.ink3 }), text(x + 62, y, b, { font: 'mono', size: 11, fill: C.ink2 }));

const exportArtifact = (x, y, w, h, o) => {
  const parts = [arenaHeader(x + 32, y + 24, { step: 4, title: 'Export the app', subtitle: 'Choose the files, confirm readiness, then write them to a folder' })];
  const top = y + 132;
  const lx = x + 24;
  const lw = 596;
  // i. What
  parts.push(sectionCard(lx, top, lw, 164, 'i.', 'What', 'Choose the export'));
  parts.push(formatCard(lx + 20, top + 62, (lw - 52) / 2, { title: 'Complete app', body: 'App files, tests, docs and the .vpp record.', icon: 'package', selected: true }));
  parts.push(formatCard(lx + 32 + (lw - 52) / 2, top + 62, (lw - 52) / 2, { title: 'App files only', body: 'Just what is needed to run the app.', icon: 'file-code' }));
  // ii. Readiness
  const ry = top + 180;
  parts.push(sectionCard(lx, ry, lw, 244, 'ii.', 'Readiness', o.readyTitle));
  o.rows.forEach((r, i) => parts.push(readinessRow(lx + 24, ry + 70 + i * 42, lw - 48, r)));
  // iii. Destination
  const dy = ry + 260;
  parts.push(sectionCard(lx, dy, lw, h - 132 - 64 - 16 - (dy - top), 'iii.', 'Destination', 'Choose the folder'));
  parts.push(input(lx + 24, dy + 60, 330, { label: 'Folder name', value: 'VibeProductPal-V1-Export', icon: 'folder', state: o.focusFolder ? 'focus' : 'default' }));
  parts.push(toggle(lx + 376, dy + 96, o.overwrite ?? false, 'Replace existing files', { fill: C.ink2 }));
  parts.push(t(lx + 24, dy + 138, 'You pick where it goes when you export. Nothing is overwritten unless you allow it.', 'caption', { fill: C.ink3 }));
  parts.push(manifestPanel(lx + lw + 16, top, w - 24 - lw - 16 - 24, h - 132 - 64 - 16, { ready: o.ready, activeFile: o.activeFile }));
  parts.push(stageBar(x, y + h - 64, w, o.stage));
  return g({}, parts);
};

const palMargin = (x, y, w, h, o) =>
  g(
    {},
    palHeader(x + 20, y, w - 40, { status: o.status ?? 'ready', arena: 'Export' }),
    contextLine(x + 20, y + 90, w, o.context),
    line(x + 20, y + 106.5, x + w - 20, y + 106.5, { stroke: C.line }),
    o.body ? o.body(x + 20, y + 130, w - 40) : '',
    composer(x + 20, y + h - 128, w - 40, { placeholder: 'Ask about saving the app…' }),
  );

/* ----------------------------------------------------------------- boards */
const prepare = () =>
  studio({
    active: 4,
    frontier: 4,
    projectName: PROJECT,
    artifact: (x, y, w, h) =>
      exportArtifact(x, y, w, h, {
        readyTitle: 'Finish the check',
        rows: [
          { state: 'done', title: 'Every step is saved', detail: 'Plan, Structure, Design and Preview · 4 of 4' },
          { state: 'done', title: 'Nothing changed since', detail: 'No step was edited after it was saved' },
          { state: 'todo', title: 'Check the files', detail: 'Prepare the package for “Complete app”', action: { label: 'Check files', icon: 'list-checks' } },
          { state: 'todo', title: 'Confirm the files', detail: 'Unlocks the export', action: { label: 'Confirm files', icon: 'check', state: 'disabled' } },
        ],
        stage: { status: 'Check the selected files to prepare this export', statusMark: 'open', primary: { label: 'Export files', icon: 'folder-output', state: 'disabled' } },
      }),
    pal: (x, y, w, h) =>
      palMargin(x, y, w, h, {
        context: [{ icon: 'package', label: 'Export', strong: true }, { label: 'not checked' }],
        body: (bx, by, bw) => palMessage(bx, by, bw, { blocks: ['Everything upstream is saved. Check the files and I can walk you through what each one is for before you confirm.'] }).svg,
      }),
  });

const ready = () =>
  studio({
    active: 4,
    frontier: 4,
    projectName: PROJECT,
    artifact: (x, y, w, h) =>
      exportArtifact(x, y, w, h, {
        ready: true,
        readyTitle: 'Ready to export',
        activeFile: 'App.tsx',
        focusFolder: false,
        rows: [
          { state: 'done', title: 'Every step is saved', detail: 'Plan, Structure, Design and Preview · 4 of 4' },
          { state: 'done', title: 'Nothing changed since', detail: 'No step was edited after it was saved' },
          { state: 'done', title: 'Files checked', detail: '18 files · manifest hashed', action: { label: 'Check again', kind: 'quiet', icon: 'rotate-cw' } },
          { state: 'done', title: 'Files confirmed', detail: 'Accepted as export revision 4' },
        ],
        stage: { status: 'Everything is ready to export', statusMark: 'confirmed', primary: { label: 'Export files', icon: 'folder-output' } },
      }),
    pal: (x, y, w, h) =>
      palMargin(x, y, w, h, {
        context: [{ icon: 'package-check', label: 'Export', strong: true }, { label: '18 files' }, { label: 'confirmed' }],
        body: (bx, by, bw) => {
          const u = userMessage(bx, by, bw, 'What is the .vpp folder?');
          const m = palMessage(bx, by + u.h + 20, bw, { time: 'just now', blocks: ['It’s the record of how the app was made: each saved step, the provenance of every change, and SHA256SUMS so anyone can verify the files match the manifest.', 'Choose “App files only” to leave it out.'] });
          return g({}, u.svg, m.svg);
        },
      }),
  });

const complete = () =>
  studio({
    active: 4,
    frontier: 4,
    projectName: PROJECT,
    artifact: (x, y, w, h) => {
      const parts = [arenaHeader(x + 32, y + 24, { step: 4, title: 'Export the app', subtitle: 'Written to a folder you chose' })];
      const wx = x + 24;
      const wy = y + 132;
      const ww = w - 48;
      const wh = h - 132 - 64 - 16;
      parts.push(plane(wx, wy, ww, wh, { level: 1, r: 18, fill: 'url(#g-panel)', stroke: C.line }));
      parts.push(rect(wx, wy, ww, wh, { r: 18, fill: 'url(#g-spot)' }));
      const cx = wx + ww / 2;
      parts.push(rosette(cx, wy + 128, 54, Array(8).fill('confirmed'), { label: false, inner: 0.7 }));
      parts.push(circle(cx, wy + 128, 30, { fill: 'url(#g-primary)', filter: 'url(#sh-raised)' }), path(`M${cx - 11} ${wy + 128}l7 7 15-16`, { stroke: C.accentInk, sw: 2.6 }));
      parts.push(text(cx, wy + 232, 'Export saved.', { font: 'serif', size: 40, fill: C.ink, anchor: 'middle', ls: -0.4 }));
      parts.push(p(cx, wy + 266, 'Your app is in VibeProductPal-V1-Export — 18 files, with SHA256SUMS so anyone can verify them. It runs on its own: install, then start it.', 'body', { width: 480, fill: C.ink3, lh: 22, anchor: 'middle' }).svg);
      parts.push(well(cx - 230, wy + 318, 460, 84, { r: 12 }));
      parts.push(text(cx - 210, wy + 348, '$ cd VibeProductPal-V1-Export', { font: 'mono', size: 12.5, fill: C.ink2 }));
      parts.push(text(cx - 210, wy + 376, '$ pnpm install && pnpm dev', { font: 'mono', size: 12.5, fill: C.ink2 }));
      parts.push(iconButton(cx + 188, wy + 330, 'copy', { size: 30 }));
      parts.push(button(cx - 6, wy + 432, 'Back to projects', { kind: 'secondary', size: 'lg', icon: 'layout-grid', anchor: 'end' }));
      parts.push(button(cx + 6, wy + 432, 'Export again', { kind: 'quiet', size: 'lg', icon: 'rotate-cw' }));
      parts.push(stageBar(x, y + h - 64, w, { status: 'Export saved · this is the last step', statusMark: 'confirmed' }));
      return g({}, parts);
    },
    pal: (x, y, w, h) =>
      palMargin(x, y, w, h, {
        context: [{ icon: 'package-check', label: 'Exported', strong: true }, { label: '18 files' }],
        body: (bx, by, bw) => palMessage(bx, by, bw, { time: 'just now', blocks: ['Saved. If you reopen any step, the export will say it’s out of date rather than pretend otherwise.'] }).svg,
      }),
    overlay: (body) => g({}, body, toast(528, 68, 'Export saved')),
  });

export const EXPORT_BOARDS = [
  { file: '80-export-prepare', group: 'V · Export', title: 'Export · prepare & check', width: W, height: H, render: prepare },
  { file: '81-export-ready', group: 'V · Export', title: 'Export · ready, manifest visible', width: W, height: H, render: ready },
  { file: '82-export-saved', group: 'V · Export', title: 'Export · saved', width: W, height: H, render: complete },
];
