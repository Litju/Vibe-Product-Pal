/**
 * The only code run beside a generated app. It runs in the browser's isolated world, so the
 * app can neither see nor change it, and none of it comes from a caller.
 */

/** Two painted frames: what was just changed is on screen. */
export const NEXT_PAINT =
  'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))';

export const PAGE_FACTS = `(() => {
  const root = document.documentElement;
  const width = root.clientWidth;
  const seen = [];
  const pageWidth = Math.max(root.scrollWidth, document.body ? document.body.scrollWidth : 0);
  if (pageWidth > width + 1)
    for (const element of document.querySelectorAll('body *')) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.right <= width + 1) continue;
      const id = element.id ? '#' + element.id : '';
      const names = typeof element.className === 'string' && element.className.trim()
        ? '.' + element.className.trim().split(/\\s+/).slice(0, 3).join('.') : '';
      seen.push([box.right, element.tagName.toLowerCase() + id + names + ' reaches ' + Math.round(box.right) + 'px']);
    }
  seen.sort((a, b) => b[0] - a[0]);
  return {
    title: document.title,
    ready: document.readyState,
    elements: document.querySelectorAll('body *').length,
    text: (document.body ? document.body.innerText : '').trim().length,
    pageHeight: Math.max(root.scrollHeight, document.body ? document.body.scrollHeight : 0),
    pageWidth,
    viewportWidth: width,
    widest: seen.slice(0, 5).map((entry) => entry[1]),
  };
})()`;

export interface PageFacts {
  readonly title: string;
  readonly ready: string;
  readonly elements: number;
  readonly text: number;
  readonly pageHeight: number;
  readonly pageWidth: number;
  readonly viewportWidth: number;
  readonly widest: readonly string[];
}

/** Null when a click at this point reaches the element; otherwise what is in the way. */
export const WHAT_BLOCKS_CLICK = `function (x, y) {
  if (this.disabled || this.getAttribute('aria-disabled') === 'true') return 'it is disabled';
  const hit = this.getRootNode().elementFromPoint(x, y);
  if (hit === null) return 'it is outside the visible page';
  if (hit === this || this.contains(hit)) return null;
  const label = hit.closest('label');
  if (label !== null && label.control === this) return null;
  const words = (hit.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 60);
  return 'it is covered by <' + hit.tagName.toLowerCase() + '>' + (words ? ' "' + words + '"' : '');
}`;

/** Selects what a text field holds, ready for typing, or sets a field nobody types into. */
export const PREPARE_FILL = `function (value) {
  if (this.disabled || this.readOnly) return 'refused';
  const typed = ['text', 'search', 'email', 'url', 'tel', 'password', 'number'];
  if (this.isContentEditable) {
    this.focus();
    getSelection().selectAllChildren(this);
    return 'type';
  }
  if (this.tagName === 'TEXTAREA' || (this.tagName === 'INPUT' && typed.includes(this.type))) {
    this.focus();
    this.select();
    return 'type';
  }
  if (this.tagName !== 'INPUT' || ['checkbox', 'radio', 'file', 'button', 'submit'].includes(this.type))
    return 'not-a-field';
  this.focus();
  this.value = value;
  this.dispatchEvent(new Event('input', { bubbles: true }));
  this.dispatchEvent(new Event('change', { bubbles: true }));
  return this.value === '' && value !== '' ? 'not-accepted' : 'set';
}`;

export const FIELD_VALUE = `function () {
  return this.isContentEditable ? this.textContent : this.value;
}`;

/** Null when chosen; otherwise the options there are. */
export const CHOOSE_OPTION = `function (wanted) {
  if (this.tagName !== 'SELECT') return ['this is not a list with options; click it instead'];
  const options = [...this.options];
  const clean = (text) => text.trim().replace(/\\s+/g, ' ');
  const option = options.find((item) => clean(item.label) === clean(wanted)) ||
    options.find((item) => item.value === wanted);
  if (!option || option.disabled || this.disabled) return options.slice(0, 20).map((item) => clean(item.label));
  this.focus();
  this.value = option.value;
  this.dispatchEvent(new Event('input', { bubbles: true }));
  this.dispatchEvent(new Event('change', { bubbles: true }));
  return null;
}`;

/** Serious and critical findings only, one line each. */
export const RUN_AXE = `axe.run(document, {
  resultTypes: ['violations'],
  iframes: false,
  runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'],
}).then(({ violations }) => violations
  .filter(({ impact }) => impact === 'serious' || impact === 'critical')
  .map(({ id, impact, help, nodes }) =>
    impact + ' ' + id + ': ' + help + ' (' + nodes.length + '), for example ' +
    String(nodes[0] && nodes[0].target)))`;
