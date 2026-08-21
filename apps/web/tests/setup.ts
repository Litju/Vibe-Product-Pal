import '@testing-library/jest-dom/vitest';

if (typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.scrollTo !== 'function') {
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    value: () => undefined,
    configurable: true,
    writable: true,
  });
}

/*
 * jsdom has no ResizeObserver. The arena canvases observe their own frame so the
 * artboard, graph, and preview stay fitted, so the renderer suites need a stub.
 * jsdom never lays out, so a no-op observer reports the jsdom default of zero and
 * the components keep their unfitted fallback scale.
 */
if (!('ResizeObserver' in globalThis)) {
  class TestResizeObserver implements ResizeObserver {
    public observe(): void {
      /* jsdom performs no layout, so there is nothing to report. */
    }
    public unobserve(): void {
      /* no-op */
    }
    public disconnect(): void {
      /* no-op */
    }
  }
  Object.defineProperty(globalThis, 'ResizeObserver', {
    value: TestResizeObserver,
    configurable: true,
    writable: true,
  });
}
