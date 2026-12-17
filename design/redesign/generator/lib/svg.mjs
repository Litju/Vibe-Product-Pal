/**
 * SVG primitives for the Atelier redesign boards.
 *
 * Every text call is measured against the real font metrics (lib/metrics.json,
 * extracted from the embedded fonts by fonttool.py) and records its glyphs so
 * the build can subset and embed exactly the characters each board uses.
 */
import { readFileSync } from 'node:fs';

const metrics = JSON.parse(readFileSync(new URL('./metrics.json', import.meta.url), 'utf8'));

export const FAMILIES = {
  sans: "Inter, 'Inter Variable', ui-sans-serif, system-ui, sans-serif",
  serif: "'EB Garamond', 'EB Garamond Variable', Garamond, Georgia, serif",
  serifItalic: "'EB Garamond', 'EB Garamond Variable', Garamond, Georgia, serif",
  mono: "'JetBrains Mono', 'JetBrains Mono Variable', ui-monospace, monospace",
};

let doc = null;
const warned = new Set();

export const beginDoc = (name) => {
  doc = {
    name,
    ids: 0,
    glyphs: { sans: new Set(), serif: new Set(), serifItalic: new Set(), mono: new Set() },
  };
};
export const endDoc = () => {
  const finished = doc;
  doc = null;
  return finished;
};
export const uid = (prefix = 'u') => `${prefix}${(doc.ids += 1)}`;

export const esc = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const attrs = (a) =>
  Object.entries(a)
    .filter(([, v]) => v !== undefined && v !== null && v !== false)
    .map(([k, v]) => ` ${k}="${esc(v)}"`)
    .join('');

export const el = (tag, a = {}, ...children) => {
  const inner = children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false);
  return inner.length === 0
    ? `<${tag}${attrs(a)}/>`
    : `<${tag}${attrs(a)}>${inner.join('')}</${tag}>`;
};
export const g = (a, ...children) => el('g', a, ...children);
export const at = (x, y, ...children) => g({ transform: `translate(${x} ${y})` }, ...children);

const fontKey = (font, italic) => (font === 'serif' && italic ? 'serifItalic' : font);
const weightFor = (key, weight) => {
  const available = Object.keys(metrics[key]).map(Number);
  return String(
    available.reduce((best, w) => (Math.abs(w - weight) < Math.abs(best - weight) ? w : best)),
  );
};

/** Width of a string in px, from the font's real advance widths. */
export const measure = (str, o = {}) => {
  const key = fontKey(o.font ?? 'sans', o.italic);
  const table = metrics[key][weightFor(key, o.weight ?? 400)];
  const size = o.size ?? 14;
  let width = 0;
  let count = 0;
  for (const ch of String(str)) {
    const advance = table[ch];
    if (advance === undefined) {
      if (!warned.has(`${key}:${ch}`)) {
        warned.add(`${key}:${ch}`);
        process.stderr.write(`  [glyph] ${key} has no "${ch}" (U+${ch.codePointAt(0).toString(16)})\n`);
      }
      width += 0.6 * size;
    } else width += advance * size;
    count += 1;
  }
  return width + (o.ls ?? 0) * Math.max(0, count - 1);
};

const record = (key, str) => {
  if (doc === null) return;
  for (const ch of String(str)) doc.glyphs[key].add(ch);
};

const textAttrs = (o) => {
  const key = fontKey(o.font ?? 'sans', o.italic);
  return {
    'font-family': FAMILIES[key],
    'font-size': o.size ?? 14,
    'font-weight': o.weight ?? 400,
    'font-style': key === 'serifItalic' ? 'italic' : undefined,
    fill: o.fill ?? '#eee8de',
    'fill-opacity': o.opacity,
    'text-anchor': o.anchor,
    'letter-spacing': o.ls,
    style: (o.features ?? (key === 'mono' ? "'liga' 0, 'calt' 0" : undefined)) === undefined ? undefined : `font-feature-settings:${o.features ?? "'liga' 0, 'calt' 0"}${key === 'mono' ? ';font-variant-ligatures:none' : ''}`,
    class: o.cls,
    'dominant-baseline': o.baseline,
  };
};

/** A single line of text; (x, y) is the baseline origin. */
export const text = (x, y, str, o = {}) => {
  const key = fontKey(o.font ?? 'sans', o.italic);
  const value = o.upper ? String(str).toUpperCase() : String(str);
  record(key, value);
  return el('text', { x, y, ...textAttrs(o) }, esc(value));
};

/** Truncate with an ellipsis so the string fits `width`. */
export const fit = (str, width, o = {}) => {
  const value = String(str);
  if (measure(value, o) <= width) return value;
  let out = value;
  while (out.length > 1 && measure(`${out}…`, o) > width) out = out.slice(0, -1);
  return `${out.trimEnd()}…`;
};

/** Greedy word wrap against real metrics. */
export const wrap = (str, width, o = {}) => {
  const lines = [];
  for (const paragraph of String(str).split('\n')) {
    const words = paragraph.split(' ');
    let line = '';
    for (const word of words) {
      const candidate = line === '' ? word : `${line} ${word}`;
      if (measure(candidate, o) <= width || line === '') line = candidate;
      else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines;
};

/** Wrapped paragraph; returns { svg, height, lines }. */
export const para = (x, y, str, o = {}) => {
  const size = o.size ?? 14;
  const lh = o.lh ?? Math.round(size * 1.5);
  let lines = wrap(str, o.width ?? 320, o);
  if (o.maxLines !== undefined && lines.length > o.maxLines) {
    lines = lines.slice(0, o.maxLines);
    lines[lines.length - 1] = fit(`${lines.at(-1)}…`, o.width ?? 320, o);
  }
  const svg = lines.map((line, i) => text(x, y + i * lh, line, o)).join('');
  return { svg, height: lines.length * lh, lines: lines.length, lastWidth: measure(lines.at(-1) ?? '', o), lastY: y + (lines.length - 1) * lh };
};

export const rect = (x, y, w, h, o = {}) =>
  el('rect', {
    x,
    y,
    width: Math.max(0, w),
    height: Math.max(0, h),
    rx: o.r,
    ry: o.r,
    fill: o.fill ?? 'none',
    'fill-opacity': o.fo,
    stroke: o.stroke,
    'stroke-width': o.stroke === undefined ? undefined : (o.sw ?? 1),
    'stroke-opacity': o.so,
    'stroke-dasharray': o.dash,
    filter: o.filter,
    opacity: o.opacity,
    class: o.cls,
  });

/** A rect whose 1px stroke sits on whole pixels (crisp hairlines). */
export const frame = (x, y, w, h, o = {}) => rect(x + 0.5, y + 0.5, w - 1, h - 1, o);

export const line = (x1, y1, x2, y2, o = {}) =>
  el('line', {
    x1,
    y1,
    x2,
    y2,
    stroke: o.stroke ?? 'rgba(236,228,216,0.08)',
    'stroke-width': o.sw ?? 1,
    'stroke-dasharray': o.dash,
    'stroke-linecap': o.cap,
    opacity: o.opacity,
  });

export const circle = (cx, cy, r, o = {}) =>
  el('circle', {
    cx,
    cy,
    r,
    fill: o.fill ?? 'none',
    'fill-opacity': o.fo,
    stroke: o.stroke,
    'stroke-width': o.stroke === undefined ? undefined : (o.sw ?? 1),
    'stroke-dasharray': o.dash,
    filter: o.filter,
    opacity: o.opacity,
    class: o.cls,
  });

export const path = (d, o = {}) =>
  el('path', {
    d,
    fill: o.fill ?? 'none',
    'fill-opacity': o.fo,
    stroke: o.stroke,
    'stroke-width': o.stroke === undefined ? undefined : (o.sw ?? 1),
    'stroke-linecap': o.cap ?? (o.stroke === undefined ? undefined : 'round'),
    'stroke-linejoin': o.join ?? (o.stroke === undefined ? undefined : 'round'),
    'stroke-dasharray': o.dash,
    opacity: o.opacity,
    filter: o.filter,
    class: o.cls,
    'marker-end': o.markerEnd,
  });

export const title = (str) => el('title', {}, esc(str));
export const desc = (str) => el('desc', {}, esc(str));

/**
 * One line of mixed styles that flows naturally: spans(x, y, [[str, opts], ...], base).
 * Use this for code and any inline run, so no renderer's pixel snapping can
 * make measured segments overlap.
 */
export const spans = (x, y, runs, base = {}) => {
  const baseKey = fontKey(base.font ?? 'sans', base.italic);
  const children = runs.map(([str, o = {}]) => {
    const merged = { ...base, ...o };
    const key = fontKey(merged.font ?? 'sans', merged.italic);
    record(key, str);
    const a = {};
    if (key !== baseKey) {
      a['font-family'] = FAMILIES[key];
      if (key === 'serifItalic') a['font-style'] = 'italic';
    }
    if (o.size !== undefined) a['font-size'] = o.size;
    if (o.weight !== undefined) a['font-weight'] = o.weight;
    if (o.fill !== undefined) a.fill = o.fill;
    if (o.opacity !== undefined) a['fill-opacity'] = o.opacity;
    if (o.dx !== undefined) a.dx = o.dx;
    if (o.decoration !== undefined) a['text-decoration'] = o.decoration;
    if (o.cls !== undefined) a.class = o.cls;
    return el('tspan', a, esc(str));
  });
  const attrsBase = { x, y, ...textAttrs(base) };
  if (base.textLength !== undefined) {
    attrsBase.textLength = base.textLength;
    attrsBase.lengthAdjust = 'spacing';
  }
  return el('text', attrsBase, children);
};

/** Clip children to a rounded rect. */
export const clip = (x, y, w, h, r, ...children) => {
  const id = uid('clip');
  return el('g', {}, el('clipPath', { id }, el('rect', { x, y, width: w, height: h, rx: r, ry: r })), el('g', { 'clip-path': `url(#${id})` }, ...children));
};

/** A text caret that flows after the glyphs it follows (a trailing tspan). */
export const CARET = ['\u2009|', { fill: '#f6f1e7', weight: 300, cls: 'caret-t', font: 'sans' }];
