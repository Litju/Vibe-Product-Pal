/**
 * Atelier — the VibeProductPal redesign tokens.
 *
 * One hue (a warm umber, ~35deg) at very low chroma, stepped only in
 * lightness. Depth is modelled as light: planes rise toward the lamp and
 * grow lighter; wells sink away from it and grow darker (chiaroscuro).
 */

export const C = {
  /* Shallows — recessed below the ground (canvas wells, code, inputs). */
  void: '#050504',
  well: '#080707',
  /* The ground the whole studio sits on. */
  ground: '#0b0a09',
  /* Planes — raised toward the light. */
  plane: '#100f0e',
  plane2: '#161514',
  plane3: '#1d1b19',
  plane4: '#252321',
  plane5: '#2f2c29',
  plane6: '#3a3733',
  /* Lines — structure only. */
  line: 'rgba(236,228,216,0.075)',
  line2: 'rgba(236,228,216,0.13)',
  line3: 'rgba(236,228,216,0.22)',
  rim: 'rgba(255,244,228,0.06)',
  /* Ink — text and marks. */
  ink4: '#5f5a53',
  ink3: '#9d958a',
  ink2: '#bfb7ab',
  ink: '#eee8de',
  /* The one accent is the brightest tone: vellum. */
  vellum: '#f6f1e7',
  vellumHi: '#fffbf4',
  vellumLo: '#e6dfd2',
  accentInk: '#0b0a09',
};

/** Hex values for the ramp board, with their role. */
export const RAMP = [
  ['void', C.void, 'Deepest shallow · canvas & code wells'],
  ['well', C.well, 'Input & editor recess'],
  ['ground', C.ground, 'Studio ground'],
  ['plane', C.plane, 'Panels · header · rails'],
  ['plane-2', C.plane2, 'Cards · rows'],
  ['plane-3', C.plane3, 'Raised · hover'],
  ['plane-4', C.plane4, 'Floating · menus'],
  ['plane-5', C.plane5, 'Pressed · selected'],
  ['plane-6', C.plane6, 'Strong fill · tracks'],
  ['ink-4', C.ink4, 'Decorative · disabled'],
  ['ink-3', C.ink3, 'Muted text'],
  ['ink-2', C.ink2, 'Secondary text'],
  ['ink', C.ink, 'Primary text'],
  ['vellum', C.vellum, 'Accent · primary action'],
];

export const T = {
  /* Display is EB Garamond (a Renaissance Garalde); UI is Inter; code is JetBrains Mono. */
  display: { font: 'serif', size: 44, weight: 400, ls: -0.6 },
  title: { font: 'serif', size: 32, weight: 400, ls: -0.3 },
  heading: { font: 'serif', size: 24, weight: 500, ls: -0.2 },
  subheading: { font: 'serif', size: 19, weight: 500 },
  body: { font: 'sans', size: 14, weight: 400 },
  bodyStrong: { font: 'sans', size: 14, weight: 600 },
  ui: { font: 'sans', size: 13, weight: 500 },
  small: { font: 'sans', size: 12.5, weight: 400 },
  caption: { font: 'sans', size: 12, weight: 400 },
  overline: { font: 'sans', size: 10.5, weight: 600, ls: 1.3, upper: true },
  marginalia: { font: 'serif', italic: true, size: 15, weight: 400 },
  mono: { font: 'mono', size: 12.5, weight: 400 },
  monoSmall: { font: 'mono', size: 11, weight: 400 },
};

export const SPACE = [4, 8, 12, 16, 24, 32, 48, 64, 96];
export const RADII = { xs: 4, sm: 6, md: 10, lg: 14, xl: 20, pill: 999 };
export const PHI = 1.618;

export const MOTION = [
  ['instant', 90, 'Press, toggle, focus ring'],
  ['quick', 160, 'Hover fills, chips, tooltips'],
  ['settle', 240, 'Arena enter, cards, menus'],
  ['glide', 360, 'Panels, drawers, sheets'],
  ['drift', 1600, 'Thinking orbit (loop)'],
];
export const EASE = {
  sfumato: [0.2, 0.8, 0.2, 1],
  enter: [0.16, 1, 0.3, 1],
  exit: [0.4, 0, 1, 1],
};

/** WCAG relative luminance contrast between two hex colours. */
export const contrast = (a, b) => {
  const lum = (hex) => {
    const n = hex.replace('#', '');
    const [r, g, bl] = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16) / 255);
    const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(bl);
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
