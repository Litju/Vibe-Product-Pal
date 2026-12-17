/**
 * Base components: surfaces, type, buttons, form controls, chips and marks.
 */
import { C, T } from './tokens.mjs';
import { CARET, circle, el, fit, g, line, measure, para, path, rect, spans, text, wrap } from './svg.mjs';
import { icon } from './icons.mjs';

/* ------------------------------------------------------------ type helpers */
export const t = (x, y, str, style = 'body', o = {}) => text(x, y, str, { ...T[style], ...o });
export const tw = (str, style = 'body', o = {}) => measure(o.upper || T[style].upper ? String(str).toUpperCase() : str, { ...T[style], ...o });
export const p = (x, y, str, style = 'body', o = {}) => para(x, y, str, { ...T[style], ...o });
export const overline = (x, y, str, o = {}) => t(x, y, str, 'overline', { fill: C.ink3, ...o });

/* ---------------------------------------------------------------- surfaces */
export const ground = (w, h, o = {}) =>
  [
    rect(0, 0, w, h, { fill: C.ground }),
    o.lamp === false ? '' : rect(0, 0, w, h, { fill: 'url(#g-lamp)' }),
    o.grain === false ? '' : rect(0, 0, w, h, { fill: '#000', filter: 'url(#grain)', opacity: 0.05 }),
  ].join('');

/** A raised plane: gradient body, rim highlight along the top, soft shadow. */
export const plane = (x, y, w, h, o = {}) => {
  const r = o.r ?? 14;
  const level = o.level ?? 1;
  const fill = o.fill ?? (level >= 3 ? 'url(#g-float)' : level === 2 ? 'url(#g-raised)' : C.plane2);
  const filter = o.shadow === false ? undefined : level >= 4 ? 'url(#sh-modal)' : level === 3 ? 'url(#sh-float)' : level === 2 ? 'url(#sh-raised)' : 'url(#sh-soft)';
  return g(
    { class: o.cls },
    rect(x, y, w, h, { r, fill, filter, cls: 'bg', stroke: o.stroke ?? C.line, sw: 1 }),
    o.rim === false ? '' : path(`M${x + r} ${y + 0.5}H${x + w - r}`, { stroke: C.rim, sw: 1 }),
  );
};

/** A shallow: recessed well. Darker than ground, inner shadow, lit lower rim. */
export const well = (x, y, w, h, o = {}) => {
  const r = o.r ?? 14;
  return g(
    {},
    rect(x, y, w, h, { r, fill: o.fill ?? 'url(#g-well)', filter: 'url(#inset)', stroke: 'rgba(0,0,0,0.6)' }),
    o.pattern ? rect(x, y, w, h, { r, fill: `url(#${o.pattern})` }) : '',
    path(`M${x + r} ${y + h - 0.5}H${x + w - r}`, { stroke: 'rgba(255,244,228,0.045)', sw: 1 }),
  );
};

export const hairline = (x1, y1, x2, y2, strong = false) =>
  line(x1, y1, x2, y2, { stroke: strong ? C.line2 : C.line });

/* ----------------------------------------------------------------- buttons */
const SIZES = {
  sm: { h: 30, px: 11, font: 12.5, icon: 14, gap: 6, r: 8 },
  md: { h: 36, px: 14, font: 13, icon: 15, gap: 8, r: 10 },
  lg: { h: 44, px: 18, font: 14, icon: 16, gap: 9, r: 12 },
};

export const buttonWidth = (label, o = {}) => {
  const s = SIZES[o.size ?? 'md'];
  const weight = (o.kind ?? 'secondary') === 'primary' ? 600 : 500;
  const lw = label ? measure(label, { size: s.font, weight }) : 0;
  const icons = (o.icon || o.state === 'loading' ? 1 : 0) + (o.iconRight ? 1 : 0);
  return o.width ?? Math.round(lw + s.px * 2 + icons * (s.icon + (label ? s.gap : 0)));
};

/**
 * button(x, y, label, { kind: primary|secondary|quiet|danger, size, icon, iconRight,
 *   state: default|hover|pressed|focus|disabled|loading, anchor: 'end' })
 */
export const button = (x, y, label, o = {}) => {
  const kind = o.kind ?? 'secondary';
  const size = o.size ?? 'md';
  const s = SIZES[size];
  const state = o.state ?? 'default';
  const w = buttonWidth(label, o);
  const bx = o.anchor === 'end' ? x - w : o.anchor === 'middle' ? x - w / 2 : x;
  const by = y + (state === 'pressed' ? 1 : 0);
  const weight = kind === 'primary' ? 600 : 500;
  const ink = kind === 'primary' ? C.accentInk : kind === 'quiet' ? C.ink2 : C.ink;
  const bgFill = {
    primary: state === 'hover' ? C.vellumHi : state === 'pressed' ? C.vellumLo : 'url(#g-primary)',
    secondary: state === 'hover' ? C.plane4 : state === 'pressed' ? C.plane5 : C.plane3,
    quiet: state === 'hover' ? C.plane3 : state === 'pressed' ? C.plane4 : C.plane3,
    danger: state === 'hover' ? C.plane3 : state === 'pressed' ? C.plane4 : C.plane3,
  }[kind];
  const bgOpacity = (kind === 'quiet' || kind === 'danger') && !['hover', 'pressed'].includes(state) ? 0 : undefined;
  const parts = [];
  if (state === 'focus') parts.push(rect(bx - 3, by - 3, w + 6, s.h + 6, { r: s.r + 3, stroke: C.vellum, sw: 1.5, so: 0.9 }));
  parts.push(
    rect(bx, by, w, s.h, {
      r: s.r,
      fill: bgFill,
      fo: bgOpacity,
      stroke: kind === 'secondary' ? C.line2 : kind === 'danger' ? 'rgba(236,228,216,0.34)' : kind === 'primary' ? 'rgba(255,255,255,0.35)' : undefined,
      filter: kind === 'primary' && state !== 'pressed' ? 'url(#sh-soft)' : undefined,
      cls: 'bg',
    }),
  );
  if (kind === 'danger') parts.push(rect(bx + 2.5, by + 2.5, w - 5, s.h - 5, { r: s.r - 2.5, stroke: 'rgba(236,228,216,0.16)' }));
  if (kind === 'secondary' && state !== 'pressed') parts.push(path(`M${bx + s.r} ${by + 0.5}H${bx + w - s.r}`, { stroke: C.rim }));
  let cx = bx + s.px;
  const iy = by + (s.h - s.icon) / 2;
  const lead = state === 'loading' ? 'loader-circle' : o.icon;
  if (lead) {
    parts.push(
      state === 'loading'
        ? g({ class: 'spin' }, rect(cx, iy, s.icon, s.icon, { fill: 'none' }), icon(lead, cx, iy, s.icon, { stroke: ink }))
        : icon(lead, cx, iy, s.icon, { stroke: ink, sw: kind === 'primary' ? 1.75 : 1.5 }),
    );
    cx += s.icon + (label ? s.gap : 0);
  }
  if (label) {
    parts.push(text(o.width ? bx + (w - (measure(label, { size: s.font, weight }) + (lead ? s.icon + s.gap : 0) + (o.iconRight ? s.icon + s.gap : 0))) / 2 + (lead ? s.icon + s.gap : 0) : cx, by + s.h / 2 + s.font * 0.36, label, { size: s.font, weight, fill: ink }));
    cx += measure(label, { size: s.font, weight }) + s.gap;
  }
  if (o.iconRight) parts.push(icon(o.iconRight, o.width ? bx + w - s.px - s.icon : cx, iy, s.icon, { stroke: ink, sw: kind === 'primary' ? 1.75 : 1.5 }));
  return g({ class: `btn btn-${kind}`, opacity: state === 'disabled' ? 0.36 : undefined }, parts);
};

/** Square icon-only button. kind: ghost | raised | solid */
export const iconButton = (x, y, name, o = {}) => {
  const size = o.size ?? 32;
  const kind = o.kind ?? 'ghost';
  const state = o.state ?? 'default';
  const is = o.iconSize ?? (size >= 36 ? 17 : size >= 30 ? 16 : 14);
  const fill = kind === 'solid' ? 'url(#g-primary)' : state === 'hover' || state === 'active' ? C.plane4 : kind === 'raised' ? C.plane3 : C.plane3;
  const fo = kind === 'ghost' && !['hover', 'active'].includes(state) ? 0 : undefined;
  return g(
    { class: 'btn btn-icon', opacity: state === 'disabled' ? 0.36 : undefined },
    state === 'focus' ? rect(x - 3, y - 3, size + 6, size + 6, { r: (o.r ?? 8) + 3, stroke: C.vellum, sw: 1.5 }) : '',
    rect(x, y, size, size, { r: o.r ?? (o.round ? size / 2 : 8), fill, fo, stroke: kind === 'raised' ? C.line2 : kind === 'solid' ? 'rgba(255,255,255,0.35)' : undefined, filter: kind === 'solid' ? 'url(#sh-soft)' : undefined, cls: 'bg' }),
    icon(name, x + (size - is) / 2, y + (size - is) / 2, is, { stroke: kind === 'solid' ? C.accentInk : state === 'active' ? C.ink : (o.stroke ?? C.ink2), sw: kind === 'solid' ? 1.9 : 1.5 }),
  );
};

/* ---------------------------------------------------------------- controls */
export const fieldLabel = (x, y, str, o = {}) => t(x, y, str, 'small', { weight: 500, fill: C.ink2, ...o });

/**
 * input(x, y, w, { label, value, placeholder, hint, error, state: default|focus|disabled,
 *   icon, lines, h, mono, suffix, chevron })
 * (x, y) is the top of the label when a label is given, else the top of the box.
 */
export const input = (x, y, w, o = {}) => {
  const parts = [];
  let by = y;
  if (o.label) {
    parts.push(fieldLabel(x, y + 12, o.label));
    by = y + 22;
  }
  const lines = o.lines ?? 1;
  const h = o.h ?? (lines > 1 ? 14 + lines * 20 : 36);
  const state = o.state ?? 'default';
  if (state === 'focus') parts.push(rect(x - 3, by - 3, w + 6, h + 6, { r: 11, fill: C.vellum, fo: 0.07, stroke: C.vellum, so: 0.28, sw: 1 }));
  parts.push(
    rect(x, by, w, h, {
      r: 8,
      fill: 'url(#g-well)',
      filter: 'url(#inset)',
      stroke: state === 'focus' ? C.vellum : o.error ? C.ink2 : C.line2,
      so: state === 'focus' ? 0.85 : undefined,
      sw: o.error ? 1.25 : 1,
      dash: o.error ? '3 2' : undefined,
    }),
  );
  let tx = x + 12;
  if (o.icon) {
    parts.push(icon(o.icon, x + 11, by + (Math.min(h, 36) - 15) / 2, 15, { stroke: C.ink3 }));
    tx = x + 34;
  }
  const style = o.mono ? { font: 'mono', size: 12.5 } : { font: 'sans', size: 13.5 };
  const right = (o.chevron ? 30 : 12) + (o.suffix ? measure(o.suffix, { size: 12 }) + 8 : 0);
  const avail = w - (tx - x) - right;
  if (lines > 1) {
    const content = o.value ?? o.placeholder ?? '';
    parts.push(para(tx, by + 22, content, { ...style, width: avail, lh: 20, fill: o.value ? C.ink : C.ink3, maxLines: lines }).svg);
  } else {
    const content = o.value ?? o.placeholder ?? '';
    const shown = fit(content, avail, style);
    if (state === 'focus' && o.caret !== false && o.value) parts.push(spans(tx, by + h / 2 + 4.7, [[shown, {}], [CARET[0], { ...CARET[1], size: style.size + 2 }]], { ...style, fill: C.ink }));
    else parts.push(text(tx, by + h / 2 + 4.7, shown, { ...style, fill: o.value ? C.ink : C.ink3 }));
    if (state === 'focus' && o.caret !== false && !o.value) parts.push(rect(tx, by + 10, 1.5, h - 20, { fill: C.vellum, cls: 'caret' }));
  }
  if (o.suffix) parts.push(text(x + w - (o.chevron ? 30 : 12), by + h / 2 + 4.3, o.suffix, { size: 12, fill: C.ink3, anchor: 'end' }));
  if (o.chevron) parts.push(icon('chevron-down', x + w - 26, by + (h - 15) / 2, 15, { stroke: C.ink3 }));
  if (o.kbd) parts.push(kbd(x + w - 10, by + (h - 20) / 2, o.kbd, { anchor: 'end' }));
  if (o.hint || o.error) {
    const msg = o.error ?? o.hint;
    if (o.error) parts.push(icon('circle-alert', x, by + h + 8, 14, { stroke: C.ink }));
    parts.push(t(x + (o.error ? 20 : 0), by + h + 19, msg, 'caption', { fill: o.error ? C.ink : C.ink3 }));
  }
  return g({ opacity: state === 'disabled' ? 0.4 : undefined }, parts);
};

export const kbd = (x, y, str, o = {}) => {
  const w = Math.max(20, measure(str, { font: 'mono', size: 10.5 }) + 10);
  const bx = o.anchor === 'end' ? x - w : x;
  return g({}, rect(bx, y, w, 20, { r: 5, fill: C.plane3, stroke: C.line2 }), path(`M${bx + 4} ${y + 19.5}H${bx + w - 4}`, { stroke: 'rgba(0,0,0,0.5)' }), text(bx + w / 2, y + 13.6, str, { font: 'mono', size: 10.5, fill: C.ink2, anchor: 'middle' }));
};

export const checkbox = (x, y, checked, label, o = {}) =>
  g(
    { class: 'hit' },
    checked
      ? g({}, rect(x, y, 16, 16, { r: 4.5, fill: 'url(#g-primary)' }), path(`M${x + 4} ${y + 8.3}l2.6 2.6 5.2-5.6`, { stroke: C.accentInk, sw: 1.8 }))
      : rect(x + 0.5, y + 0.5, 15, 15, { r: 4.5, fill: C.well, stroke: C.line3 }),
    o.state === 'focus' ? rect(x - 3, y - 3, 22, 22, { r: 7, stroke: C.vellum, sw: 1.5 }) : '',
    label ? t(x + 26, y + 12.5, label, 'body', { size: 13.5, fill: C.ink }) : '',
  );

export const radio = (x, y, on, label) =>
  g({ class: 'hit' }, circle(x + 8, y + 8, 7.5, { fill: C.well, stroke: on ? C.vellum : C.line3 }), on ? circle(x + 8, y + 8, 3.6, { fill: C.vellum }) : '', label ? t(x + 26, y + 12.5, label, 'body', { size: 13.5 }) : '');

export const toggle = (x, y, on, label, o = {}) =>
  g(
    { class: 'hit' },
    rect(x, y, 34, 20, { r: 10, fill: on ? 'url(#g-primary)' : C.well, stroke: on ? undefined : C.line3, filter: on ? undefined : 'url(#inset)' }),
    circle(on ? x + 24 : x + 10, y + 10, 7, { fill: on ? C.accentInk : C.ink3, filter: 'url(#sh-soft)' }),
    label ? t(x + 46, y + 14.5, label, 'body', { size: 13.5, fill: o.fill ?? C.ink }) : '',
  );

/** segmented(x, y, ['Preview','Code'], activeIndex, { w, size, icons }) */
export const segmented = (x, y, items, active, o = {}) => {
  const h = o.h ?? 34;
  const font = o.font ?? 12.5;
  const pad = o.pad ?? 14;
  const widths = items.map((item, i) => o.itemW ?? Math.round(measure(item, { size: font, weight: 500 }) + pad * 2 + (o.icons?.[i] ? 20 : 0) + (o.counts?.[i] !== undefined ? measure(String(o.counts[i]), { size: 11 }) + 12 : 0)));
  const total = widths.reduce((a, b) => a + b, 0) + 6;
  const bx = o.anchor === 'end' ? x - total : x;
  const parts = [rect(bx, y, total, h, { r: o.r ?? 10, fill: 'url(#g-well)', filter: 'url(#inset)', stroke: 'rgba(0,0,0,0.5)' })];
  let cx = bx + 3;
  items.forEach((item, i) => {
    const w = widths[i];
    if (i === active) parts.push(rect(cx, y + 3, w, h - 6, { r: (o.r ?? 10) - 3, fill: 'url(#g-float)', stroke: C.line2, filter: 'url(#sh-soft)' }), path(`M${cx + 6} ${y + 3.5}H${cx + w - 6}`, { stroke: C.rim }));
    let tx = cx + pad;
    if (o.icons?.[i]) {
      parts.push(icon(o.icons[i], tx, y + (h - 14) / 2, 14, { stroke: i === active ? C.ink : C.ink3 }));
      tx += 20;
    }
    parts.push(text(tx, y + h / 2 + 4.4, item, { size: font, weight: 500, fill: i === active ? C.ink : C.ink3 }));
    if (o.counts?.[i] !== undefined) parts.push(text(tx + measure(item, { size: font, weight: 500 }) + 7, y + h / 2 + 4, String(o.counts[i]), { size: 11, fill: i === active ? C.ink2 : C.ink4, features: "'tnum'" }));
    cx += w;
  });
  return g({ class: 'hit' }, parts);
};
export const segmentedWidth = (items, o = {}) => items.reduce((a, item, i) => a + (o.itemW ?? Math.round(measure(item, { size: o.font ?? 12.5, weight: 500 }) + (o.pad ?? 14) * 2 + (o.icons?.[i] ? 20 : 0) + (o.counts?.[i] !== undefined ? measure(String(o.counts[i]), { size: 11 }) + 12 : 0))), 0) + 6;

export const slider = (x, y, w, value, o = {}) => {
  const kx = x + w * value;
  return g(
    { class: 'hit' },
    rect(x, y - 1.5, w, 3, { r: 1.5, fill: C.plane6 }),
    rect(x, y - 1.5, w * value, 3, { r: 1.5, fill: C.ink2 }),
    circle(kx, y, 7.5, { fill: 'url(#g-primary)', filter: 'url(#sh-soft)' }),
    o.label ? t(x, y - 14, o.label, 'small', { fill: C.ink2, weight: 500 }) : '',
    o.valueLabel ? t(x + w, y - 14, o.valueLabel, 'monoSmall', { fill: C.ink3, anchor: 'end' }) : '',
  );
};

/** Compact labelled numeric field used in inspectors: "X  48". */
export const numField = (x, y, w, label, value, o = {}) =>
  g(
    {},
    rect(x, y, w, 32, { r: 7, fill: 'url(#g-well)', filter: 'url(#inset)', stroke: o.focus ? C.vellum : C.line2, so: o.focus ? 0.85 : undefined }),
    text(x + 10, y + 20.5, label, { size: 11.5, weight: 500, fill: C.ink3 }),
    text(x + w - 10, y + 20.5, String(value), { font: 'mono', size: 12, fill: C.ink, anchor: 'end' }),
  );

/* ------------------------------------------------------------ chips, marks */
/** chip(x, y, label, { kind: outline|filled|solid|ghost, icon, mark, anchor }) → 22px high */
export const chipWidth = (label, o = {}) => Math.round(measure(label, { size: o.font ?? 11.5, weight: 500 }) + (o.px ?? 9) * 2 + (o.icon || o.mark ? 17 : 0));
export const chip = (x, y, label, o = {}) => {
  const kind = o.kind ?? 'outline';
  const h = o.h ?? 22;
  const w = chipWidth(label, o);
  const bx = o.anchor === 'end' ? x - w : x;
  const ink = kind === 'solid' ? C.accentInk : o.ink ?? (kind === 'ghost' ? C.ink3 : C.ink2);
  const parts = [
    rect(bx, y, w, h, {
      r: h / 2,
      fill: kind === 'solid' ? C.vellum : kind === 'filled' ? C.plane4 : kind === 'ghost' ? 'none' : 'none',
      stroke: kind === 'outline' ? C.line2 : kind === 'ghost' ? undefined : kind === 'filled' ? C.line : undefined,
    }),
  ];
  let tx = bx + (o.px ?? 9);
  if (o.icon) {
    parts.push(icon(o.icon, tx, y + (h - 12) / 2, 12, { stroke: ink, sw: 1.6 }));
    tx += 17;
  } else if (o.mark) {
    parts.push(mark(tx + 5, y + h / 2, o.mark, 4.5, kind === 'solid'));
    tx += 17;
  }
  parts.push(text(tx, y + h / 2 + 4, label, { size: o.font ?? 11.5, weight: 500, fill: ink }));
  return g({}, parts);
};

/**
 * Monochrome semantic marks (shape carries meaning, never hue):
 *   confirmed  ● sealed     written  ◐ half     open  ○ ring
 *   unresolved ◌ dashed     rejected ⊘ slashed  current ◉ ringed
 */
export const mark = (cx, cy, kind, r = 5, onLight = false) => {
  const ink = onLight ? C.accentInk : C.vellum;
  switch (kind) {
    case 'confirmed':
      return g({}, circle(cx, cy, r, { fill: ink }), r >= 5 ? path(`M${cx - r * 0.45} ${cy + 0.1}l${r * 0.3} ${r * 0.32} ${r * 0.6}-${r * 0.68}`, { stroke: onLight ? C.vellum : C.accentInk, sw: Math.max(1.2, r * 0.26) }) : '');
    case 'written':
      return g({}, circle(cx, cy, r - 0.5, { stroke: C.ink2, sw: 1.1 }), path(`M${cx} ${cy - r + 0.5}A${r - 0.5} ${r - 0.5} 0 0 1 ${cx} ${cy + r - 0.5}Z`, { fill: C.ink2 }));
    case 'unresolved':
      return circle(cx, cy, r - 0.5, { stroke: C.ink2, sw: 1.1, dash: '2 1.6' });
    case 'rejected':
      return g({}, circle(cx, cy, r - 0.5, { stroke: C.ink3, sw: 1.1 }), line(cx - r * 0.62, cy + r * 0.62, cx + r * 0.62, cy - r * 0.62, { stroke: C.ink3, sw: 1.1 }));
    case 'current':
      return g({}, circle(cx, cy, r + 2.5, { stroke: C.vellum, sw: 1, opacity: 0.45 }), circle(cx, cy, r - 1, { fill: C.vellum }));
    case 'dot':
      return circle(cx, cy, r * 0.6, { fill: C.ink2 });
    case 'open':
    default:
      return circle(cx, cy, r - 0.5, { stroke: C.ink4, sw: 1.1 });
  }
};

/** Animated orbit — the Product Pal / loading glyph. */
export const orbit = (cx, cy, r, o = {}) =>
  g(
    {},
    circle(cx, cy, r, { stroke: o.ring ?? C.line3, sw: o.sw ?? 1 }),
    circle(cx, cy, r * 0.34, { fill: o.core ?? C.ink2 }),
    g({ class: o.animate === false ? undefined : o.slow ? 'orbit-slow' : 'orbit' }, circle(cx, cy, r, { fill: 'none', stroke: 'none' }), circle(cx + r * 0.7071, cy - r * 0.7071, o.dot ?? Math.max(1.6, r * 0.22), { fill: C.vellum })),
  );

export const spinner = (x, y, size = 14, stroke = C.ink2) => g({ class: 'spin' }, rect(x, y, size, size, { fill: 'none' }), icon('loader-circle', x, y, size, { stroke }));

/** Roman numerals for the five steps. */
export const ROMAN = ['I', 'II', 'III', 'IV', 'V'];

export { el, g, rect, path, circle, line, text, measure, fit, icon };
