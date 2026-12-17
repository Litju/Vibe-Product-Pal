/** Projects home: populated, empty, menu, rename, delete, archived, loading, error. */
import { C } from '../lib/tokens.mjs';
import { button, buttonWidth, ground, input, orbit, overline, p, segmented, segmentedWidth, t } from '../lib/base.mjs';
import { alert, appHeader, dialog, menu, toast, veil } from '../lib/nav.mjs';
import { projectCard, rosette } from '../lib/artifacts.mjs';
import { g, rect, text } from '../lib/svg.mjs';
import { W, H } from '../lib/shell.mjs';

export const PROJECTS = [
  { name: 'A shared route log for climbing partners.', description: 'Route notes live in scattered chats and get lost before the next session.', stage: 4, updated: 'just now' },
  { name: 'Shift swaps for a small bakery team.', description: 'Six bakers trade early shifts over text messages and nobody knows who is on.', stage: 1, updated: '2 hours ago' },
  { name: 'A calm journal for home gardeners.', description: 'What was planted, where, and what to do this week — without a spreadsheet.', stage: 0, updated: 'yesterday' },
  { name: 'Untitled project', description: null, stage: 0, updated: '3 days ago', untitled: true },
];
const ARCHIVED = [{ name: 'A reading list for a two-person book club.', description: 'Two friends, one list, and a reminder before each meeting.', stage: 2, updated: '2 weeks ago', archived: true }];

const CX = 160;
const CW = W - 320;
const CARD_W = Math.floor((CW - 48) / 3);
const CARD_H = 236;

const hero = (o = {}) =>
  g(
    {},
    overline(CX, 128, 'Your studio'),
    text(CX, 178, 'Your projects', { font: 'serif', size: 48, weight: 400, fill: C.ink, ls: -0.7 }),
    t(CX, 208, 'Each one an idea on its way to a working app.', 'body', { fill: C.ink3 }),
    button(CX + CW, 150, 'New project', { kind: 'primary', size: 'lg', icon: 'plus', anchor: 'end', state: o.newState }),
  );

const controls = (active = 0, counts = [4, 1]) =>
  g(
    {},
    segmented(CX, 248, ['Active', 'Archived'], active, { counts }),
    t(CX + CW, 270, 'Most recently changed first', 'caption', { fill: C.ink4, anchor: 'end' }),
  );

const grid = (list, o = {}) =>
  list
    .map((proj, i) => {
      const x = CX + (i % 3) * (CARD_W + 24);
      const y = 304 + Math.floor(i / 3) * (CARD_H + 24);
      return projectCard(x, y, CARD_W, CARD_H, { ...proj, hover: o.hover === i, menuOpen: o.menu === i });
    })
    .join('');

const page = (content, o = {}) => g({}, ground(W, H), content, appHeader(W, { variant: 'projects', initial: 'G', accountFocus: o.accountFocus }));

const populated = () => page(g({}, hero(), controls(), grid(PROJECTS, { hover: 0 })));

const withMenu = () => {
  const cardX = CX;
  const m = menu(cardX + CARD_W - 196, 304 + 50, 210, [
    { icon: 'pen-line', label: 'Rename', hover: true },
    { icon: 'archive', label: 'Archive' },
    { separator: true },
    { icon: 'trash-2', label: 'Delete…', danger: true },
  ]);
  return page(g({}, hero(), controls(), grid(PROJECTS, { menu: 0 }), m.svg));
};

const renameDialog = () => {
  const behind = g({}, ground(W, H), hero(), controls(), grid(PROJECTS), appHeader(W, { variant: 'projects' }));
  const dw = 460;
  const dh = 268;
  return g(
    {},
    veil(W, H, behind),
    dialog((W - dw) / 2, 260, dw, dh, {
      title: 'Rename project',
      desc: 'Give this project a name you will recognise later.',
      close: true,
      body: (x, y, w) => input(x, y + 4, w, { label: 'Project name', value: 'Route log for climbing partners', state: 'focus', suffix: '31 / 80' }),
      actions: [{ label: 'Cancel', kind: 'quiet' }, { label: 'Save name', kind: 'primary' }],
    }),
  );
};

const deleteDialog = () => {
  const behind = g({}, ground(W, H), hero(), controls(), grid(PROJECTS), appHeader(W, { variant: 'projects' }));
  const dw = 480;
  const dh = 258;
  return g(
    {},
    veil(W, H, behind),
    dialog((W - dw) / 2, 250, dw, dh, {
      kicker: 'Cannot be undone',
      title: 'Delete this project?',
      desc: '“A shared route log for climbing partners.” and everything in it — the brief, structure, design and prototype — will be removed permanently.',
      actions: [{ label: 'Delete permanently', kind: 'danger', icon: 'trash-2' }, { label: 'Keep project', kind: 'primary' }],
    }),
  );
};

const archived = () => page(g({}, hero(), controls(1), grid(ARCHIVED, { hover: 0 }), p(CX, 304 + CARD_H + 48, 'Archived projects keep everything. Restore one from its menu to bring it back to your studio.', 'small', { width: 520, fill: C.ink3 }).svg, toast(W / 2, 76, 'Project archived', { icon: 'archive', action: 'Undo' })));

const empty = () => {
  const cx = W / 2;
  return page(
    g(
      {},
      rect(cx - 300, 210, 600, 420, { r: 24, fill: 'url(#g-spot)' }),
      rosette(cx, 330, 56, Array(8).fill('open'), { label: false }),
      orbit(cx, 330, 16, { slow: true }),
      text(cx, 440, 'Nothing here yet.', { font: 'serif', size: 36, fill: C.ink, anchor: 'middle', ls: -0.3 }),
      p(cx, 474, 'Start a project and describe what you want to make. Product Pal takes it from there — one accepted step at a time.', 'body', { width: 420, fill: C.ink3, lh: 22, anchor: 'middle' }).svg,
      button(cx, 540, 'New project', { kind: 'primary', size: 'lg', icon: 'plus', anchor: 'middle' }),
      t(cx, 612, 'Plan  ·  Structure  ·  Design  ·  Preview  ·  Export', 'small', { fill: C.ink4, anchor: 'middle' }),
    ),
  );
};

const loading = () => {
  const skel = (x, y) =>
    g(
      { class: 'breathe' },
      rect(x, y, CARD_W, CARD_H, { r: 16, fill: C.plane2, stroke: C.line }),
      rect(x + 22, y + 26, 150, 10, { r: 5, fill: C.plane4 }),
      rect(x + 22, y + 70, CARD_W - 90, 16, { r: 6, fill: C.plane4 }),
      rect(x + 22, y + 96, CARD_W - 150, 16, { r: 6, fill: C.plane4 }),
      rect(x + 22, y + 130, CARD_W - 60, 10, { r: 5, fill: C.plane3 }),
      rect(x + 22, y + CARD_H - 34, 120, 10, { r: 5, fill: C.plane3 }),
    );
  return page(g({}, hero(), controls(0, [' ', ' ']), skel(CX, 304), skel(CX + CARD_W + 24, 304), skel(CX + 2 * (CARD_W + 24), 304), t(CX, 570, 'Loading your projects…', 'small', { fill: C.ink3 })));
};

const error = () =>
  page(
    g(
      {},
      hero({ newState: 'default' }),
      alert(CX, 248, CW, { title: 'Your projects could not be loaded.', body: 'Nothing was changed. Check your connection, then try again — your work is stored safely.', action: 'Try again' }),
    ),
  );

export const PROJECT_BOARDS = [
  { file: '30-projects', group: 'Projects', title: 'Projects · your studio', width: W, height: H, render: populated },
  { file: '31-projects-menu', group: 'Projects', title: 'Projects · card menu', width: W, height: H, render: withMenu },
  { file: '32-projects-rename', group: 'Projects', title: 'Projects · rename dialog', width: W, height: H, render: renameDialog },
  { file: '33-projects-delete', group: 'Projects', title: 'Projects · delete confirmation', width: W, height: H, render: deleteDialog },
  { file: '34-projects-archived', group: 'Projects', title: 'Projects · archived + undo toast', width: W, height: H, render: archived },
  { file: '35-projects-empty', group: 'Projects', title: 'Projects · first run (empty)', width: W, height: H, render: empty },
  { file: '36-projects-loading', group: 'Projects', title: 'Projects · loading', width: W, height: H, render: loading },
  { file: '37-projects-error', group: 'Projects', title: 'Projects · could not load', width: W, height: H, render: error },
];

export { buttonWidth, segmentedWidth };
