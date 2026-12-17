/**
 * Icons are Lucide (ISC), the same set the app renders through lucide-react,
 * read straight from the installed package so the boards and the product share
 * one icon language. Drawn at a constant optical stroke regardless of size.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { el, g } from './svg.mjs';

const NAMES = `arrow-up arrow-right arrow-left arrow-up-right chevron-down chevron-right chevron-left
chevron-up plus minus x check ellipsis search pen-line archive archive-restore trash-2 layout-grid
panel-right panel-right-close panel-right-open sliders-horizontal rotate-cw play square refresh-cw
circle-check circle-x loader-circle lightbulb shield-check file-diff wrench circle-dashed lock
lock-open monitor-smartphone app-window server-cog plug database key-round cpu layers hard-drive globe
square-dashed folder folder-open file file-code file-json file-text hash braces type
text-cursor-input image frame layout-panel-top rectangle-horizontal panel-top align-start-vertical
align-center-vertical align-start-horizontal zoom-in zoom-out maximize scan eye eye-off
mouse-pointer-2 hand corner-down-left feather compass package package-check folder-output download
terminal bug triangle-alert circle-alert info user log-out fingerprint-pattern mail git-compare
history undo-2 grip-vertical list-checks file-check external-link copy settings circle circle-dot
list-ordered workflow boxes orbit scroll-text book-open-text milestone square-pen quote circle-stop
octagon-x panels-top-left square-stack layout-template`
  .split(/\s+/)
  .filter(Boolean);

/* Resolved from the repository root, four levels above this file. */
const ROOT = fileURLToPath(new URL('../../../../node_modules/lucide-react/dist/esm/icons/', import.meta.url));
const nodes = new Map();
await Promise.all(
  NAMES.map(async (name) => {
    let module = await import(`${ROOT}${name}.mjs`);
    if (module.__iconNode === undefined) {
      // Renamed icons are alias modules that only re-export the new icon's default.
      const source = readFileSync(`${ROOT}${name}.mjs`, 'utf8');
      const target = source.match(/from '\.\/([a-z0-9-]+)\.mjs'/u)?.[1];
      module = await import(`${ROOT}${target}.mjs`);
    }
    nodes.set(name, module.__iconNode);
  }),
);

/**
 * icon('search', x, y, 16, { stroke }) — top-left anchored.
 * `sw` is the optical stroke in px at the rendered size.
 */
export const icon = (name, x, y, size = 16, o = {}) => {
  const node = nodes.get(name);
  if (node === undefined) throw new Error(`Unknown icon: ${name}`);
  const scale = size / 24;
  const sw = (o.sw ?? 1.5) / scale;
  return g(
    {
      transform: `translate(${x} ${y}) scale(${scale})`,
      fill: 'none',
      stroke: o.stroke ?? '#bfb7ab',
      'stroke-width': sw,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      opacity: o.opacity,
      class: o.cls,
    },
    node.map(([tag, a]) => {
      const { key: _key, ...rest } = a;
      return el(tag, rest);
    }),
  );
};

export const ICON_NAMES = NAMES;
