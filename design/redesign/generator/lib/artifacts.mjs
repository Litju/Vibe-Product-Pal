/**
 * Artifact components: the brief, the structure canvas, the design editor,
 * the code workbench, export manifest and project cards.
 */
import { C } from './tokens.mjs';
import { button, chip, iconButton, mark, overline, p, plane, spinner, t, tw, well, ROMAN } from './base.mjs';
import { CARET, circle, fit, g, line, measure, path, rect, spans, text, wrap } from './svg.mjs';
import { icon } from './icons.mjs';

/* ----------------------------------------------------------------- rosette */
/** Eight segments — one per brief line — filled as lines are sealed. */
export const rosette = (cx, cy, r, states, o = {}) => {
  const parts = [];
  const n = states.length;
  const gap = 0.09;
  const inner = r * (o.inner ?? 0.64);
  states.forEach((state, i) => {
    const a0 = -Math.PI / 2 + (i / n) * Math.PI * 2 + gap / 2;
    const a1 = -Math.PI / 2 + ((i + 1) / n) * Math.PI * 2 - gap / 2;
    const pt = (rad, a) => `${(cx + rad * Math.cos(a)).toFixed(2)} ${(cy + rad * Math.sin(a)).toFixed(2)}`;
    const d = `M${pt(r, a0)}A${r} ${r} 0 0 1 ${pt(r, a1)}L${pt(inner, a1)}A${inner} ${inner} 0 0 0 ${pt(inner, a0)}Z`;
    if (state === 'confirmed') parts.push(path(d, { fill: C.vellum }));
    else if (state === 'written') parts.push(path(d, { fill: C.ink3, fo: 0.55, stroke: C.ink3, sw: 0.8 }));
    else if (state === 'rejected') parts.push(path(d, { fill: 'url(#p-hatch-strong)', stroke: C.ink4, sw: 0.8 }));
    else if (state === 'active') parts.push(path(d, { fill: 'none', stroke: C.vellum, sw: 1.2, dash: '2 2' }));
    else parts.push(path(d, { fill: 'none', stroke: C.ink4, sw: 0.9 }));
  });
  if (o.label !== false) {
    const sealed = o.count ?? states.filter((s) => s === 'confirmed').length;
    parts.push(text(cx, cy + (o.sub === false ? r * 0.18 : r * 0.06), String(sealed), { font: 'serif', size: r * 0.62, weight: 500, fill: C.ink, anchor: 'middle' }));
    if (o.sub !== false) parts.push(text(cx, cy + r * 0.4, `of ${n}`, { size: Math.max(9, r * 0.2), fill: C.ink3, anchor: 'middle' }));
  }
  return g({}, parts);
};

/* -------------------------------------------------------------- brief line */
/**
 * briefLine(x, y, w, { index, label, value, status, hover, editing, pending, source })
 * status: confirmed | written | unresolved | open | rejected. Returns { svg, h }.
 */
export const briefLine = (x, y, w, o = {}) => {
  const parts = [];
  const status = o.status ?? (o.value ? 'confirmed' : 'open');
  const valueW = w - 64 - (o.hover ? 96 : 0);
  const hasValue = Boolean(o.value);
  let h;
  if (o.editing) {
    const lines = 3;
    h = 40 + 14 + lines * 22 + 56;
  } else {
    const v = hasValue ? p(0, 0, o.value, 'body', { font: 'serif', size: 17.5, width: valueW, lh: 25 }) : { height: 25 };
    h = 28 + v.height + 18;
  }
  parts.push(rect(x, y, w, h, { r: 12, fill: o.editing ? C.plane2 : o.hover ? C.plane2 : C.plane2, fo: o.editing || o.hover ? 1 : 0, stroke: o.editing ? C.line2 : undefined, cls: 'bg' }));
  if (o.editing) parts.push(path(`M${x + 12} ${y + 0.5}H${x + w - 12}`, { stroke: C.rim }));
  parts.push(mark(x + 22, y + 24, status === 'written' ? 'written' : status, 6));
  parts.push(overline(x + 40, y + 28, `${o.index ?? ''}  ${o.label}`, { fill: status === 'open' ? C.ink4 : C.ink3 }));
  if (o.pending) parts.push(spinner(x + w - 30, y + 17, 13, C.ink2), text(x + w - 36, y + 28, 'Saving…', { font: 'serif', italic: true, size: 13, fill: C.ink2, anchor: 'end' }));
  else if (o.source) parts.push(text(x + w - 16, y + 28, o.source, { font: 'serif', italic: true, size: 13, fill: C.ink3, anchor: 'end' }));
  if (o.editing) {
    parts.push(rect(x + 40 - 3, y + 42 - 3, w - 56 + 6, 14 + 3 * 22 + 6, { r: 11, fill: C.vellum, fo: 0.05, stroke: C.vellum, so: 0.25 }));
    parts.push(rect(x + 40, y + 42, w - 56, 14 + 3 * 22, { r: 8, fill: 'url(#g-well)', filter: 'url(#inset)', stroke: C.vellum, so: 0.8 }));
    const lines = wrap(o.value ?? '', w - 96, { font: 'serif', size: 17.5 });
    lines.forEach((ln, i) => parts.push(i === lines.length - 1 ? spans(x + 52, y + 42 + 25 + i * 22, [[ln, {}], CARET], { font: 'serif', size: 17.5, fill: C.ink }) : text(x + 52, y + 42 + 25 + i * 22, ln, { font: 'serif', size: 17.5, fill: C.ink })));
    const by = y + 42 + 14 + 3 * 22 + 12;
    parts.push(button(x + 40, by, 'Save and confirm', { kind: 'primary', size: 'sm', icon: 'check' }));
    parts.push(button(x + 40 + 146, by, 'Cancel', { kind: 'quiet', size: 'sm' }));
  } else if (hasValue) {
    const v = p(x + 40, y + 54, o.value, 'body', { font: 'serif', size: 17.5, width: valueW, lh: 25, fill: status === 'rejected' ? C.ink3 : C.ink });
    parts.push(v.svg);
    if (status === 'rejected') parts.push(line(x + 40, y + 48, x + 40 + Math.min(valueW, measure(o.value, { font: 'serif', size: 17.5 })), y + 48, { stroke: C.ink3 }));
  } else {
    parts.push(text(x + 40, y + 54, o.placeholder ?? 'Not written yet', { font: 'serif', italic: true, size: 17, fill: C.ink4 }));
  }
  if (o.hover && !o.editing) {
    const ax = x + w - 12;
    const acts = hasValue ? [['pen-line', 'Edit'], status === 'rejected' ? ['undo-2', 'Reopen'] : ['x', 'Reject'], ...(status === 'confirmed' ? [['undo-2', 'Reopen']] : [])] : [['pen-line', 'Write']];
    acts.reverse().forEach(([ic, label], i) => parts.push(iconButton(ax - (i + 1) * 34, y + 34, ic, { size: 30, kind: 'raised' })));
    if (o.tooltip) parts.push(o.tooltip);
  }
  return { svg: g({ class: 'row' }, parts), h };
};

/* --------------------------------------------------------- structure canvas */
export const KIND_ICONS = {
  Client: 'monitor-smartphone',
  Service: 'server-cog',
  API: 'plug',
  Database: 'database',
  Auth: 'key-round',
  Worker: 'cpu',
  Queue: 'list-ordered',
  Storage: 'hard-drive',
  ExternalService: 'globe',
  Boundary: 'square-dashed',
};

export const NODE_W = 208;
export const NODE_H = 74;

/** A part on the structure canvas. state: default | selected | dimmed | proposed | hover */
export const systemNode = (x, y, o = {}) => {
  const state = o.state ?? 'default';
  const w = o.w ?? NODE_W;
  const h = NODE_H;
  const parts = [];
  if (state === 'selected') parts.push(rect(x - 4, y - 4, w + 8, h + 8, { r: 16, fill: 'url(#g-halo)' }));
  if (state === 'proposed') {
    parts.push(rect(x, y, w, h, { r: 12, fill: 'url(#p-hatch)' }), rect(x + 0.5, y + 0.5, w - 1, h - 1, { r: 12, fill: C.plane, fo: 0.55, stroke: C.ink2, dash: '4 3' }));
  } else {
    parts.push(rect(x, y, w, h, { r: 12, fill: state === 'hover' ? 'url(#g-float)' : 'url(#g-raised)', stroke: state === 'selected' ? C.vellum : state === 'hover' ? C.line3 : C.line2, sw: state === 'selected' ? 1.5 : 1, filter: 'url(#sh-raised)', cls: 'bg' }));
    parts.push(path(`M${x + 12} ${y + 0.5}H${x + w - 12}`, { stroke: C.rim }));
  }
  parts.push(rect(x + 12, y + 12, 28, 28, { r: 8, fill: C.plane4, stroke: C.line }));
  parts.push(icon(KIND_ICONS[o.kind ?? 'Service'], x + 18, y + 18, 16, { stroke: C.ink }));
  parts.push(overline(x + 50, y + 23, o.kind === 'ExternalService' ? 'External' : o.kind, { fill: C.ink3, size: 9.5 }));
  parts.push(text(x + 50, y + 40, fit(o.name, w - 62, { size: 13.5, weight: 600 }), { size: 13.5, weight: 600, fill: C.ink }));
  parts.push(line(x + 12, y + 51.5, x + w - 12, y + 51.5, { stroke: C.line }));
  parts.push(text(x + 12, y + 66, fit(o.tech ?? '', w - 24, { font: 'mono', size: 10.5 }), { font: 'mono', size: 10.5, fill: C.ink3 }));
  if (o.links !== undefined) parts.push(text(x + w - 12, y + 66, `${o.links} link${o.links === 1 ? '' : 's'}`, { size: 10.5, fill: C.ink4, anchor: 'end' }));
  // ports
  parts.push(circle(x, y + 26, 4.5, { fill: C.ground, stroke: state === 'selected' ? C.vellum : C.ink3, sw: 1.2 }));
  parts.push(circle(x + w, y + 26, 4.5, { fill: C.ground, stroke: state === 'selected' ? C.vellum : C.ink3, sw: 1.2 }));
  return g({ class: 'card', opacity: state === 'dimmed' ? 0.32 : undefined }, parts);
};

/** Edge between the right port of a and left port of b (or any two points). */
export const edge = (x1, y1, x2, y2, o = {}) => {
  const dir = x2 >= x1 ? 1 : -1;
  const dx = Math.max(40, Math.abs(x2 - x1) * 0.5) * dir;
  const d = `M${x1} ${y1}C${x1 + dx} ${y1} ${x2 - dx} ${y2} ${x2} ${y2}`;
  const parts = [path(d, { stroke: o.active ? C.ink2 : o.proposed ? C.ink3 : C.ink3, sw: o.active ? 1.6 : 1.2, dash: o.proposed ? '4 3' : undefined, opacity: o.dimmed ? 0.25 : undefined })];
  parts.push(path(`M${x2 - 7 * dir} ${y2 - 4}L${x2 - dir} ${y2}L${x2 - 7 * dir} ${y2 + 4}`, { stroke: o.active ? C.ink2 : C.ink3, sw: 1.2, opacity: o.dimmed ? 0.25 : undefined }));
  if (o.label) {
    const mx = (x1 + x2) / 2 + (o.labelDx ?? 0);
    const my = (y1 + y2) / 2 + (o.labelDy ?? 0);
    const lw = measure(o.label, { font: 'mono', size: 10 }) + 14;
    parts.push(g({ opacity: o.dimmed ? 0.25 : undefined }, rect(mx - lw / 2, my - 10, lw, 20, { r: 10, fill: C.plane3, stroke: C.line2 }), text(mx, my + 3.5, o.label, { font: 'mono', size: 10, fill: C.ink2, anchor: 'middle' })));
  }
  return g({}, parts);
};

/** Vertical zoom stack, bottom-left of a canvas well. */
export const zoomControls = (x, y, o = {}) =>
  g(
    {},
    plane(x, y, 36, 110, { level: 3, r: 10, fill: 'url(#g-float)', stroke: C.line2 }),
    iconButton(x + 3, y + 3, 'plus', { size: 30 }),
    iconButton(x + 3, y + 39, 'minus', { size: 30 }),
    line(x + 8, y + 73.5, x + 28, y + 73.5, { stroke: C.line }),
    iconButton(x + 3, y + 77, 'scan', { size: 30 }),
    o.percent ? text(x + 18, y + 128, o.percent, { font: 'mono', size: 10.5, fill: C.ink3, anchor: 'middle' }) : '',
  );

/** Floating palette. items: [{icon, label, active}] */
export const floatingToolbar = (cx, y, items, o = {}) => {
  const itemW = o.labels ? null : 36;
  const widths = items.map((it) => (it.separator ? 13 : it.text ? measure(it.text, { size: 12, weight: 500 }) + 22 : o.labels ? measure(it.label, { size: 12, weight: 500 }) + 40 : itemW));
  const lead = o.title ? measure(o.title, { size: 10.5, weight: 600, ls: 1.3 }) + 28 : 0;
  const w = widths.reduce((a, b) => a + b, 0) + 12 + lead;
  const x = cx - w / 2;
  const parts = [plane(x, y, w, 46, { level: 3, r: 14, fill: 'url(#g-float)', stroke: C.line2 })];
  let ix = x + 6;
  if (o.title) {
    parts.push(overline(ix + 10, y + 27, o.title, { fill: C.ink3 }));
    ix += lead;
  }
  items.forEach((it, i) => {
    const iw = widths[i];
    if (it.separator) {
      parts.push(line(ix + 6.5, y + 12, ix + 6.5, y + 34, { stroke: C.line2 }));
    } else if (it.text) {
      parts.push(g({ class: 'btn btn-quiet', opacity: it.disabled ? 0.36 : undefined }, rect(ix, y + 6, iw, 34, { r: 9, fill: it.active ? C.plane5 : C.plane4, fo: it.active ? 1 : 0, cls: 'bg' }), text(ix + 11, y + 27, it.text, { size: 12, weight: 500, fill: C.ink2 })));
    } else {
      parts.push(g({ class: 'btn btn-icon', opacity: it.disabled ? 0.36 : undefined }, rect(ix, y + 6, iw, 34, { r: 9, fill: it.active ? C.plane5 : C.plane4, fo: it.active ? 1 : 0, stroke: it.active ? C.line3 : undefined, cls: 'bg' }), icon(it.icon, ix + (o.labels ? 11 : (iw - 16) / 2), y + 15, 16, { stroke: it.active ? C.ink : C.ink2 }), o.labels ? text(ix + 33, y + 27, it.label, { size: 12, weight: 500, fill: C.ink2 }) : ''));
    }
    ix += iw;
  });
  return { svg: g({}, parts), w };
};

/* ---------------------------------------------------------- inspector bits */
export const inspectorHeading = (x, y, w, kicker, titleStr, o = {}) =>
  g(
    {},
    overline(x, y + 12, kicker),
    titleStr ? text(x, y + 38, fit(titleStr, w - 40, { font: 'serif', size: 20, weight: 500 }), { font: 'serif', size: 20, weight: 500, fill: C.ink }) : '',
    o.close ? iconButton(x + w - 28, y + 2, 'x', { size: 28 }) : '',
  );

export const inspectorGroup = (x, y, w, label, o = {}) =>
  g({}, line(x, y + 0.5, x + w, y + 0.5, { stroke: C.line }), overline(x, y + 24, label, { fill: C.ink3 }), o.collapsed !== undefined ? icon(o.collapsed ? 'chevron-down' : 'chevron-up', x + w - 14, y + 13, 14, { stroke: C.ink4 }) : '');

/* ------------------------------------------------------------ design editor */
export const DESIGN_ICONS = {
  Screen: 'app-window',
  Frame: 'frame',
  Container: 'layout-panel-top',
  Text: 'type',
  Button: 'rectangle-horizontal',
  Input: 'text-cursor-input',
  Image: 'image',
  Card: 'square-stack',
  Navigation: 'panel-top',
};

/** layerRow(x, y, w, { kind, label, depth, selected, hidden, locked, hover, expanded }) → 30px */
export const layerRow = (x, y, w, o = {}) => {
  const indent = (o.depth ?? 0) * 14;
  const parts = [];
  if (o.selected) parts.push(rect(x, y, w, 30, { r: 7, fill: C.plane5 }), rect(x, y + 7, 2, 16, { r: 1, fill: C.vellum }));
  else parts.push(rect(x, y, w, 30, { r: 7, fill: C.plane3, fo: o.hover ? 1 : 0, cls: 'bg' }));
  if (o.expanded !== undefined) parts.push(icon(o.expanded ? 'chevron-down' : 'chevron-right', x + 6 + indent, y + 9, 12, { stroke: C.ink4 }));
  parts.push(icon(DESIGN_ICONS[o.kind] ?? 'square', x + 22 + indent, y + 8, 14, { stroke: o.hidden ? C.ink4 : o.selected ? C.ink : C.ink3 }));
  parts.push(text(x + 44 + indent, y + 19.5, fit(o.label, w - 80 - indent, { size: 12.5, weight: o.selected ? 600 : 400 }), { size: 12.5, weight: o.selected ? 600 : 400, fill: o.hidden ? C.ink4 : o.selected ? C.ink : C.ink2 }));
  if (o.locked) parts.push(icon('lock', x + w - 22, y + 8, 13, { stroke: C.ink3 }));
  if (o.hidden) parts.push(icon('eye-off', x + w - 22, y + 8, 13, { stroke: C.ink3 }));
  if (o.hover && !o.locked && !o.hidden) parts.push(icon('eye', x + w - 40, y + 8, 13, { stroke: C.ink3 }), icon('lock-open', x + w - 22, y + 8, 13, { stroke: C.ink3 }));
  return g({ class: 'row' }, parts);
};

/** Selection frame with eight handles and a size tag. */
export const selection = (x, y, w, h, o = {}) => {
  const parts = [rect(x - 0.5, y - 0.5, w + 1, h + 1, { stroke: C.vellum, sw: 1.25 })];
  const hs = [[x, y], [x + w / 2, y], [x + w, y], [x, y + h / 2], [x + w, y + h / 2], [x, y + h], [x + w / 2, y + h], [x + w, y + h]];
  hs.forEach(([hx, hy]) => parts.push(rect(hx - 3.5, hy - 3.5, 7, 7, { r: 1.5, fill: C.ground, stroke: C.vellum, sw: 1.25 })));
  if (o.size) {
    const tw2 = measure(o.size, { font: 'mono', size: 10 }) + 12;
    parts.push(rect(x + w / 2 - tw2 / 2, y + h + 8, tw2, 18, { r: 5, fill: C.vellum }), text(x + w / 2, y + h + 20.5, o.size, { font: 'mono', size: 10, fill: C.accentInk, anchor: 'middle', weight: 500 }));
  }
  if (o.label) parts.push(text(x, y - 8, o.label, { size: 10.5, weight: 600, fill: C.vellum }));
  return g({}, parts);
};

/**
 * The seeded "route log" screen, drawn as the person's own design (its
 * colours are theirs, not Atelier's). s = scale.
 */
export const routeLogScreen = (x, y, s, o = {}) => {
  const S = (v) => v * s;
  const parts = [];
  parts.push(rect(x, y, S(1024), S(768), { r: S(6), fill: '#0d0f11' }));
  parts.push(rect(x + S(16), y + S(16), S(240), S(736), { r: S(10), fill: '#121417' }));
  parts.push(text(x + S(36), y + S(52), 'A shared route log', { size: S(15), weight: 700, fill: '#e7e9ea' }));
  parts.push(text(x + S(36), y + S(72), 'for climbing partners.', { size: S(15), weight: 700, fill: '#e7e9ea' }));
  parts.push(text(x + S(36), y + S(100), 'Workspace', { size: S(12), fill: '#9aa0a6' }));
  ['Routes', 'Last week', 'Next session'].forEach((item, i) => {
    if (i === 0) parts.push(rect(x + S(28), y + S(128 + i * 40), S(216), S(32), { r: S(6), fill: '#1b1e22' }));
    parts.push(text(x + S(44), y + S(149 + i * 40), item, { size: S(13), fill: i === 0 ? '#e7e9ea' : '#9aa0a6' }));
  });
  parts.push(rect(x + S(272), y + S(16), S(736), S(736), { r: S(10), fill: '#121417' }));
  parts.push(text(x + S(320), y + S(80), 'OVERVIEW', { size: S(11), weight: 700, fill: '#9aa0a6', ls: S(1.2) }));
  parts.push(text(x + S(320), y + S(128), 'One place both partners', { size: S(30), weight: 700, fill: '#e7e9ea' }));
  parts.push(text(x + S(320), y + S(166), 'trust between sessions.', { size: S(30), weight: 700, fill: '#e7e9ea' }));
  parts.push(text(x + S(320), y + S(212), 'Log a route, review last week, plan the next session.', { size: S(14), fill: '#9aa0a6' }));
  parts.push(rect(x + S(320), y + S(250), S(180), S(44), { r: S(8), fill: '#e7e9ea' }));
  parts.push(text(x + S(410), y + S(277), 'Log a route', { size: S(14), weight: 600, fill: '#0d0f11', anchor: 'middle' }));
  parts.push(rect(x + S(320), y + S(330), S(640), S(180), { r: S(10), fill: '#1b1e22' }));
  parts.push(text(x + S(344), y + S(368), 'Last session', { size: S(16), weight: 700, fill: '#e7e9ea' }));
  parts.push(text(x + S(344), y + S(394), '6 routes · 2 projects sent · Thursday', { size: S(13), fill: '#9aa0a6' }));
  [0, 1, 2].forEach((i) => {
    parts.push(rect(x + S(344), y + S(416 + i * 28), S(592), S(20), { r: S(4), fill: '#121417' }));
    parts.push(text(x + S(356), y + S(430 + i * 28), ['Crimp traverse · 6b+', 'Arete problem · 6a', 'Slab project · 7a'][i], { size: S(11.5), fill: '#c4c8cc' }));
  });
  if (o.hitAreas) return { svg: g({}, parts), boxes: { button: [x + S(320), y + S(250), S(180), S(44)], card: [x + S(320), y + S(330), S(640), S(180)], heading: [x + S(320), y + S(100), S(560), S(80)] } };
  return { svg: g({}, parts) };
};

/* ----------------------------------------------------------- code workbench */
const KEYWORDS = new Set(['import', 'from', 'export', 'default', 'function', 'const', 'let', 'return', 'type', 'interface', 'if', 'for', 'of', 'new', 'as', 'null', 'true', 'false', 'continue', 'readonly']);

/** Monochrome highlighter: meaning through weight and lightness. */
export const highlight = (src) => {
  const runs = [];
  const re = /(\/\/.*$)|('[^']*'|"[^"]*"|`[^`]*`)|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_$][\w$]*\b)|(\s+)|([^\s\w])/gmu;
  let m;
  while ((m = re.exec(src)) !== null) {
    const [tok, comment, str, num, ident] = m;
    if (comment) runs.push([tok, { fill: C.ink3 }]);
    else if (str) runs.push([tok, { fill: C.ink2 }]);
    else if (num) runs.push([tok, { fill: C.ink2 }]);
    else if (ident) {
      if (KEYWORDS.has(tok)) runs.push([tok, { fill: C.ink2, weight: 600 }]);
      else if (/^[A-Z]/u.test(tok)) runs.push([tok, { fill: C.vellum, weight: 600 }]);
      else runs.push([tok, { fill: C.ink }]);
    } else runs.push([tok, { fill: C.ink3 }]);
  }
  return runs;
};

/** codeBlock(x, y, w, lines, { start, active, lh, error }) */
export const codeBlock = (x, y, w, lines, o = {}) => {
  const lh = o.lh ?? 21;
  const parts = [];
  lines.forEach((src, i) => {
    const ly = y + i * lh;
    const n = (o.start ?? 1) + i;
    if (o.active === n) parts.push(rect(x, ly, w, lh, { fill: C.plane2 }), rect(x, ly, 2, lh, { fill: C.ink3 }));
    if (o.error === n) parts.push(rect(x, ly, w, lh, { fill: 'url(#p-hatch)' }));
    parts.push(text(x + 34, ly + 14.5, String(n), { font: 'mono', size: 11.5, fill: o.active === n ? C.ink2 : C.ink4, anchor: 'end' }));
    const cw = 0.6 * 12.5;
    if (src.length) parts.push(spans(x + 50, ly + 14.5, highlight(src), { font: 'mono', size: 12.5, textLength: (src.length * cw).toFixed(2) }));
    if (o.error === n && o.squiggle) {
      const [c0, c1] = o.squiggle;
      let d = `M${x + 50 + c0 * cw} ${ly + 18}`;
      for (let sx = 0; sx < (c1 - c0) * cw; sx += 4) d += 'l2 -2l2 2';
      parts.push(path(d, { stroke: C.ink, sw: 1 }));
    }
  });
  return g({}, parts);
};


/** fileRow(x, y, w, { name, kind: folder|file, lang, depth, active, open, changed, issues }) → 28px */
export const fileRow = (x, y, w, o = {}) => {
  const indent = (o.depth ?? 0) * 14;
  const parts = [];
  if (o.active) parts.push(rect(x, y, w, 28, { r: 7, fill: C.plane5 }), rect(x, y + 6, 2, 16, { r: 1, fill: C.vellum }));
  else parts.push(rect(x, y, w, 28, { r: 7, fill: C.plane3, fo: o.hover ? 1 : 0, cls: 'bg' }));
  const ic = o.kind === 'folder' ? (o.open ? 'folder-open' : 'folder') : o.lang === 'json' ? 'file-json' : o.lang === 'css' ? 'hash' : o.lang === 'md' ? 'file-text' : 'file-code';
  if (o.kind === 'folder') parts.push(icon(o.open ? 'chevron-down' : 'chevron-right', x + 6 + indent, y + 8, 12, { stroke: C.ink4 }));
  parts.push(icon(ic, x + 22 + indent, y + 7, 14, { stroke: o.active ? C.ink : C.ink3 }));
  parts.push(text(x + 44 + indent, y + 18.5, o.name, { size: 12.5, weight: o.active ? 600 : 400, fill: o.active ? C.ink : C.ink2 }));
  if (o.changed) parts.push(circle(x + w - 14, y + 14, 3, { fill: C.ink2 }));
  if (o.issues) parts.push(text(x + w - (o.changed ? 26 : 12), y + 18.5, String(o.issues), { size: 11, weight: 600, fill: C.ink, anchor: 'end' }));
  return g({ class: 'row' }, parts);
};

/** Editor tab strip. tabs: [{name, active, changed}] */
export const editorTabs = (x, y, w, tabsList) => {
  const parts = [rect(x, y, w, 38, { fill: C.plane }), line(x, y + 37.5, x + w, y + 37.5, { stroke: C.line })];
  let tx = x;
  tabsList.forEach((tab) => {
    const tw2 = measure(tab.name, { size: 12.5, weight: 500 }) + 60;
    if (tab.active) parts.push(rect(tx, y, tw2, 38, { fill: C.well }), rect(tx, y, tw2, 1.5, { fill: C.vellum }), line(tx + tw2 - 0.5, y, tx + tw2 - 0.5, y + 38, { stroke: C.line }));
    else parts.push(line(tx + tw2 - 0.5, y + 8, tx + tw2 - 0.5, y + 30, { stroke: C.line }));
    parts.push(icon(tab.name.endsWith('.css') ? 'hash' : tab.name.endsWith('.json') ? 'file-json' : 'file-code', tx + 12, y + 12, 14, { stroke: tab.active ? C.ink2 : C.ink4 }));
    parts.push(text(tx + 32, y + 23.5, tab.name, { size: 12.5, weight: 500, fill: tab.active ? C.ink : C.ink3 }));
    if (tab.changed) parts.push(circle(tx + tw2 - 16, y + 19, 3.5, { fill: C.ink2 }));
    else if (tab.active) parts.push(icon('x', tx + tw2 - 22, y + 12, 13, { stroke: C.ink3 }));
    tx += tw2;
  });
  return g({}, parts);
};

/** Browser chrome for the live preview. */
export const browserBar = (x, y, w, o = {}) =>
  g(
    {},
    rect(x, y, w, 44, { fill: C.plane2 }),
    line(x, y + 43.5, x + w, y + 43.5, { stroke: C.line }),
    iconButton(x + 8, y + 7, 'rotate-cw', { size: 30 }),
    rect(x + 46, y + 8, w - 166, 28, { r: 8, fill: C.well, stroke: C.line }),
    icon('lock', x + 56, y + 15, 13, { stroke: C.ink4 }),
    text(x + 76, y + 26, o.address ?? 'preview · route-log · /', { font: 'mono', size: 11.5, fill: C.ink2 }),
    circle(x + w - 98, y + 22, 3.5, { fill: C.vellum, cls: 'breathe' }),
    text(x + w - 88, y + 26, o.live ?? 'Interactive', { size: 12, weight: 500, fill: C.ink2 }),
  );

/** diagnosticRow(x, y, w, { severity, file, line, message, active }) → 34px */
export const diagnosticRow = (x, y, w, o = {}) =>
  g(
    { class: 'row' },
    rect(x, y, w, 34, { r: 7, fill: C.plane3, fo: o.active ? 1 : 0, cls: 'bg' }),
    icon(o.severity === 'error' ? 'circle-x' : 'triangle-alert', x + 10, y + 10, 14, { stroke: o.severity === 'error' ? C.ink : C.ink2 }),
    text(x + 32, y + 21.5, o.severity === 'error' ? 'Error' : 'Warning', { size: 12, weight: 600, fill: C.ink }),
    spans(x + 90, y + 21.5, [[o.file, { fill: C.ink2, font: 'mono', size: 11.5 }], [o.line ? `:${o.line}` : '', { fill: C.ink4, font: 'mono', size: 11.5 }], ['   ' + o.message, { fill: C.ink2 }]], { size: 12.5 }),
  );

/* ------------------------------------------------------------- project card */
/** projectCard(x, y, w, h, { name, description, stage, updated, untitled, hover, menuOpen, archived }) */
export const projectCard = (x, y, w, h, o = {}) => {
  const parts = [];
  const lift = [];
  lift.push(rect(x, y, w, h, { r: 16, fill: o.hover ? 'url(#g-float)' : 'url(#g-raised)', stroke: o.hover ? C.line3 : C.line2, filter: o.hover ? 'url(#sh-float)' : 'url(#sh-raised)', cls: 'bg', opacity: o.archived ? 0.8 : undefined }));
  lift.push(path(`M${x + 16} ${y + 0.5}H${x + w - 16}`, { stroke: C.rim }));
  // journey ticks
  const stage = o.stage ?? 0;
  ROMAN.forEach((n, i) => {
    const tx = x + 22 + i * 30;
    const state = i < stage ? 'accepted' : i === stage ? 'current' : 'locked';
    lift.push(text(tx + 8, y + 34, n, { font: 'serif', size: 12, weight: 600, fill: state === 'current' ? C.ink : state === 'accepted' ? C.ink3 : C.ink4, anchor: 'middle' }));
    lift.push(rect(tx, y + 42, 16, 2, { r: 1, fill: state === 'current' ? C.vellum : state === 'accepted' ? C.ink3 : C.plane5 }));
  });
  lift.push(text(x + 22 + 5 * 30 + 4, y + 34, ['Plan', 'Structure', 'Design', 'Preview', 'Export'][stage], { size: 12, weight: 500, fill: C.ink2 }));
  lift.push(iconButton(x + w - 44, y + 14, 'ellipsis', { size: 30, state: o.menuOpen ? 'active' : 'default' }));
  const nameP = p(x + 22, y + 86, o.name, 'body', { font: 'serif', size: 23, weight: 400, width: w - 44, lh: 28, maxLines: 2, fill: o.untitled ? C.ink3 : C.ink, italic: o.untitled });
  lift.push(nameP.svg);
  if (o.description) lift.push(p(x + 22, y + 86 + nameP.height + 6, o.description, 'small', { width: w - 44, lh: 19, fill: C.ink3, maxLines: 2 }).svg);
  lift.push(line(x + 22, y + h - 48.5, x + w - 22, y + h - 48.5, { stroke: C.line }));
  lift.push(icon(o.archived ? 'archive' : 'history', x + 22, y + h - 32, 13, { stroke: C.ink4 }));
  lift.push(text(x + 42, y + h - 21, o.archived ? `Archived · ${o.updated}` : `Updated ${o.updated}`, { size: 12, fill: C.ink3 }));
  lift.push(g({ opacity: o.hover ? undefined : 0, class: o.hover ? undefined : 'reveal' }, text(x + w - 42, y + h - 21, 'Open', { size: 12.5, weight: 600, fill: C.ink, anchor: 'end' }), icon('arrow-right', x + w - 38, y + h - 33, 15, { stroke: C.ink })));
  parts.push(g({ class: 'lift', transform: o.hover ? 'translate(0 -3)' : undefined }, lift));
  return g({ class: 'card row' }, parts);
};

export { well, plane, chip, mark };
