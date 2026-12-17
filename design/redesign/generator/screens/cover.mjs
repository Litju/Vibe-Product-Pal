/** Cover and interaction flows. */
import { C } from '../lib/tokens.mjs';
import { button, chip, ground, mark, orbit, overline, p, plane, spinner, t, well } from '../lib/base.mjs';
import { caption, section, sheet } from '../lib/board.mjs';
import { alert, brandMark, stepper } from '../lib/nav.mjs';
import { rosette, systemNode } from '../lib/artifacts.mjs';
import { composer, proposalCard, workLog } from '../lib/pal.mjs';
import { circle, g, line, path, rect, spans, text } from '../lib/svg.mjs';
import { icon } from '../lib/icons.mjs';

const W = 1600;

const cover = () => {
  const H = 1000;
  const parts = [ground(W, H), rect(700, -100, 1100, 1100, { fill: 'url(#g-spot)' })];
  parts.push(brandMark(96, 96, 44));
  parts.push(overline(160, 124, 'VibeProductPal · redesign'));
  parts.push(text(92, 300, 'Atelier', { font: 'serif', size: 148, weight: 400, fill: C.ink, ls: -3 }));
  parts.push(text(100, 352, 'A workshop for turning one idea into a working app.', { font: 'serif', italic: true, size: 26, fill: C.ink2 }));
  parts.push(p(100, 404, 'A full redesign of every screen, component and state — monochrome, lit like a chiaroscuro drawing, divided by the golden section, and honest about who changed what.', 'body', { width: 560, fill: C.ink3, lh: 24, size: 15 }).svg);
  const principles = [
    ['I', 'Light is hierarchy', 'Planes rise toward the lamp; shallows sink away from it. Depth replaces borders.'],
    ['II', 'One hue', 'A warm umber stepped only in lightness. Meaning lives in shape, weight and position.'],
    ['III', 'Proportion', 'The golden split in Plan, the margin afterwards, an 8-point grid beneath everything.'],
    ['IV', 'Propose, then apply', 'Product Pal’s changes arrive hatched and inert until a person applies them.'],
    ['V', 'One step at a time', 'Explicit progression through five numbered steps; reopening is always possible and always visible.'],
  ];
  principles.forEach(([n, ti, body], i) => {
    const y = 520 + i * 78;
    parts.push(text(100, y + 20, n, { font: 'serif', size: 22, weight: 500, fill: C.ink3 }));
    parts.push(text(160, y + 18, ti, { size: 15, weight: 600, fill: C.ink }));
    parts.push(p(160, y + 42, body, 'small', { width: 480, fill: C.ink3, lh: 19 }).svg);
  });
  // Emblem
  const ex = 1150;
  const ey = 420;
  parts.push(rosette(ex, ey, 220, ['confirmed', 'confirmed', 'confirmed', 'confirmed', 'confirmed', 'unresolved', 'open', 'open'], { label: false, inner: 0.9 }));
  parts.push(circle(ex, ey, 150, { stroke: C.line2 }), circle(ex, ey, 96, { stroke: C.line }));
  parts.push(orbit(ex, ey, 60, { ring: C.line3, dot: 7, slow: true }));
  parts.push(stepper(ex, 770, 2, 3, {}));
  parts.push(t(ex, 820, 'Plan  ·  Structure  ·  Design  ·  Preview  ·  Export', 'small', { fill: C.ink4, anchor: 'middle' }));
  parts.push(line(100, 930.5, W - 100, 930.5, { stroke: C.line }));
  parts.push(spans(100, 962, [['Foundations · components · entry · projects · the five steps · responsive', { fill: C.ink2, weight: 600 }], ['  —  every board is a standalone SVG with its fonts embedded', { fill: C.ink4 }]], { size: 12.5 }));
  return parts.join('');
};

const arrow = (x1, y, x2) => g({}, line(x1, y, x2 - 2, y, { stroke: C.ink3, dash: '2 4' }), path(`M${x2 - 7} ${y - 4}L${x2 - 1} ${y}L${x2 - 7} ${y + 4}`, { stroke: C.ink3 }));

const flows = () => {
  const parts = [sheet(W, 1460, { kicker: 'Atelier · Foundations', title: 'Interaction & iteration.', intro: 'The product is a loop, not a funnel: you ask, Product Pal proposes, you decide; a step is accepted and the next opens; any step can be reopened, and everything after it says so. These are the moments the motion exists to explain.', index: '06' })];
  // 1. proposal lifecycle
  parts.push(section(64, 248, W - 128, 'The proposal lifecycle', 'Nothing Product Pal does is real until you apply it'));
  const fw = 268;
  const fy = 304;
  const frames = [
    ['1', 'You ask', (x, y) => composer(x, y, fw, { value: 'Add an Auth part so only the pair can write', state: 'typing', h: 100 })],
    ['2', 'Pal works', (x, y) => g({}, rect(x, y, fw, 140, { r: 14, fill: C.plane, stroke: C.line }), workLog(x + 8, y + 14, fw - 16, [{ label: 'Read the structure', state: 'done' }, { label: 'Composing', state: 'running' }]).svg)],
    ['3', 'It is proposed', (x, y) => g({}, well(x, y, fw, 140, { pattern: 'p-dots' }), systemNode(x + 30, y + 33, { kind: 'Auth', name: 'Pair sign-in', tech: 'passkey', state: 'proposed', w: 208 }))],
    ['4', 'You apply', (x, y) => g({}, rect(x, y, fw, 140, { r: 14, fill: C.plane, stroke: C.line }), button(x + 24, y + 30, 'Apply change', { kind: 'primary', icon: 'check', state: 'pressed' }), button(x + 24, y + 80, 'Keep reviewing', { kind: 'quiet' }))],
    ['5', 'It becomes real', (x, y) => g({}, well(x, y, fw, 140, { pattern: 'p-dots' }), systemNode(x + 30, y + 33, { kind: 'Auth', name: 'Pair sign-in', tech: 'passkey', state: 'selected', w: 208 }), chip(x + fw - 14, y + 12, 'r13', { anchor: 'end', kind: 'solid', mark: 'confirmed' }))],
  ];
  frames.forEach(([n, label, draw], i) => {
    const x = 64 + i * (fw + 30);
    parts.push(draw(x, fy));
    parts.push(text(x, fy + 172, n, { font: 'serif', size: 18, fill: C.ink3 }), t(x + 22, fy + 171, label, 'ui', { fill: C.ink }));
    if (i < 4) parts.push(arrow(x + fw + 4, fy + 70, x + fw + 28));
  });
  parts.push(caption(64, fy + 200, 'Motion: the ghost fades in over 240ms; on apply it fills, the dashed rule becomes solid, and the revision chip settles — one continuous 360ms glide, so the eye sees the same thing become real.'));

  // 2. progression
  parts.push(section(64, 560, W - 128, 'Progression', 'Accepting a step draws the rule forward'));
  const sy = 640;
  [[0, 0, 'Plan is the frontier. Start Structure is disabled until all eight lines are sealed.'], [0, 0, 'You save the plan — the stage bar confirms “Plan saved · r9”.'], [1, 1, 'The rule from I to II draws in 360ms; II lifts into light. Structure opens.']].forEach(([a, f, note], i) => {
    const x = 64 + i * 500;
    parts.push(plane(x, sy - 34, 476, 120, { level: 1, r: 14, fill: C.plane }));
    parts.push(stepper(x + 20, sy, a, i === 1 ? 0 : f, { anchor: 'start', connector: 14, activeOnly: true }));
    if (i === 1) parts.push(g({}, rect(x + 20, sy + 20, 150, 26, { r: 13, fill: C.plane4 }), mark(x + 36, sy + 33, 'confirmed', 5), text(x + 48, sy + 37, 'Plan saved · r9', { size: 11.5, weight: 500, fill: C.ink })));
    if (i === 2) parts.push(rect(x + 20 + 34, sy - 1, 34, 2, { fill: C.vellum, filter: 'url(#glow)' }));
    parts.push(p(x + 20, sy + 60, note, 'small', { width: 436, fill: C.ink2, lh: 18 }).svg);
    if (i < 2) parts.push(arrow(x + 480, sy + 26, x + 498));
  });

  // 3. iteration
  parts.push(section(64, 780, W - 128, 'Iteration', 'Reopen anything — later steps tell the truth about it'));
  const iy = 836;
  parts.push(plane(64, iy, 476, 190, { level: 1, r: 14, fill: C.plane }));
  parts.push(overline(84, iy + 30, 'I · Plan'));
  parts.push(mark(92, iy + 58, 'unresolved', 7), text(110, iy + 63, 'Open decisions — reopened', { size: 13.5, weight: 600, fill: C.ink }));
  parts.push(p(110, iy + 86, 'Whether a session can be shared beyond the pair.', 'body', { font: 'serif', size: 16, width: 400, fill: C.ink2, lh: 21 }).svg);
  parts.push(button(84, iy + 130, 'Review and save plan', { kind: 'primary', size: 'sm' }));
  parts.push(arrow(544, iy + 95, 566));
  parts.push(alert(570, iy, 476, { title: 'The plan changed after Structure was saved', body: 'Structure still reflects revision 9. Review it, or ask Product Pal what the change affects.', tone: 'notice', action: 'Review' }));
  parts.push(arrow(1050, iy + 95, 1072));
  parts.push(plane(1076, iy, 460, 190, { level: 1, r: 14, fill: C.plane }));
  parts.push(overline(1096, iy + 30, 'V · Export readiness'));
  [['confirmed', 'Every step is saved'], ['unresolved', 'A step changed after it was saved'], ['open', 'Check the files again']].forEach(([m, s], i) => parts.push(mark(1104, iy + 62 + i * 36, m, 7), text(1122, iy + 67 + i * 36, s, { size: 13, weight: i === 1 ? 600 : 400, fill: i === 1 ? C.ink : C.ink2 })));
  parts.push(caption(64, iy + 222, 'Downstream steps are never silently rewritten. They say which revision they were built from, and Export refuses until everything is current again.'));

  // 4. motion
  parts.push(section(64, 1100, W - 128, 'Motion, frame by frame', 'Sfumato: soft in, softer out'));
  const my = 1160;
  [['Arena enters', 'opacity 0 → 1 · y 8 → 0 · 240ms'], ['Pal folds', 'width 384 → 56 · 360ms glide'], ['Card lifts', 'y 0 → −3 · shadow deepens · 240ms'], ['Selection', 'halo 0 → 1 · ring 1.5px · 160ms']].forEach(([ti, spec], i) => {
    const x = 64 + i * 372;
    parts.push(well(x, my, 352, 150, { r: 14 }));
    [0.25, 0.6, 1].forEach((a, k) => {
      const bx = x + 24 + k * 108;
      if (i === 0) parts.push(rect(bx, my + 40 + (1 - a) * 8, 90, 70, { r: 10, fill: 'url(#g-raised)', stroke: C.line2, opacity: a }));
      if (i === 1) parts.push(rect(bx + (1 - a) * 0, my + 30, 90 * (1.2 - a * 0.8) + 10, 90, { r: 10, fill: C.plane3, stroke: C.line2 }));
      if (i === 2) parts.push(rect(bx, my + 44 - a * 4, 90, 66, { r: 10, fill: 'url(#g-raised)', stroke: a === 1 ? C.line3 : C.line2, filter: a === 1 ? 'url(#sh-float)' : 'url(#sh-soft)' }));
      if (i === 3) parts.push(g({}, a === 1 ? rect(bx - 4, my + 36, 98, 78, { r: 14, fill: 'url(#g-halo)' }) : '', rect(bx, my + 40, 90, 70, { r: 10, fill: 'url(#g-raised)', stroke: a === 1 ? C.vellum : C.line2, sw: a === 1 ? 1.5 : 1, opacity: 0.5 + a / 2 })));
    });
    parts.push(t(x, my + 180, ti, 'ui', { fill: C.ink }), text(x, my + 200, spec, { font: 'mono', size: 10.5, fill: C.ink3 }));
  });
  parts.push(caption(64, my + 240, 'With prefers-reduced-motion every one of these becomes an instant cross-fade; the orbit stands still and the caret stops blinking.'));
  return parts.join('');
};

export const COVER_BOARDS = [
  { file: '00-cover', group: 'Atelier', title: 'Cover · the design thesis', width: W, height: 1000, render: cover },
  { file: '06-foundations-interaction', group: 'Foundations', title: 'Interaction & iteration', width: W, height: 1460, render: flows },
];

export { spinner, icon };
