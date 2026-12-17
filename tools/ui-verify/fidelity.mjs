/**
 * Fidelity analysis: what a board draws versus what the app renders.
 *
 * Five independent readings, each able to fail a board on its own:
 *
 *   texts       every string on the board: found in place, moved, only found
 *               composed into other text, or missing; and for the ones found,
 *               whether they are set the same way (family, size, weight,
 *               colour, italic).
 *   controls    every button, icon button, toggle and card the board draws
 *               (the generator tags them .btn / .btn-icon / .hit / .card):
 *               is there a real control in that place, of the same kind, in
 *               the same enabled/disabled state?
 *   panels      every drawn surface (planes, wells, fields, chips) larger than
 *               24x16: is there an element with a visible surface of that
 *               geometry?
 *   structure   a tile-by-tile comparison of edge density and tone between
 *               the two renders: structure the board has and the app lacks
 *               (missing), structure the app has and the board lacks (extra),
 *               and areas whose tone differs.
 *   anomalies   things that are wrong whatever the board says, read for
 *               every text (data regions included): texts cut by a container
 *               without an ellipsis (clipped), content running past the edge
 *               of its drawn box (spills), texts drawn over each other where
 *               no overlay layer separates them (collisions), elements
 *               escaping the window, sideways scrolling, console errors.
 *
 * Content that is data by nature (seeded names, a live conversation, the
 * user's artboard) is declared per board as regions and text patterns, each
 * with a reason, and reported separately so nothing is silently ignored.
 */

/* ------------------------------------------------------------ in the app */
export const domSnapshot = () => {
  const visible = (node) => {
    // checkVisibility also rules out content Chromium lays out but does not
    // render: a closed <details>, a content-visibility: hidden subtree.
    if (typeof node.checkVisibility === 'function' && !node.checkVisibility({ contentVisibilityAuto: true })) return false;
    const style = getComputedStyle(node);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false;
    for (let parent = node.parentElement; parent; parent = parent.parentElement)
      if (Number(getComputedStyle(parent).opacity) === 0) return false;
    return true;
  };
  const family = (value) => (/garamond/iu.test(value) ? 'serif' : /jetbrains|mono/iu.test(value) ? 'mono' : 'sans');
  const texts = [];
  const clipped = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const value = node.textContent.replace(/\s+/gu, ' ').trim();
    if (value.length < 2) continue;
    const parent = node.parentElement;
    if (parent === null || !visible(parent)) continue;
    if (parent.closest('.screen-reader-only, .sr-announcement, script, style, noscript, nextjs-portal')) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
    if (rects.length === 0) continue;
    const box = rects.reduce(
      (acc, rect) => ({ left: Math.min(acc.left, rect.left), top: Math.min(acc.top, rect.top), right: Math.max(acc.right, rect.right), bottom: Math.max(acc.bottom, rect.bottom) }),
      { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
    );
    if (box.bottom < 0 || box.top > innerHeight || box.right < 0 || box.left > innerWidth) continue;
    // Hard clipping: a text cut by a container that hides its overflow,
    // without an ellipsis and without a way to scroll to the rest. Whatever
    // a board draws, a cut word is wrong — so this is read for every text,
    // data regions included. Pannable canvases and scaled thumbnails clip
    // by design and are named here.
    {
      const CLIPS_BY_DESIGN = '.react-flow, .design-canvas, .mini-screen, .mini-screen-plane, .product-preview-viewport';
      const scrolls = (overflow) => overflow === 'auto' || overflow === 'scroll';
      const hides = (overflow) => overflow === 'hidden' || overflow === 'clip';
      // Walk up once per axis: the first container that scrolls in an axis
      // makes the rest reachable in that axis; the first that hides overflow
      // in an axis decides whether the text is cut in it.
      let ellipsis = false;
      let doneX = false;
      let doneY = false;
      for (let block = parent; block && block !== document.body && !(doneX && doneY); block = block.parentElement) {
        const blockStyle = getComputedStyle(block);
        // An ellipsis is only drawn by a box that itself clips its overflow.
        if ((blockStyle.textOverflow === 'ellipsis' && blockStyle.overflowX !== 'visible') || Number(blockStyle.webkitLineClamp) > 0) ellipsis = true;
        if (block.closest(CLIPS_BY_DESIGN)) break;
        const clip = block.getBoundingClientRect();
        // At least 2×2px on show: a 1px visually-hidden box (screen-reader
        // text behind clip-path) paints nothing.
        const partlyShown = Math.min(box.right, clip.right) - Math.max(box.left, clip.left) >= 2 && Math.min(box.bottom, clip.bottom) - Math.max(box.top, clip.top) >= 2;
        const by = `${block.tagName.toLowerCase()}${typeof block.className === 'string' && block.className ? `.${block.className.trim().split(/\s+/u).join('.')}` : ''}`;
        if (!doneX && scrolls(blockStyle.overflowX)) doneX = true;
        else if (!doneX && hides(blockStyle.overflowX)) {
          doneX = true;
          const cutX = Math.max(0, box.right - clip.right, clip.left - box.left);
          // A nowrap strip that pushes whole items out of sight is cut too.
          const pushedOut = !partlyShown && box.left >= clip.right && box.top < clip.bottom && box.bottom > clip.top && block.scrollWidth > block.clientWidth + 1;
          if (!ellipsis && ((partlyShown && cutX > 1) || pushedOut))
            clipped.push({ text: value.slice(0, 60), by, cut: pushedOut ? 'all of it (pushed out of its strip)' : `${cutX.toFixed(1)}px of its width` });
        }
        if (!doneY && scrolls(blockStyle.overflowY)) doneY = true;
        else if (!doneY && hides(blockStyle.overflowY)) {
          doneY = true;
          const cutY = Math.max(0, box.bottom - clip.bottom, clip.top - box.top);
          if (!ellipsis && partlyShown && cutY > 2) clipped.push({ text: value.slice(0, 60), by, cut: `${cutY.toFixed(1)}px of its height` });
        }
      }
    }
    // What actually shows: the box clipped by every container that clips it.
    const shown = { ...box };
    for (let block = parent; block && block !== document.body; block = block.parentElement) {
      const blockStyle = getComputedStyle(block);
      if (blockStyle.overflowX === 'visible' && blockStyle.overflowY === 'visible') continue;
      const clip = block.getBoundingClientRect();
      shown.left = Math.max(shown.left, clip.left);
      shown.top = Math.max(shown.top, clip.top);
      shown.right = Math.min(shown.right, clip.right);
      shown.bottom = Math.min(shown.bottom, clip.bottom);
    }
    if (shown.right - shown.left < 2 || shown.bottom - shown.top < 2) continue;
    const style = getComputedStyle(parent);
    // Cut off: the text's own box is wider than what its nearest clipping block shows.
    let truncated = false;
    for (let block = parent; block && block !== document.body; block = block.parentElement) {
      const blockStyle = getComputedStyle(block);
      if (blockStyle.overflowX !== 'visible' || blockStyle.textOverflow === 'ellipsis' || Number(blockStyle.webkitLineClamp) > 0) {
        truncated = block.scrollWidth > block.clientWidth + 1 || block.scrollHeight > block.clientHeight + 1;
        if (blockStyle.textOverflow === 'ellipsis' || Number(blockStyle.webkitLineClamp) > 0) truncated ||= block.scrollWidth > block.clientWidth + 1;
        break;
      }
    }
    texts.push({
      text: value,
      lines: rects.length,
      x: box.left,
      y: box.top,
      width: box.right - box.left,
      height: box.bottom - box.top,
      mid: rects[0].top + rects[0].height / 2,
      firstX: rects[0].left,
      // Rendered size: a transformed (scaled) text is as big as it is drawn.
      size: (() => {
        let scale = 1;
        for (let block = parent; block && block !== document.body; block = block.parentElement) {
          const transform = getComputedStyle(block).transform;
          if (transform !== 'none') {
            const matrix = new DOMMatrixReadOnly(transform);
            scale *= Math.hypot(matrix.a, matrix.b);
          }
        }
        return +(parseFloat(style.fontSize) * scale).toFixed(2);
      })(),
      weight: Number(style.fontWeight),
      family: family(style.fontFamily),
      italic: style.fontStyle === 'italic',
      // SVG text is painted with fill, not color.
      color: parent instanceof SVGElement ? style.fill : style.color,
      node: parent,
      shown: { x: shown.left, y: shown.top, width: shown.right - shown.left, height: shown.bottom - shown.top },
      truncated: truncated && (style.textOverflow === 'ellipsis' || getComputedStyle(parent.parentElement ?? parent).textOverflow === 'ellipsis' || Number(style.webkitLineClamp) > 0),
    });
  }

  // Field contents: a value, or the placeholder when there is none.
  for (const field of document.querySelectorAll('input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="hidden"]), textarea, select')) {
    if (!visible(field)) continue;
    const shown =
      field.tagName === 'SELECT'
        ? (field.selectedOptions[0]?.textContent ?? '')
        : field.type === 'password' && field.value !== ''
          ? '•'.repeat(field.value.length)
          : field.value || field.getAttribute('placeholder') || '';
    const value = shown.replace(/\s+/gu, ' ').trim();
    if (value.length < 2) continue;
    const rect = field.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > innerHeight) continue;
    // Like any text: only what its scrolling and clipping containers show.
    const fieldShown = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    for (let block = field.parentElement; block && block !== document.body; block = block.parentElement) {
      const blockStyle = getComputedStyle(block);
      if (blockStyle.overflowX === 'visible' && blockStyle.overflowY === 'visible') continue;
      const clip = block.getBoundingClientRect();
      fieldShown.left = Math.max(fieldShown.left, clip.left);
      fieldShown.top = Math.max(fieldShown.top, clip.top);
      fieldShown.right = Math.min(fieldShown.right, clip.right);
      fieldShown.bottom = Math.min(fieldShown.bottom, clip.bottom);
    }
    if (fieldShown.right - fieldShown.left < 2 || fieldShown.bottom - fieldShown.top < 2) continue;
    const style = getComputedStyle(field);
    const placeholder = field.tagName !== 'SELECT' && field.value === '';
    const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.3;
    const multi = field.tagName === 'TEXTAREA';
    const measure = document.createElement('canvas').getContext('2d');
    measure.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const textWidth = measure.measureText(value).width;
    const left = rect.left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth);
    const right = rect.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth);
    const startX = style.textAlign === 'right' || style.textAlign === 'end' ? right - textWidth : style.textAlign === 'center' ? (left + right - textWidth) / 2 : left;
    texts.push({
      text: value,
      lines: 1,
      x: startX,
      y: rect.top,
      width: Math.min(textWidth, rect.width),
      height: rect.height,
      mid: multi ? rect.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop) + lineHeight / 2 : rect.top + rect.height / 2,
      firstX: startX,
      size: parseFloat(style.fontSize),
      weight: Number(style.fontWeight),
      family: family(style.fontFamily),
      italic: style.fontStyle === 'italic',
      color: placeholder ? getComputedStyle(field, '::placeholder').color : style.color,
      truncated: false,
      field: true,
      node: field,
      // The text's own extent inside the field, clipped like the field.
      shown: (() => {
        const left = Math.max(startX, fieldShown.left);
        const right = Math.min(startX + Math.min(textWidth, rect.width), fieldShown.right);
        return { x: left, y: fieldShown.top, width: Math.max(0, right - left), height: fieldShown.bottom - fieldShown.top };
      })(),
    });
  }

  // Controls: everything a person can press or toggle.
  const controls = [...document.querySelectorAll('button, [role="button"], [role="tab"], [role="menuitem"], [role="switch"], [role="radio"], [role="checkbox"], a[href], summary, input[type="checkbox"], input[type="radio"], select, label.toggle')]
    .filter((node) => visible(node))
    .map((node) => {
      const rect = node.getBoundingClientRect();
      return {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        kind: node.matches('.button-accent, .composer-send') ? 'primary' : node.matches('.icon-button, .tool-button') ? 'icon' : node.matches('.button, .account-avatar') ? 'button' : 'other',
        disabled: node.matches(':disabled, [aria-disabled="true"]'),
        label: (node.getAttribute('aria-label') ?? node.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 40),
      };
    })
    .filter((control) => control.width > 0 && control.height > 0);

  // Surfaces: anything with a visible fill, border or shadow.
  const transparent = (value) => value === 'transparent' || /rgba\([^)]*,\s*0\)$/u.test(value);
  const surfaces = [];
  for (const node of document.body.querySelectorAll('*')) {
    const rect = node.getBoundingClientRect();
    if (rect.width < 16 || rect.height < 10 || rect.bottom < 0 || rect.top > innerHeight) continue;
    const style = getComputedStyle(node);
    if (!visible(node)) continue;
    const filled = !transparent(style.backgroundColor) || style.backgroundImage !== 'none';
    const bordered = ['Top', 'Right', 'Bottom', 'Left'].some((side) => parseFloat(style[`border${side}Width`]) > 0 && style[`border${side}Style`] !== 'none' && !transparent(style[`border${side}Color`]));
    const shadowed = style.boxShadow !== 'none';
    const control = node.matches('input, textarea, select, button, svg');
    if (filled || bordered || shadowed || control)
      surfaces.push({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
  }

  // SVG shapes drawn by the app (React Flow labels, marks, rosettes) are surfaces too.
  for (const shape of document.querySelectorAll('svg rect, svg circle')) {
    const rect = shape.getBoundingClientRect();
    if (rect.width < 16 || rect.height < 10 || rect.bottom < 0 || rect.top > innerHeight) continue;
    const fill = shape.getAttribute('fill') ?? getComputedStyle(shape).fill;
    const stroke = shape.getAttribute('stroke') ?? getComputedStyle(shape).stroke;
    if ((fill === 'none' || fill === 'transparent') && (stroke === 'none' || stroke === null)) continue;
    surfaces.push({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
  }

  // Collisions: two separate texts drawn over one another, both actually
  // showing where they overlap (a text under an opaque panel, a sheet or a
  // dialog is covered, not colliding; fields count like any other text).
  // Where two text boxes overlap, the one on top there may have an opaque
  // surface between it and the other (a panel, a tooltip, a sheet): that is
  // one layer covering another, not two texts drawn over each other.
  const opaque = (node) => {
    const style = getComputedStyle(node);
    if (style.backgroundImage !== 'none') return true;
    const rgba = style.backgroundColor.match(/rgba?\(([^)]+)\)/u);
    if (rgba === null) return false;
    const parts = rgba[1].split(',').map((part) => Number(part.trim()));
    return (parts[3] ?? 1) > 0.85;
  };
  // Only a layer out of the flow (a sheet, a dialog, a tooltip, a floating
  // inspector: positioned absolute, fixed or sticky, or lifted by z-index)
  // covers what is under it by design. Text running under an in-flow
  // sibling — a status line under the buttons beside it — is a collision
  // even where the button's surface hides it.
  const overlay = (node) => {
    const style = getComputedStyle(node);
    return style.position === 'absolute' || style.position === 'fixed' || style.position === 'sticky' || (style.position === 'relative' && style.zIndex !== 'auto');
  };
  const coveredAt = (a, b, x, y) => {
    const hit = document.elementFromPoint(x, y);
    if (hit === null) return true;
    const upper = a.node.contains(hit) || hit === a.node ? a : b.node.contains(hit) || hit === b.node ? b : null;
    const lower = upper === a ? b : a;
    if (upper === null) {
      // Neither text is on top where they overlap: covered by a layer over
      // both, or by an in-flow sibling drawn over them (the case above).
      for (let node = hit; node && !node.contains(a.node) && !node.contains(b.node); node = node.parentElement) if (overlay(node)) return true;
      return false;
    }
    let surface = false;
    let lifted = false;
    for (let node = upper.node; node && !node.contains(lower.node); node = node.parentElement) {
      surface ||= opaque(node);
      lifted ||= overlay(node);
    }
    return surface && lifted;
  };
  const collisions = [];
  for (let i = 0; i < texts.length; i += 1)
    for (let j = i + 1; j < texts.length; j += 1) {
      const a = { ...texts[i], ...(texts[i].shown ?? {}) };
      const b = { ...texts[j], ...(texts[j].shown ?? {}) };
      const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      // Where they overlap, the one on top must not be over an opaque
      // surface hiding the other (and something else must not hide both).
      if (!(overlapX > 2 && overlapY > Math.min(a.height, b.height) * 0.35)) continue;
      const x = Math.max(a.x, b.x) + overlapX / 2;
      const y = Math.max(a.y, b.y) + overlapY / 2;
      if (coveredAt(texts[i], texts[j], x, y)) continue;
      collisions.push([a.text.slice(0, 30), b.text.slice(0, 30)]);
    }

  // Spills: a drawn box (a card, a panel, a well: visible border or
  // background) whose in-flow content runs past its edge, so the edge is
  // drawn through the content. Scroll containers and clipping boxes are
  // excluded (their overflow is reachable or hidden), as are canvases.
  const spills = [];
  const drawn = (style) =>
    (parseFloat(style.borderBottomWidth) > 0 && !/rgba\([^)]*,\s*0\)|transparent/u.test(style.borderBottomColor)) ||
    (style.backgroundImage !== 'none') ||
    !/rgba\([^)]*,\s*0\)|transparent/u.test(style.backgroundColor);
  for (const box of document.body.querySelectorAll('div, section, article, aside, form, li, fieldset')) {
    const style = getComputedStyle(box);
    if (style.overflowX !== 'visible' || style.overflowY !== 'visible' || style.display === 'contents' || !visible(box)) continue;
    if (box.closest('.react-flow, .design-canvas, .mini-screen, .mini-screen-plane, .product-preview-viewport, nextjs-portal, [data-sonner-toaster]')) continue;
    if (!drawn(style)) continue;
    const rect = box.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 24 || rect.bottom < 0 || rect.top > innerHeight) continue;
    let worst = null;
    for (const child of box.querySelectorAll('button, a[href], input, textarea, select, p, h1, h2, h3, h4, li, code, pre, [role="button"]')) {
      const childStyle = getComputedStyle(child);
      if (childStyle.position === 'absolute' || childStyle.position === 'fixed' || !visible(child)) continue;
      // Only content laid out by this box: stop at a nearer clipping or positioned container.
      let owner = child.parentElement;
      let ownedHere = true;
      for (; owner && owner !== box; owner = owner.parentElement) {
        const ownerStyle = getComputedStyle(owner);
        if (ownerStyle.overflowX !== 'visible' || ownerStyle.overflowY !== 'visible' || ownerStyle.position === 'absolute' || ownerStyle.position === 'fixed') {
          ownedHere = false;
          break;
        }
      }
      if (!ownedHere) continue;
      const childRect = child.getBoundingClientRect();
      if (childRect.width === 0 || childRect.height === 0) continue;
      const past = Math.max(childRect.bottom - rect.bottom, childRect.right - rect.right, rect.left - childRect.left, rect.top - childRect.top);
      if (past > 2 && (worst === null || past > worst.past)) worst = { past, child };
    }
    if (worst !== null)
      spills.push(
        `${box.tagName.toLowerCase()}.${String(box.className).trim().split(/\s+/u)[0] ?? ''} — ${worst.child.tagName.toLowerCase()} "${(worst.child.getAttribute('aria-label') ?? worst.child.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 30)}" runs ${worst.past.toFixed(0)}px past its edge`,
      );
  }
  // Report the innermost box once per spilling element.
  const spillsUnique = [...new Set(spills)];

  // Escapes: elements past the window's edge that nothing clips.
  const escapes = [];
  for (const node of document.body.querySelectorAll('*')) {
    const rect = node.getBoundingClientRect();
    if (rect.width === 0 || rect.right <= innerWidth + 1 || getComputedStyle(node).position === 'fixed') continue;
    let contained = false;
    for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.overflowX !== 'visible' && parent.getBoundingClientRect().right <= innerWidth + 1) {
        contained = true;
        break;
      }
    }
    if (!contained) escapes.push(node.tagName.toLowerCase() + (typeof node.className === 'string' && node.className ? `.${node.className.split(' ')[0]}` : ''));
  }

  return {
    texts: texts.map(({ node, ...item }) => item),
    clipped,
    spills: spillsUnique.slice(0, 10),
    controls,
    surfaces,
    collisions: collisions.slice(0, 20),
    escapes: [...new Set(escapes)].slice(0, 10),
    sideways: document.documentElement.scrollWidth > innerWidth + 1,
    bodyText: [document.body.innerText, ...[...document.querySelectorAll('input, textarea')].map((field) => field.value)].join(' ').replace(/\s+/gu, ' '),
  };
};

/* ------------------------------------------------------------ on the board */
export const svgSnapshot = () => {
  const family = (value) => (/garamond/iu.test(value) ? 'serif' : /jetbrains|mono/iu.test(value) ? 'mono' : 'sans');
  const inDefs = (node) => node.closest('defs, pattern, clipPath, mask, symbol, marker') !== null;
  const opacityOf = (node) => {
    let value = 1;
    for (let current = node; current && current.tagName !== 'svg'; current = current.parentElement) {
      const own = current.getAttribute('opacity');
      if (own !== null) value *= Number(own);
    }
    return value;
  };
  /**
   * Drawn underneath a later, opaque layer that wholly contains it (a sheet
   * over the ask bar, a dialog over the page): the board does not show it,
   * whatever is topmost at its centre (often the covering layer's own text).
   */
  const underLayer = (node, rect) => {
    const stack = document.elementsFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return stack.some((layer) => {
      if (layer === node || node.contains(layer) || layer.tagName !== 'rect') return false;
      if ((layer.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING) === 0) return false;
      if (/url\(#(g-halo|g-fade|p-|g-lamp|grain|g-spot)/u.test(layer.getAttribute('fill') ?? '') || layer.getAttribute('fill') === 'none') return false;
      if (opacityOf(layer) * Number(layer.getAttribute('fill-opacity') ?? 1) < 0.9) return false;
      const box = layer.getBoundingClientRect();
      return box.left <= rect.left + 1 && box.top <= rect.top + 1 && box.right >= rect.right - 1 && box.bottom >= rect.bottom - 1;
    });
  };
  const texts = [...document.querySelectorAll('text')]
    .filter((node) => !inDefs(node))
    .map((node) => {
      const rect = node.getBoundingClientRect();
      const host = node.closest('[font-family]') ?? node;
      return {
        text: node.textContent.replace(/\s+/gu, ' ').trim(),
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        mid: rect.top + rect.height / 2,
        size: (() => {
          const ctm = node.getCTM();
          const scale = ctm === null ? 1 : Math.hypot(ctm.a, ctm.b);
          return +(Number(node.getAttribute('font-size') ?? host.getAttribute('font-size') ?? 0) * scale).toFixed(2);
        })(),
        scaled: (() => {
          const ctm = node.getCTM();
          return ctm !== null && Math.abs(Math.hypot(ctm.a, ctm.b) - 1) > 0.01;
        })(),
        weight: Number(node.getAttribute('font-weight') ?? 400),
        family: family(node.getAttribute('font-family') ?? host.getAttribute('font-family') ?? ''),
        italic: (node.getAttribute('font-style') ?? '') === 'italic',
        color: node.getAttribute('fill') ?? '#000',
        opacity: opacityOf(node) * Number(node.getAttribute('fill-opacity') ?? 1),
        inControl: node.closest('.btn, .hit') !== null,
        // Drawn under something opaque (a sheet, a dialog): not on the board.
        covered: (() => {
          const hit = document.elementFromPoint(rect.left + Math.min(rect.width, 8) / 2 + 1, rect.top + rect.height / 2);
          if (hit === null || hit === node || node.contains(hit)) return false;
          const group = node.closest('g');
          if (group !== null && group.contains(hit) && hit.tagName !== 'rect') return false;
          return hit.tagName === 'rect' && Number(hit.getAttribute('opacity') ?? 1) * Number(hit.getAttribute('fill-opacity') ?? 1) > 0.9 && !/url\(#(g-halo|g-fade|p-|g-lamp|grain)/u.test(hit.getAttribute('fill') ?? '') && (hit.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING) !== 0;
        })() || underLayer(node, rect),
      };
    })
    .filter((item) => item.text.length >= 2 && item.opacity > 0.05)
    .filter((item) => !item.covered);

  const kindOf = (node) => {
    const classes = node.getAttribute('class') ?? '';
    if (/btn-primary/u.test(classes)) return 'primary';
    if (/btn-icon/u.test(classes)) return 'icon';
    if (/\bbtn\b/u.test(classes)) return 'button';
    return 'other';
  };
  const controls = [...document.querySelectorAll('g.btn, g.hit')]
    .filter((node) => !inDefs(node) && node.parentElement?.closest('g.btn, g.hit') === null)
    .map((node) => {
      const rect = node.getBoundingClientRect();
      return {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        kind: kindOf(node),
        disabled: opacityOf(node) < 0.5,
        label: [...node.querySelectorAll('text')].map((text) => text.textContent.trim()).join(' ').slice(0, 40),
        node,
      };
    })
    .filter((control) => control.width > 4 && control.height > 4)
    .filter((control) => {
      const hit = document.elementFromPoint(control.x + control.width / 2, control.y + control.height / 2);
      if (underLayer(control.node, { left: control.x, top: control.y, right: control.x + control.width, bottom: control.y + control.height, width: control.width, height: control.height })) return false;
      return hit === null || control.node.contains(hit) || !(hit.tagName === 'rect' && (hit.compareDocumentPosition(control.node) & Node.DOCUMENT_POSITION_PRECEDING) !== 0 && Number(hit.getAttribute('opacity') ?? 1) > 0.9);
    })
    .map(({ node, ...control }) => control);

  const board = document.querySelector('svg').getBoundingClientRect();
  const seen = new Set();
  const panels = [...document.querySelectorAll('rect')]
    .filter((node) => !inDefs(node))
    .map((node) => {
      const rect = node.getBoundingClientRect();
      const fill = node.getAttribute('fill') ?? '#000';
      const stroke = node.getAttribute('stroke');
      const fillOpacity = Number(node.getAttribute('fill-opacity') ?? 1);
      return { x: rect.left, y: rect.top, width: rect.width, height: rect.height, fill, stroke, opacity: opacityOf(node) * fillOpacity, cls: node.getAttribute('class') ?? '', under: underLayer(node, rect) };
    })
    .filter((rect) => !rect.under)
    .filter((rect) => rect.width >= 24 && rect.height >= 16)
    .filter((rect) => !(rect.width >= board.width * 0.95 && rect.height >= board.height * 0.6))
    .filter((rect) => !/g-halo|g-lamp|grain|g-spot|g-fade|p-dots|p-hatch|p-grid/u.test(rect.fill))
    .filter((rect) => rect.opacity > 0.2 && (rect.fill !== 'none' || (rect.stroke !== null && rect.stroke !== 'none')))
    .filter((rect) => rect.cls !== 'bg')
    .filter((rect) => {
      const key = [rect.x, rect.y, rect.width, rect.height].map((value) => Math.round(value)).join(',');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  return { texts, controls, panels };
};

/* --------------------------------------------------------------- helpers */
const parseColor = (value) => {
  if (typeof value !== 'string') return null;
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/iu);
  if (hex) {
    const digits = hex[1].length === 3 ? hex[1].split('').map((digit) => digit + digit).join('') : hex[1];
    return [0, 2, 4].map((index) => parseInt(digits.slice(index, index + 2), 16));
  }
  const rgb = value.match(/rgba?\(([^)]+)\)/u);
  if (rgb) return rgb[1].split(',').slice(0, 3).map((part) => Number(part.trim()));
  return null;
};
const colorDistance = (a, b) => {
  const x = parseColor(a);
  const y = parseColor(b);
  if (x === null || y === null) return 0;
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
};
const iou = (a, b) => {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  const inter = w * h;
  return inter / (a.width * a.height + b.width * b.height - inter);
};
const inside = (item, regions) =>
  regions.some(([x, y, w, h]) => {
    const cx = item.x + (item.width ?? 0) / 2;
    const cy = (item.mid ?? item.y + (item.height ?? 0) / 2);
    return cx >= x && cx <= x + w && cy >= y && cy <= y + h;
  });
// The boards draw a focused field's caret as a trailing "|".
const normalise = (value) =>
  value.replace(/[‘’]/gu, "'").replace(/[“”]/gu, '"').replace(/\s+/gu, ' ').trim().replace(/\s?\|$/u, '').trim();

/* ------------------------------------------------------------- analysis */
/**
 * @param dom     domSnapshot() of the app
 * @param svg     svgSnapshot() of the board
 * @param data    { regions: [[x,y,w,h,reason]], texts: [RegExp], reason }
 */
export const analyse = (dom, svg, data = {}) => {
  const regions = data.regions ?? [];
  const dataText = (text) => (data.texts ?? []).some((pattern) => pattern.test(text));
  const isData = (item) => inside(item, regions) || dataText(item.text ?? '');

  /* texts */
  const used = new Set();
  const texts = { matched: 0, moved: [], composed: [], missing: [], styled: [], cut: [], data: 0 };
  // A board string ending in "…" is the board fitting it to a width; the app
  // does the same with CSS, so the app's full string must start with it and
  // actually be cut.
  const same = (candidate, item) => {
    const board = normalise(item.text);
    const app = normalise(candidate.text);
    if (app === board) return true;
    return board.endsWith('…') && app.startsWith(board.slice(0, -1).trimEnd()) && candidate.truncated;
  };
  const styleOf = (candidate, item) => {
    const style = [];
    if (Math.abs(candidate.size - item.size) > 0.6) style.push(`size ${candidate.size}≠${item.size}`);
    if (candidate.family !== item.family) style.push(`family ${candidate.family}≠${item.family}`);
    if (Math.abs(candidate.weight - item.weight) > 100) style.push(`weight ${candidate.weight}≠${item.weight}`);
    if (candidate.italic !== item.italic) style.push(`italic ${candidate.italic}≠${item.italic}`);
    const distance = colorDistance(candidate.color, item.color);
    if (distance > 60) style.push(`colour ${candidate.color}≠${item.color}`);
    return style;
  };
  for (const item of svg.texts) {
    if (isData(item)) {
      texts.data += 1;
      // Where it sits is data; how it is set is still the board's — unless
      // the region is the person's own content (an artboard, a preview).
      const contentRegion = regions.some((region) => region[5] === 'content' && inside(item, [region]));
      const twin = dom.texts
        .filter((candidate) => normalise(candidate.text) === normalise(item.text))
        .map((candidate) => ({ candidate, distance: Math.hypot(candidate.firstX - item.x, candidate.mid - item.mid) }))
        .filter((entry) => entry.distance < 120)
        .sort((a, b) => a.distance - b.distance)[0]?.candidate;
      if (twin !== undefined && !contentRegion && (item.size > 6 || twin.size > 6)) {
        const style = styleOf(twin, item);
        if (style.length > 0 && !item.scaled) texts.styled.push({ text: item.text.slice(0, 40), style: style.join(', '), data: true });
      }
      continue;
    }
    let best = null;
    dom.texts.forEach((candidate, index) => {
      if (used.has(index) || !same(candidate, item)) return;
      const distance = Math.hypot(candidate.firstX - item.x, candidate.mid - item.mid);
      if (best === null || distance < best.distance) best = { index, candidate, distance };
    });
    if (best === null) {
      if (normalise(dom.bodyText).includes(normalise(item.text))) texts.composed.push(item.text.slice(0, 60));
      else texts.missing.push({ text: item.text.slice(0, 60), at: [Math.round(item.x), Math.round(item.y)] });
      continue;
    }
    used.add(best.index);
    texts.matched += 1;
    const { candidate } = best;
    if (candidate.truncated && !item.text.endsWith('…')) texts.cut.push(item.text.slice(0, 46));
    const dx = candidate.firstX - item.x;
    const dy = candidate.mid - item.mid;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2)
      texts.moved.push({ text: item.text.slice(0, 46), dx: +dx.toFixed(1), dy: +dy.toFixed(1) });
    const style = styleOf(candidate, item);
    if (style.length > 0) texts.styled.push({ text: item.text.slice(0, 40), style: style.join(', ') });
  }
  const designStrings = new Set(svg.texts.map((item) => normalise(item.text)));
  const extra = dom.texts
    .filter((item, index) => !used.has(index) && !designStrings.has(normalise(item.text)) && !isData(item))
    .map((item) => item.text.slice(0, 50));

  /* controls */
  const controls = { matched: 0, missing: [], kind: [], state: [], data: 0 };
  const takenControls = new Set();
  for (const control of svg.controls) {
    if (inside(control, regions)) {
      controls.data += 1;
      continue;
    }
    let best = null;
    dom.controls.forEach((candidate, index) => {
      if (takenControls.has(index)) return;
      const overlap = iou(control, candidate);
      if (overlap > 0.35 && (best === null || overlap > best.overlap)) best = { index, candidate, overlap };
    });
    if (best === null) {
      controls.missing.push({ kind: control.kind, label: control.label, at: [Math.round(control.x), Math.round(control.y), Math.round(control.width), Math.round(control.height)] });
      continue;
    }
    takenControls.add(best.index);
    controls.matched += 1;
    const { candidate } = best;
    if (control.kind !== 'other' && candidate.kind !== 'other' && control.kind !== candidate.kind)
      controls.kind.push({ label: control.label || candidate.label, board: control.kind, app: candidate.kind });
    if (control.kind !== 'other' && control.disabled !== candidate.disabled)
      controls.state.push({ label: control.label || candidate.label, board: control.disabled ? 'disabled' : 'enabled', app: candidate.disabled ? 'disabled' : 'enabled' });
  }

  /* panels */
  const panels = { matched: 0, missing: [], data: 0 };
  for (const panel of svg.panels) {
    if (inside(panel, regions)) {
      panels.data += 1;
      continue;
    }
    const hit = dom.surfaces.some((surface) => iou(panel, surface) > 0.72);
    if (hit) panels.matched += 1;
    else panels.missing.push([Math.round(panel.x), Math.round(panel.y), Math.round(panel.width), Math.round(panel.height)]);
  }

  return { texts: { ...texts, extra: extra.slice(0, 30), extraCount: extra.length }, controls, panels };
};

/* ------------------------------------------------------- pixel structure */
/**
 * Runs in a blank page: loads both renders, compares edge density and tone
 * per 16px tile, groups flagged tiles into regions and paints a heat map.
 */
export const structureDiff = async (browser, appPng, designPng, width, height, regions, heatPath) => {
  const page = await browser.newPage();
  await page.setViewport({ width, height });
  await page.setContent('<body style="margin:0;background:#000"><canvas id="heat"></canvas></body>');
  const result = await page.evaluate(
    async (a, b, w, h, masked) => {
      const load = (data) =>
        new Promise((resolve) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.src = `data:image/png;base64,${data}`;
        });
      const [appImage, boardImage] = await Promise.all([load(a), load(b)]);
      const pixels = (image) => {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        const { data } = context.getImageData(0, 0, w, h);
        const gray = new Float32Array(w * h);
        for (let i = 0; i < w * h; i += 1) gray[i] = 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2];
        return gray;
      };
      const edges = (gray) => {
        const out = new Float32Array(w * h);
        for (let y = 1; y < h - 1; y += 1)
          for (let x = 1; x < w - 1; x += 1) {
            const i = y * w + x;
            const gx = -gray[i - w - 1] - 2 * gray[i - 1] - gray[i + w - 1] + gray[i - w + 1] + 2 * gray[i + 1] + gray[i + w + 1];
            const gy = -gray[i - w - 1] - 2 * gray[i - w] - gray[i - w + 1] + gray[i + w - 1] + 2 * gray[i + w] + gray[i + w + 1];
            out[i] = Math.hypot(gx, gy);
          }
        return out;
      };
      // A line that moved by a pixel or two is the same line: each edge map
      // is compared against the other dilated by 2px.
      // The strongest edge within 2px: a line that moved a pixel, or is drawn
      // a little fainter, is still the same line.
      const dilate = (map) => {
        const horizontal = new Float32Array(w * h);
        for (let y = 0; y < h; y += 1)
          for (let x = 0; x < w; x += 1) {
            let best = 0;
            for (let k = -2; k <= 2; k += 1) {
              const xx = x + k;
              if (xx >= 0 && xx < w && map[y * w + xx] > best) best = map[y * w + xx];
            }
            horizontal[y * w + x] = best;
          }
        const out = new Float32Array(w * h);
        for (let y = 0; y < h; y += 1)
          for (let x = 0; x < w; x += 1) {
            let best = 0;
            for (let k = -2; k <= 2; k += 1) {
              const yy = y + k;
              if (yy >= 0 && yy < h && horizontal[yy * w + x] > best) best = horizontal[yy * w + x];
            }
            out[y * w + x] = best;
          }
        return out;
      };
      const appGray = pixels(appImage);
      const boardGray = pixels(boardImage);
      const appEdges = edges(appGray);
      const boardEdges = edges(boardGray);
      const appNear = dilate(appEdges);
      const boardNear = dilate(boardEdges);
      const T = 16;
      const cols = Math.ceil(w / T);
      const rows = Math.ceil(h / T);
      const isMasked = (tx, ty) => masked.some(([x, y, mw, mh]) => tx * T + T / 2 >= x && tx * T + T / 2 <= x + mw && ty * T + T / 2 >= y && ty * T + T / 2 <= y + mh);
      const flags = { missing: [], extra: [], tone: [] };
      const grid = new Int8Array(cols * rows);
      let counted = 0;
      for (let ty = 0; ty < rows; ty += 1)
        for (let tx = 0; tx < cols; tx += 1) {
          if (isMasked(tx, ty)) {
            grid[ty * cols + tx] = -1;
            continue;
          }
          counted += 1;
          let ea = 0;
          let eb = 0;
          let la = 0;
          let lb = 0;
          let n = 0;
          // Edges are compared with a 2px tolerance: a line that moved a
          // pixel is the same line.
          for (let y = ty * T; y < Math.min(h, ty * T + T); y += 1)
            for (let x = tx * T; x < Math.min(w, tx * T + T); x += 1) {
              const i = y * w + x;
              n += 1;
              la += appGray[i];
              lb += boardGray[i];
              // An edge is "there" when the other render has one at least half
              // as strong nearby.
              if (boardEdges[i] > 60 && appNear[i] < Math.max(30, boardEdges[i] * 0.5)) eb += 1;
              // Extra is stricter: a border drawn crisper than the board's
              // antialiased stroke is not something the board lacks.
              if (appEdges[i] > 60 && boardNear[i] < Math.max(30, appEdges[i] * 0.3)) ea += 1;
            }
          const extraShare = ea / n;
          const missingShare = eb / n;
          const tone = Math.abs(la / n - lb / n);
          let flag = 0;
          if (missingShare > 0.05) flag = 1; // the board has structure here the app lacks
          else if (extraShare > 0.05) flag = 2; // the app has structure the board lacks
          else if (tone > 14) flag = 3; // same structure, different tone
          grid[ty * cols + tx] = flag;
        }
      // Regions: 8-connected groups of the same flag.
      const seen = new Uint8Array(cols * rows);
      const groups = [];
      for (let i = 0; i < cols * rows; i += 1) {
        const flag = grid[i];
        if (flag <= 0 || seen[i]) continue;
        const stack = [i];
        seen[i] = 1;
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let tiles = 0;
        while (stack.length) {
          const at = stack.pop();
          const x = at % cols;
          const y = Math.floor(at / cols);
          tiles += 1;
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
          for (let oy = -1; oy <= 1; oy += 1)
            for (let ox = -1; ox <= 1; ox += 1) {
              const nx = x + ox;
              const ny = y + oy;
              if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
              const j = ny * cols + nx;
              if (!seen[j] && grid[j] === flag) {
                seen[j] = 1;
                stack.push(j);
              }
            }
        }
        groups.push({ flag, tiles, box: [minX * T, minY * T, (maxX - minX + 1) * T, (maxY - minY + 1) * T] });
      }
      for (const group of groups) flags[['', 'missing', 'extra', 'tone'][group.flag]].push({ tiles: group.tiles, box: group.box });
      for (const key of Object.keys(flags)) flags[key].sort((x, y) => y.tiles - x.tiles);
      const share = (key) => flags[key].reduce((sum, group) => sum + group.tiles, 0) / Math.max(1, counted);

      // Heat map: the board, dimmed; missing red, extra blue, tone amber; masked hatched grey.
      const heat = document.getElementById('heat');
      heat.width = w;
      heat.height = h;
      const context = heat.getContext('2d');
      context.globalAlpha = 0.45;
      context.drawImage(boardImage, 0, 0);
      context.globalAlpha = 1;
      const colours = { 1: 'rgba(255,40,40,0.55)', 2: 'rgba(60,120,255,0.5)', 3: 'rgba(255,190,0,0.35)', '-1': 'rgba(120,120,120,0.25)' };
      for (let i = 0; i < cols * rows; i += 1) {
        const flag = grid[i];
        if (flag === 0) continue;
        context.fillStyle = colours[flag];
        context.fillRect((i % cols) * T, Math.floor(i / cols) * T, T, T);
      }
      context.lineWidth = 2;
      for (const group of groups.filter((item) => item.tiles >= 4)) {
        context.strokeStyle = { 1: '#ff3b3b', 2: '#4d8dff', 3: '#ffbf00' }[group.flag];
        context.strokeRect(...group.box);
      }
      return { counted, missing: flags.missing.slice(0, 12), extra: flags.extra.slice(0, 12), tone: flags.tone.slice(0, 12), share: { missing: share('missing'), extra: share('extra'), tone: share('tone') } };
    },
    appPng.toString('base64'),
    designPng.toString('base64'),
    width,
    height,
    regions.map(([x, y, w, h]) => [x, y, w, h]),
  );
  await page.screenshot({ path: heatPath });
  await page.close();
  return result;
};

/* ---------------------------------------------------------------- verdict */
export const THRESHOLDS = {
  moved: 0,
  missingTexts: 0,
  styled: 0,
  missingControls: 0,
  controlKind: 0,
  controlState: 0,
  missingPanels: 0,
  structureRegionTiles: 8,
  extraRegionTiles: 12,
  structureMissingShare: 0.02,
  collisions: 0,
  escapes: 0,
};

/**
 * Every finding becomes one line, so each can be judged on its own.
 * allow: [{ match: RegExp, why }] — a documented, deliberate difference. A
 * finding it matches is reported as allowed (with the why), never dropped.
 */
export const verdictFor = (analysis, structure, anomalies, expectations, thresholds = THRESHOLDS, anchors = [], allow = []) => {
  const items = [];
  const { texts, controls, panels } = analysis;
  for (const item of texts.missing) items.push(`text missing: "${item.text}" @${item.at.join(',')}`);
  for (const item of texts.moved) items.push(`text out of place: "${item.text}" by ${item.dx},${item.dy}`);
  for (const item of texts.styled) items.push(`text set differently: "${item.text}" (${item.style})${item.data ? ' [in a data region]' : ''}`);
  for (const item of texts.cut) items.push(`text cut off where the board shows it whole: "${item}"`);
  for (const item of controls.missing) items.push(`control missing: ${item.kind} "${item.label}" @${item.at.join(',')}`);
  for (const item of controls.kind) items.push(`control of another kind: "${item.label}" is ${item.app}, board ${item.board}`);
  for (const item of controls.state) items.push(`control in another state: "${item.label}" is ${item.app}, board ${item.board}`);
  for (const box of panels.missing) items.push(`surface without a match: ${box.join(',')}`);
  for (const group of structure.missing.filter((entry) => entry.tiles >= thresholds.structureRegionTiles))
    items.push(`structure missing: region ${group.box.join(',')} (${group.tiles} tiles)`);
  for (const group of structure.extra.filter((entry) => entry.tiles >= thresholds.extraRegionTiles))
    items.push(`structure extra: region ${group.box.join(',')} (${group.tiles} tiles) — the app draws something the board does not`);
  if (structure.share.missing > thresholds.structureMissingShare)
    items.push(`structure missing: ${(structure.share.missing * 100).toFixed(1)}% of compared tiles`);
  for (const item of anomalies.clipped ?? []) items.push(`text clipped without an ellipsis: "${item.text}" loses ${item.cut} to ${item.by}`);
  for (const item of anomalies.spills ?? []) items.push(`content spills out of its box: ${item}`);
  for (const pair of anomalies.collisions) items.push(`texts collide: "${pair[0]}" × "${pair[1]}"`);
  for (const escape of anomalies.escapes) items.push(`layout escapes the window: ${escape}`);
  if (anomalies.sideways) items.push('layout escapes the window: the document scrolls sideways');
  for (const error of anomalies.errors) items.push(`page error: ${error.slice(0, 160)}`);
  for (const failed of expectations.filter((item) => !item.ok)) items.push(`state: ${failed.description} — ${failed.detail}`);
  for (const anchor of anchors) {
    if (anchor.unmatched) items.push(`component not found in both renders: "${anchor.name}"`);
    else if (anchor.missing > 0.25)
      items.push(`component differs: "${anchor.name}" (${(anchor.missing * 100).toFixed(0)}% of its drawn structure missing, ${(anchor.extra * 100).toFixed(0)}% extra)`);
  }
  const allowed = [];
  const reasons = [];
  for (const item of items) {
    const rule = allow.find((entry) => entry.match.test(item));
    if (rule === undefined) reasons.push(item);
    else allowed.push(`${item} — ${rule.why}`);
  }
  return { pass: reasons.length === 0, reasons, allowed };
};

/* ---------------------------------------------------------- expectations */
/**
 * Declared component and state expectations, evaluated in the app page.
 * Each is { description, selector, count?, min?, absent?, text?, attr? }.
 */
export const checkExpectations = async (page, expectations = []) => {
  const results = [];
  for (const expectation of expectations) {
    const found = await page.evaluate((item) => {
      const visible = (node) => {
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0;
      };
      const nodes = [...document.querySelectorAll(item.selector)].filter(visible);
      const texts = nodes.flatMap((node) => [node.getAttribute('aria-label') ?? '', node.textContent ?? '', node.value ?? ''].map((value) => String(value).replace(/\s+/gu, ' ').trim()).filter(Boolean));
      const attrs = item.attr ? nodes.map((node) => node.getAttribute(item.attr[0])) : [];
      return { count: nodes.length, texts, attrs };
    }, expectation);
    let ok = true;
    let detail = `found ${found.count}`;
    if (expectation.absent) ok = found.count === 0;
    else if (expectation.count !== undefined) ok = found.count === expectation.count;
    else ok = found.count >= (expectation.min ?? 1);
    if (ok && expectation.text !== undefined) {
      ok = found.texts.some((text) => (expectation.text instanceof RegExp ? expectation.text.test(text) : text === expectation.text));
      detail = `texts ${JSON.stringify(found.texts.slice(0, 3))}`;
    }
    if (ok && expectation.attr !== undefined) {
      ok = found.attrs.some((value) => value === expectation.attr[1]);
      detail = `${expectation.attr[0]}=${JSON.stringify(found.attrs.slice(0, 3))}`;
    }
    results.push({ description: expectation.description, ok, detail });
  }
  return results;
};

/* ------------------------------------------------------ anchored crops */
/**
 * Where a component's position is data (a part on the canvas, a message in a
 * conversation), its appearance still is not. Each anchor names a text and a
 * box relative to it; the same box is cut from both renders around that text
 * and compared for missing and extra structure.
 */
export const anchoredDiff = async (browser, appPng, designPng, width, height, pairs) => {
  if (pairs.length === 0) return [];
  const page = await browser.newPage();
  await page.setViewport({ width, height });
  await page.setContent('<body></body>');
  const results = await page.evaluate(
    async (a, b, w, h, list) => {
      const load = (data) =>
        new Promise((resolve) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.src = `data:image/png;base64,${data}`;
        });
      const [appImage, boardImage] = await Promise.all([load(a), load(b)]);
      const crop = (image, [x, y, cw, ch]) => {
        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        const context = canvas.getContext('2d');
        context.fillStyle = '#000';
        context.fillRect(0, 0, cw, ch);
        context.drawImage(image, -Math.round(x), -Math.round(y));
        const { data } = context.getImageData(0, 0, cw, ch);
        const gray = new Float32Array(cw * ch);
        for (let i = 0; i < cw * ch; i += 1) gray[i] = 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2];
        return gray;
      };
      const edges = (gray, cw, ch) => {
        const out = new Float32Array(cw * ch);
        for (let y = 1; y < ch - 1; y += 1)
          for (let x = 1; x < cw - 1; x += 1) {
            const i = y * cw + x;
            const gx = -gray[i - cw - 1] - 2 * gray[i - 1] - gray[i + cw - 1] + gray[i - cw + 1] + 2 * gray[i + 1] + gray[i + cw + 1];
            const gy = -gray[i - cw - 1] - 2 * gray[i - cw] - gray[i - cw + 1] + gray[i + cw - 1] + 2 * gray[i + cw] + gray[i + cw + 1];
            out[i] = Math.hypot(gx, gy);
          }
        return out;
      };
      const near = (map, cw, ch) => {
        const out = new Float32Array(cw * ch);
        for (let y = 0; y < ch; y += 1)
          for (let x = 0; x < cw; x += 1) {
            let best = 0;
            for (let dy = -2; dy <= 2; dy += 1)
              for (let dx = -2; dx <= 2; dx += 1) {
                const xx = x + dx;
                const yy = y + dy;
                if (xx >= 0 && yy >= 0 && xx < cw && yy < ch && map[yy * cw + xx] > best) best = map[yy * cw + xx];
              }
            out[y * cw + x] = best;
          }
        return out;
      };
      return list.map((pair) => {
        const [, , cw, ch] = pair.app;
        const appEdges = edges(crop(appImage, pair.app), cw, ch);
        const boardEdges = edges(crop(boardImage, pair.board), cw, ch);
        const appNear = near(appEdges, cw, ch);
        const boardNear = near(boardEdges, cw, ch);
        let missing = 0;
        let extra = 0;
        let boardTotal = 0;
        for (let i = 0; i < cw * ch; i += 1) {
          if (boardEdges[i] > 60) boardTotal += 1;
          if (boardEdges[i] > 60 && appNear[i] < Math.max(30, boardEdges[i] * 0.5)) missing += 1;
          if (appEdges[i] > 60 && boardNear[i] < Math.max(30, appEdges[i] * 0.3)) extra += 1;
        }
        return { name: pair.name, missing: boardTotal === 0 ? 0 : missing / boardTotal, extra: boardTotal === 0 ? 0 : extra / boardTotal };
      });
    },
    appPng.toString('base64'),
    designPng.toString('base64'),
    width,
    height,
    pairs,
  );
  await page.close();
  return results;
};

/** Pairs each anchor with where its text sits in each render. */
export const anchorPairs = (dom, svg, anchors = []) =>
  anchors.flatMap((anchor) => {
    const board = svg.texts.find((item) => item.text === anchor.text);
    const app = dom.texts.find((item) => item.text === anchor.text);
    if (board === undefined || app === undefined) return [{ name: anchor.text, unmatched: true }];
    const [dx, dy, w, h] = anchor.box;
    return [{ name: anchor.text, app: [app.firstX + dx, app.y + dy, w, h], board: [board.x + dx, board.y + dy, w, h] }];
  });
