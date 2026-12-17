/** Foundation boards: colour, type, depth, proportion, marks & motion. */
import { C, RAMP, contrast, MOTION, EASE } from '../lib/tokens.mjs';
import { chip, iconButton, mark, orbit, overline, p, plane, t, tw, well, ROMAN, button } from '../lib/base.mjs';
import { caption, note, section, sheet } from '../lib/board.mjs';
import { circle, g, line, path, rect, spans, text } from '../lib/svg.mjs';
import { icon } from '../lib/icons.mjs';

const W = 1600;

/* ------------------------------------------------------------------ colour */
const colour = () => {
  const parts = [sheet(W, 1240, { kicker: 'Atelier · Foundations', title: 'One hue, fourteen tones.', intro: 'A single warm umber (about 35°) held at near-zero chroma and stepped only in lightness. Nothing in the studio is coloured; hierarchy is carried by light, weight, shape and position — the same way a chiaroscuro drawing is built from one ink.', index: '01' })];
  parts.push(section(64, 248, W - 128, 'The ramp', 'Shallows · ground · planes · ink · vellum'));
  const sw = (W - 128 - 13 * 12) / 14;
  RAMP.forEach(([name, hex, role], i) => {
    const x = 64 + i * (sw + 12);
    const y = 300;
    const light = i >= 9;
    parts.push(rect(x, y, sw, 200, { r: 12, fill: hex, stroke: C.line2 }));
    if (i === 2) parts.push(text(x + sw / 2, y + 108, 'ground', { font: 'serif', italic: true, size: 15, fill: C.ink3, anchor: 'middle' }));
    parts.push(text(x + 12, y + 184, hex.toUpperCase(), { font: 'mono', size: 10.5, fill: light ? C.accentInk : C.ink2 }));
    parts.push(t(x, y + 226, name, 'ui', { size: 12.5, fill: C.ink }));
    parts.push(p(x, y + 246, role, 'caption', { width: sw, fill: C.ink3, size: 11.5, lh: 16 }).svg);
  });

  parts.push(section(64, 600, 760, 'Ink on every surface', 'WCAG contrast, measured'));
  const surfaces = [['void', C.void], ['ground', C.ground], ['plane', C.plane], ['plane-2', C.plane2], ['plane-3', C.plane3], ['plane-4', C.plane4], ['plane-5', C.plane5]];
  const inks = [['ink', C.ink], ['ink-2', C.ink2], ['ink-3', C.ink3], ['ink-4', C.ink4]];
  surfaces.forEach(([name, hex], i) => {
    const x = 64 + 88 + i * 96;
    parts.push(text(x + 44, 664, name, { font: 'mono', size: 10.5, fill: C.ink3, anchor: 'middle' }));
    inks.forEach(([iname, ihex], j) => {
      const y = 676 + j * 56;
      const ratio = contrast(ihex, hex);
      parts.push(rect(x, y, 88, 48, { r: 8, fill: hex, stroke: C.line }));
      parts.push(text(x + 12, y + 22, 'Aa', { font: 'serif', size: 18, fill: ihex }));
      parts.push(text(x + 78, y + 21, ratio.toFixed(1), { font: 'mono', size: 11, fill: ihex, anchor: 'end' }));
      parts.push(text(x + 78, y + 37, ratio >= 7 ? 'AAA' : ratio >= 4.5 ? 'AA' : '—', { font: 'mono', size: 9.5, fill: ratio >= 4.5 ? C.ink3 : C.ink4, anchor: 'end' }));
    });
  });
  inks.forEach(([name], j) => parts.push(text(64, 676 + j * 56 + 29, name, { font: 'mono', size: 11, fill: C.ink2 })));
  parts.push(p(64, 920, 'ink-4 is decorative only — rules, disabled glyphs, ornaments — and never carries text a person must read. plane-6 is a track and fill tone, never a text ground.', 'caption', { width: 760, fill: C.ink3, lh: 18 }).svg);

  parts.push(section(888, 600, 648, 'Meaning without hue', 'Shape, fill and stroke do the work'));
  const meanings = [
    ['confirmed', 'Confirmed · sealed', 'Written and standing. Filled vellum with a check.'],
    ['unresolved', 'Unresolved', 'Reopened — back in question. Dashed ring.'],
    ['open', 'Not discussed', 'Nothing written yet. Quiet ring.'],
    ['rejected', 'Rejected', 'Explicitly set aside. Slashed ring.'],
    ['written', 'Saving', 'A change on its way to the workspace. Half-filled.'],
    ['current', 'Current', 'Where you are. Ringed and lit.'],
  ];
  meanings.forEach(([kind, label, detail], i) => {
    const y = 660 + i * 50;
    parts.push(rect(888, y, 648, 42, { r: 10, fill: C.plane, stroke: C.line }));
    parts.push(mark(912, y + 21, kind, 7));
    parts.push(t(936, y + 26, label, 'ui', { fill: C.ink }));
    parts.push(t(1120, y + 26, detail, 'small', { fill: C.ink3 }));
  });
  parts.push(section(888, 980, 648, 'Proposal states', 'Product Pal never writes; it proposes'));
  const states = [
    ['Proposed', 'dashed outline + hatched ground', 'proposed'],
    ['Applied', 'solid, lit, sealed', 'applied'],
    ['Rejected', 'struck, receded', 'rejected'],
  ];
  states.forEach(([label, detail, kind], i) => {
    const x = 888 + i * 220;
    const y = 1034;
    if (kind === 'proposed') parts.push(rect(x, y, 204, 64, { r: 10, fill: 'url(#p-hatch)', stroke: C.ink2, dash: '4 3' }));
    else if (kind === 'applied') parts.push(plane(x, y, 204, 64, { r: 10, level: 2, stroke: C.line3 }));
    else parts.push(rect(x, y, 204, 64, { r: 10, fill: C.plane, stroke: C.line, opacity: 0.55 }));
    parts.push(t(x + 16, y + 28, label, 'ui', { fill: kind === 'rejected' ? C.ink3 : C.ink }));
    if (kind === 'rejected') parts.push(line(x + 16, y + 24, x + 16 + tw(label, 'ui'), y + 24, { stroke: C.ink3 }));
    parts.push(t(x + 16, y + 48, detail, 'caption', { fill: C.ink3 }));
  });
  return parts.join('');
};

/* -------------------------------------------------------------------- type */
const type = () => {
  const parts = [sheet(W, 1300, { kicker: 'Atelier · Foundations', title: 'A Renaissance voice, a modern hand.', intro: 'EB Garamond — a revival of Claude Garamond’s sixteenth-century roman — speaks for the work: titles, the brief, numerals, Product Pal’s marginal notes. Inter does the interface. JetBrains Mono is reserved for code, paths and identifiers.', index: '02' })];
  parts.push(section(64, 248, 900, 'Display · EB Garamond', 'Titles and the written brief'));
  const serif = [
    ['Display', 46, 400, 'Your projects', '46 / 52 · −0.6'],
    ['Title', 32, 400, 'Compose the structure', '32 / 38 · −0.3'],
    ['Heading', 24, 500, 'Review the plan', '24 / 30 · −0.2'],
    ['Subheading', 19, 500, 'Proposed change', '19 / 26'],
    ['Brief line', 18, 400, 'A shared route log for climbing partners.', '18 / 27'],
  ];
  let y = 320;
  serif.forEach(([name, size, weight, sample, spec]) => {
    parts.push(t(64, y, name, 'caption', { fill: C.ink3 }));
    parts.push(text(220, y + 4, sample, { font: 'serif', size, weight, fill: C.ink, ls: size > 30 ? -0.5 : 0 }));
    parts.push(text(964, y, spec, { font: 'mono', size: 11, fill: C.ink3, anchor: 'end' }));
    y += Math.max(56, size * 1.65);
  });
  parts.push(t(64, y + 10, 'Marginalia', 'caption', { fill: C.ink3 }));
  parts.push(text(220, y + 12, 'Product Pal is reading your brief…', { font: 'serif', italic: true, size: 17, fill: C.ink2 }));
  parts.push(text(964, y + 10, 'italic 15–17 · Pal’s voice', { font: 'mono', size: 11, fill: C.ink3, anchor: 'end' }));

  parts.push(section(1024, 248, 512, 'Numerals', 'The five steps, in Roman'));
  ROMAN.forEach((n, i) => {
    const x = 1024 + i * 102;
    parts.push(circle(x + 30, 326, 26, { stroke: i === 1 ? C.vellum : C.line3, fill: i === 1 ? C.vellum : 'none' }));
    parts.push(text(x + 30, 334, n, { font: 'serif', size: 22, weight: 500, fill: i === 1 ? C.accentInk : C.ink, anchor: 'middle' }));
    parts.push(text(x + 30, 378, ['Plan', 'Structure', 'Design', 'Preview', 'Export'][i], { size: 12, weight: 500, fill: i === 1 ? C.ink : C.ink3, anchor: 'middle' }));
  });
  parts.push(text(1024, 440, '1 2 3 4 5 6 7 8 9 0', { font: 'serif', size: 30, fill: C.ink }));
  parts.push(caption(1024, 466, 'Old-style figures for prose and counts in the brief'));
  parts.push(text(1024, 512, '1 2 3 4 5 6 7 8 9 0', { font: 'sans', size: 26, weight: 500, fill: C.ink, features: "'tnum'" }));
  parts.push(caption(1024, 538, 'Tabular Inter for metrics, revisions and tables'));

  parts.push(section(64, 760, 900, 'Interface · Inter', 'Every control and label'));
  const sans = [
    ['Body', 14, 400, C.ink, 'Describe what you want to make in your own words.', '14 / 22'],
    ['Strong', 14, 600, C.ink, 'Route log API', '14 / 22 · 600'],
    ['UI label', 13, 500, C.ink, 'Review and save plan', '13 / 16 · 500'],
    ['Small', 12.5, 400, C.ink2, '4 parts · 3 connections · from your saved plan', '12.5 / 18'],
    ['Caption', 12, 400, C.ink3, 'Updated 2 hours ago', '12 / 16'],
  ];
  y = 832;
  sans.forEach(([name, size, weight, fill, sample, spec]) => {
    parts.push(t(64, y, name, 'caption', { fill: C.ink3 }));
    parts.push(text(220, y, sample, { size, weight, fill }));
    parts.push(text(964, y, spec, { font: 'mono', size: 11, fill: C.ink3, anchor: 'end' }));
    y += 44;
  });
  parts.push(t(64, y, 'Overline', 'caption', { fill: C.ink3 }));
  parts.push(overline(220, y, 'Step II of V · Structure', { fill: C.ink3 }));
  parts.push(text(964, y, '10.5 · 600 · +1.3 · caps', { font: 'mono', size: 11, fill: C.ink3, anchor: 'end' }));

  parts.push(section(1024, 760, 512, 'Code · JetBrains Mono', 'Source, paths, ids'));
  parts.push(well(1024, 812, 512, 190, { r: 12 }));
  const code = [
    [['const ', C.ink3], ['ordered', C.ink], [' = (nodes: ', C.ink2], ['ProductNode', C.vellum], ['[]) =>', C.ink2]],
    [['  [...nodes].', C.ink2], ['sort', C.ink], ['((a, b) => a.order - b.order);', C.ink2]],
    [['// Monochrome syntax: weight and lightness, not hue', C.ink4]],
    [['export default function ', C.ink3], ['App', C.vellum], ['() {', C.ink2]],
    [['  return <', C.ink2], ['main', C.ink], [' className=', C.ink3], ['"app-shell"', C.ink2], ['>', C.ink2]],
  ];
  code.forEach((row, i) => {
    parts.push(text(1044, 846 + i * 26, String(i + 1), { font: 'mono', size: 11, fill: C.ink4, anchor: 'end' }));
    parts.push(spans(1064, 846 + i * 26, row.map(([str, fill]) => [str, { fill, weight: fill === C.vellum ? 600 : undefined }]), { font: 'mono', size: 12.5 }));
  });
  parts.push(text(1024, 1030, 'src/App.tsx · route-log-api · r14', { font: 'mono', size: 12, fill: C.ink2 }));
  parts.push(caption(1024, 1054, 'Paths and identifiers wrap; they are never ellipsised'));

  parts.push(section(64, 1130, W - 128, 'Pairing', 'Serif names the work; sans operates it'));
  parts.push(overline(64, 1200, 'Step III of V · Design'));
  parts.push(text(64, 1238, 'Design the screens', { font: 'serif', size: 32, fill: C.ink, ls: -0.3 }));
  parts.push(t(64, 1266, '2 screens · 13 items · arrange the experience, then make it real.', 'small', { fill: C.ink3 }));
  parts.push(button(700, 1216, 'Save design', { kind: 'secondary' }));
  parts.push(button(812, 1216, 'Build prototype', { kind: 'primary', iconRight: 'arrow-right' }));
  return parts.join('');
};

/* ------------------------------------------------------------ depth & light */
const depth = () => {
  const parts = [sheet(W, 1180, { kicker: 'Atelier · Foundations', title: 'Depth is light.', intro: 'Light falls from above and slightly left. Planes that rise toward it grow lighter and cast long, soft shadows; shallows that sink away from it grow darker and catch a thin rim of light on their lower lip. Nothing uses a border where a change in light will do.', index: '03' })];
  parts.push(section(64, 248, W - 128, 'Cross-section', 'From the deepest shallow to the floating plane'));
  // Cross-section diagram
  const baseY = 560;
  parts.push(icon('lightbulb', 92, 300, 22, { stroke: C.ink2 }));
  parts.push(text(124, 316, 'Lamp · above, slightly left', { font: 'serif', italic: true, size: 15, fill: C.ink3 }));
  for (let i = 0; i < 9; i += 1) parts.push(line(160 + i * 150, 330, 230 + i * 150, 400, { stroke: C.ink4, dash: '2 5', opacity: 0.6 }));
  parts.push(rect(64, baseY, W - 128, 120, { fill: C.ground }));
  parts.push(line(64, baseY + 0.5, W - 64, baseY + 0.5, { stroke: C.line2 }));
  parts.push(text(W - 72, baseY + 24, 'ground  #0B0A09', { font: 'mono', size: 10.5, fill: C.ink3, anchor: 'end' }));
  const levels = [
    { x: 96, label: 'void', sub: 'canvas · code', d: -70 },
    { x: 276, label: 'well', sub: 'inputs · search', d: -34 },
    { x: 456, label: 'plane-1', sub: 'panels · header', d: 14 },
    { x: 636, label: 'plane-2', sub: 'cards · nodes', d: 36 },
    { x: 816, label: 'plane-3', sub: 'composer · toolbars', d: 62 },
    { x: 996, label: 'plane-4', sub: 'menus · popovers', d: 92 },
    { x: 1176, label: 'modal', sub: 'dialogs · sheets', d: 128 },
  ];
  levels.forEach(({ x, label, sub, d }, i) => {
    const w = 150;
    if (d < 0) {
      parts.push(well(x, baseY, w, -d, { r: 0, fill: i === 0 ? C.void : C.well }));
      parts.push(rect(x, baseY, w, -d, { fill: i === 0 ? C.void : C.well }));
      parts.push(line(x, baseY + -d - 0.5, x + w, baseY + -d - 0.5, { stroke: 'rgba(255,244,228,0.07)' }));
    } else {
      const fill = ['url(#g-panel)', 'url(#g-raised)', 'url(#g-raised)', 'url(#g-float)', 'url(#g-float)'][i - 2];
      const filt = ['url(#sh-soft)', 'url(#sh-raised)', 'url(#sh-raised)', 'url(#sh-float)', 'url(#sh-modal)'][i - 2];
      parts.push(rect(x, baseY - d, w, 22, { r: 8, fill, filter: filt, stroke: C.line }));
      parts.push(path(`M${x + 8} ${baseY - d + 0.5}H${x + w - 8}`, { stroke: 'rgba(255,244,228,0.1)' }));
      parts.push(line(x + w / 2, baseY - d + 22, x + w / 2, baseY, { stroke: C.ink4, dash: '1 3' }));
    }
    parts.push(t(x, baseY + 150, label, 'ui', { fill: C.ink }));
    parts.push(t(x, baseY + 168, sub, 'caption', { fill: C.ink3 }));
    parts.push(text(x, baseY + 186, d < 0 ? `−${-d / 34 | 0 || 1}` : `+${i - 1}`, { font: 'mono', size: 10.5, fill: C.ink4 }));
  });

  parts.push(section(64, 800, W - 128, 'Elevation tiles', 'As they appear in the studio'));
  const tiles = [
    ['Shallow · void', (x, y) => well(x, y, 196, 140, { r: 14, fill: C.void, pattern: 'p-dots' }), 'Inner shadow 0 2 3 · lower rim 4.5%'],
    ['Shallow · well', (x, y) => well(x, y, 196, 140, { r: 14 }), 'Inputs, search, editors'],
    ['Ground', (x, y) => rect(x, y, 196, 140, { r: 14, fill: C.ground, stroke: C.line }), 'Grain 5% · lamplight 5.5%'],
    ['Plane 1 · panel', (x, y) => plane(x, y, 196, 140, { level: 1, fill: 'url(#g-panel)' }), 'Shadow 0 3 4 · rim 6%'],
    ['Plane 2 · card', (x, y) => plane(x, y, 196, 140, { level: 2 }), 'Shadow 0 8 10 @38%'],
    ['Plane 3 · float', (x, y) => plane(x, y, 196, 140, { level: 3 }), 'Shadow 0 22 24 @55%'],
    ['Plane 4 · modal', (x, y) => plane(x, y, 196, 140, { level: 4, r: 18 }), 'Shadow 0 36 40 @70% · veil'],
  ];
  tiles.forEach(([label, draw, spec], i) => {
    const x = 64 + i * 212;
    parts.push(draw(x, 860));
    parts.push(t(x, 1036, label, 'ui', { fill: C.ink }));
    parts.push(t(x, 1056, spec, 'caption', { fill: C.ink3 }));
  });
  parts.push(p(64, 1112, 'Selection and focus are the only places light is added on top: a 1.5px vellum ring and a soft halo, as if the lamp were turned toward what you are touching.', 'small', { width: 900, fill: C.ink2, lh: 20 }).svg);
  return parts.join('');
};

/* ---------------------------------------------------------- proportion, grid */
const proportion = () => {
  const parts = [sheet(W, 1200, { kicker: 'Atelier · Foundations', title: 'Proportion and measure.', intro: 'The studio is divided the way a Renaissance page was: by the golden section. In Plan — where the conversation is the work — Product Pal takes the major golden share. In every later step it steps into the margin and the artifact takes the room. Everything sits on an 8-point grid.', index: '04' })];
  parts.push(section(64, 248, 700, 'Plan · the golden split', '1440 × 900'));
  const sx = 64;
  const sy = 300;
  const s = 700 / 1440;
  parts.push(rect(sx, sy, 700, 900 * s, { r: 10, fill: C.ground, stroke: C.line2 }));
  parts.push(rect(sx, sy, 700, 56 * s, { fill: C.plane }));
  const minor = 1440 - 1440 / 1.618;
  parts.push(rect(sx, sy + 56 * s, minor * s, (900 - 56) * s, { fill: C.plane2 }));
  parts.push(rect(sx + minor * s, sy + 56 * s, 700 - minor * s, (900 - 56) * s, { fill: C.plane }));
  parts.push(text(sx + (minor * s) / 2, sy + 250, 'Brief', { font: 'serif', size: 20, fill: C.ink2, anchor: 'middle' }));
  parts.push(text(sx + (minor * s) / 2, sy + 272, `${Math.round(minor)} px · 1`, { font: 'mono', size: 10.5, fill: C.ink3, anchor: 'middle' }));
  parts.push(text(sx + minor * s + (700 - minor * s) / 2, sy + 250, 'Conversation', { font: 'serif', size: 20, fill: C.ink2, anchor: 'middle' }));
  parts.push(text(sx + minor * s + (700 - minor * s) / 2, sy + 272, `${Math.round(1440 - minor)} px · 1.618`, { font: 'mono', size: 10.5, fill: C.ink3, anchor: 'middle' }));
  parts.push(note(sx + minor * s, sy + 300, sx + minor * s + 40, sy + 360, '1 : 1.618'));

  parts.push(section(836, 248, 700, 'Structure → Export · the margin', '1440 × 900'));
  const mx = 836;
  parts.push(rect(mx, sy, 700, 900 * s, { r: 10, fill: C.ground, stroke: C.line2 }));
  parts.push(rect(mx, sy, 700, 56 * s, { fill: C.plane }));
  parts.push(rect(mx + (1440 - 384) * s, sy + 56 * s, 384 * s, (900 - 56) * s, { fill: C.plane }));
  parts.push(rect(mx + 24 * s, sy + (56 + 96) * s, (1056 - 48) * s, (900 - 56 - 96 - 64 - 24) * s, { r: 6, fill: C.void }));
  parts.push(rect(mx, sy + (900 - 64) * s, 1056 * s, 64 * s, { fill: C.plane }));
  parts.push(text(mx + (1056 * s) / 2, sy + 230, 'Artifact', { font: 'serif', size: 20, fill: C.ink2, anchor: 'middle' }));
  parts.push(text(mx + (1056 * s) / 2, sy + 252, '1056 px · canvas well', { font: 'mono', size: 10.5, fill: C.ink3, anchor: 'middle' }));
  parts.push(text(mx + (1440 - 192) * s, sy + 230, 'Margin', { font: 'serif', size: 20, fill: C.ink2, anchor: 'middle' }));
  parts.push(text(mx + (1440 - 192) * s, sy + 252, '384 px · Pal', { font: 'mono', size: 10.5, fill: C.ink3, anchor: 'middle' }));
  parts.push(note(mx + 350, sy + 6, mx + 420, sy - 14, 'header 56'));
  parts.push(note(mx + 300, sy + 430, mx + 360, sy + 470, 'stage bar 64'));

  parts.push(section(64, 800, 700, 'Spacing', '8-point grid, 4 for optical nudges'));
  [4, 8, 12, 16, 24, 32, 48, 64, 96].forEach((v, i) => {
    const x = 64 + i * 74;
    parts.push(rect(x, 940 - v, 56, v, { r: 3, fill: i === 4 ? C.ink2 : C.plane5 }));
    parts.push(text(x + 28, 962, String(v), { font: 'mono', size: 11, fill: C.ink2, anchor: 'middle' }));
  });
  parts.push(caption(64, 994, '24 is the studio gutter; 32 the arena inset; 64 the sheet margin.'));

  parts.push(section(836, 800, 700, 'Radii', 'Softer as things rise'));
  [['4', 4, 'marks'], ['6', 6, 'tooltips'], ['8', 8, 'inputs'], ['10', 10, 'buttons'], ['14', 14, 'cards · wells'], ['18', 18, 'dialogs'], ['pill', 20, 'chips · composer']].forEach(([label, r, use], i) => {
    const x = 836 + i * 100;
    parts.push(rect(x, 856, 80, 80, { r, fill: C.plane3, stroke: C.line2 }));
    parts.push(text(x, 960, label, { font: 'mono', size: 11, fill: C.ink2 }));
    parts.push(caption(x, 978, use));
  });

  parts.push(section(64, 1040, W - 128, 'Breakpoints', 'The studio recomposes; it never squeezes'));
  [['≥ 1180', 'Wide', 'Header stepper · artifact · margin (Pal) side by side'], ['768 – 1179', 'Medium', 'Pal folds into a margin tab; artifact keeps full width'], ['< 768', 'Narrow', 'Step strip under the header; Pal is a bottom sheet']].forEach(([range, name, detail], i) => {
    const x = 64 + i * 500;
    parts.push(text(x, 1110, range, { font: 'mono', size: 12, fill: C.ink }));
    parts.push(t(x + 110, 1110, name, 'ui', { fill: C.ink }));
    parts.push(t(x, 1134, detail, 'small', { fill: C.ink3 }));
  });
  return parts.join('');
};

/* ---------------------------------------------------- icons, glyphs, motion */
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
export const DESIGN_ICONS = {
  Frame: 'frame',
  Container: 'layout-panel-top',
  Text: 'type',
  Button: 'rectangle-horizontal',
  Input: 'text-cursor-input',
  Image: 'image',
  Card: 'square-stack',
  Navigation: 'panel-top',
  Screen: 'app-window',
};

const iconsMotion = () => {
  const parts = [sheet(W, 1240, { kicker: 'Atelier · Foundations', title: 'Marks, glyphs and motion.', intro: 'Lucide at a 1.5px optical stroke, the same set the product already renders. Glyphs name kinds of things; marks state where things stand. Motion is sfumato — soft in, softer out — and always yields to reduced-motion preferences.', index: '05' })];
  parts.push(section(64, 248, 700, 'Interface icons', '16 px · 1.5 stroke'));
  const ui = ['search', 'plus', 'x', 'check', 'ellipsis', 'chevron-down', 'arrow-right', 'arrow-up', 'pen-line', 'archive', 'archive-restore', 'trash-2', 'layout-grid', 'panel-right', 'sliders-horizontal', 'rotate-cw', 'play', 'circle-stop', 'refresh-cw', 'lock', 'eye', 'eye-off', 'zoom-in', 'zoom-out', 'scan', 'folder', 'file-code', 'file-json', 'hash', 'file-diff', 'git-compare', 'history', 'folder-output', 'package-check', 'triangle-alert', 'circle-alert', 'info', 'user', 'log-out', 'mail', 'fingerprint-pattern', 'corner-down-left'];
  ui.forEach((name, i) => {
    const x = 64 + (i % 14) * 50;
    const y = 306 + Math.floor(i / 14) * 56;
    parts.push(rect(x, y, 40, 40, { r: 10, fill: C.plane, stroke: C.line }));
    parts.push(icon(name, x + 12, y + 12, 16, { stroke: C.ink2 }));
  });

  parts.push(section(836, 248, 700, 'Structure kinds', 'One glyph per part kind'));
  Object.entries(KIND_ICONS).forEach(([kind, name], i) => {
    const x = 836 + (i % 5) * 140;
    const y = 306 + Math.floor(i / 5) * 78;
    parts.push(plane(x, y, 128, 64, { r: 12, level: 2 }));
    parts.push(icon(name, x + 14, y + 14, 18, { stroke: C.ink }));
    parts.push(t(x + 14, y + 52, kind === 'ExternalService' ? 'External' : kind, 'small', { weight: 500, fill: C.ink2 }));
  });

  parts.push(section(64, 500, 700, 'Design items', 'Toolbar and layer glyphs'));
  Object.entries(DESIGN_ICONS).forEach(([kind, name], i) => {
    const x = 64 + i * 78;
    parts.push(rect(x, 556, 64, 64, { r: 12, fill: C.plane, stroke: C.line }));
    parts.push(icon(name, x + 23, 570, 18, { stroke: C.ink }));
    parts.push(text(x + 32, 608, kind, { size: 10.5, weight: 500, fill: C.ink3, anchor: 'middle' }));
  });

  parts.push(section(836, 500, 700, 'The orbit', 'Product Pal’s glyph — and every wait'));
  parts.push(orbit(880, 590, 22));
  parts.push(t(920, 586, 'Idle', 'ui'));
  parts.push(t(920, 604, 'Slow 6s drift', 'caption', { fill: C.ink3 }));
  parts.push(orbit(1080, 590, 22, { ring: C.ink3 }));
  parts.push(t(1120, 586, 'Thinking', 'ui'));
  parts.push(t(1120, 604, '1.6s, linear', 'caption', { fill: C.ink3 }));
  parts.push(orbit(1280, 590, 22, { ring: C.ink4, core: C.ink4, animate: false }));
  parts.push(line(1262, 608, 1298, 572, { stroke: C.ink3 }));
  parts.push(t(1320, 586, 'Unavailable', 'ui'));
  parts.push(t(1320, 604, 'Still, struck', 'caption', { fill: C.ink3 }));

  parts.push(section(64, 680, W - 128, 'Motion', 'Durations and the sfumato curve'));
  MOTION.forEach(([name, ms, use], i) => {
    const y = 744 + i * 46;
    parts.push(t(64, y + 14, name, 'ui', { fill: C.ink }));
    parts.push(rect(190, y + 4, 600, 12, { r: 6, fill: C.well }));
    parts.push(rect(190, y + 4, Math.min(600, (ms / 1600) * 600), 12, { r: 6, fill: i === 2 ? C.ink2 : C.plane6 }));
    parts.push(text(810, y + 15, `${ms} ms`, { font: 'mono', size: 11.5, fill: C.ink2 }));
    parts.push(t(900, y + 15, use, 'small', { fill: C.ink3 }));
  });
  const curve = (x, y, w, h, [x1, y1, x2, y2], label) =>
    g(
      {},
      rect(x, y, w, h, { r: 12, fill: C.plane, stroke: C.line }),
      line(x + 16, y + h - 16, x + w - 16, y + 16, { stroke: C.ink4, dash: '2 4' }),
      path(`M${x + 16} ${y + h - 16}C${x + 16 + x1 * (w - 32)} ${y + h - 16 - y1 * (h - 32)} ${x + 16 + x2 * (w - 32)} ${y + h - 16 - y2 * (h - 32)} ${x + w - 16} ${y + 16}`, { stroke: C.vellum, sw: 1.75 }),
      text(x + 16, y + h + 22, label, { size: 12.5, weight: 500, fill: C.ink }),
      text(x + 16, y + h + 40, `cubic-bezier(${[x1, y1, x2, y2].join(', ')})`, { font: 'mono', size: 10.5, fill: C.ink3 }),
    );
  parts.push(curve(64, 1000, 200, 150, EASE.sfumato, 'Sfumato · default'));
  parts.push(curve(300, 1000, 200, 150, EASE.enter, 'Enter · arena, sheet'));
  parts.push(curve(536, 1000, 200, 150, EASE.exit, 'Exit · dismiss'));
  parts.push(p(800, 1020, 'Arenas enter with an 8px rise and a 240ms fade. Panels glide 360ms. Hover fills settle in 160ms. The stepper’s connecting rule draws forward when a step is accepted. With reduced motion everything becomes an instant cross-fade, and the orbit stands still.', 'body', { width: 700, fill: C.ink2, lh: 24 }).svg);
  return parts.join('');
};

export const FOUNDATIONS = [
  { file: '01-foundations-colour', group: 'Foundations', title: 'Colour · one hue, fourteen tones', width: W, height: 1240, render: colour },
  { file: '02-foundations-type', group: 'Foundations', title: 'Typography', width: W, height: 1300, render: type },
  { file: '03-foundations-depth', group: 'Foundations', title: 'Depth & light', width: W, height: 1180, render: depth },
  { file: '04-foundations-proportion', group: 'Foundations', title: 'Proportion, grid & breakpoints', width: W, height: 1200, render: proportion },
  { file: '05-foundations-marks-motion', group: 'Foundations', title: 'Icons, marks & motion', width: W, height: 1240, render: iconsMotion },
];

export { chip, iconButton };
