'use client';

import type {
  AppObservation,
  VisualContext,
  VisualContextCaptureRequest,
  VisualContextCaptureResult,
  VisualContextPort,
} from '@vibeproductpal/application';

/** Asks the server to look at the running app. Null when it could not be asked. */
export type RunningAppObserver = (projectId: string) => Promise<AppObservation | null>;

/** Says what a picture is, in this product's own words. Nothing the app wrote is in it. */
const noteFor = (seen: Extract<AppObservation, { readonly available: true }>): string => {
  const { app, blank, context, viewport } = seen;
  const opened = `opened just now at its first page in a separate browser, ${viewport.width}x${viewport.height}. It does not show what the person has typed or opened in their own preview.`;
  return [
    context === undefined
      ? `No picture is attached. The report of the page is from the real running app, ${opened}`
      : `The picture is the real running app, ${opened}`,
    app.source === 'saved'
      ? 'It runs the saved source.'
      : 'It was started from other source than what is saved now, so it needs a restart to be current.',
    ...(blank === undefined
      ? []
      : [
          {
            'empty-page': 'The frame is blank: the page loaded without an error and drew nothing.',
            'page-error': 'The frame is blank: the page reported errors and drew nothing.',
            'still-loading': 'The frame is blank because the page had not finished loading.',
            'content-not-visible':
              'The frame is blank although the page has text. It is hidden or outside the window.',
          }[blank.kind],
        ]),
  ].join(' ');
};

/** One colour from edge to edge. It proves a failed capture as easily as an empty screen. */
const isSingleColour = (canvas: HTMLCanvasElement): boolean => {
  const context = canvas.getContext('2d');
  if (context === null || canvas.width === 0 || canvas.height === 0) return true;
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  for (let index = 4; index < data.length; index += 4)
    for (let channel = 0; channel < 4; channel += 1)
      if (Math.abs(data[index + channel]! - data[channel]!) > 3) return false;
  return true;
};

export interface VisualRevisionResolver {
  readonly read: (
    projectId: string,
    arena: VisualContextCaptureRequest['arena'],
  ) => Promise<{
    readonly canonicalRevision: number;
    readonly workingRevision: number;
    readonly workspaceFingerprint: string;
  }>;
}

const sourceFor = (arena: VisualContextCaptureRequest['arena']): VisualContext['source'] | null => {
  if (arena === 'System') return 'system-canvas';
  if (arena === 'Design') return 'design-canvas';
  if (arena === 'Product') return 'prototype-surface';
  if (arena === 'Export') return 'export-visual';
  return null;
};

const selectorFor = (
  arena: VisualContextCaptureRequest['arena'],
  requested: VisualContextCaptureRequest['target'] | undefined,
): VisualContextCaptureRequest['target'] | undefined =>
  requested ??
  (arena === 'System'
    ? { selector: '[data-arena="System"] .graph-canvas', source: 'system-canvas' }
    : arena === 'Design'
      ? { selector: '[data-arena="Design"] .design-canvas', source: 'design-canvas' }
      : arena === 'Product'
        ? {
            selector: '[data-arena="Product"] .product-preview-viewport',
            source: 'prototype-surface',
          }
        : arena === 'Export'
          ? { selector: '[data-arena="Export"] .export-workspace', source: 'export-visual' }
          : undefined);

const hash = async (base64: string): Promise<string> => {
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return `sha256:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
};

const byteLengthFor = (base64: string): number => {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
};

const nextFrame = async (): Promise<void> => {
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
};

const unsupportedColorFunction = /(?:lab|oklch|lch|color)\(/iu;

const rgbaFor = (value: string, context: CanvasRenderingContext2D): string | null => {
  if (!unsupportedColorFunction.test(value)) return null;
  context.clearRect(0, 0, 1, 1);
  context.fillStyle = value;
  context.fillRect(0, 0, 1, 1);
  const pixel = context.getImageData(0, 0, 1, 1).data;
  const red = pixel[0] ?? 0;
  const green = pixel[1] ?? 0;
  const blue = pixel[2] ?? 0;
  const alpha = pixel[3] ?? 0;
  return `rgba(${red}, ${green}, ${blue}, ${alpha / 255})`;
};

/** html2canvas cannot parse the lab/oklch values emitted by Chromium for VPP CSS. */
const sanitizeElementColors = (ownerDocument: Document, root: HTMLElement): (() => void) => {
  const context = ownerDocument
    .createElement('canvas')
    .getContext('2d', { willReadFrequently: true });
  if (context === null) return () => undefined;
  const elements = [root, ...root.querySelectorAll<HTMLElement>('*')];
  const colorProperties = [
    'color',
    'background-color',
    'border-top-color',
    'border-right-color',
    'border-bottom-color',
    'border-left-color',
    'outline-color',
    'text-decoration-color',
    'fill',
    'stroke',
    '-webkit-text-stroke-color',
  ];
  const view = ownerDocument.defaultView;
  if (view === null) return () => undefined;
  const originalStyles = elements.map((element) => ({
    element,
    style: element.getAttribute('style'),
  }));
  for (const element of elements) {
    const computed = view.getComputedStyle(element);
    for (const property of colorProperties) {
      const converted = rgbaFor(computed.getPropertyValue(property), context);
      if (converted !== null) element.style.setProperty(property, converted, 'important');
    }
    if (unsupportedColorFunction.test(computed.backgroundImage))
      element.style.setProperty('background-image', 'none', 'important');
    if (unsupportedColorFunction.test(computed.boxShadow))
      element.style.setProperty('box-shadow', 'none', 'important');
    if (unsupportedColorFunction.test(computed.textShadow))
      element.style.setProperty('text-shadow', 'none', 'important');
  }
  return () => {
    for (const { element, style } of originalStyles) {
      if (style === null) element.removeAttribute('style');
      else element.setAttribute('style', style);
    }
  };
};

const sanitizeCloneColors = (clonedDocument: Document, target: string): void => {
  const root = clonedDocument.querySelector<HTMLElement>(target);
  if (root !== null) sanitizeElementColors(clonedDocument, root);
};

/** Browser-only VisualContextPort. Captured pixels are ephemeral evidence, never authority. */
export class BrowserVisualContextAdapter implements VisualContextPort {
  public constructor(
    private readonly revisions: VisualRevisionResolver,
    private readonly observeRunningApp: RunningAppObserver = async () => null,
  ) {}

  public capture = async (
    input: VisualContextCaptureRequest,
  ): Promise<VisualContextCaptureResult> => {
    const started = performance.now();
    const target = selectorFor(input.arena, input.target);
    if (target === undefined) return { snapshotSyncMs: 0, captureMs: 0, imageEncodeMs: 0 };
    const before = await this.revisions.read(input.projectId, input.arena);
    if (
      before.canonicalRevision !== input.canonicalRevision ||
      before.workingRevision !== input.workingRevision ||
      before.workspaceFingerprint !== input.workspaceFingerprint
    )
      throw new Error('STALE_VISUAL_CONTEXT: visual capture began from a stale canonical binding.');
    const without = (note: string): VisualContextCaptureResult => ({
      note,
      snapshotSyncMs: performance.now() - started,
      captureMs: 0,
      imageEncodeMs: 0,
    });
    // A page can never read the pixels of an app on another origin, and drawing it gives a
    // white rectangle. The host looks at the app itself instead, or says that it cannot.
    let unseen = 'The running app could not be looked at.';
    if (input.arena === 'Product') {
      const seen = await this.observeRunningApp(input.projectId).catch(() => null);
      if (seen?.available === true) {
        const { context } = seen;
        if (
          context !== undefined &&
          (context.projectId !== input.projectId ||
            context.workspaceFingerprint !== input.workspaceFingerprint)
        )
          throw new Error('STALE_VISUAL_CONTEXT: the app was looked at in another revision.');
        return {
          ...without(noteFor(seen)),
          page: seen.page,
          ...(context === undefined ? {} : { context }),
          captureMs: performance.now() - started,
        };
      }
      if (seen?.available === false) unseen = seen.reason;
    }
    await nextFrame();
    const element = document.querySelector<HTMLElement>(target.selector);
    if (element === null)
      throw new Error('VISUAL_CONTEXT_UNAVAILABLE: capture target is not visible.');
    if (element.querySelector('iframe') !== null)
      return without(
        `There is no picture of the preview, and that says nothing about how it looks. ${unseen}`,
      );
    const captureStarted = performance.now();
    const module = await import('html2canvas');
    const restoreColors = sanitizeElementColors(document, element);
    let canvas: HTMLCanvasElement;
    try {
      canvas = await module.default(element, {
        backgroundColor: null,
        logging: false,
        scale: Math.min(window.devicePixelRatio || 1, 2),
        useCORS: false,
        onclone: (clonedDocument) => sanitizeCloneColors(clonedDocument, target.selector),
      });
    } finally {
      restoreColors();
    }
    const captureMs = performance.now() - captureStarted;
    if (isSingleColour(canvas))
      return without('The picture came out blank, so it was not sent. The screen may be fine.');
    const encodeStarted = performance.now();
    const dataUrl = canvas.toDataURL('image/png');
    const comma = dataUrl.indexOf(',');
    if (comma < 0) throw new Error('VISUAL_CONTEXT_UNAVAILABLE: canvas encoding failed.');
    const imageBase64 = dataUrl.slice(comma + 1);
    const imageHash = await hash(imageBase64);
    const after = await this.revisions.read(input.projectId, input.arena);
    if (
      after.canonicalRevision !== before.canonicalRevision ||
      after.workingRevision !== before.workingRevision ||
      after.workspaceFingerprint !== before.workspaceFingerprint
    )
      throw new Error('STALE_VISUAL_CONTEXT: the workspace changed during capture.');
    const context: VisualContext = {
      projectId: input.projectId,
      arena: input.arena,
      canonicalRevision: before.canonicalRevision,
      workingRevision: before.workingRevision,
      workspaceFingerprint: before.workspaceFingerprint,
      captureId: `capture-${crypto.randomUUID()}`,
      imageHash,
      imageBase64,
      mediaType: 'image/png',
      width: canvas.width,
      height: canvas.height,
      byteLength: byteLengthFor(imageBase64),
      source: target.source,
      evidenceReference: `${input.projectId}:${input.arena}:${imageHash}`,
    };
    return {
      context,
      ...(input.arena === 'Product'
        ? { note: `The picture shows the Preview step of the workspace. ${unseen}` }
        : {}),
      snapshotSyncMs: performance.now() - started - captureMs,
      captureMs,
      imageEncodeMs: performance.now() - encodeStarted,
    };
  };
}
