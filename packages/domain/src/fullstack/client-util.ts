/**
 * Small pure helpers shared by the client generator: naming, escaping and the
 * WCAG contrast arithmetic used to correct a design's own colours.
 */

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character);

/** A JavaScript literal for a value, safe to place inside a JSX expression. */
export const literal = (value: unknown): string => JSON.stringify(value) ?? 'undefined';

/** PascalCase identifier that starts with a letter. */
export const pascalCase = (value: string): string => {
  const joined = value
    .split(/[^A-Za-z0-9]+/)
    .filter((part) => part !== '')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
  return /^[A-Za-z]/.test(joined) ? joined : `Item${joined}`;
};

/** lower-case, hyphen-separated file name segment. */
export const kebabCase = (value: string): string => {
  const cleaned = value
    .replace(/_/g, '-')
    .replace(/[^A-Za-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
  return cleaned === '' ? 'item' : cleaned;
};

/** camelCase identifier from a snake_case name. */
export const camelCase = (value: string): string => {
  const pascal = pascalCase(value);
  return pascal.charAt(0).toLowerCase() + pascal.slice(1);
};

/** CSS class name for a design node. Unique because node ids are unique. */
export const nodeClass = (id: string): string => `n-${id.replace(/[^A-Za-z0-9_-]/g, '-')}`;

/** Returns a name not yet in `used` and records it. */
export const uniqueName = (base: string, used: Set<string>): string => {
  let name = base;
  let suffix = 2;
  while (used.has(name)) name = `${base}${suffix++}`;
  used.add(name);
  return name;
};

export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

const WHITE: Rgb = { r: 255, g: 255, b: 255 };
const BLACK: Rgb = { r: 0, g: 0, b: 0 };

export const parseHex = (value: string | undefined): Rgb | undefined => {
  if (value === undefined) return undefined;
  const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(value.trim());
  if (match === null) return undefined;
  const digits = match[1]!.length === 3 ? [...match[1]!].map((c) => c + c).join('') : match[1]!;
  return {
    r: parseInt(digits.slice(0, 2), 16),
    g: parseInt(digits.slice(2, 4), 16),
    b: parseInt(digits.slice(4, 6), 16),
  };
};

export const toHex = (color: Rgb): string =>
  `#${[color.r, color.g, color.b].map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('')}`;

const channel = (value: number): number => {
  const scaled = value / 255;
  return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
};

export const relativeLuminance = (color: Rgb): number =>
  0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);

/** WCAG 2.x contrast ratio, from 1 to 21. */
export const contrastRatio = (a: Rgb, b: Rgb): number => {
  const [light, dark] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (light + 0.05) / (dark + 0.05);
};

export const mixRgb = (from: Rgb, to: Rgb, amount: number): Rgb => ({
  r: from.r + (to.r - from.r) * amount,
  g: from.g + (to.g - from.g) * amount,
  b: from.b + (to.b - from.b) * amount,
});

/**
 * Returns the foreground unchanged when it already meets `minimum` against the
 * background. Otherwise it moves the foreground toward pure white or black, the
 * one with more contrast, by the smallest amount that passes.
 */
export const ensureContrast = (foreground: Rgb, background: Rgb, minimum: number): Rgb => {
  if (contrastRatio(foreground, background) >= minimum) return foreground;
  const target =
    contrastRatio(WHITE, background) >= contrastRatio(BLACK, background) ? WHITE : BLACK;
  if (contrastRatio(target, background) < minimum) return target;
  let low = 0;
  let high = 1;
  for (let step = 0; step < 32; step++) {
    const middle = (low + high) / 2;
    if (contrastRatio(mixRgb(foreground, target, middle), background) >= minimum) high = middle;
    else low = middle;
  }
  // Rounding to whole channels can lose a few hundredths, so step further
  // toward the target until the rounded colour itself passes.
  let amount = high;
  for (let step = 0; step < 100; step++) {
    const mixed = mixRgb(foreground, target, amount);
    const rounded = { r: Math.round(mixed.r), g: Math.round(mixed.g), b: Math.round(mixed.b) };
    if (contrastRatio(rounded, background) >= minimum || amount >= 1) return rounded;
    amount = Math.min(1, amount + 0.005);
  }
  return target;
};

/** The most common value; ties keep the value seen first. */
export const mostFrequent = (values: readonly string[]): string | undefined => {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best: string | undefined;
  let bestCount = 0;
  for (const [value, count] of counts)
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  return best;
};
