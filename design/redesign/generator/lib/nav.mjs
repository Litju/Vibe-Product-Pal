/**
 * Navigation & chrome: brand, header, journey stepper, arena header, stage bar,
 * tabs, menus, dialogs, toasts, tooltips.
 */
import { C } from './tokens.mjs';
import { button, buttonWidth, iconButton, mark, orbit, overline, p, plane, spinner, t, tw, ROMAN } from './base.mjs';
import { circle, fit, g, line, measure, path, rect, spans, text } from './svg.mjs';
import { icon } from './icons.mjs';

export const ARENA_LABELS = ['Plan', 'Structure', 'Design', 'Preview', 'Export'];

/* ------------------------------------------------------------------- brand */
/** The mark: a lit tile holding an orbit — the same orbit Product Pal wears. */
export const brandMark = (x, y, size = 28) => {
  const s = size / 28;
  return g(
    { transform: `translate(${x} ${y}) scale(${s})` },
    rect(0, 0, 28, 28, { r: 8, fill: 'url(#g-float)', stroke: C.line2, filter: 'url(#sh-soft)' }),
    path('M8 0.5H20', { stroke: 'rgba(255,244,228,0.12)' }),
    circle(14, 14, 7.5, { stroke: C.vellum, sw: 1.3 }),
    circle(14, 14, 2.6, { fill: C.ink2 }),
    circle(19.3, 8.7, 2, { fill: C.vellum }),
  );
};

export const wordmark = (x, y, o = {}) =>
  spans(x, y, [['Vibe', {}], ['Product', { weight: 500 }], ['Pal', {}]], { font: 'serif', size: o.size ?? 19, fill: C.ink, ls: -0.1 });

export const avatar = (x, y, size, initial, o = {}) =>
  g(
    { class: 'btn' },
    o.ring ? circle(x + size / 2, y + size / 2, size / 2 + 3, { stroke: C.vellum, sw: 1.5 }) : '',
    circle(x + size / 2, y + size / 2, size / 2, { fill: 'url(#g-float)', stroke: C.line2, cls: 'bg' }),
    text(x + size / 2, y + size / 2 + size * 0.19, initial, { font: 'serif', size: size * 0.52, weight: 500, fill: C.ink, anchor: 'middle' }),
  );

/* ----------------------------------------------------------------- stepper */
/**
 * The journey: I Plan — II Structure — III Design — IV Preview — V Export.
 * active = index being viewed; frontier = furthest reachable step.
 * Steps before the frontier are accepted (sealed). Steps after it are locked.
 */
export const stepperWidth = (o = {}) => {
  const gap = o.connector ?? 28;
  let w = 0;
  ARENA_LABELS.forEach((label, i) => {
    const showLabel = !o.compact && (!o.activeOnly || i === o.active);
    w += 24 + (showLabel ? 8 + measure(label, { size: 13, weight: 500 }) : 0);
    if (i < 4) w += gap + 20;
  });
  return w;
};

export const stepper = (cx, cy, active, frontier, o = {}) => {
  const total = stepperWidth({ ...o, active });
  let x = (o.anchor === 'start' ? cx : cx - total / 2);
  const gap = o.connector ?? 28;
  const parts = [];
  ARENA_LABELS.forEach((label, i) => {
    const state = i === active ? 'active' : i < frontier ? 'accepted' : i === frontier ? 'frontier' : 'locked';
    const ccx = x + 12;
    const hovered = o.hover === i;
    const group = [];
    if (state === 'active') group.push(circle(ccx, cy, 22, { fill: 'url(#g-halo)' }));
    if (hovered) group.push(rect(x - 8, cy - 16, 24 + 16 + measure(label, { size: 13, weight: 500 }), 32, { r: 16, fill: C.plane3 }));
    if (state === 'active') group.push(circle(ccx, cy, 12, { fill: 'url(#g-primary)', filter: 'url(#sh-soft)' }));
    else if (state === 'accepted') group.push(circle(ccx, cy, 11.5, { fill: C.plane5, stroke: C.line3 }));
    else if (state === 'frontier') group.push(circle(ccx, cy, 11.5, { fill: C.plane2, stroke: C.ink2, sw: 1.2 }));
    else group.push(circle(ccx, cy, 11.5, { fill: 'none', stroke: C.ink4, sw: 1, dash: '2 2.2' }));
    group.push(text(ccx, cy + 4.4, ROMAN[i], { font: 'serif', size: i >= 2 ? 11.5 : 12.5, weight: 600, fill: state === 'active' ? C.accentInk : state === 'locked' ? C.ink4 : C.ink, anchor: 'middle', ls: -0.2 }));
    if (state === 'accepted') group.push(circle(ccx + 9, cy - 8.5, 4.2, { fill: C.ink2, stroke: C.plane, sw: 1.5 }), path(`M${ccx + 7.1} ${cy - 8.6}l1.3 1.3 2.4-2.6`, { stroke: C.plane, sw: 1.2 }));
    x += 24;
    if (!o.compact && (!o.activeOnly || i === active)) {
      group.push(text(x + 8, cy + 4.6, label, { size: 13, weight: state === 'active' ? 600 : 500, fill: state === 'active' ? C.ink : state === 'locked' ? C.ink4 : C.ink2 }));
      x += 8 + measure(label, { size: 13, weight: 500 });
    }
    parts.push(g({ class: state === 'locked' ? undefined : 'hit' }, group));
    if (i < 4) {
      const lx1 = x + 10;
      const lx2 = x + 10 + gap;
      const solid = i < frontier;
      parts.push(line(lx1, cy, lx2, cy, { stroke: solid ? C.ink3 : C.ink4, sw: solid ? 1.25 : 1, dash: solid ? undefined : '1.5 3' }));
      x = lx2 + 10;
    }
  });
  return g({ 'aria-label': 'Project steps' }, parts);
};

/* ------------------------------------------------------------------ header */
/**
 * appHeader(w, { projectName, active, frontier, palOpen, menuOpen, variant: 'studio'|'projects' })
 */
export const appHeader = (w, o = {}) => {
  const h = 56;
  const parts = [
    rect(0, 0, w, h, { fill: 'url(#g-panel)', filter: 'url(#sh-down)' }),
    line(0, h - 0.5, w, h - 0.5, { stroke: C.line }),
  ];
  parts.push(brandMark(20, 14));
  if (o.variant === 'projects') {
    parts.push(wordmark(60, 34));
  } else {
    parts.push(g({ class: 'hit' }, t(60, 33, 'Projects', 'ui', { fill: C.ink3 })));
    parts.push(icon('chevron-right', 60 + tw('Projects', 'ui') + 6, 21, 14, { stroke: C.ink4 }));
    const nx = 60 + tw('Projects', 'ui') + 26;
    const name = fit(o.projectName ?? 'Untitled project', o.nameWidth ?? 250, { size: 13.5, weight: 500 });
    const nw = measure(name, { size: 13.5, weight: 500 });
    if (o.menuOpen) parts.push(rect(nx - 8, 12, nw + 38, 32, { r: 8, fill: C.plane4 }));
    parts.push(g({ class: 'hit' }, text(nx, 33, name, { size: 13.5, weight: 500, fill: C.ink, italic: o.untitled })));
    parts.push(icon('chevron-down', nx + nw + 6, 21, 14, { stroke: C.ink3 }));
    if (o.active !== undefined) parts.push(stepper(w / 2 + (o.stepperOffset ?? 0), 28, o.active, o.frontier ?? o.active, { hover: o.hoverStep, activeOnly: o.activeOnly, connector: o.connector }));
  }
  let rx = w - 20;
  parts.push(avatar(rx - 30, 13, 30, o.initial ?? 'G', { ring: o.accountFocus }));
  rx -= 30 + 12;
  if (o.variant !== 'projects') {
    parts.push(iconButton(rx - 32, 12, o.palOpen === false ? 'panel-right-open' : 'panel-right', { state: o.palOpen === false ? 'default' : 'active' }));
    rx -= 32 + 8;
  } else if (o.rightAction) parts.push(o.rightAction(rx));
  return g({}, parts);
};

/* ----------------------------------------------------------- arena header */
export const arenaHeader = (x, y, { step, title, subtitle, meta }) =>
  g(
    {},
    overline(x, y + 12, `Step ${ROMAN[step]} of V · ${ARENA_LABELS[step]}`),
    text(x, y + 48, title, { font: 'serif', size: 30, weight: 400, fill: C.ink, ls: -0.3 }),
    subtitle ? t(x, y + 72, subtitle, 'small', { fill: C.ink3 }) : '',
    meta ?? '',
  );

/* --------------------------------------------------------------- stage bar */
/**
 * stageBar(x, y, w, { status, statusMark, revision, secondary: [{label, icon, state}], primary: {label, icon, state} })
 * The single progression bar under every artifact.
 */
export const stageBar = (x, y, w, o = {}) => {
  const h = 64;
  const parts = [rect(x, y, w, h, { fill: C.plane }), line(x, y + 0.5, x + w, y + 0.5, { stroke: C.line })];
  let sx = x + 24;
  if (o.statusMark === 'spinner') parts.push(spinner(sx, y + 25, 14, C.ink2));
  else if (o.statusMark) parts.push(mark(sx + 7, y + 32, o.statusMark, 5));
  if (o.statusMark) sx += 22;
  if (o.status) parts.push(t(sx, y + 36.5, fit(o.status, w * 0.5, { size: 12.5 }), 'small', { fill: C.ink2 }));
  if (o.revision) parts.push(text(sx + measure(fit(o.status ?? '', w * 0.5, { size: 12.5 }), { size: 12.5 }) + 12, y + 36.5, o.revision, { font: 'mono', size: 11, fill: C.ink4 }));
  let rx = x + w - 24;
  if (o.primary) {
    parts.push(button(rx, y + 14, o.primary.label, { kind: 'primary', iconRight: o.primary.icon ?? 'arrow-right', state: o.primary.state, anchor: 'end' }));
    rx -= buttonWidth(o.primary.label, { kind: 'primary', iconRight: o.primary.icon ?? 'arrow-right' }) + 10;
  }
  (o.secondary ?? []).forEach((b) => {
    parts.push(button(rx, y + 14, b.label, { kind: b.kind ?? 'secondary', icon: b.icon, state: b.state, anchor: 'end' }));
    rx -= buttonWidth(b.label, { kind: b.kind ?? 'secondary', icon: b.icon }) + 10;
  });
  if (o.hint) parts.push(t(rx, y + 36.5, o.hint, 'caption', { fill: C.ink3, anchor: 'end' }));
  return g({}, parts);
};

/* -------------------------------------------------------------------- tabs */
/** Underline tabs. items: [{label, sub, count}] */
export const tabs = (x, y, items, active, o = {}) => {
  const parts = [];
  let cx = x;
  items.forEach((item, i) => {
    const label = typeof item === 'string' ? item : item.label;
    const w = measure(label, { size: 13, weight: 500 }) + (item.sub ? measure(item.sub, { font: 'mono', size: 10.5 }) + 8 : 0) + (item.count !== undefined ? 22 : 0);
    parts.push(text(cx, y + 20, label, { size: 13, weight: i === active ? 600 : 500, fill: i === active ? C.ink : C.ink3 }));
    if (item.sub) parts.push(text(cx + measure(label, { size: 13, weight: 500 }) + 8, y + 20, item.sub, { font: 'mono', size: 10.5, fill: C.ink4 }));
    if (item.count !== undefined) parts.push(text(cx + w - 14, y + 20, String(item.count), { size: 11, fill: C.ink4 }));
    if (i === active) parts.push(rect(cx, y + 33, w, 2, { r: 1, fill: C.vellum }), rect(cx, y + 30, w, 6, { fill: 'url(#g-halo)', opacity: 0.6 }));
    cx += w + (o.gap ?? 24);
  });
  if (o.rule !== false) parts.push(line(x, y + 35.5, x + (o.width ?? cx - x), y + 35.5, { stroke: C.line }));
  return g({}, parts);
};

/* -------------------------------------------------------------------- menu */
/** items: [{icon, label, hint, danger, disabled, hover, separator, check}] */
export const menu = (x, y, w, items, o = {}) => {
  const h = items.reduce((a, it) => a + (it.separator ? 9 : 34), 8);
  const parts = [plane(x, y, w, h, { level: 3, r: 12, fill: 'url(#g-float)', stroke: C.line2 })];
  let cy = y + 4;
  items.forEach((it) => {
    if (it.separator) {
      parts.push(line(x + 10, cy + 4.5, x + w - 10, cy + 4.5, { stroke: C.line }));
      cy += 9;
      return;
    }
    if (it.hover) parts.push(rect(x + 4, cy, w - 8, 34, { r: 8, fill: C.plane5 }));
    if (it.icon) parts.push(icon(it.icon, x + 14, cy + 9.5, 15, { stroke: it.disabled ? C.ink4 : it.danger ? C.ink : C.ink2 }));
    parts.push(text(x + (it.icon ? 40 : 14), cy + 21.5, it.label, { size: 13, weight: 500, fill: it.disabled ? C.ink4 : C.ink }));
    if (it.hint) parts.push(text(x + w - 14, cy + 21.5, it.hint, { size: 11.5, fill: C.ink4, anchor: 'end' }));
    if (it.check) parts.push(icon('check', x + w - 28, cy + 10, 14, { stroke: C.ink }));
    if (it.danger) parts.push(rect(x + 4, cy + 2, 2, 30, { r: 1, fill: C.ink3 }));
    cy += 34;
  });
  return { svg: g({}, parts), h };
};

/* ------------------------------------------------------------------ dialog */
/** A modal plane. body is an svg string positioned by the caller in the content box. */
export const dialog = (x, y, w, h, o = {}) => {
  const parts = [plane(x, y, w, h, { level: 4, r: 18, fill: 'url(#g-float)', stroke: C.line2 })];
  if (o.kicker) parts.push(overline(x + 28, y + 36, o.kicker));
  const ty = o.kicker ? y + 70 : y + 48;
  parts.push(text(x + 28, ty, o.title, { font: 'serif', size: 25, weight: 500, fill: C.ink, ls: -0.2 }));
  if (o.close) parts.push(iconButton(x + w - 48, y + 18, 'x', {}));
  let by = ty + 16;
  if (o.desc) {
    const d = p(x + 28, ty + 28, o.desc, 'body', { width: w - 56, fill: C.ink2, lh: 21 });
    parts.push(d.svg);
    by = ty + 28 + d.height;
  }
  if (o.body) parts.push(o.body(x + 28, by + 8, w - 56));
  if (o.actions) {
    let rx = x + w - 28;
    [...o.actions].reverse().forEach((a) => {
      parts.push(button(rx, y + h - 28 - 36, a.label, { kind: a.kind ?? 'secondary', icon: a.icon, state: a.state, anchor: 'end' }));
      rx -= buttonWidth(a.label, { kind: a.kind ?? 'secondary', icon: a.icon }) + 10;
    });
  }
  return g({}, parts);
};

/** The veil behind a modal: the studio, blurred and dimmed. */
export const veil = (w, h, behind) =>
  g({}, g({ filter: 'url(#blur-bg)' }, behind), rect(0, 0, w, h, { fill: '#050504', fo: 0.62 }));

/* ------------------------------------------------------------------- toast */
export const toast = (cx, y, label, o = {}) => {
  const w = measure(label, { size: 13, weight: 500 }) + 56 + (o.action ? measure(o.action, { size: 13, weight: 600 }) + 24 : 0);
  const x = cx - w / 2;
  return g(
    {},
    plane(x, y, w, 42, { level: 3, r: 21, fill: 'url(#g-float)', stroke: C.line2 }),
    o.icon === 'spinner' ? spinner(x + 16, y + 13, 16, C.ink2) : icon(o.icon ?? 'circle-check', x + 16, y + 13, 16, { stroke: C.ink }),
    text(x + 40, y + 26, label, { size: 13, weight: 500, fill: C.ink }),
    o.action ? text(x + w - 18, y + 26, o.action, { size: 13, weight: 600, fill: C.vellum, anchor: 'end' }) : '',
  );
};

/* ----------------------------------------------------------------- tooltip */
export const tooltip = (cx, y, label, o = {}) => {
  const w = measure(label, { size: 12, weight: 500 }) + 18 + (o.kbd ? measure(o.kbd, { font: 'mono', size: 10.5 }) + 16 : 0);
  const x = cx - w / 2;
  return g(
    {},
    rect(x, y, w, 26, { r: 6, fill: C.plane6, filter: 'url(#sh-soft)' }),
    path(`M${cx - 5} ${y + 26}L${cx} ${y + 31}L${cx + 5} ${y + 26}Z`, { fill: C.plane6 }),
    text(x + 9, y + 17, label, { size: 12, weight: 500, fill: C.ink }),
    o.kbd ? text(x + w - 9, y + 17, o.kbd, { font: 'mono', size: 10.5, fill: C.ink3, anchor: 'end' }) : '',
  );
};

/* ------------------------------------------------------------------ alerts */
/** Inline alert. tone: error | notice. Monochrome: the error is the brightest, dashed. */
export const alert = (x, y, w, { title, body, tone = 'error', action }) => {
  const d = p(x + 44, y + 44, body, 'small', { width: w - 60 - (action ? 120 : 0), fill: C.ink2, lh: 18 });
  const h = Math.max(60, 30 + d.height + 14);
  return g(
    {},
    rect(x, y, w, h, { r: 12, fill: tone === 'error' ? 'url(#p-hatch)' : C.plane2, stroke: tone === 'error' ? C.ink2 : C.line2, dash: tone === 'error' ? '4 3' : undefined }),
    rect(x, y, w, h, { r: 12, fill: C.plane, fo: 0.72 }),
    icon(tone === 'error' ? 'circle-alert' : 'info', x + 16, y + 16, 17, { stroke: C.ink }),
    text(x + 44, y + 29, title, { size: 13.5, weight: 600, fill: C.ink }),
    d.svg,
    action ? button(x + w - 14, y + (h - 30) / 2, action, { size: 'sm', kind: 'secondary', anchor: 'end' }) : '',
  );
};

export { orbit };
