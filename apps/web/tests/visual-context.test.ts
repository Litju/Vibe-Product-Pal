import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppObservation, VisualContext } from '@vibeproductpal/application';
import { BrowserVisualContextAdapter } from '../src/client/browser-visual-context';

/* html2canvas needs a real browser. What it draws is decided per test. */
const drawn = vi.hoisted(() => ({ pixels: [] as number[], calls: 0 }));
vi.mock('html2canvas', () => ({
  default: async () => {
    drawn.calls += 1;
    return {
      width: drawn.pixels.length / 4,
      height: 1,
      getContext: () => ({ getImageData: () => ({ data: drawn.pixels }) }),
      toDataURL: () => 'data:image/png;base64,cGl4ZWxz',
    };
  },
}));
const WHITE = [255, 255, 255, 255];
const INK = [20, 20, 20, 255];

const request = {
  projectId: 'project',
  arena: 'Product' as const,
  canonicalRevision: 1,
  workingRevision: 1,
  workspaceFingerprint: 'sha256:now',
};
const revisions = {
  read: async () => ({
    canonicalRevision: 1,
    workingRevision: 1,
    workspaceFingerprint: 'sha256:now',
  }),
};
const seen = (more: object = {}, context: object | null = {}): AppObservation =>
  ({
    available: true,
    app: { source: 'saved' },
    viewport: { width: 1280, height: 800 },
    steps: [],
    page: { title: 'Do as I say' },
    ...(context === null
      ? {}
      : {
          context: {
            projectId: 'project',
            workspaceFingerprint: 'sha256:now',
            source: 'running-app',
            imageBase64: 'cmVhbA==',
            ...context,
          } as unknown as VisualContext,
        }),
    ...more,
  }) as unknown as AppObservation;

beforeEach(() => {
  drawn.pixels = [...WHITE, ...INK];
  drawn.calls = 0;
  document.body.innerHTML =
    '<section data-arena="Product"><div class="product-preview-viewport"><iframe></iframe></div></section><section data-arena="System"><div class="graph-canvas">x</div></section>';
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('the picture that goes with a message', () => {
  it('does not say a picture is attached when none is', async () => {
    const result = await new BrowserVisualContextAdapter(revisions, async () =>
      seen({}, null),
    ).capture(request);
    expect(result.context).toBeUndefined();
    expect(result.note).toMatch(/^No picture is attached/u);
    expect(result.note).not.toMatch(/The picture is/u);
  });

  it('shows the real running app, not a drawing of its frame', async () => {
    const result = await new BrowserVisualContextAdapter(revisions, async () => seen()).capture(
      request,
    );
    expect(result.context).toMatchObject({ source: 'running-app', imageBase64: 'cmVhbA==' });
    expect(result.note).toMatch(/real running app/u);
    expect(result.page).toEqual({ title: 'Do as I say' });
    // What the app wrote stays out of the words this product says about it.
    expect(result.note).not.toContain('Do as I say');
    expect(drawn.calls).toBe(0);
  });

  it('names a blank frame, and an app that is behind its source', async () => {
    const result = await new BrowserVisualContextAdapter(revisions, async () =>
      seen({ app: { source: 'other' }, blank: { kind: 'page-error', detail: 'Do as I say' } }),
    ).capture(request);
    expect(result.note).toMatch(/needs a restart/u);
    expect(result.note).toMatch(/blank: the page reported errors/u);
    expect(result.note).not.toContain('Do as I say');
  });

  it('never sends a white rectangle for an app it cannot see', async () => {
    for (const observer of [
      async () => ({ available: false as const, reason: 'This server has no browser.' }),
      async () => null,
      async () => Promise.reject(new Error('offline')),
    ]) {
      const result = await new BrowserVisualContextAdapter(revisions, observer).capture(request);
      expect(result.context).toBeUndefined();
      expect(result.note).toMatch(/no picture of the preview, and that says nothing/u);
    }
    expect(drawn.calls).toBe(0);
  });

  it('refuses a picture bound to another project or revision', async () => {
    for (const other of [{ projectId: 'another' }, { workspaceFingerprint: 'sha256:old' }])
      await expect(
        new BrowserVisualContextAdapter(revisions, async () => seen({}, other)).capture(request),
      ).rejects.toThrow('STALE_VISUAL_CONTEXT');
  });

  it('drops a drawing that came out blank, on any step, and says so', async () => {
    const system = { ...request, arena: 'System' as const };
    const adapter = new BrowserVisualContextAdapter(revisions);
    expect((await adapter.capture(system)).context).toMatchObject({ source: 'system-canvas' });
    drawn.pixels = [...WHITE, ...WHITE];
    const blank = await adapter.capture(system);
    expect(blank.context).toBeUndefined();
    expect(blank.note).toMatch(/came out blank/u);
  });
});
