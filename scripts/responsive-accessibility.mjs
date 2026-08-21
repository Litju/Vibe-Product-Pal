/**
 * The responsive and accessibility gate, expressed once.
 *
 * It drives the real application in a real browser across the five viewports
 * the product has to survive, on every surface a person actually reaches, and
 * measures the things that make a screen unusable rather than merely untidy:
 * a page that scrolls sideways, a primary action clipped out of reach, an
 * assistant pushed off screen, a modal colliding with the content behind it,
 * more than one main landmark or first-level heading, and any serious or
 * critical axe violation.
 *
 * It is deliberately measurement-first. Nothing here reads a screenshot and
 * decides it looks fine.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const here = resolve(fileURLToPath(import.meta.url), '..');
const repoRoot = resolve(here, '..');

export const VIEWPORTS = [
  { name: '1440x900', width: 1440, height: 900 },
  { name: '1280x800', width: 1280, height: 800 },
  { name: '1024x768', width: 1024, height: 768 },
  { name: '768x1024', width: 768, height: 1024 },
  { name: '390x844', width: 390, height: 844 },
];

export const AXE_SOURCE = () =>
  readFileSync(join(repoRoot, 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');

/**
 * The layout facts that decide whether a screen is usable at this size.
 *
 * Every one of these is read from the live layout, so a rule that exists but
 * never applied cannot pass.
 */
export const LAYOUT_PROBE = `(() => {
  const doc = document.documentElement;
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const visible = (node) => {
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')
      return false;
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const rectOf = (node) => {
    const rect = node.getBoundingClientRect();
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
  };
  const overlap = (a, b) =>
    Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
    Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

  // A page that scrolls sideways has already failed, whatever it looks like.
  const horizontalOverflow = Math.max(0, doc.scrollWidth - viewportWidth);
  const overflowing = [];
  for (const node of document.querySelectorAll('body *')) {
    if (!visible(node)) continue;
    const rect = node.getBoundingClientRect();
    // Only report the element itself spilling past the viewport, not a child
    // inside a container that scrolls on purpose.
    if (rect.right > viewportWidth + 1 && rect.width <= viewportWidth + 1) {
      // A container that scrolls sideways on purpose -- a step bar, a code
      // pane, a wide table -- is not overflow; only what escapes the page is.
      let ancestor = node.parentElement;
      let insideScroller = false;
      while (ancestor !== null && ancestor !== document.body) {
        if (['auto', 'scroll'].includes(getComputedStyle(ancestor).overflowX)) {
          insideScroller = true;
          break;
        }
        ancestor = ancestor.parentElement;
      }
      if (!insideScroller)
        overflowing.push({
          selector: node.tagName.toLowerCase() + (node.className ? '.' + String(node.className).split(' ')[0] : ''),
          right: Math.round(rect.right),
        });
    }
  }

  // The primary action is what the person came to do. If it is off screen or
  // clipped by an ancestor, the screen does not work at this size.
  const primaryActions = [...document.querySelectorAll('.button-accent, .primary-button, button[type="submit"]')]
    .filter(visible);
  const clippedPrimaryActions = primaryActions.filter((node) => {
    const rect = node.getBoundingClientRect();
    if (rect.right > viewportWidth + 1 || rect.left < -1) return true;
    let parent = node.parentElement;
    while (parent !== null && parent !== document.body) {
      const style = getComputedStyle(parent);
      if (style.overflow === 'hidden' || style.overflowX === 'hidden') {
        const bounds = parent.getBoundingClientRect();
        if (rect.right > bounds.right + 1 || rect.left < bounds.left - 1) return true;
      }
      parent = parent.parentElement;
    }
    return false;
  }).map((node) => node.textContent?.trim().slice(0, 40) ?? '(unnamed)');

  // Product Pal has to remain reachable at every size: a persistent rail when
  // there is room, a drawer trigger when there is not.
  const rail = document.querySelector('.web-pal-dock, [aria-label="Assistant"]');
  const drawerTrigger = [...document.querySelectorAll('button')].find(
    (node) => /assistant/i.test(node.getAttribute('aria-label') ?? node.textContent ?? ''),
  );
  const productPalOffscreen =
    rail === null
      ? drawerTrigger === undefined
        ? false
        : !visible(drawerTrigger)
      : (() => {
          if (!visible(rail)) return drawerTrigger === undefined || !visible(drawerTrigger);
          const rect = rail.getBoundingClientRect();
          return rect.right <= 0 || rect.left >= viewportWidth || rect.bottom <= 0 || rect.top >= viewportHeight;
        })();

  // A modal must own the screen while it is open; content showing through it is
  // a collision, not a layer.
  const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter(visible);
  const modalCollisions = dialogs.filter((dialog) => {
    const dialogRect = rectOf(dialog);
    return [...document.querySelectorAll('main, header, nav')].some((node) => {
      if (!visible(node) || dialog.contains(node) || node.contains(dialog)) return false;
      return overlap(dialogRect, rectOf(node)) > 0 && getComputedStyle(node).pointerEvents !== 'none'
        ? node.closest('[role="dialog"]') === null && !document.querySelector('[data-base-ui-backdrop], .projects-dialog-backdrop, .product-pal-dialog-backdrop, .auth-security-backdrop')
        : false;
    });
  }).length;

  // Two things claiming to be the page, or two first-level headings, means the
  // person cannot tell what they are looking at, and neither can a screenreader.
  const mains = [...document.querySelectorAll('main')].filter(visible).length;
  const headings = [...document.querySelectorAll('h1')].filter(visible).length;

  return {
    viewportWidth,
    viewportHeight,
    horizontalOverflow,
    overflowing: overflowing.slice(0, 8),
    clippedPrimaryActions,
    productPalOffscreen,
    modalCollisions,
    mains,
    headings,
  };
})()`;

export const summarizeAxe = (results) => {
  const impactful = results.violations.filter(
    (violation) => violation.impact === 'serious' || violation.impact === 'critical',
  );
  return {
    serious: impactful.filter((violation) => violation.impact === 'serious').length,
    critical: impactful.filter((violation) => violation.impact === 'critical').length,
    detail: impactful.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      nodes: violation.nodes.slice(0, 3).map((node) => node.target.join(' ')),
    })),
  };
};

/** Every failure this gate refuses to pass, read off one surface measurement. */
export const failuresFor = (surface, viewport, layout, axe) => {
  const failures = [];
  const at = `${surface} @ ${viewport}`;
  if (layout.horizontalOverflow > 0)
    failures.push(`${at}: HORIZONTAL_OVERFLOW=${String(layout.horizontalOverflow)}px`);
  for (const node of layout.overflowing)
    failures.push(
      `${at}: element past the viewport (${node.selector} right=${String(node.right)})`,
    );
  for (const action of layout.clippedPrimaryActions)
    failures.push(`${at}: PRIMARY_ACTION_CLIPPING "${action}"`);
  if (layout.productPalOffscreen) failures.push(`${at}: PRODUCT_PAL_OFFSCREEN`);
  if (layout.modalCollisions > 0)
    failures.push(`${at}: MODAL_COLLISION=${String(layout.modalCollisions)}`);
  if (layout.mains !== 1) failures.push(`${at}: MAIN_COUNT=${String(layout.mains)}`);
  if (layout.headings !== 1) failures.push(`${at}: H1_COUNT=${String(layout.headings)}`);
  if (axe.serious > 0) failures.push(`${at}: AXE_SERIOUS=${String(axe.serious)}`);
  if (axe.critical > 0) failures.push(`${at}: AXE_CRITICAL=${String(axe.critical)}`);
  return failures;
};
