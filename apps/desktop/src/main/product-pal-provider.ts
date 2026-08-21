import { appendFileSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * The desktop host's Product Pal provider configuration.
 *
 * Reading provider credentials from this machine is a host concern: they live
 * in files only the person sitting here can read. Nothing else about Product
 * Pal lives in this process -- the runtime answers the canonical application
 * server, and that server executes every tool.
 */
export interface MainProviderOptions {
  readonly providerId?: string;
  readonly endpoint?: string;
  readonly apiKey?: string;
  readonly model?: string;
  readonly modelConfigurationId?: string;
  readonly protocol?: 'vpp-json' | 'openai-chat' | 'openai-responses';
}

export const OPENCODE_GO_PROVIDER = 'opencode-go';
export const LUNA_MODEL = 'gpt-5.6-luna';
export const LUNA_MODEL_CONFIGURATION_ID = `${OPENCODE_GO_PROVIDER}/${LUNA_MODEL}`;
export const OPENCODE_GO_BASE_URL = 'https://opencode.ai/zen/go/v1';
export const OPENCODE_GO_RESPONSES_ENDPOINT = `${OPENCODE_GO_BASE_URL}/responses`;

export const isSafeProviderEndpoint = (value: string | undefined): value is string => {
  if (value === undefined || value.trim() === '') return false;
  try {
    const parsed = new URL(value);
    if (
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.search !== '' ||
      parsed.hash !== ''
    )
      return false;
    return (
      parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'))
    );
  } catch {
    return false;
  }
};

/**
 * Provider failures reach the renderer as one bounded safe-failure message, by design.
 * This records the underlying reason in the main process so a broken provider can be
 * diagnosed without exposing anything about the credential to the renderer or to disk.
 */
export const reportProductPalDiagnostic = (stage: string, detail: string): void => {
  const sanitized = detail
    .replace(/(authorization\s*[:=]\s*bearer\s+)[^\s,]+/giu, '$1[redacted]')
    .replace(/\b(bearer|basic)\s+[^\s,]+/giu, '$1 [redacted]')
    .replace(
      /((?:api[_-]?key|token|secret|password|credential)\s*[:=]\s*)[^\s,]+/giu,
      '$1[redacted]',
    )
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/gu, '[redacted]')
    .replace(/https?:\/\/[^\s/@]+:[^\s/@]+@/giu, 'https://[redacted]@');
  const line = `[product-pal] ${stage}: ${sanitized.slice(0, 600)}`;
  // eslint-disable-next-line no-console
  console.error(line);
  const explicitTarget = process.env.VPP_DIAGNOSTICS_FILE?.trim();
  const e2eRoot = process.env.VPP_E2E_PROJECT_ROOT?.trim();
  const target =
    explicitTarget === undefined || explicitTarget === ''
      ? e2eRoot === undefined || e2eRoot === ''
        ? undefined
        : join(e2eRoot, 'product-pal-diagnostics.log')
      : explicitTarget;
  if (target === undefined || target.trim() === '') return;
  try {
    appendFileSync(
      target,
      `${new Date().toISOString()} ${line}
`,
      'utf8',
    );
  } catch {
    /* diagnostics must never break a turn */
  }
};

const parseEnvValue = (value: string): string => {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  )
    return trimmed.slice(1, -1);
  return trimmed;
};

export const parseDotEnv = (text: string): Readonly<Record<string, string>> => {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/u);
    if (match !== null) values[match[1]!] = parseEnvValue(match[2]!);
  }
  return values;
};

const readEnvFile = (path: string): Readonly<Record<string, string>> => {
  try {
    return parseDotEnv(readFileSync(path, 'utf8'));
  } catch {
    return {};
  }
};

const readOpenCodeGoApiKey = (): string | undefined => {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(join(homedir(), '.local', 'share', 'opencode', 'auth.json'), 'utf8'),
    );
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const provider = (parsed as Record<string, unknown>)[OPENCODE_GO_PROVIDER];
    if (provider === null || typeof provider !== 'object' || Array.isArray(provider))
      return undefined;
    const key = (provider as Record<string, unknown>).key;
    if (typeof key === 'string' && key.trim() !== '') return key.trim();
    return undefined;
  } catch {
    return undefined;
  }
};

const firstValue = (
  environment: Readonly<Record<string, string | undefined>>,
  file: Readonly<Record<string, string>>,
  ...keys: readonly string[]
): string | undefined => {
  for (const key of keys) {
    const fromEnvironment = environment[key];
    if (fromEnvironment !== undefined && fromEnvironment.trim() !== '')
      return fromEnvironment.trim();
    const fromFile = file[key];
    if (fromFile !== undefined && fromFile.trim() !== '') return fromFile.trim();
  }
  return undefined;
};

export const providerOptionsFromEnvironment = (
  environment: Readonly<Record<string, string | undefined>>,
  envFile: Readonly<Record<string, string>> = {},
): MainProviderOptions => {
  const openCodeKey = firstValue(environment, envFile, 'OPENCODE_API_KEY');
  const apiKey = openCodeKey ?? firstValue(environment, envFile, 'VPP_PROVIDER_API_KEY');
  const endpoint = firstValue(environment, envFile, 'VPP_PROVIDER_ENDPOINT');
  const protocol = firstValue(environment, envFile, 'VPP_PROVIDER_PROTOCOL');
  const model =
    firstValue(environment, envFile, 'VPP_PROVIDER_MODEL') ??
    (apiKey === undefined ? undefined : LUNA_MODEL);
  const normalizedEndpoint = (() => {
    if (apiKey === undefined || model !== LUNA_MODEL || endpoint === undefined) return endpoint;
    if (
      endpoint === OPENCODE_GO_BASE_URL ||
      endpoint === `${OPENCODE_GO_BASE_URL}/chat/completions`
    )
      return OPENCODE_GO_RESPONSES_ENDPOINT;
    try {
      const parsed = new URL(endpoint);
      if (parsed.hostname === 'opencode.ai' && !endpoint.startsWith(OPENCODE_GO_BASE_URL))
        return OPENCODE_GO_RESPONSES_ENDPOINT;
    } catch {
      /* invalid endpoints are rejected by the existing safety check below */
    }
    return endpoint;
  })();
  const inferredEndpoint =
    normalizedEndpoint ?? (apiKey === undefined ? undefined : OPENCODE_GO_RESPONSES_ENDPOINT);
  const endpointIsSafe = isSafeProviderEndpoint;
  const inferredProtocol = (() => {
    if (!endpointIsSafe(inferredEndpoint)) return 'vpp-json' as const;
    const hostname = new URL(inferredEndpoint).hostname;
    if (hostname === 'opencode.ai')
      return model === LUNA_MODEL ? ('openai-responses' as const) : ('openai-chat' as const);
    return 'vpp-json' as const;
  })();
  const configuredProtocol =
    protocol === 'vpp-json' || protocol === 'openai-chat' || protocol === 'openai-responses'
      ? protocol
      : undefined;
  const effectiveProtocol =
    model === LUNA_MODEL && configuredProtocol === 'openai-chat'
      ? 'openai-responses'
      : (configuredProtocol ?? inferredProtocol);
  return {
    ...(apiKey === undefined ? {} : { providerId: OPENCODE_GO_PROVIDER }),
    ...(endpointIsSafe(inferredEndpoint) ? { endpoint: inferredEndpoint } : {}),
    ...(apiKey === undefined ? {} : { apiKey }),
    ...(model === undefined ? {} : { model }),
    ...(apiKey === undefined || model === undefined
      ? {}
      : { modelConfigurationId: `${OPENCODE_GO_PROVIDER}/${model}` }),
    protocol: effectiveProtocol,
  };
};

export const providerOptionsFromEnvFiles = (
  paths: readonly string[],
  environment: Readonly<Record<string, string | undefined>> = process.env,
): MainProviderOptions => {
  const fileValues = paths.reduce<Readonly<Record<string, string>>>(
    (current, path) => ({ ...current, ...readEnvFile(path) }),
    {},
  );
  const openCodeGoApiKey = readOpenCodeGoApiKey();
  return providerOptionsFromEnvironment(
    environment,
    openCodeGoApiKey === undefined
      ? fileValues
      : { ...fileValues, OPENCODE_API_KEY: openCodeGoApiKey },
  );
};
