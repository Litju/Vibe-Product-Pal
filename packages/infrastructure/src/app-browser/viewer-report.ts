import { createHash } from 'node:crypto';
import {
  APP_BROWSER_LIMITS,
  type AppBrowserImage,
  type AppBrowserReport,
  type AppBrowserStepResult,
  type AppBrowserVisit,
  type AppPageReport,
  type BlankFrame,
} from '@vibeproductpal/application';
import { redactSandboxOutput } from '../preview-profile';
import { line } from './printable';

/** Raised when the two sides no longer mean the same. An older viewer is then refused. */
export const VIEWER_PROTOCOL = 1;

export type ViewerAnswer = { readonly protocol: number; readonly origin: string } & (
  | { readonly report: AppBrowserReport }
  | { readonly error: string }
);

/** The largest picture as base64, and generous room for the text. */
export const MAX_VIEWER_REPORT_BYTES =
  Math.ceil(APP_BROWSER_LIMITS.maxImageBytes / 3) * 4 + 256 * 1024;

class Untrusted extends Error {
  public constructor(what: string) {
    super(`The viewer gave a report that cannot be used (${what}), so all of it was discarded.`);
  }
}

type Values = Readonly<Record<string, unknown>>;

const record = (value: unknown, what: string, keys: readonly string[]): Values => {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Untrusted(what);
  if (Object.keys(value).some((key) => !keys.includes(key))) throw new Untrusted(what);
  return value as Values;
};
const text = (value: unknown, what: string, limit: number): string => {
  if (typeof value !== 'string' || value.length > limit) throw new Untrusted(what);
  return value;
};
const entry = (value: unknown, what: string): string =>
  line(text(value, what, APP_BROWSER_LIMITS.maxEntryCharacters));
const entries = (value: unknown, what: string): readonly string[] => {
  if (!Array.isArray(value) || value.length > APP_BROWSER_LIMITS.maxListEntries)
    throw new Untrusted(what);
  return value.map((item) => entry(item, what));
};
const count = (value: unknown, what: string): number => {
  if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > 10_000_000)
    throw new Untrusted(what);
  return Number(value);
};
const flag = (value: unknown, what: string): boolean => {
  if (typeof value !== 'boolean') throw new Untrusted(what);
  return value;
};

/** What the picture itself says it is, whatever the report says about it. */
const measured = (
  bytes: Buffer,
): Pick<AppBrowserImage, 'mediaType' | 'width' | 'height'> | null => {
  if (bytes.length > 33 && bytes.toString('latin1', 0, 8) === '\x89PNG\r\n\x1a\n')
    return {
      mediaType: 'image/png',
      width: bytes.readUInt32BE(16),
      height: bytes.readUInt32BE(20),
    };
  if (bytes.readUInt16BE(0) !== 0xffd8) return null;
  for (let offset = 2; offset + 9 < bytes.length; ) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1]!;
    // The frame header. The other markers in this range are tables.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return {
        mediaType: 'image/jpeg',
        height: bytes.readUInt16BE(offset + 5),
        width: bytes.readUInt16BE(offset + 7),
      };
    offset += 2 + bytes.readUInt16BE(offset + 2);
  }
  return null;
};

const imageFrom = (value: unknown, visit: AppBrowserVisit): AppBrowserImage => {
  const image = record(value, 'picture', [
    'base64',
    'mediaType',
    'width',
    'height',
    'byteLength',
    'sha256',
  ]);
  if (!visit.screenshot) throw new Untrusted('a picture nobody asked for');
  const base64 = text(image.base64, 'picture', MAX_VIEWER_REPORT_BYTES);
  const bytes = Buffer.from(base64, 'base64');
  if (
    bytes.length < 34 ||
    bytes.length > APP_BROWSER_LIMITS.maxImageBytes ||
    bytes.toString('base64') !== base64
  )
    throw new Untrusted('picture');
  const real = measured(bytes);
  const { width, height } = visit.viewport;
  if (real === null || real.width !== width || real.height !== height)
    throw new Untrusted('size of the picture');
  const sha256 = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  if (
    image.sha256 !== sha256 ||
    image.byteLength !== bytes.length ||
    image.mediaType !== real.mediaType ||
    image.width !== width ||
    image.height !== height
  )
    throw new Untrusted('what it says about the picture');
  return { base64, ...real, byteLength: bytes.length, sha256 };
};

const stepsFrom = (value: unknown, visit: AppBrowserVisit): readonly AppBrowserStepResult[] => {
  if (!Array.isArray(value) || value.length > visit.steps.length) throw new Untrusted('steps');
  const steps = value.map((raw, index): AppBrowserStepResult => {
    const step = record(raw, 'steps', ['action', 'ok', 'detail', 'sent']);
    const { action } = visit.steps[index]!;
    if (step.action !== action) throw new Untrusted('steps');
    return {
      action,
      ok: flag(step.ok, 'steps'),
      detail: entry(step.detail, 'steps'),
      ...(step.sent === undefined ? {} : { sent: entries(step.sent, 'steps') }),
    };
  });
  // A visit ends at its first failure, so anything else was not made by the driver.
  if (
    steps.slice(0, -1).some(({ ok }) => !ok) ||
    (steps.length < visit.steps.length && steps.at(-1)?.ok !== false)
  )
    throw new Untrusted('steps');
  return steps;
};

const pageFrom = (value: unknown): AppPageReport => {
  const page = record(value, 'page', [
    'path',
    'title',
    'httpStatus',
    'outline',
    'outlineTruncated',
    'pageHeight',
    'consoleErrors',
    'failedRequests',
    'refusedRequests',
    'dialogs',
    'horizontalOverflow',
    'accessibility',
  ]);
  const overflow = record(page.horizontalOverflow, 'page width', [
    'overflowing',
    'pageWidth',
    'viewportWidth',
    'widest',
  ]);
  return {
    path: entry(page.path, 'path'),
    title: entry(page.title, 'title'),
    httpStatus: page.httpStatus === null ? null : count(page.httpStatus, 'HTTP status'),
    outline: redactSandboxOutput(
      // Lines are all the layout an outline has.
      text(page.outline, 'outline', APP_BROWSER_LIMITS.maxOutlineCharacters + 1_000).replace(
        /[^\P{Cc}\n]/gu,
        ' ',
      ),
    ),
    outlineTruncated: flag(page.outlineTruncated, 'outline'),
    pageHeight: count(page.pageHeight, 'page height'),
    consoleErrors: entries(page.consoleErrors, 'errors'),
    failedRequests: entries(page.failedRequests, 'requests'),
    refusedRequests: entries(page.refusedRequests, 'requests'),
    dialogs: entries(page.dialogs, 'dialogs'),
    horizontalOverflow: {
      overflowing: flag(overflow.overflowing, 'page width'),
      pageWidth: count(overflow.pageWidth, 'page width'),
      viewportWidth: count(overflow.viewportWidth, 'page width'),
      widest: entries(overflow.widest, 'page width'),
    },
    accessibility: page.accessibility === null ? null : entries(page.accessibility, 'findings'),
  };
};

const BLANK_KINDS: readonly BlankFrame['kind'][] = [
  'empty-page',
  'page-error',
  'still-loading',
  'content-not-visible',
];

/**
 * Reads what a viewer wrote. The page it opened is hostile, and a browser can have holes, so the
 * whole viewer counts as untrusted: every value is checked, and one wrong value discards all.
 */
export const readViewerAnswer = (written: string, visit: AppBrowserVisit): AppBrowserReport => {
  if (Buffer.byteLength(written) > MAX_VIEWER_REPORT_BYTES) throw new Untrusted('too large');
  let parsed: unknown;
  try {
    parsed = JSON.parse(written);
  } catch {
    throw new Untrusted('not JSON');
  }
  const answer = record(parsed, 'form', ['protocol', 'origin', 'report', 'error']);
  if (answer.protocol !== VIEWER_PROTOCOL)
    throw new Untrusted('made by another version of the viewer; it must be built again');
  if (answer.origin !== visit.origin) throw new Untrusted('about another address');
  if (answer.error !== undefined) throw new Error(entry(answer.error, 'error'));
  const report = record(answer.report, 'form', ['steps', 'page', 'image', 'blank']);
  const blank =
    report.blank === undefined ? undefined : record(report.blank, 'blank', ['kind', 'detail']);
  const kind = BLANK_KINDS.find((candidate) => candidate === blank?.kind);
  if (blank !== undefined && kind === undefined) throw new Untrusted('blank');
  return {
    steps: stepsFrom(report.steps, visit),
    page: pageFrom(report.page),
    ...(report.image === undefined ? {} : { image: imageFrom(report.image, visit) }),
    ...(blank === undefined || kind === undefined
      ? {}
      : { blank: { kind, detail: line(text(blank.detail, 'blank', 1_000)) } }),
  };
};
