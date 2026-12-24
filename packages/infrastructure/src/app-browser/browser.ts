import { createHash } from 'node:crypto';
import {
  APP_BROWSER_LIMITS,
  appPathWithin,
  type AppBrowserAvailability,
  type AppBrowserImage,
  type AppBrowserKey,
  type AppBrowserReport,
  type AppBrowserStep,
  type AppBrowserStepResult,
  type AppBrowserVisit,
  type AppElementTarget,
  type BlankFrame,
  type RunningAppBrowserPort,
} from '@vibeproductpal/application';
import type { AppBrowserMethod } from '@vibeproductpal/contracts';
import { redactSandboxOutput } from '../preview-profile';
import { isSingleColour } from './frame';
import type { AppBrowserHost, AppBrowserTab } from './host';
import { elementFor, outlineOf, type AccessibilityNode } from './outline';
import {
  CHOOSE_OPTION,
  FIELD_VALUE,
  NEXT_PAINT,
  PAGE_FACTS,
  PREPARE_FILL,
  RUN_AXE,
  WHAT_BLOCKS_CLICK,
  type PageFacts,
} from './page-functions';

type Values = Readonly<Record<string, unknown>>;

const KEYS: Readonly<
  Record<AppBrowserKey, { readonly key: string; readonly code: number; readonly text?: string }>
> = {
  Enter: { key: 'Enter', code: 13, text: '\r' },
  Escape: { key: 'Escape', code: 27 },
  Tab: { key: 'Tab', code: 9 },
  Space: { key: ' ', code: 32, text: ' ' },
  Backspace: { key: 'Backspace', code: 8 },
  Delete: { key: 'Delete', code: 46 },
  ArrowUp: { key: 'ArrowUp', code: 38 },
  ArrowDown: { key: 'ArrowDown', code: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 37 },
  ArrowRight: { key: 'ArrowRight', code: 39 },
  Home: { key: 'Home', code: 36 },
  End: { key: 'End', code: 35 },
  PageUp: { key: 'PageUp', code: 33 },
  PageDown: { key: 'PageDown', code: 34 },
};
/** A frame at most this large stays lossless; small text then reads best. */
const LOSSLESS_BYTES = 250_000;
const QUIET_MS = 300;
/** Kept for the report, so slow steps never cost the evidence of the ones before them. */
const REPORT_MS = 8_000;
/** Methods that only read. Anything else asks the app to change something. */
const READING = new Set(['GET', 'HEAD', 'OPTIONS']);

interface SentRequest {
  readonly id: string;
  readonly name: string;
  answer: string;
}

/** One bounded, printable line of something the app wrote. */
const line = (value: unknown): string =>
  redactSandboxOutput(String(value).replace(/[\p{Cc}\p{Cf}\s]+/gu, ' '))
    .trim()
    .slice(0, APP_BROWSER_LIMITS.maxEntryCharacters);
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const within = async <T>(work: Promise<T>, ms: number, message: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  work.catch(() => undefined);
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), Math.max(0, ms));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/** One visit: what the page did is collected while the steps are carried out. */
class Visit {
  private readonly consoleErrors = new Set<string>();
  private readonly failedRequests = new Set<string>();
  private readonly refusedRequests = new Set<string>();
  private readonly dialogs = new Set<string>();
  private readonly pending = new Map<string, string>();
  /** What was sent since each step began. Each step has its own limit, so none hides another's. */
  private readonly sent: SentRequest[][] = [];
  private lastActivity = Date.now();
  private frame = '';
  private loads = 0;
  private httpStatus: number | null = null;
  private address = 'about:blank';
  private until: number;

  public constructor(
    private readonly tab: AppBrowserTab,
    private readonly input: AppBrowserVisit,
    private readonly deadline: number,
  ) {
    this.until = deadline - REPORT_MS;
    tab.onEvent((method, params) => this.note(method, params));
  }

  public async run(): Promise<AppBrowserReport> {
    await this.prepare();
    const problem = await this.goTo(this.input.path);
    if (problem !== null) throw new Error(problem);
    const steps: AppBrowserStepResult[] = [];
    for (const step of this.input.steps) {
      this.sent.push([]);
      const result = await this.perform(step);
      steps.push(result);
      if (!result.ok) break;
    }
    this.until = this.deadline;
    return this.report(steps);
  }

  private send(method: AppBrowserMethod, params: Values = {}): Promise<unknown> {
    return this.tab.send(method, params);
  }

  private async prepare(): Promise<void> {
    const { width, height } = this.input.viewport;
    for (const domain of ['Page', 'Runtime', 'Network', 'Log', 'DOM', 'Accessibility'] as const)
      await this.send(`${domain}.enable`);
    const { frameTree } = (await this.send('Page.getFrameTree')) as {
      readonly frameTree: { readonly frame: { readonly id: string } };
    };
    this.frame = frameTree.frame.id;
    await this.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    // They would take 15 pixels off the width on one host and none on another.
    await this.send('Emulation.setScrollbarsHidden', { hidden: true });
    await this.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    await this.send('Page.setInterceptFileChooserDialog', { enabled: true });
    // Printing would open a window of the operating system on the person's desktop.
    await this.send('Page.addScriptToEvaluateOnNewDocument', {
      source: 'window.print = () => undefined;',
    });
  }

  private note(method: string, params: Values): void {
    const add = (list: Set<string>, value: string) => {
      if (value !== '' && list.size < APP_BROWSER_LIMITS.maxListEntries) list.add(line(value));
    };
    const text = (key: string): string => String(params[key] ?? '');
    switch (method) {
      case 'Fetch.requestPaused': {
        const { url } = params.request as { readonly url: string };
        const inside = this.isInside(url);
        const page = text('resourceType') === 'Document' && text('frameId') === this.frame;
        if (!inside) add(this.refusedRequests, `${page ? 'page ' : ''}${url.slice(0, 200)}`);
        void this.send(inside ? 'Fetch.continueRequest' : 'Fetch.failRequest', {
          requestId: params.requestId,
          // An aborted page load leaves the app where it was, as if nothing had been followed.
          ...(inside ? {} : { errorReason: page ? 'Aborted' : 'BlockedByClient' }),
        }).catch(() => undefined);
        break;
      }
      case 'Network.requestWillBeSent': {
        const request = params.request as { readonly url: string; readonly method: string };
        this.lastActivity = Date.now();
        // A stream stays open for as long as the page does, so it is never waited for.
        const name = `${request.method} ${this.pathOf(request.url)}`;
        if (text('type') !== 'EventSource' && this.isInside(request.url))
          this.pending.set(text('requestId'), name);
        const sent = this.sent.at(-1);
        if (
          !READING.has(request.method) &&
          this.isInside(request.url) &&
          sent !== undefined &&
          sent.length < APP_BROWSER_LIMITS.maxListEntries
        )
          sent.push({ id: text('requestId'), name, answer: 'was not answered' });
        break;
      }
      case 'Network.responseReceived': {
        const { status, url } = params.response as {
          readonly status: number;
          readonly url: string;
        };
        if (text('type') === 'Document' && text('frameId') === this.frame) this.httpStatus = status;
        this.answered(text('requestId'), `answered ${status}`);
        // Browsers ask for this icon by themselves; an app without one is not broken.
        if (status >= 400 && this.pathOf(url) !== '/favicon.ico')
          add(
            this.failedRequests,
            `${this.pending.get(text('requestId')) ?? this.pathOf(url)} answered ${status}`,
          );
        break;
      }
      case 'Network.loadingFinished':
      case 'Network.loadingFailed': {
        const name = this.pending.get(text('requestId'));
        this.pending.delete(text('requestId'));
        this.lastActivity = Date.now();
        if (method === 'Network.loadingFailed' && name !== undefined && params.canceled !== true) {
          add(this.failedRequests, `${name} failed: ${text('errorText')}`);
          this.answered(text('requestId'), `failed: ${text('errorText')}`);
        }
        break;
      }
      case 'Runtime.exceptionThrown': {
        const details = params.exceptionDetails as {
          readonly text: string;
          readonly exception?: { readonly description?: string };
        };
        add(this.consoleErrors, details.exception?.description ?? details.text);
        break;
      }
      case 'Runtime.consoleAPICalled':
        if (params.type === 'error' || params.type === 'assert')
          add(
            this.consoleErrors,
            (params.args as readonly { value?: unknown; description?: string }[])
              .map(({ value, description }) => value ?? description ?? '')
              .join(' '),
          );
        break;
      case 'Page.loadEventFired':
        this.loads += 1;
        break;
      case 'Page.frameNavigated': {
        const frame = params.frame as { readonly id: string; readonly url: string };
        if (frame.id === this.frame) this.address = frame.url;
        break;
      }
      case 'Page.navigatedWithinDocument':
        if (params.frameId === this.frame) this.address = text('url');
        break;
      case 'Page.windowOpen':
        add(this.refusedRequests, `new window ${text('url').slice(0, 200)}`);
        break;
      case 'Page.javascriptDialogOpening':
        add(this.dialogs, `${text('type')}: ${text('message')}`);
        // Nobody is there to answer. Refusing is the answer that changes nothing.
        void this.send('Page.handleJavaScriptDialog', { accept: false }).catch(() => undefined);
        break;
      default:
        break;
    }
  }

  private answered(id: string, answer: string): void {
    const request = this.sent.flat().find((sent) => sent.id === id);
    if (request !== undefined) request.answer = answer;
  }

  private isInside(url: string): boolean {
    if (/^(?:data|blob|about):/u.test(url)) return true;
    try {
      return new URL(url).origin === this.input.origin;
    } catch {
      return false;
    }
  }

  private pathOf(url: string): string {
    try {
      const { origin, pathname, search } = new URL(url);
      return origin === this.input.origin ? `${pathname}${search}` : url;
    } catch {
      return '';
    }
  }

  private timeLeft(): number {
    return this.until - Date.now();
  }

  /** Waits until the page has nothing on the way and has painted, within a limit. */
  private async settle(limitMs = 3_000): Promise<void> {
    const until = Date.now() + Math.min(limitMs, Math.max(0, this.timeLeft()));
    this.lastActivity = Date.now();
    while (Date.now() < until) {
      await pause(50);
      if (this.pending.size === 0 && Date.now() - this.lastActivity >= QUIET_MS) break;
    }
    await this.evaluate(NEXT_PAINT).catch(() => undefined);
  }

  private async goTo(path: string): Promise<string | null> {
    const inside = appPathWithin(this.input.origin, path);
    if (inside === null) return 'That address is outside the app.';
    const loads = this.loads;
    this.pending.clear();
    const { errorText, loaderId } = (await this.send('Page.navigate', {
      url: `${this.input.origin}${inside}`,
    })) as { readonly errorText?: string; readonly loaderId?: string };
    if (errorText !== undefined && errorText !== '')
      return `The page did not open: ${line(errorText)}`;
    const until = Date.now() + Math.min(APP_BROWSER_LIMITS.stepMs - 1_000, this.timeLeft());
    // Moving within the page, such as to "#/rooms", loads nothing, so no load will be reported.
    while (loaderId !== undefined && this.loads === loads && Date.now() < until) await pause(50);
    await this.settle();
    return null;
  }

  /** The isolated world of the page as it is now; a navigation ends the earlier one. */
  private async world(): Promise<number> {
    const { executionContextId } = (await this.send('Page.createIsolatedWorld', {
      frameId: this.frame,
      worldName: 'vpp-app-browser',
    })) as { readonly executionContextId: number };
    return executionContextId;
  }

  private async evaluate(expression: string, contextId?: number): Promise<unknown> {
    const { result, exceptionDetails } = (await this.send('Runtime.evaluate', {
      expression,
      contextId: contextId ?? (await this.world()),
      awaitPromise: true,
      returnByValue: true,
    })) as { readonly result: { readonly value?: unknown }; readonly exceptionDetails?: unknown };
    if (exceptionDetails !== undefined) throw new Error('The page could not be read.');
    return result.value;
  }

  private async callOn(node: number, source: string, args: readonly unknown[]): Promise<unknown> {
    const { object } = (await this.send('DOM.resolveNode', {
      backendNodeId: node,
      executionContextId: await this.world(),
    })) as { readonly object: { readonly objectId: string } };
    const { result, exceptionDetails } = (await this.send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: source,
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
    })) as { readonly result: { readonly value?: unknown }; readonly exceptionDetails?: unknown };
    if (exceptionDetails !== undefined) throw new Error('The element could not be used.');
    return result.value;
  }

  private async tree(): Promise<readonly AccessibilityNode[]> {
    return (
      (await this.send('Accessibility.getFullAXTree')) as {
        readonly nodes: readonly AccessibilityNode[];
      }
    ).nodes;
  }

  /** Looks a few times: an element often appears a moment after the step before it. */
  private async find(target: AppElementTarget): Promise<number | string> {
    const until = Date.now() + 2_000;
    for (;;) {
      const found = elementFor(await this.tree(), target);
      if ('node' in found) return found.node;
      if (Date.now() >= until) return found.problem;
      await pause(200);
    }
  }

  private async perform(step: AppBrowserStep): Promise<AppBrowserStepResult> {
    const { action } = step;
    if (this.timeLeft() < 1_000)
      return { action, ok: false, detail: 'Not tried: the visit used up its time.' };
    const refusedBefore = this.refusedRequests.size;
    let problem: string | null;
    try {
      problem = await within(
        this.act(step),
        Math.min(APP_BROWSER_LIMITS.stepMs, this.timeLeft()),
        'The page did not answer.',
      );
      await this.settle();
    } catch (caught) {
      problem = caught instanceof Error ? caught.message : 'The step failed.';
    }
    const outside = [...this.refusedRequests].slice(refusedBefore).at(0);
    const left = outside === undefined ? '' : ` Something outside the app was refused: ${outside}`;
    return {
      action,
      ok: problem === null,
      detail: line(`${problem ?? `Done. The page is ${this.pathOf(this.address) || '/'}.`}${left}`),
    };
  }

  /** Null when it was done, otherwise why it was not. */
  private async act(step: AppBrowserStep): Promise<string | null> {
    if (step.action === 'navigate') return this.goTo(step.path);
    const node = step.target === undefined ? null : await this.find(step.target);
    if (typeof node === 'string') return node;
    if (step.action === 'press') {
      if (node !== null) await this.send('DOM.focus', { backendNodeId: node });
      await this.press(step.key);
      return null;
    }
    if (node === null) return 'No element was named.';
    if (step.action === 'click') return this.click(node);
    if (step.action === 'select') {
      const options = await this.callOn(node, CHOOSE_OPTION, [step.option]);
      return options === null
        ? null
        : `That option cannot be chosen. There is: ${(options as string[]).join(', ')}.`;
    }
    const prepared = await this.callOn(node, PREPARE_FILL, [step.value]);
    if (prepared === 'set') return null;
    if (prepared === 'refused') return 'The field is disabled or read-only.';
    if (prepared === 'not-accepted')
      return 'The field did not accept that value. Dates are written 2026-01-31 and times 09:30.';
    if (prepared !== 'type') return 'This is not a field that can be filled in.';
    // Typed like a person would, so the app sees the same events.
    if (step.value === '') await this.press('Backspace');
    else await this.send('Input.insertText', { text: step.value });
    const value = String((await this.callOn(node, FIELD_VALUE, [])) ?? '');
    return value === step.value ? null : `The field now holds "${value.slice(0, 100)}" instead.`;
  }

  private async press(name: AppBrowserKey): Promise<void> {
    const { key, code, text } = KEYS[name];
    const event = { key, code: name, windowsVirtualKeyCode: code };
    await this.send('Input.dispatchKeyEvent', {
      type: text === undefined ? 'rawKeyDown' : 'keyDown',
      ...event,
      ...(text === undefined ? {} : { text }),
    });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
  }

  private async click(node: number): Promise<string | null> {
    await this.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: node }).catch(() => undefined);
    const { quads } = (await this.send('DOM.getContentQuads', { backendNodeId: node }).catch(
      () => ({ quads: [] }),
    )) as { readonly quads: readonly (readonly number[])[] };
    const quad = quads.find(
      ([x1 = 0, y1 = 0, , , x3 = 0, y3 = 0]) => Math.abs((x3 - x1) * (y3 - y1)) >= 1,
    );
    if (quad === undefined) return 'It is on the page but has no size, so nobody can click it.';
    const x = (quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4;
    const y = (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4;
    const blocked = await this.callOn(node, WHAT_BLOCKS_CLICK, [x, y]);
    if (blocked !== null) return `It cannot be clicked: ${String(blocked)}.`;
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (const type of ['mousePressed', 'mouseReleased'])
      await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    return null;
  }

  private async screenshot(params: Values): Promise<Buffer> {
    const { data } = (await this.send('Page.captureScreenshot', params)) as {
      readonly data: string;
    };
    return Buffer.from(data, 'base64');
  }

  private async report(steps: readonly AppBrowserStepResult[]): Promise<AppBrowserReport> {
    let lossless = await this.screenshot({ format: 'png' });
    let single = isSingleColour(lossless);
    if (single && this.timeLeft() > 5_000) {
      // One slow first paint is not a blank page, so look once more before saying so.
      await pause(1_000);
      await this.settle();
      lossless = await this.screenshot({ format: 'png' });
      single = isSingleColour(lossless);
    }
    const facts = (await this.evaluate(PAGE_FACTS)) as PageFacts;
    const outline = outlineOf(await this.tree());
    const image = this.input.screenshot ? await this.encode(lossless) : undefined;
    const accessibility = await this.accessibility();
    const blank = single ? this.explainBlank(facts) : undefined;
    return {
      steps: steps.map((step, index) => {
        const sent = (this.sent[index] ?? []).map(({ name, answer }) => line(`${name} ${answer}`));
        return sent.length === 0 ? step : { ...step, sent };
      }),
      page: {
        path: line(this.pathOf(this.address) || '/'),
        title: line(facts.title),
        httpStatus: this.httpStatus,
        outline: redactSandboxOutput(outline.text),
        outlineTruncated: outline.truncated,
        pageHeight: facts.pageHeight,
        consoleErrors: [...this.consoleErrors],
        failedRequests: [...this.failedRequests],
        refusedRequests: [...this.refusedRequests],
        dialogs: [...this.dialogs],
        horizontalOverflow: {
          overflowing: facts.pageWidth > facts.viewportWidth + 1,
          pageWidth: facts.pageWidth,
          viewportWidth: facts.viewportWidth,
          widest: facts.widest.map(line),
        },
        accessibility,
      },
      ...(image === undefined ? {} : { image }),
      ...(blank === undefined ? {} : { blank }),
    };
  }

  private explainBlank(facts: PageFacts): BlankFrame {
    if (facts.text > 0)
      return {
        kind: 'content-not-visible',
        detail: `The page has ${facts.text} characters of text, but none of it shows in this frame. It may be hidden, the colour of the background, or outside the window.`,
      };
    if (facts.ready !== 'complete' || this.pending.size > 0)
      return {
        kind: 'still-loading',
        detail: `The page had not finished loading: ${[...this.pending.values()].slice(0, 3).join(', ') || facts.ready}.`,
      };
    if (this.consoleErrors.size > 0 || (this.httpStatus ?? 200) >= 400)
      return {
        kind: 'page-error',
        detail: `The page drew nothing and reported errors. HTTP ${this.httpStatus ?? 'unknown'}. First: ${[...this.consoleErrors][0] ?? 'none'}`,
      };
    return {
      kind: 'empty-page',
      detail: `The page loaded without an error and drew nothing: ${facts.elements} elements and no text.`,
    };
  }

  private async encode(lossless: Buffer): Promise<AppBrowserImage | undefined> {
    const describe = (bytes: Buffer, mediaType: AppBrowserImage['mediaType']) => ({
      base64: bytes.toString('base64'),
      mediaType,
      ...this.input.viewport,
      byteLength: bytes.length,
      sha256: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    });
    if (lossless.length <= LOSSLESS_BYTES) return describe(lossless, 'image/png');
    for (const quality of [80, 55, 30]) {
      const bytes = await this.screenshot({ format: 'jpeg', quality });
      if (bytes.length <= APP_BROWSER_LIMITS.maxImageBytes) return describe(bytes, 'image/jpeg');
    }
    return undefined;
  }

  /** Optional: a page too large or too slow for it is reported as not checked. */
  private async accessibility(): Promise<readonly string[] | null> {
    const time = Math.min(8_000, this.timeLeft() - 1_000);
    if (time <= 0) return null;
    const check = async (): Promise<readonly string[]> => {
      const { default: axe } = await import('axe-core');
      const world = await this.world();
      await this.evaluate(`${axe.source};true`, world);
      return (await this.evaluate(RUN_AXE, world)) as readonly string[];
    };
    return within(check(), time, 'not checked').then(
      (found) => found.slice(0, APP_BROWSER_LIMITS.maxListEntries).map(line),
      () => null,
    );
  }
}

/** Visits one app at a time, each in a tab that starts empty and is thrown away. */
export class AppBrowser implements RunningAppBrowserPort {
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;

  public constructor(private readonly host: AppBrowserHost) {}

  public availability(): Promise<AppBrowserAvailability> {
    return this.host.availability();
  }

  public async visit(input: AppBrowserVisit): Promise<AppBrowserReport> {
    if (this.waiting >= 4) throw new Error('The browser is busy. Try again in a moment.');
    this.waiting += 1;
    const turn = this.queue.then(() => this.once(input));
    this.queue = turn.catch(() => undefined);
    try {
      return await turn;
    } finally {
      this.waiting -= 1;
    }
  }

  private async once(input: AppBrowserVisit): Promise<AppBrowserReport> {
    const deadline = Date.now() + APP_BROWSER_LIMITS.totalMs;
    const opening = this.host.open({ origin: input.origin, viewport: input.viewport });
    let tab: AppBrowserTab;
    try {
      tab = await within(opening, 25_000, 'The browser did not open in time.');
    } catch (caught) {
      void opening.then(
        (late) => late.close(),
        () => undefined,
      );
      throw caught;
    }
    try {
      return await within(
        new Visit(tab, input, deadline).run(),
        deadline - Date.now(),
        `The app did not let the browser finish within ${APP_BROWSER_LIMITS.totalMs / 1000} seconds.`,
      );
    } finally {
      await tab.close().catch(() => undefined);
    }
  }
}
