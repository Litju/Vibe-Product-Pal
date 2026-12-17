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
    // Content Chromium lays out but does not render (a closed <details>, a
    // content-visibility: hidden subtree) is not on screen.
    if (typeof node.checkVisibility === 'function' && !node.checkVisibility({ contentVisibilityAuto: true }))
      return false;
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
  const rail = document.querySelector('.web-pal-dock, [aria-label="Assistant"], [aria-label="Product Pal"]');
  const drawerTrigger = [...document.querySelectorAll('button')].find(
    (node) => /assistant|product pal/i.test(node.getAttribute('aria-label') ?? node.textContent ?? ''),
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

  // Nothing in the page may sit underneath a floating control from outside it
  // (the narrow ask bar, a docked panel): a line, its actions or a focused
  // field that is covered cannot be read or used. Each candidate is first
  // clipped by the containers that scroll or clip it, then probed at its
  // centre and corners; a hit from outside <main> is an occlusion.
  const occluded = [];
  const mainNode = document.querySelector('main');
  if (mainNode !== null && dialogs.length === 0) {
    const candidates = mainNode.querySelectorAll(
      'button, a[href], input, textarea, select, [role="button"], [tabindex="0"], h1, h2, h3, p, li',
    );
    for (const node of candidates) {
      if (!visible(node)) continue;
      let box = rectOf(node);
      for (let parent = node.parentElement; parent !== null && parent !== document.body; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if (style.overflow === 'visible' && style.overflowX === 'visible' && style.overflowY === 'visible') continue;
        const clip = rectOf(parent);
        box = {
          left: Math.max(box.left, clip.left),
          top: Math.max(box.top, clip.top),
          right: Math.min(box.right, clip.right),
          bottom: Math.min(box.bottom, clip.bottom),
        };
      }
      box = {
        left: Math.max(box.left, 0),
        top: Math.max(box.top, 0),
        right: Math.min(box.right, viewportWidth),
        bottom: Math.min(box.bottom, viewportHeight),
      };
      if (box.right - box.left < 6 || box.bottom - box.top < 6) continue;
      const points = [
        [(box.left + box.right) / 2, (box.top + box.bottom) / 2],
        [box.left + 3, box.top + 3],
        [box.right - 3, box.bottom - 3],
      ];
      for (const [x, y] of points) {
        const hit = document.elementFromPoint(x, y);
        if (hit === null || node.contains(hit) || hit.contains(node) || mainNode.contains(hit)) continue;
        // The page itself is not an overlay, nor is development tooling
        // (Next's dev indicator) or the transient toast region.
        if (hit === document.documentElement || hit === document.body) continue;
        if (hit.closest('nextjs-portal, section[aria-label^="Notifications"]') !== null) continue;
        if (hit.closest('[data-sonner-toaster]') !== null) continue;
        occluded.push({
          selector: node.tagName.toLowerCase() + (node.className && typeof node.className === 'string' ? '.' + node.className.split(' ')[0] : ''),
          text: (node.getAttribute('aria-label') ?? node.textContent ?? '').trim().slice(0, 40),
          by: hit.closest('[class]')?.className?.toString().split(' ')[0] ?? hit.tagName.toLowerCase(),
        });
        break;
      }
    }
  }

  // Text cut by a container that hides its overflow, without an ellipsis and
  // without a way to scroll to the rest, cannot be read. Pannable canvases
  // and scaled thumbnails clip by design. Also caught: a nowrap strip that
  // pushes whole items out of sight while showing the first ones.
  const clippedTexts = [];
  const clipsByDesign = '.react-flow, .design-canvas, .mini-screen, .mini-screen-plane, .product-preview-viewport';
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const textNode = walker.currentNode;
    const value = (textNode.textContent ?? '').replace(/[\\s]+/g, ' ').trim();
    const parent = textNode.parentElement;
    if (value.length < 2 || parent === null || !visible(parent)) continue;
    if (parent.closest('.screen-reader-only, .sr-announcement, script, style, noscript, nextjs-portal')) continue;
    const range = document.createRange();
    range.selectNodeContents(textNode);
    const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
    if (rects.length === 0) continue;
    const box = {
      left: Math.min(...rects.map((rect) => rect.left)),
      top: Math.min(...rects.map((rect) => rect.top)),
      right: Math.max(...rects.map((rect) => rect.right)),
      bottom: Math.max(...rects.map((rect) => rect.bottom)),
    };
    if (box.bottom < 0 || box.top > viewportHeight || box.right < 0 || box.left > viewportWidth) continue;
    // Walk up once per axis: the first container that scrolls in an axis
    // makes the rest reachable in that axis; the first that hides overflow
    // in an axis decides whether the text is cut in it.
    let ellipsis = false;
    let doneX = false;
    let doneY = false;
    for (let block = parent; block !== null && block !== document.body && !(doneX && doneY); block = block.parentElement) {
      const style = getComputedStyle(block);
      // An ellipsis is only drawn by a box that itself clips its overflow.
      if ((style.textOverflow === 'ellipsis' && style.overflowX !== 'visible') || Number(style.webkitLineClamp) > 0) ellipsis = true;
      if (block.closest(clipsByDesign) !== null) break;
      const scrolls = (value) => value === 'auto' || value === 'scroll';
      const hides = (value) => value === 'hidden' || value === 'clip';
      const clip = block.getBoundingClientRect();
      // At least 2x2px on show: a 1px visually-hidden box paints nothing.
      const partlyShown = Math.min(box.right, clip.right) - Math.max(box.left, clip.left) >= 2 && Math.min(box.bottom, clip.bottom) - Math.max(box.top, clip.top) >= 2;
      const name = block.tagName.toLowerCase() + (typeof block.className === 'string' && block.className ? '.' + block.className.trim().split(/[\\s]+/)[0] : '');
      if (!doneX && scrolls(style.overflowX)) doneX = true;
      else if (!doneX && hides(style.overflowX)) {
        doneX = true;
        const cutX = Math.max(0, box.right - clip.right, clip.left - box.left);
        const pushedOut = !partlyShown && box.left >= clip.right && box.top < clip.bottom && box.bottom > clip.top && block.scrollWidth > block.clientWidth + 1;
        if (!ellipsis && ((partlyShown && cutX > 1) || pushedOut))
          clippedTexts.push({ text: value.slice(0, 40), by: name, cut: pushedOut ? 'whole' : Math.round(cutX) + 'px wide' });
      }
      if (!doneY && scrolls(style.overflowY)) doneY = true;
      else if (!doneY && hides(style.overflowY)) {
        doneY = true;
        const cutY = Math.max(0, box.bottom - clip.bottom, clip.top - box.top);
        if (!ellipsis && partlyShown && cutY > 2)
          clippedTexts.push({ text: value.slice(0, 40), by: name, cut: Math.round(cutY) + 'px tall' });
      }
    }
  }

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
    occluded: occluded.slice(0, 8),
    occludedCount: occluded.length,
    clippedTexts: clippedTexts.slice(0, 8),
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

/**
 * The surfaces the gate must reach at every viewport. A surface that was not
 * reached -- or that turned out to be a different surface -- is a failure, not
 * a skip: a gate that passes without measuring has measured nothing.
 */
export const ARENA_SURFACES = [
  { surface: 'Plan', label: 'Plan', arena: 'Brainstorm', title: 'Shape the idea' },
  { surface: 'Structure', label: 'Structure', arena: 'System', title: 'Compose the structure' },
  { surface: 'Design', label: 'Design', arena: 'Design', title: 'Design the screens' },
  { surface: 'Preview', label: 'Preview', arena: 'Product', title: 'Try the prototype' },
  { surface: 'Export', label: 'Export', arena: 'Export', title: 'Export the app' },
];

export const REQUIRED_SURFACES = [
  'Projects',
  ...ARENA_SURFACES.map((entry) => entry.surface),
  'Product Pal',
  'Account/Security',
];

/**
 * What is actually on screen, read from the live DOM: which arena the shell
 * says is active, which step the journey marks current, the page's heading,
 * and whether Product Pal and a dialog are visible.
 */
export const SURFACE_PROBE = `(() => {
  const visible = (node) => {
    if (node === null) return false;
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 &&
      rect.top < window.innerHeight && rect.left < window.innerWidth;
  };
  const shell = document.querySelector('.vpp-web-shell');
  const main = document.querySelector('main[data-arena].arena-workspace');
  const current = document.querySelector('nav[aria-label="Project steps"] [aria-current="page"]');
  const heading = [...document.querySelectorAll('h1')].find((node) => node.offsetParent !== null || visible(node));
  const openPal = [...document.querySelectorAll('.product-pal')].find(
    (node) => !node.classList.contains('product-pal-collapsed') && visible(node),
  );
  const dialog = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find(visible);
  return {
    projectsHome: visible(document.querySelector('.projects-workspace')),
    shellArena: shell?.getAttribute('data-arena') ?? null,
    mainArena: main?.getAttribute('data-arena') ?? null,
    currentStep: current?.querySelector('.journey-step-name')?.textContent?.trim() ?? null,
    heading: heading?.textContent?.replace(/\\s+/g, ' ').trim() ?? null,
    palOpen: openPal !== undefined,
    palDrawer: openPal?.classList.contains('product-pal-drawer-open') ?? false,
    dialog: dialog === undefined ? null : (dialog.getAttribute('aria-label') ?? dialog.textContent?.replace(/\\s+/g, ' ').trim().slice(0, 60) ?? ''),
  };
})()`;

/** Why a probe is not the surface that was asked for; empty when it is. */
export const surfaceMismatch = (surface, probe) => {
  const reasons = [];
  if (probe === null || probe === undefined) return ['no probe'];
  if (surface === 'Projects') {
    if (!probe.projectsHome) reasons.push('projects home not shown');
    if (probe.heading !== 'Your projects') reasons.push(`heading "${probe.heading}"`);
    return reasons;
  }
  const arena = ARENA_SURFACES.find((entry) => entry.surface === surface);
  if (arena !== undefined) {
    if (probe.shellArena !== arena.arena) reasons.push(`shell shows ${probe.shellArena}`);
    if (probe.mainArena !== arena.arena) reasons.push(`workspace shows ${probe.mainArena}`);
    if (probe.currentStep !== arena.label) reasons.push(`journey marks ${probe.currentStep}`);
    if (probe.heading !== arena.title) reasons.push(`heading "${probe.heading}"`);
    return reasons;
  }
  if (surface === 'Product Pal') {
    if (!probe.palOpen) reasons.push('Product Pal is not open');
    return reasons;
  }
  if (surface === 'Account/Security') {
    if (probe.dialog === null || !/security/iu.test(probe.dialog))
      reasons.push('account dialog not open');
    return reasons;
  }
  return [`unknown surface ${surface}`];
};

/**
 * Coverage: every required surface at every viewport has exactly one
 * measured reading. Anything missing, skipped or measured twice fails.
 */
export const coverageFailures = (viewports, readings) => {
  const failures = [];
  for (const viewport of viewports)
    for (const surface of REQUIRED_SURFACES) {
      const matches = readings.filter(
        (reading) => reading.viewport === viewport.name && reading.surface === surface,
      );
      if (matches.length === 0)
        failures.push(`${surface} @ ${viewport.name}: SURFACE_NOT_MEASURED`);
      else if (matches.length > 1)
        failures.push(
          `${surface} @ ${viewport.name}: SURFACE_MEASURED_${String(matches.length)}_TIMES`,
        );
    }
  return failures;
};

/** Every failure this gate refuses to pass, read off one surface measurement. */
export const failuresFor = (surface, viewport, layout, axe) => {
  const failures = [];
  const at = `${surface} @ ${viewport}`;
  if (layout === undefined || layout === null || axe === undefined || axe === null)
    return [`${at}: SURFACE_NOT_MEASURED`];
  if (layout.horizontalOverflow > 0)
    failures.push(`${at}: HORIZONTAL_OVERFLOW=${String(layout.horizontalOverflow)}px`);
  for (const node of layout.overflowing)
    failures.push(
      `${at}: element past the viewport (${node.selector} right=${String(node.right)})`,
    );
  for (const action of layout.clippedPrimaryActions)
    failures.push(`${at}: PRIMARY_ACTION_CLIPPING "${action}"`);
  if (layout.productPalOffscreen) failures.push(`${at}: PRODUCT_PAL_OFFSCREEN`);
  for (const node of layout.occluded ?? [])
    failures.push(`${at}: OBSCURED_BY_OVERLAY (${node.selector} "${node.text}" under ${node.by})`);
  for (const node of layout.clippedTexts ?? [])
    failures.push(`${at}: TEXT_CLIPPED ("${node.text}" loses ${node.cut} to ${node.by})`);
  if (layout.modalCollisions > 0)
    failures.push(`${at}: MODAL_COLLISION=${String(layout.modalCollisions)}`);
  if (layout.mains !== 1) failures.push(`${at}: MAIN_COUNT=${String(layout.mains)}`);
  if (layout.headings !== 1) failures.push(`${at}: H1_COUNT=${String(layout.headings)}`);
  if (axe.serious > 0) failures.push(`${at}: AXE_SERIOUS=${String(axe.serious)}`);
  if (axe.critical > 0) failures.push(`${at}: AXE_CRITICAL=${String(axe.critical)}`);
  return failures;
};
