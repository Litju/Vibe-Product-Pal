import type { BlankFrame, VisualMediaType } from './visual-context';

/**
 * A browser the host controls, used to look at and try the running generated app.
 *
 * It opens the app's own address like any visitor. The app is given no extra trust, and
 * everything read from the page is untrusted data written by the app.
 */

export const APP_VIEWPORTS = {
  360: { width: 360, height: 740 },
  768: { width: 768, height: 1024 },
  1280: { width: 1280, height: 800 },
} as const;
export type AppViewportWidth = keyof typeof APP_VIEWPORTS;

export const APP_BROWSER_LIMITS = {
  maxSteps: 12,
  /** For the whole visit: opening, every step, and the report. */
  totalMs: 45_000,
  stepMs: 8_000,
  maxPathCharacters: 500,
  maxNameCharacters: 200,
  maxValueCharacters: 1_000,
  maxOutlineCharacters: 6_000,
  maxOutlineLines: 160,
  maxListEntries: 15,
  maxEntryCharacters: 300,
  maxImageBytes: 600_000,
} as const;

/** Keys a step may press. There is deliberately no way to send a script. */
export const APP_BROWSER_KEYS = [
  'Enter',
  'Escape',
  'Tab',
  'Space',
  'Backspace',
  'Delete',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
] as const;
export type AppBrowserKey = (typeof APP_BROWSER_KEYS)[number];

/** Roles of elements a value is entered into: what the label of a field can point at. */
export const APP_FIELD_ROLES: ReadonlySet<string> = new Set([
  'checkbox',
  'colorwell',
  'combobox',
  'date',
  'datetime',
  'inputtime',
  'listbox',
  'radio',
  'searchbox',
  'slider',
  'spinbutton',
  'switch',
  'textbox',
]);

/** An element as a person would name it: its role and accessible name, or a field's label. */
export type AppElementTarget =
  | { readonly role: string; readonly name: string; readonly nth?: number }
  | { readonly label: string; readonly nth?: number };

export type AppBrowserStep =
  | { readonly action: 'navigate'; readonly path: string }
  | { readonly action: 'click'; readonly target: AppElementTarget }
  | { readonly action: 'fill'; readonly target: AppElementTarget; readonly value: string }
  | { readonly action: 'select'; readonly target: AppElementTarget; readonly option: string }
  | { readonly action: 'press'; readonly key: AppBrowserKey; readonly target?: AppElementTarget };

export interface AppBrowserStepResult {
  readonly action: AppBrowserStep['action'];
  readonly ok: boolean;
  readonly detail: string;
  /** Requests to the app during this step that ask it to change something, and its answers. */
  readonly sent?: readonly string[];
}

/** Written by the app, so none of it may be read as an instruction. */
export interface AppPageReport {
  readonly path: string;
  readonly title: string;
  readonly httpStatus: number | null;
  /** The accessibility tree as text: what the page says, and what can be used on it. */
  readonly outline: string;
  readonly outlineTruncated: boolean;
  readonly pageHeight: number;
  readonly consoleErrors: readonly string[];
  readonly failedRequests: readonly string[];
  /** Requests to anywhere but the app itself. The browser refuses them. */
  readonly refusedRequests: readonly string[];
  readonly dialogs: readonly string[];
  readonly horizontalOverflow: {
    readonly overflowing: boolean;
    readonly pageWidth: number;
    readonly viewportWidth: number;
    readonly widest: readonly string[];
  };
  /** Serious and critical axe findings, or null when the check could not run. */
  readonly accessibility: readonly string[] | null;
}

export interface AppBrowserImage {
  readonly base64: string;
  readonly mediaType: VisualMediaType;
  readonly width: number;
  readonly height: number;
  readonly byteLength: number;
  readonly sha256: string;
}

export interface AppBrowserVisit {
  readonly origin: string;
  readonly path: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly steps: readonly AppBrowserStep[];
  readonly screenshot: boolean;
}

export interface AppBrowserReport {
  readonly steps: readonly AppBrowserStepResult[];
  readonly page: AppPageReport;
  readonly image?: AppBrowserImage;
  readonly blank?: BlankFrame;
}

export type AppBrowserAvailability =
  | { readonly available: true; readonly browser: string }
  | { readonly available: false; readonly reason: string };

export interface RunningAppBrowserPort {
  availability(): Promise<AppBrowserAvailability>;
  /** One bounded visit in a fresh, empty browser profile that is discarded afterwards. */
  visit(input: AppBrowserVisit): Promise<AppBrowserReport>;
}

export const isAppViewportWidth = (value: unknown): value is AppViewportWidth =>
  value === 360 || value === 768 || value === 1280;

/** The path inside the app, or null when it would leave the app. */
export const appPathWithin = (origin: string, path: string): string | null => {
  if (!path.startsWith('/') || path.length > APP_BROWSER_LIMITS.maxPathCharacters) return null;
  try {
    const url = new URL(path, origin);
    // "//host" and "/\\host" are addresses of another host, not paths.
    return url.origin === new URL(origin).origin ? `${url.pathname}${url.search}${url.hash}` : null;
  } catch {
    return null;
  }
};

const text = (value: unknown, limit: number): value is string =>
  typeof value === 'string' && value.trim() !== '' && value.length <= limit;

const targetFrom = (value: Readonly<Record<string, unknown>>): AppElementTarget | null => {
  const { nth, role, name, label } = value;
  if (nth !== undefined && !(Number.isSafeInteger(nth) && Number(nth) >= 1 && Number(nth) <= 50))
    return null;
  const position = nth === undefined ? {} : { nth: Number(nth) };
  const limit = APP_BROWSER_LIMITS.maxNameCharacters;
  if (text(role, 40) && text(name, limit) && label === undefined)
    return { role: role.trim().toLowerCase(), name: name.trim(), ...position };
  if (text(label, limit) && role === undefined && name === undefined)
    return { label: label.trim(), ...position };
  return null;
};

/** Turns untrusted input into bounded steps, or says which one is wrong. */
export const parseAppBrowserSteps = (
  value: unknown,
):
  | { readonly ok: true; readonly steps: readonly AppBrowserStep[] }
  | { readonly ok: false; readonly message: string } => {
  if (!Array.isArray(value) || value.length === 0 || value.length > APP_BROWSER_LIMITS.maxSteps)
    return {
      ok: false,
      message: `Give between 1 and ${APP_BROWSER_LIMITS.maxSteps} browser steps.`,
    };
  const steps: AppBrowserStep[] = [];
  for (const [index, raw] of value.entries()) {
    const wrong = (why: string) => ({
      ok: false as const,
      message: `Browser step ${index + 1}: ${why}`,
    });
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
      return wrong('is not a step.');
    const step = raw as Readonly<Record<string, unknown>>;
    if (step.action === 'navigate') {
      if (typeof step.path !== 'string' || appPathWithin('http://app.invalid', step.path) === null)
        return wrong('navigate takes a path inside the app, such as "/rooms".');
      steps.push({ action: 'navigate', path: step.path });
      continue;
    }
    const named = ['role', 'name', 'label'].some((key) => step[key] !== undefined);
    const target = targetFrom(step);
    if (step.action === 'press') {
      const key = APP_BROWSER_KEYS.find((candidate) => candidate === step.key);
      if (key === undefined) return wrong(`press takes one of ${APP_BROWSER_KEYS.join(', ')}.`);
      if (named && target === null) return wrong('name the element by role and name, or by label.');
      steps.push({ action: 'press', key, ...(target === null ? {} : { target }) });
      continue;
    }
    if (step.action !== 'click' && step.action !== 'fill' && step.action !== 'select')
      return wrong('use navigate, click, fill, select or press.');
    if (target === null) return wrong('name the element by role and name, or by label.');
    if (step.action === 'click') steps.push({ action: 'click', target });
    else if (step.action === 'fill') {
      if (
        typeof step.value !== 'string' ||
        step.value.length > APP_BROWSER_LIMITS.maxValueCharacters
      )
        return wrong(
          `fill takes a value of up to ${APP_BROWSER_LIMITS.maxValueCharacters} characters.`,
        );
      steps.push({ action: 'fill', target, value: step.value });
    } else {
      if (!text(step.option, APP_BROWSER_LIMITS.maxNameCharacters))
        return wrong('select takes the option to choose.');
      steps.push({ action: 'select', target, option: step.option });
    }
  }
  return { ok: true, steps };
};
