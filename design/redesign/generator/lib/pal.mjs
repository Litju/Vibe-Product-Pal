/**
 * Product Pal — the margin companion.
 *
 * Pal speaks in the margin like a scholar's marginalia: its name and its
 * thinking are set in Garamond italic; its answers in Inter for reading.
 * It proposes; the person applies. Every proposal is drawn in the
 * "proposed" language — dashed, hatched — until it is applied.
 */
import { C } from './tokens.mjs';
import { button, buttonWidth, chip, iconButton, orbit, overline, p, plane, spinner, t, tw } from './base.mjs';
import { CARET, circle, fit, g, line, measure, path, rect, spans, text, wrap } from './svg.mjs';
import { icon } from './icons.mjs';

/* ------------------------------------------------------------------ column */
export const palColumn = (x, y, w, h, o = {}) =>
  g(
    {},
    rect(x, y, w, h, { fill: o.stage ? C.ground : C.plane, filter: o.stage ? undefined : 'url(#sh-left)' }),
    o.stage ? '' : line(x + 0.5, y, x + 0.5, y + h, { stroke: C.line }),
    o.stage ? rect(x, y, w, h, { fill: 'url(#g-lamp)' }) : '',
  );

/** status: ready | thinking | unavailable */
export const palHeader = (x, y, w, o = {}) => {
  const status = o.status ?? 'ready';
  const parts = [];
  parts.push(orbit(x + 14, y + 28, 11, { animate: status !== 'unavailable', slow: status === 'ready', ring: status === 'unavailable' ? C.ink4 : C.line3, core: status === 'unavailable' ? C.ink4 : C.ink2 }));
  if (status === 'unavailable') parts.push(line(x + 5, y + 37, x + 23, y + 19, { stroke: C.ink3 }));
  parts.push(text(x + 36, y + 27, 'Product Pal', { font: 'serif', size: 18, weight: 500, fill: C.ink }));
  const label = status === 'thinking' ? (o.activity ?? 'Thinking') : status === 'unavailable' ? 'Unavailable' : 'Ready';
  parts.push(spans(x + 36, y + 44, [[label, { fill: status === 'ready' ? C.ink3 : C.ink2 }], o.arena ? ['  ·  ' + o.arena, { fill: C.ink4 }] : ['']], { size: 12 }));
  let rx = x + w;
  if (o.close) {
    parts.push(iconButton(rx - 32, y + 12, 'x', { state: o.closeFocus ? 'focus' : 'default' }));
    rx -= 40;
  } else if (o.collapse !== false) {
    parts.push(iconButton(rx - 32, y + 12, 'panel-right-close', {}));
    rx -= 40;
  }
  parts.push(line(x - (o.bleed ?? 20), y + 63.5, x + w + (o.bleed ?? 20), y + 63.5, { stroke: C.line }));
  return g({}, parts);
};

/** A quiet line of what Pal is grounded in: [{icon, label}] */
export const contextLine = (x, y, w, items) => {
  const parts = [];
  let cx = x;
  items.forEach((item, i) => {
    if (i > 0) {
      parts.push(circle(cx + 6, y - 4, 1.2, { fill: C.ink4 }));
      cx += 12;
    }
    if (item.icon) {
      parts.push(icon(item.icon, cx, y - 11, 13, { stroke: C.ink3 }));
      cx += 18;
    }
    parts.push(text(cx, y, item.label, { size: 12, fill: item.strong ? C.ink2 : C.ink3, weight: item.strong ? 500 : 400 }));
    cx += measure(item.label, { size: 12, weight: item.strong ? 500 : 400 }) + 6;
  });
  return g({}, parts);
};

/* ---------------------------------------------------------------- messages */
export const userMessage = (x, y, w, str) => {
  const maxW = Math.round(w * 0.84);
  const lines = p(0, 0, str, 'body', { width: maxW - 32, lh: 21 });
  const textW = Math.min(maxW - 32, Math.max(...str.split('\n').map(() => 0), ...wrapWidths(str, maxW - 32)));
  const bw = textW + 32;
  const bh = lines.height + 22;
  const bx = x + w - bw;
  return {
    svg: g(
      {},
      text(x + w, y + 10, 'You', { size: 11.5, weight: 500, fill: C.ink4, anchor: 'end' }),
      rect(bx, y + 20, bw, bh, { r: 16, fill: 'url(#g-raised)', stroke: C.line2, filter: 'url(#sh-soft)' }),
      path(`M${bx + 14} ${y + 20.5}H${bx + bw - 14}`, { stroke: C.rim }),
      p(bx + 16, y + 20 + 26, str, 'body', { width: maxW - 32, lh: 21, fill: C.ink }).svg,
    ),
    h: bh + 20,
  };
};

const wrapWidths = (str, width) => {
  const out = [];
  for (const paragraph of str.split('\n')) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const cand = line ? `${line} ${word}` : word;
      if (measure(cand, { size: 14 }) <= width || !line) line = cand;
      else {
        out.push(measure(line, { size: 14 }));
        line = word;
      }
    }
    out.push(measure(line, { size: 14 }));
  }
  return out;
};

/**
 * palMessage(x, y, w, { blocks: [string | {list:[...]} | {quote}], streaming, failed, stopped, tools, time })
 */
export const palMessage = (x, y, w, o = {}) => {
  const parts = [];
  parts.push(orbit(x + 7, y + 6, 6.5, { animate: o.streaming === true, ring: C.line3, dot: 1.7 }));
  parts.push(text(x + 20, y + 11, 'Product Pal', { font: 'serif', italic: true, size: 14.5, fill: C.ink2 }));
  if (o.time) parts.push(text(x + w, y + 10, o.time, { size: 11.5, fill: C.ink4, anchor: 'end' }));
  let cy = y + 26;
  if (o.tools) {
    const log = workLog(x, cy, w, o.tools, { title: o.toolsTitle });
    parts.push(log.svg);
    cy += log.h + 12;
  }
  if (o.failed) {
    const f = p(x + 38, cy + 44, o.failedText ?? 'Product Pal could not finish. Nothing was changed.', 'small', { width: w - 54, fill: C.ink2, lh: 18 });
    const fh = 30 + f.height + 16;
    parts.push(rect(x, cy, w, fh, { r: 12, fill: 'url(#p-hatch)', stroke: C.ink3, dash: '4 3' }), rect(x, cy, w, fh, { r: 12, fill: C.plane, fo: 0.75 }));
    parts.push(icon('circle-alert', x + 14, cy + 14, 16, { stroke: C.ink }));
    parts.push(text(x + 38, cy + 27, 'Response interrupted', { size: 13, weight: 600, fill: C.ink }));
    parts.push(f.svg);
    parts.push(chip(x + w - 12, cy + 12, 'Nothing changed', { anchor: 'end', kind: 'outline', icon: 'shield-check' }));
    cy += fh + 10;
  }
  let caret = null;
  (o.blocks ?? []).forEach((block) => {
    if (typeof block === 'string') {
      const b = p(x, cy + 14, block, 'body', { width: w, lh: 22, fill: C.ink });
      parts.push(b.svg);
      caret = [x + b.lastWidth + 3, b.lastY];
      cy += b.height + 8;
    } else if (block.list) {
      block.list.forEach((item) => {
        const b = p(x + 18, cy + 14, item, 'body', { width: w - 18, lh: 22, fill: C.ink });
        parts.push(circle(x + 6, cy + 9.5, 2, { fill: C.ink3 }), b.svg);
        caret = [x + 18 + b.lastWidth + 3, b.lastY];
        cy += b.height + 4;
      });
      cy += 6;
    } else if (block.quote) {
      const b = p(x + 16, cy + 16, block.quote, 'marginalia', { width: w - 16, lh: 22, fill: C.ink2, size: 16 });
      parts.push(rect(x, cy + 2, 2, b.height + 4, { r: 1, fill: C.ink4 }), b.svg);
      cy += b.height + 14;
    }
  });
  if (o.streaming && caret) parts.push(rect(caret[0], caret[1] - 11, 2, 14, { r: 1, fill: C.vellum, cls: 'caret' }));
  if (o.stopped) {
    parts.push(chip(x, cy + 2, 'Stopped · nothing changed', { kind: 'outline', icon: 'circle-stop' }));
    cy += 30;
  }
  return { svg: g({}, parts), h: cy - y };
};

/**
 * The work log: one list of what Pal dispatched and how it resolved.
 * tools: [{label, state: running|done|failed|queued, detail, expanded, technical}]
 */
export const workLog = (x, y, w, tools, o = {}) => {
  const parts = [];
  const done = tools.filter((tl) => tl.state === 'done').length;
  let cy = y;
  parts.push(overline(x + 16, cy + 11, o.title ?? `Work · ${done} of ${tools.length}`, { fill: C.ink4 }));
  cy += 20;
  tools.forEach((tool) => {
    const rowH = tool.expanded ? 62 : 28;
    const ic = tool.state === 'done' ? 'circle-check' : tool.state === 'failed' ? 'circle-x' : tool.state === 'queued' ? 'circle-dashed' : null;
    if (ic) parts.push(icon(ic, x + 16, cy + 7, 14, { stroke: tool.state === 'queued' ? C.ink4 : tool.state === 'failed' ? C.ink : C.ink3 }));
    else parts.push(spinner(x + 16, cy + 7, 14, C.ink));
    parts.push(text(x + 38, cy + 18, fit(tool.label, w - 120, { size: 13 }), { size: 13, weight: tool.state === 'running' ? 500 : 400, fill: tool.state === 'running' ? C.ink : tool.state === 'queued' ? C.ink3 : C.ink2 }));
    if (tool.detail) parts.push(text(x + w - 28, cy + 18, tool.detail, { size: 11.5, fill: C.ink4, anchor: 'end' }));
    parts.push(icon(tool.expanded ? 'chevron-up' : 'chevron-down', x + w - 20, cy + 8, 12, { stroke: C.ink4 }));
    if (tool.expanded) {
      parts.push(rect(x + 36, cy + 28, w - 48, 28, { r: 6, fill: C.well, stroke: C.line }));
      parts.push(spans(x + 46, cy + 46, [['tool  ', { fill: C.ink4 }], [tool.technical ?? 'brainstorm_update', { fill: C.ink2 }], tool.technicalDetail ? ['  ' + tool.technicalDetail, { fill: C.ink3 }] : ['']], { font: 'mono', size: 11 }));
    }
    cy += rowH;
  });
  parts.unshift(rect(x + 5, y + 22, 1.5, cy - y - 26, { r: 0.75, fill: C.line2 }));
  return { svg: g({}, parts), h: cy - y };
};

/** The live line above the conversation while Pal works. */
export const thinkingLine = (x, y, w, label) =>
  g(
    {},
    rect(x, y, w, 40, { r: 12, fill: C.plane2, stroke: C.line }),
    orbit(x + 20, y + 20, 8, { ring: C.ink3 }),
    text(x + 38, y + 25, label, { font: 'serif', italic: true, size: 15, fill: C.ink2 }),
    text(x + w - 14, y + 24.5, 'Stop', { size: 12, weight: 600, fill: C.ink3, anchor: 'end' }),
  );

/* ---------------------------------------------------------------- proposal */
/**
 * proposalCard(x, y, w, { title, summary, path, lines: [[sign, text]], applied, actions })
 * sign: '-' removed, '+' added, ' ' context.
 */
export const proposalCard = (x, y, w, o = {}) => {
  const parts = [];
  const pad = 16;
  let cy = y + pad;
  const head = [];
  head.push(icon('git-compare', x + pad, cy + 1, 14, { stroke: C.ink2 }));
  head.push(overline(x + pad + 22, cy + 11, o.kicker ?? 'Proposed change', { fill: C.ink2 }));
  head.push(chip(x + w - pad, cy - 2, o.applied ? 'Applied' : 'Not applied yet', { anchor: 'end', kind: o.applied ? 'solid' : 'outline', mark: o.applied ? 'confirmed' : 'unresolved' }));
  cy += 26;
  const s = p(x + pad, cy + 16, o.summary ?? '', 'body', { width: w - pad * 2, lh: 21, fill: C.ink, weight: 500 });
  cy += s.height + 10;
  let diffH = 0;
  const diff = [];
  if (o.lines) {
    const lh = 19;
    diffH = 30 + o.lines.length * lh + 8;
    diff.push(rect(x + pad, cy, w - pad * 2, diffH, { r: 10, fill: 'url(#g-well)', filter: 'url(#inset)', stroke: 'rgba(0,0,0,0.5)' }));
    diff.push(icon('file-code', x + pad + 10, cy + 8, 13, { stroke: C.ink3 }));
    diff.push(text(x + pad + 30, cy + 19, o.path ?? '', { font: 'mono', size: 11, fill: C.ink2 }));
    const add = o.lines.filter(([sgn]) => sgn === '+').length;
    const rem = o.lines.filter(([sgn]) => sgn === '-').length;
    diff.push(text(x + w - pad - 10, cy + 19, `+${add}  −${rem}`, { font: 'mono', size: 11, fill: C.ink3, anchor: 'end' }));
    diff.push(line(x + pad, cy + 28.5, x + w - pad, cy + 28.5, { stroke: C.line }));
    o.lines.forEach(([sign, str], i) => {
      const ly = cy + 32 + i * lh;
      if (sign === '+') diff.push(rect(x + pad + 1, ly, w - pad * 2 - 2, lh, { fill: C.plane4, fo: 0.9 }), rect(x + pad + 1, ly, 2, lh, { fill: C.vellum }));
      if (sign === '-') diff.push(rect(x + pad + 1, ly, w - pad * 2 - 2, lh, { fill: 'url(#p-hatch)' }), rect(x + pad + 1, ly, 2, lh, { fill: C.ink4 }));
      diff.push(text(x + pad + 12, ly + 13.5, sign === '+' ? '+' : sign === '-' ? '−' : ' ', { font: 'mono', size: 11.5, fill: sign === '+' ? C.vellum : C.ink4 }));
      diff.push(text(x + pad + 28, ly + 13.5, fit(str, w - pad * 2 - 40, { font: 'mono', size: 11.5 }), { font: 'mono', size: 11.5, fill: sign === '+' ? C.ink : sign === '-' ? C.ink3 : C.ink3 }));
    });
    cy += diffH + 14;
  }
  if (o.note !== false) {
    parts.push(icon('shield-check', x + pad, cy + 1, 13, { stroke: C.ink3 }));
    parts.push(t(x + pad + 20, cy + 11, o.applied ? 'Applied as a new revision. You can reopen it.' : 'Nothing changes until you apply it.', 'caption', { fill: C.ink3 }));
    cy += 26;
  }
  const actions = o.actions ?? (o.applied ? [] : [{ label: 'Apply change', kind: 'primary', icon: 'check' }, { label: 'Keep reviewing', kind: 'quiet' }]);
  let ax = x + pad;
  actions.forEach((a) => {
    parts.push(button(ax, cy, a.label, { kind: a.kind, size: 'sm', icon: a.icon, state: a.state }));
    ax += buttonWidth(a.label, { kind: a.kind, size: 'sm', icon: a.icon }) + 8;
  });
  if (actions.length) cy += 30 + pad;
  else cy += 4;
  const h = cy - y;
  return {
    svg: g(
      {},
      o.applied
        ? plane(x, y, w, h, { level: 2, r: 14, stroke: C.line3 })
        : g({}, rect(x, y, w, h, { r: 14, fill: C.plane2, filter: 'url(#sh-raised)' }), rect(x, y, w, 38, { r: 14, fill: 'url(#p-hatch)', opacity: 0.7 }), rect(x, y + 24, w, 14, { fill: C.plane2 }), rect(x + 0.5, y + 0.5, w - 1, h - 1, { r: 14, stroke: C.ink3, dash: '4 3' })),
      head,
      s.svg,
      diff,
      parts,
    ),
    h,
  };
};

/* ---------------------------------------------------------------- composer */
/** state: ready | typing | working | disabled */
export const composer = (x, y, w, o = {}) => {
  const state = o.state ?? 'ready';
  const h = o.h ?? 108;
  const parts = [];
  if (state === 'typing') parts.push(rect(x - 3, y - 3, w + 6, h + 6, { r: 21, stroke: C.vellum, so: 0.35, fill: C.vellum, fo: 0.04 }));
  parts.push(plane(x, y, w, h, { level: 3, r: 18, fill: 'url(#g-float)', stroke: state === 'typing' ? C.line3 : C.line2 }));
  const value = o.value;
  if (value) {
    const lines = wrap(value, w - 36, { size: 14 }).slice(0, 2);
    lines.forEach((ln, i) => parts.push(state === 'typing' && i === lines.length - 1 ? spans(x + 18, y + 28 + i * 21, [[ln, {}], [CARET[0], { ...CARET[1], size: 16 }]], { size: 14, fill: C.ink }) : text(x + 18, y + 28 + i * 21, ln, { size: 14, fill: C.ink })));
  } else parts.push(text(x + 18, y + 28, state === 'disabled' ? 'Product Pal is unavailable right now.' : (o.placeholder ?? 'Ask Product Pal…'), { size: 14, fill: state === 'disabled' ? C.ink4 : C.ink3 }));
  const by = y + h - 44;
  if (state === 'working') {
    parts.push(spinner(x + 16, by + 9, 14, C.ink2));
    parts.push(text(x + 38, by + 21, o.workingLabel ?? 'Working in this step…', { font: 'serif', italic: true, size: 14, fill: C.ink2 }));
    parts.push(g({ class: 'btn btn-secondary' }, rect(x + w - 48, by, 34, 34, { r: 17, fill: C.plane5, stroke: C.line3, cls: 'bg' }), rect(x + w - 36, by + 12, 10, 10, { r: 2, fill: C.ink })));
  } else {
    parts.push(spans(x + 18, by + 21, w < 330 ? [['Enter', { fill: C.ink3, weight: 500 }], [' to send', { fill: C.ink4 }]] : [['Enter', { fill: C.ink3, weight: 500 }], [' to send  ·  ', { fill: C.ink4 }], ['Shift + Enter', { fill: C.ink3, weight: 500 }], [' new line', { fill: C.ink4 }]], { size: 11.5 }));
    if (o.retry) parts.push(button(x + w - 56, by + 2, 'Try again', { size: 'sm', kind: 'quiet', icon: 'rotate-cw', anchor: 'end' }));
    const active = state === 'typing';
    parts.push(g({ class: 'btn btn-primary', opacity: state === 'disabled' || (!active && !value) ? 0.4 : undefined }, rect(x + w - 48, by, 34, 34, { r: 17, fill: active || value ? 'url(#g-primary)' : C.plane5, filter: 'url(#sh-soft)', cls: 'bg' }), icon('arrow-up', x + w - 40, by + 8, 18, { stroke: active || value ? C.accentInk : C.ink2, sw: 1.9 })));
  }
  return g({ opacity: state === 'disabled' ? 0.7 : undefined }, parts);
};

/* ---------------------------------------------------------------- states */
export const emptyConversation = (x, y, w, o = {}) => {
  const parts = [];
  parts.push(orbit(x + w / 2, y + 30, 22, { slow: true }));
  parts.push(text(x + w / 2, y + 86, o.title ?? 'Ask about the step you are on.', { font: 'serif', size: 21, fill: C.ink, anchor: 'middle' }));
  const d = p(x + w / 2, y + 112, o.body ?? 'Tell Product Pal what to change, check or explain. It proposes; you decide what is applied.', 'small', { width: Math.min(w, 300), fill: C.ink3, lh: 19, anchor: 'middle' });
  parts.push(d.svg);
  let cy = y + 112 + d.height + 14;
  (o.prompts ?? []).forEach((prompt) => {
    const pw = Math.min(w, measure(prompt, { size: 13 }) + 44);
    parts.push(g({ class: 'btn btn-secondary' }, rect(x + (w - pw) / 2, cy, pw, 34, { r: 17, fill: C.plane2, stroke: C.line2, cls: 'bg' }), icon('corner-down-left', x + (w - pw) / 2 + 14, cy + 10, 13, { stroke: C.ink4 }), text(x + (w - pw) / 2 + 34, cy + 21.5, prompt, { size: 13, fill: C.ink2 })));
    cy += 42;
  });
  return g({}, parts);
};

export const jumpToLatest = (cx, y) =>
  g({ class: 'btn btn-secondary' }, rect(cx - 66, y, 132, 30, { r: 15, fill: 'url(#g-float)', stroke: C.line2, filter: 'url(#sh-float)', cls: 'bg' }), icon('arrow-up', cx - 50, y + 8, 14, { stroke: C.ink2 }), text(cx - 30, y + 19.5, 'Latest message', { size: 12, weight: 500, fill: C.ink }));

export const unavailableBanner = (x, y, w) =>
  g(
    {},
    rect(x, y, w, 56, { r: 12, fill: 'url(#p-hatch)', stroke: C.ink3, dash: '4 3' }),
    rect(x, y, w, 56, { r: 12, fill: C.plane, fo: 0.72 }),
    icon('circle-alert', x + 14, y + 13, 15, { stroke: C.ink }),
    text(x + 38, y + 25, 'Product Pal is unavailable', { size: 13, weight: 600, fill: C.ink }),
    text(x + 38, y + 42, 'Every step still works by hand.', { size: 12, fill: C.ink3 }),
    button(x + w - 12, y + 13, 'Try again', { size: 'sm', kind: 'secondary', anchor: 'end' }),
  );

/** Collapsed Pal: a 56px margin tab on the right edge. */
export const marginTab = (x, y, h, o = {}) =>
  g(
    {},
    rect(x, y, 56, h, { fill: C.plane, filter: 'url(#sh-left)' }),
    line(x + 0.5, y, x + 0.5, y + h, { stroke: C.line }),
    iconButton(x + 12, y + 14, 'panel-right-open', {}),
    orbit(x + 28, y + 82, 11, { slow: true }),
    g({ transform: `translate(${x + 33} ${y + 110}) rotate(90)` }, text(0, 0, 'Product Pal', { font: 'serif', italic: true, size: 15, fill: C.ink2 })),
    o.unread ? circle(x + 38, y + 73, 4, { fill: C.vellum, stroke: C.plane, sw: 2 }) : '',
  );

export { spinner };
