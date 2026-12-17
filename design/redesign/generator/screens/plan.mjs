/** I · Plan — the brief (minor golden share) and the conversation (the stage). */
import { C } from '../lib/tokens.mjs';
import { button, mark, overline, p, plane, t } from '../lib/base.mjs';
import { arenaHeader, stageBar, toast, tooltip } from '../lib/nav.mjs';
import { briefLine, rosette } from '../lib/artifacts.mjs';
import { composer, contextLine, emptyConversation, palHeader, palMessage, userMessage } from '../lib/pal.mjs';
import { g, line, rect, text } from '../lib/svg.mjs';
import { icon } from '../lib/icons.mjs';
import { studio, W, H } from '../lib/shell.mjs';

export const BRIEF_W = 550;
const PAL_W = W - BRIEF_W;
const LABELS = ['Product direction', 'Primary user', 'Problem', 'Value proposition', 'Core use cases', 'Constraints and boundaries', 'Success signals', 'Open decisions'];
const ROMAN_LOWER = ['i.', 'ii.', 'iii.', 'iv.', 'v.', 'vi.', 'vii.', 'viii.'];

export const GARDEN = [
  { value: 'A calm journal for home gardeners.', status: 'confirmed', source: 'by you' },
  { value: 'People who grow vegetables at home, on a balcony or a small plot.', status: 'confirmed', source: 'by Product Pal' },
  { value: 'What was planted, where and when lives in memory and old photos.', status: 'confirmed', source: 'by Product Pal', pending: true },
  { status: 'open' },
  { status: 'open' },
  { value: 'Must sync with a smart irrigation system.', status: 'rejected', source: 'by you' },
  { status: 'open' },
  { value: 'Whether one garden can be shared by two gardeners.', status: 'unresolved', source: 'reopened' },
];

export const ROUTE_LOG = [
  'A shared route log for climbing partners.',
  'Climbers who train together every week.',
  'Route notes live in scattered chats and get lost before the next session.',
  'One place both partners trust between sessions.',
  'Log a route, review last week, plan the next session.',
  'Two people, one shared log, no accounts to manage.',
  'Both partners open it before every session.',
  'Whether a session can be shared beyond the pair.',
].map((value, i) => ({ value, status: 'confirmed', source: i % 3 === 1 ? 'by you' : 'by Product Pal' }));

/** The brief folio: header, rosette, eight lines, stage bar. */
export const briefFolio = (x, y, w, h, lines, o = {}) => {
  const parts = [rect(x, y, w, h, { fill: 'url(#g-panel)' }), line(x + w - 0.5, y, x + w - 0.5, y + h, { stroke: C.line }), rect(x + w - 1, y, 1, h, { fill: C.rim })];
  parts.push(arenaHeader(x + 32, y + 28, { step: 0, title: o.title ?? 'Shape the idea', subtitle: 'The eight lines every later step is built from.' }));
  const states = lines.map((l) => (l.pending ? 'active' : l.status));
  const written = lines.filter((l) => l.value && l.status !== 'open').length;
  parts.push(rosette(x + w - 64, y + 66, 34, states, { count: written }));
  parts.push(overline(x + w - 64, y + 120, 'written', { anchor: 'middle', fill: C.ink3, size: 9.5 }));
  parts.push(line(x + 32, y + 138.5, x + w - 32, y + 138.5, { stroke: C.line }));
  let cy = y + 150;
  const bottom = y + h - 64 - 8;
  const rows = [];
  lines.forEach((l, i) => {
    const row = briefLine(x + 16, cy, w - 32, { index: ROMAN_LOWER[i], label: LABELS[i], ...l, hover: o.hover === i, editing: o.editing === i });
    rows.push(row.svg);
    cy += row.h + 2;
  });
  parts.push(g({ 'clip-path': undefined }, rows));
  if (cy > bottom) parts.push(rect(x, bottom - 40, w - 1, 48, { fill: 'url(#g-fade-pal)' }));
  parts.push(stageBar(x, y + h - 64, w - 1, o.stage ?? {}));
  return g({}, parts);
};

/** Pal on the stage: header, context, conversation column, composer. */
const palStage = (x, y, w, h, o = {}) => {
  const parts = [];
  const colW = 620;
  const cx = x + (w - colW) / 2;
  parts.push(palHeader(x + 28, y, w - 56, { status: o.status ?? 'ready', activity: o.activity, arena: 'Plan', collapse: false, bleed: 28 }));
  parts.push(contextLine(x + 28, y + 90, w, o.context ?? [{ icon: 'scroll-text', label: 'Grounded in the brief', strong: true }, { label: '5 of 8 written' }, { label: 'working revision 7' }]));
  parts.push(line(x + 28, y + 106.5, x + w - 28, y + 106.5, { stroke: C.line }));
  if (o.body) parts.push(o.body(cx, y + 134, colW));
  parts.push(rect(x, y + h - 170, w, 40, { fill: 'url(#g-fade-down)' }));
  parts.push(composer(cx, y + h - 132, colW, o.composer ?? {}));
  return g({}, parts);
};

/* ----------------------------------------------------------------- boards */
const fresh = () =>
  studio({
    active: 0,
    frontier: 0,
    projectName: 'Untitled project',
    header: { untitled: true },
    palMode: 'stage',
    palWidth: PAL_W,
    artifact: (x, y, w, h) => briefFolio(x, y, w, h, Array(8).fill({ status: 'open' }), { stage: { status: '0 of 8 written', statusMark: 'open', secondary: [{ label: 'Review plan' }], primary: { label: 'Start Structure', state: 'disabled' } } }),
    pal: (x, y, w, h) =>
      palStage(x, y, w, h, {
        context: [{ icon: 'scroll-text', label: 'Grounded in the brief', strong: true }, { label: 'Nothing written yet' }],
        body: (cx, cy, cw) =>
          emptyConversation(cx, cy + 56, cw, {
            title: 'Start with the idea.',
            body: 'Describe what you want to make, in your own words. Product Pal writes it into the brief; you can edit, reject or reopen any line.',
            prompts: ['It’s an app for…', 'The people I’m making this for are…', 'The problem I want to solve is…'],
          }),
        composer: { placeholder: 'Describe what you want to make…' },
      }),
  });

const conversation = () =>
  studio({
    active: 0,
    frontier: 0,
    projectName: 'A calm journal for home gardeners.',
    palMode: 'stage',
    palWidth: PAL_W,
    artifact: (x, y, w, h) => briefFolio(x, y, w, h, GARDEN, { stage: { status: '3 open · 1 rejected · 1 reopened', statusMark: 'unresolved', secondary: [{ label: 'Review plan' }], primary: { label: 'Start Structure', state: 'disabled' } } }),
    pal: (x, y, w, h) =>
      palStage(x, y, w, h, {
        status: 'thinking',
        activity: 'Writing the problem line',
        body: (cx, cy, cw) => {
          const parts = [];
          let yy = cy;
          const u1 = userMessage(cx, yy, cw, 'It’s a journal for home gardeners. They forget what they planted, where, and when.');
          parts.push(u1.svg);
          yy += u1.h + 22;
          const m1 = palMessage(cx, yy, cw, {
            time: '2 min ago',
            blocks: ['That gives me the direction. I’ve written it as your first line — edit it if it doesn’t sound like you.'],
          });
          parts.push(m1.svg);
          yy += m1.h + 18;
          const u2 = userMessage(cx, yy, cw, 'Vegetables mostly — balconies and small plots.');
          parts.push(u2.svg);
          yy += u2.h + 22;
          const m2 = palMessage(cx, yy, cw, {
            streaming: true,
            tools: [
              { label: 'Inspected the brief', state: 'done', detail: 'inspect_workspace' },
              { label: 'Updated primary user', state: 'done', detail: 'brainstorm_update' },
              { label: 'Writing the problem', state: 'running', detail: 'brainstorm_update' },
            ],
            toolsTitle: 'Work · 2 of 3',
            blocks: ['I’ve written the primary user and I’m drafting the problem from what you said. Two answers would sharpen the value:', { list: ['Is it for one gardener, or a household sharing a plot?', 'Should it remind people what to do this week, or only record what happened?'] }],
          });
          parts.push(m2.svg);
          return g({}, parts);
        },
        composer: { state: 'working', workingLabel: 'Writing the problem line…' },
      }),
  });

const editing = () =>
  studio({
    active: 0,
    frontier: 0,
    projectName: 'A calm journal for home gardeners.',
    palMode: 'stage',
    palWidth: PAL_W,
    artifact: (x, y, w, h) =>
      briefFolio(
        x,
        y,
        w,
        h,
        GARDEN.map((l, i) => (i === 3 ? { value: 'One place that remembers the garden, so this season builds on the last', status: 'open' } : i === 2 ? { ...l, pending: false } : l)),
        { editing: 3, stage: { status: '3 open · 1 rejected · 1 reopened', statusMark: 'unresolved', secondary: [{ label: 'Review plan' }], primary: { label: 'Start Structure', state: 'disabled' } } },
      ),
    pal: (x, y, w, h) =>
      palStage(x, y, w, h, {
        context: [{ icon: 'scroll-text', label: 'Grounded in the brief', strong: true }, { label: 'You are editing Value proposition' }],
        body: (cx, cy, cw) => {
          const parts = [];
          let yy = cy;
          const m = palMessage(cx, yy, cw, {
            time: 'just now',
            tools: [{ label: 'Updated problem', state: 'done', detail: 'brainstorm_update', expanded: true, technical: 'brainstorm_update', technicalDetail: 'problem · r7' }],
            toolsTitle: 'Work · 1 of 1',
            blocks: ['The problem line is written. While you shape the value proposition, here is one way to say it — use it only if it fits:', { quote: 'One place that remembers the garden, so each season starts from the last one.' }],
          });
          parts.push(m.svg);
          return g({}, parts);
        },
        composer: {},
      }),
  });

const review = () =>
  studio({
    active: 0,
    frontier: 0,
    projectName: 'A shared route log for climbing partners.',
    pal: (x, y, w, h) =>
      g(
        {},
        palHeader(x + 20, y, w - 40, { status: 'ready', arena: 'Plan' }),
        contextLine(x + 20, y + 90, w, [{ icon: 'scroll-text', label: 'Reviewing the plan', strong: true }, { label: '8 of 8 written' }]),
        line(x + 20, y + 106.5, x + w - 20, y + 106.5, { stroke: C.line }),
        palMessage(x + 20, y + 130, w - 40, { time: 'just now', blocks: ['Every line is written. Saving the plan makes it the input for Structure — you can reopen it later, and nothing downstream changes until you do.'] }).svg,
        composer(x + 20, y + h - 128, w - 40, { placeholder: 'Ask about the plan…' }),
      ),
    artifact: (x, y, w, h) => {
      const parts = [];
      parts.push(rect(x, y, w, h, { fill: 'url(#g-spot)' }));
      const sx = x + 48;
      const sy = y + 36;
      const sw = w - 96;
      const sh = h - 36 - 96;
      // The spread: two facing pages.
      parts.push(plane(sx, sy, sw, sh, { level: 3, r: 18, fill: 'url(#g-raised)', stroke: C.line2 }));
      parts.push(line(sx + sw / 2, sy + 24, sx + sw / 2, sy + sh - 24, { stroke: C.line2 }));
      parts.push(rect(sx + sw / 2 - 18, sy, 36, sh, { fill: 'url(#g-halo)', opacity: 0.25 }));
      const lx = sx + 40;
      const pw = sw / 2 - 80;
      parts.push(overline(lx, sy + 48, 'Review · step I of V'));
      parts.push(text(lx, sy + 88, 'What we know', { font: 'serif', size: 30, fill: C.ink, ls: -0.3 }));
      parts.push(t(lx, sy + 114, 'This is the plan every later step will use.', 'small', { fill: C.ink3 }));
      let yy = sy + 150;
      ROUTE_LOG.forEach((l, i) => {
        parts.push(overline(lx, yy, `${ROMAN_LOWER[i]}  ${LABELS[i]}`, { fill: C.ink3, size: 9.5 }));
        const v = p(lx, yy + 22, l.value, 'body', { font: 'serif', size: 16, width: pw, lh: 21 });
        parts.push(v.svg);
        yy += 22 + v.height + 12;
      });
      const rx = sx + sw / 2 + 40;
      parts.push(overline(rx, sy + 48, 'Still to decide'));
      parts.push(text(rx, sy + 88, 'Open questions', { font: 'serif', size: 30, fill: C.ink, ls: -0.3 }));
      parts.push(t(rx, sy + 114, 'Carried forward as unresolved — not as decisions.', 'small', { fill: C.ink3 }));
      ['Whether a session can be shared beyond the pair.', 'How long a route stays in the log after it is sent.'].forEach((item, i) => {
        parts.push(mark(rx + 7, sy + 160 + i * 52, 'unresolved', 6));
        parts.push(p(rx + 24, sy + 165 + i * 52, item, 'body', { font: 'serif', size: 16, width: pw - 24, lh: 21 }).svg);
      });
      parts.push(line(rx, sy + 300.5, rx + pw, sy + 300.5, { stroke: C.line }));
      parts.push(overline(rx, sy + 332, 'When you save'));
      [['scroll-text', 'The plan becomes revision 9 — an accepted snapshot.'], ['workflow', 'Start Structure unlocks and derives parts from it.'], ['undo-2', 'You can reopen the plan; later steps will say so.']].forEach(([ic, str], i) => {
        parts.push(rect(rx, sy + 352 + i * 40, 28, 28, { r: 8, fill: C.plane4, stroke: C.line }), icon(ic, rx + 7, sy + 359 + i * 40, 14, { stroke: C.ink2 }), t(rx + 40, sy + 371 + i * 40, str, 'small', { fill: C.ink2 }));
      });
      parts.push(button(sx + sw - 40, sy + sh - 64, 'Save plan', { kind: 'primary', size: 'lg', icon: 'check', anchor: 'end' }));
      parts.push(button(sx + sw - 40 - 140, sy + sh - 64, 'Back to the brief', { kind: 'quiet', size: 'lg', icon: 'arrow-left', anchor: 'end' }));
      parts.push(stageBar(x, y + h - 64, w, { status: 'Reviewing · nothing is saved until you confirm', statusMark: 'unresolved' }));
      return g({}, parts);
    },
  });

const saved = () =>
  studio({
    active: 0,
    frontier: 1,
    projectName: 'A shared route log for climbing partners.',
    palMode: 'stage',
    palWidth: PAL_W,
    artifact: (x, y, w, h) => briefFolio(x, y, w, h, ROUTE_LOG, { stage: { status: 'Plan saved', statusMark: 'confirmed', revision: 'r9', primary: { label: 'Start Structure' } } }),
    pal: (x, y, w, h) =>
      palStage(x, y, w, h, {
        context: [{ icon: 'scroll-text', label: 'Grounded in the saved plan', strong: true }, { label: '8 of 8 written' }, { label: 'revision 9' }],
        body: (cx, cy, cw) => {
          const parts = [];
          let yy = cy;
          const u = userMessage(cx, yy, cw, 'That reads right. Save it.');
          parts.push(u.svg);
          yy += u.h + 22;
          parts.push(
            palMessage(cx, yy, cw, {
              time: 'just now',
              blocks: ['Your plan is saved as revision 9. When you start Structure I’ll derive the first parts and connections from it — nothing is created until you ask.'],
            }).svg,
          );
          return g({}, parts);
        },
      }),
    overlay: (body) => g({}, body, tooltip(BRIEF_W - 24 - 72, H - 64 - 40, 'Derives the first parts from your plan'), toast(BRIEF_W + PAL_W / 2, 68, 'Plan saved · Structure is open')),
  });

export const PLAN_BOARDS = [
  { file: '40-plan-fresh', group: 'I · Plan', title: 'Plan · fresh project', width: W, height: H, render: fresh },
  { file: '41-plan-conversation', group: 'I · Plan', title: 'Plan · Product Pal writing the brief', width: W, height: H, render: conversation },
  { file: '42-plan-edit-line', group: 'I · Plan', title: 'Plan · editing a line by hand', width: W, height: H, render: editing },
  { file: '43-plan-review', group: 'I · Plan', title: 'Plan · review spread', width: W, height: H, render: review },
  { file: '44-plan-saved', group: 'I · Plan', title: 'Plan · saved, Structure unlocked', width: W, height: H, render: saved },
];

export { H };
