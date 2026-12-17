/** Presentation frame shared by the foundation and component sheets. */
import { C } from './tokens.mjs';
import { ground, overline, p, t } from './base.mjs';
import { g, line, rect, text } from './svg.mjs';

export const sheet = (w, h, { kicker, title, intro, index }) =>
  g(
    {},
    ground(w, h),
    overline(64, 72, kicker, { fill: C.ink3 }),
    t(64, 124, title, 'display', { size: 46 }),
    intro ? p(64, 160, intro, 'body', { width: 940, fill: C.ink3, lh: 22 }).svg : '',
    index ? text(w - 64, 124, index, { font: 'serif', size: 46, fill: C.ink4, anchor: 'end', weight: 400 }) : '',
    line(64, 208, w - 64, 208, { stroke: C.line2 }),
  );

/** A titled section inside a sheet. Returns svg; content starts at y + 44. */
export const section = (x, y, w, title, note) =>
  g(
    {},
    t(x, y + 18, title, 'subheading', { size: 21 }),
    note ? t(x + w, y + 17, note, 'caption', { fill: C.ink3, anchor: 'end' }) : '',
    line(x, y + 30, x + w, y + 30, { stroke: C.line }),
  );

/** Small caption under a specimen. */
export const caption = (x, y, str, o = {}) => t(x, y, str, 'caption', { fill: C.ink3, ...o });

/** Annotation: a thin leader line with a mono label, for spec callouts. */
export const note = (x1, y1, x2, y2, label, o = {}) =>
  g(
    {},
    line(x1, y1, x2, y2, { stroke: C.ink4, dash: '2 3' }),
    rect(x2 - 2, y2 - 2, 4, 4, { fill: C.ink3, r: 2 }),
    text(o.anchor === 'end' ? x2 - 8 : x2 + 8, y2 + 4, label, { font: 'mono', size: 10.5, fill: C.ink3, anchor: o.anchor }),
  );
