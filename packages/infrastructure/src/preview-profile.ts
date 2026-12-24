import type { CanonicalSourceFile } from '@vibeproductpal/application';

/**
 * How a canonical Prototype is previewed, decided from `vpp.profile` in its
 * package.json. Every sandbox adapter reads the same plan so the hosted, desktop
 * and container hosts can never disagree about what "preview" means.
 */
export const FULLSTACK_PROFILE = 'fullstack-hono-pglite.v1';

export interface PreviewPlan {
  readonly profile: string;
  readonly kind: 'fullstack' | 'script';
  /** Run before serving; a fullstack preview is never served from unbuilt source. */
  readonly buildScript: 'build' | null;
  /** Script name for the frontend-only profile (`dev`, else `preview`). */
  readonly script: string | null;
  /** Path the readiness check requests on the app's own port. */
  readonly healthPath: string;
  /** Fullstack readiness demands 200 from the health route; the frontend demands any HTTP answer. */
  readonly requireStatus200: boolean;
}

export const packageScriptsFor = (
  files: readonly CanonicalSourceFile[],
): Readonly<Record<string, string>> => {
  const source = files.find(({ path }) => path === 'package.json');
  if (source === undefined) throw new Error('Canonical Prototype source has no package.json.');
  const parsed = JSON.parse(source.content) as { readonly scripts?: unknown };
  if (
    parsed.scripts === null ||
    typeof parsed.scripts !== 'object' ||
    Array.isArray(parsed.scripts)
  )
    return {};
  return Object.fromEntries(
    Object.entries(parsed.scripts).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
};

export const declaredProfileFor = (files: readonly CanonicalSourceFile[]): string => {
  const source = files.find(({ path }) => path === 'package.json');
  if (source === undefined) return 'frontend';
  const parsed = JSON.parse(source.content) as { readonly vpp?: { readonly profile?: unknown } };
  return typeof parsed.vpp?.profile === 'string' ? parsed.vpp.profile : 'frontend';
};

export const previewPlanFor = (files: readonly CanonicalSourceFile[]): PreviewPlan => {
  const profile = declaredProfileFor(files);
  const scripts = packageScriptsFor(files);
  if (profile === FULLSTACK_PROFILE) {
    if (scripts.build === undefined)
      throw new Error('Fullstack Prototype has no build script to run before preview.');
    if (!files.some(({ path }) => path === 'server/index.ts'))
      throw new Error('Fullstack Prototype has no server/index.ts entry point.');
    return {
      profile,
      kind: 'fullstack',
      buildScript: 'build',
      script: null,
      healthPath: '/api/health',
      requireStatus200: true,
    };
  }
  const script =
    scripts.dev !== undefined ? 'dev' : scripts.preview !== undefined ? 'preview' : null;
  if (script === null) throw new Error('Canonical package has no approved preview script.');
  return {
    profile,
    kind: 'script',
    buildScript: null,
    script,
    healthPath: '/',
    requireStatus200: false,
  };
};

/**
 * A full-stack app is ready when a browser could show it: the health route answers 200,
 * the page is HTML, and every script and stylesheet that page names is served. Health
 * alone would call an app ready whose page cannot load. `readinessProbeScript` holds the
 * same rule as source text, for a sandbox the host cannot reach; one test covers both.
 */
const pageIsServed = async (origin: string): Promise<boolean> => {
  const get = (path: string) =>
    fetch(new URL(path, origin), { signal: AbortSignal.timeout(2_000) });
  const page = await get('/');
  const html = await page.text();
  if (page.status !== 200 || !(page.headers.get('content-type') ?? '').includes('text/html'))
    return false;
  const assets = [...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="(\/[^"/][^"]*)"/gu)];
  for (const [, path] of assets) {
    const asset = await get(path ?? '/');
    await asset.arrayBuffer();
    if (asset.status !== 200) return false;
  }
  return true;
};

/**
 * Waits until the app answers. Fullstack needs 200 from /api/health and a page a browser
 * can load; the frontend dev server needs any HTTP answer. Resolves false on timeout, and never throws,
 * so the caller decides what a failed start means.
 */
export const waitForHttpReady = async (
  url: string,
  options: {
    readonly requireStatus200: boolean;
    readonly timeoutMs: number;
    readonly intervalMs?: number;
    readonly stillAlive?: () => boolean;
  },
): Promise<boolean> => {
  const deadline = Date.now() + options.timeoutMs;
  while (Date.now() < deadline) {
    if (options.stillAlive !== undefined && !options.stillAlive()) return false;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      await response.body?.cancel().catch(() => undefined);
      if (!options.requireStatus200 && response.status < 600) return true;
      if (response.status === 200 && (await pageIsServed(new URL(url).origin))) return true;
    } catch {
      // Not listening yet; keep polling until the deadline.
    }
    await new Promise((resolve) => setTimeout(resolve, options.intervalMs ?? 500));
  }
  return false;
};

/** Same readiness rule, executed inside a sandbox that cannot be reached from the host. */
export const readinessProbeScript = (
  port: number,
  plan: Pick<PreviewPlan, 'healthPath' | 'requireStatus200'>,
): string => {
  const origin = `http://127.0.0.1:${port}`;
  const pageRule = [
    'const pageIsServed = async (origin) => {',
    'const get = (path) => fetch(new URL(path, origin), { signal: AbortSignal.timeout(2000) });',
    "const page = await get('/');",
    'const html = await page.text();',
    "if (page.status !== 200 || !(page.headers.get('content-type') ?? '').includes('text/html')) return false;",
    String.raw`const assets = [...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="(\/[^"/][^"]*)"/gu)];`,
    'for (const [, path] of assets) {',
    'const asset = await get(path);',
    'await asset.arrayBuffer();',
    'if (asset.status !== 200) return false;',
    '}',
    'return true;',
    '};',
  ].join('\n');
  return [
    plan.requireStatus200 ? pageRule : 'const pageIsServed = async () => true;',
    `fetch(${JSON.stringify(`${origin}${plan.healthPath}`)}, { signal: AbortSignal.timeout(2000) })`,
    '.then(async (response) => {',
    'await response.body?.cancel().catch(() => undefined);',
    `const answered = ${plan.requireStatus200 ? 'response.status === 200' : 'response.status < 600'};`,
    // Not process.exit(): with sockets still closing, that aborts Node on Windows.
    `process.exitCode = answered && (await pageIsServed(${JSON.stringify(origin)})) ? 0 : 1;`,
    '}).catch(() => { process.exitCode = 1; });',
  ].join('\n');
};

const MAX_REDACTED_OUTPUT_BYTES = 64 * 1024;

/** Removes obvious credentials from sandbox output before it reaches a log, error or UI. */
export const redactSandboxOutput = (value: string): string =>
  value
    .replace(
      /\beyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/gu,
      '[redacted-jwt]',
    )
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}\b/gu, '[redacted]')
    .replace(/((?:api[_-]?key|token|secret|password|credential)\s*[:=]\s*)\S+/giu, '$1[redacted]')
    .slice(-MAX_REDACTED_OUTPUT_BYTES);

/** The sanitized preview environment shared by every adapter's serve command. */
export const fullstackServeEnvironment = (input: {
  readonly port: number;
  readonly host: string;
  readonly dataDirectory: string;
}): Readonly<Record<string, string>> => ({
  PORT: String(input.port),
  HOST: input.host,
  DATA_DIR: input.dataDirectory,
});
