import type {
  ArtifactCodec,
  ArtifactCodecError,
  ArtifactCodecResult,
  JsonValue,
} from './artifacts';
import { isImplementationSpec, type ImplementationSpecV1 } from '@vibeproductpal/domain';

export const PRODUCT_PROTOTYPE_ARTIFACT_TYPE = 'product-prototype.v1' as const;
export const PRODUCT_PROTOTYPE_SCHEMA_VERSION = 1 as const;
export const PRODUCT_ACTION_TYPES = ['navigate', 'setState', 'submitInput', 'noop'] as const;
export type ProductActionType = (typeof PRODUCT_ACTION_TYPES)[number];
export type ProductActionV1 =
  | { readonly type: 'navigate'; readonly screenId: string }
  | { readonly type: 'setState'; readonly key: string; readonly value: JsonValue }
  | { readonly type: 'submitInput'; readonly key: string }
  | { readonly type: 'noop' };
export interface ProductPrototypeScreenV1 {
  readonly id: string;
  readonly route: string;
  readonly title: string;
  readonly nodeIds: readonly string[];
  readonly actions: readonly ProductActionV1[];
}
export interface ProductSourceFileV1 {
  readonly path: string;
  readonly language:
    | 'typescript'
    | 'tsx'
    | 'css'
    | 'html'
    | 'json'
    | 'markdown'
    | 'sql'
    | 'yaml'
    | 'text';
  readonly content: string;
  readonly origin: 'materialized' | 'manual' | 'product-pal-approved';
}
export interface ProductSourceBundleV1 {
  readonly packageName: string;
  readonly entrypoint: string;
  readonly revision: number;
  readonly files: readonly ProductSourceFileV1[];
  readonly scripts: Readonly<Record<string, string>>;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
}
export interface ProductPrototypeArtifactV1 {
  readonly projectId: string;
  readonly upstreamDesignSnapshotId: string;
  readonly screens: readonly ProductPrototypeScreenV1[];
  readonly initialScreenId: string;
  readonly state: Readonly<Record<string, JsonValue>>;
  readonly mockData: Readonly<Record<string, JsonValue>>;
  readonly capabilities: readonly string[];
  readonly source?: ProductSourceBundleV1;
  readonly implementation?: ImplementationSpecV1;
}

type R = Record<string, unknown>;
type V1Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ArtifactCodecError };
const rec = (v: unknown): v is R => v !== null && typeof v === 'object' && !Array.isArray(v);
const exact = (v: R, keys: readonly string[]) =>
  Object.getOwnPropertySymbols(v).length === 0 && Object.keys(v).every((key) => keys.includes(key));
const str = (v: unknown): v is string => typeof v === 'string';
const nonEmpty = (v: unknown): v is string => str(v) && v.trim() !== '';
const id = (v: unknown): v is string =>
  nonEmpty(v) && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const failure = (
  code:
    | 'UNKNOWN_FIELD'
    | 'INVALID_VALUE'
    | 'CROSS_PROJECT_REFERENCE'
    | 'UNSUPPORTED_SCHEMA_VERSION',
  path: string,
  message: string,
): V1Result<never> => ({ ok: false, error: { code, path, message } });
const keyPath = (value: unknown): value is string =>
  nonEmpty(value) && !value.includes('..') && !value.includes('(') && !value.includes(')');
const sourcePath = (value: unknown): value is string =>
  nonEmpty(value) &&
  value.length <= 180 &&
  !value.startsWith('/') &&
  !value.includes('\\') &&
  !/^[A-Za-z]:/u.test(value) &&
  !/[\u0000-\u001f\u007f]/u.test(value) &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
const stringRecord = (value: unknown): value is Readonly<Record<string, string>> =>
  rec(value) && Object.values(value).every(str);
const jsonValue = (value: unknown, seen = new WeakSet<object>()): value is JsonValue => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (
    typeof value !== 'object' ||
    seen.has(value) ||
    Object.getOwnPropertySymbols(value).length > 0
  )
    return false;
  seen.add(value);
  return Array.isArray(value)
    ? value.every((item) => jsonValue(item, seen))
    : Object.getPrototypeOf(value) === Object.prototype &&
        Object.values(value).every((item) => jsonValue(item, seen));
};
const hasExecutableSource = (value: unknown, seen = new WeakSet<object>()): boolean => {
  if (typeof value === 'string')
    return /\b(eval|new\s+Function|process|require|import\s*\(|fetch\s*\(|shell|filesystem|fs\.)\b/i.test(
      value,
    );
  if (value === null || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  return Array.isArray(value)
    ? value.some((item) => hasExecutableSource(item, seen))
    : Object.values(value).some((item) => hasExecutableSource(item, seen));
};
const parseAction = (v: unknown, path: string): ProductActionV1 | V1Result<never> => {
  if (!rec(v) || !str(v.type)) return failure('INVALID_VALUE', path, 'Product action is invalid.');
  if (v.type === 'noop' && exact(v, ['type'])) return { type: 'noop' };
  if (v.type === 'navigate' && exact(v, ['type', 'screenId']) && id(v.screenId))
    return { type: 'navigate', screenId: v.screenId };
  if (
    v.type === 'setState' &&
    exact(v, ['type', 'key', 'value']) &&
    typeof v.key === 'string' &&
    keyPath(v.key) &&
    jsonValue(v.value) &&
    !hasExecutableSource(v.value)
  )
    return { type: 'setState', key: v.key, value: v.value as JsonValue };
  if (
    v.type === 'submitInput' &&
    exact(v, ['type', 'key']) &&
    typeof v.key === 'string' &&
    keyPath(v.key)
  )
    return { type: 'submitInput', key: v.key };
  return failure(
    exact(v, ['type', 'screenId', 'key', 'value']) ? 'INVALID_VALUE' : 'UNKNOWN_FIELD',
    path,
    'Product action is unsupported or not exact.',
  );
};
const parseScreen = (v: unknown, path: string): ProductPrototypeScreenV1 | V1Result<never> => {
  if (!rec(v) || !exact(v, ['id', 'route', 'title', 'nodeIds', 'actions']))
    return failure('UNKNOWN_FIELD', path, 'Product screen fields are not exact.');
  if (
    !id(v.id) ||
    !str(v.route) ||
    !nonEmpty(v.title) ||
    !Array.isArray(v.nodeIds) ||
    !v.nodeIds.every(id) ||
    !Array.isArray(v.actions)
  )
    return failure('INVALID_VALUE', path, 'Product screen values are invalid.');
  const actions: ProductActionV1[] = [];
  for (const [index, action] of v.actions.entries()) {
    const parsed = parseAction(action, `${path}.actions[${index}]`);
    if (!('type' in parsed)) return parsed;
    actions.push(parsed);
  }
  return { id: v.id, route: v.route, title: v.title, nodeIds: v.nodeIds, actions };
};
const parseSource = (v: unknown): ProductSourceBundleV1 | V1Result<never> => {
  if (
    !rec(v) ||
    !exact(v, [
      'packageName',
      'entrypoint',
      'revision',
      'files',
      'scripts',
      'dependencies',
      'devDependencies',
    ])
  )
    return failure('UNKNOWN_FIELD', 'source', 'Product source fields are not exact.');
  if (
    !nonEmpty(v.packageName) ||
    !sourcePath(v.entrypoint) ||
    !Number.isSafeInteger(v.revision) ||
    Number(v.revision) < 1 ||
    !Array.isArray(v.files) ||
    !stringRecord(v.scripts) ||
    !stringRecord(v.dependencies) ||
    !stringRecord(v.devDependencies)
  )
    return failure('INVALID_VALUE', 'source', 'Product source bundle is invalid.');
  const files: ProductSourceFileV1[] = [];
  const paths = new Set<string>();
  for (const [index, candidate] of v.files.entries()) {
    if (
      !rec(candidate) ||
      !exact(candidate, ['path', 'language', 'content', 'origin']) ||
      !sourcePath(candidate.path) ||
      paths.has(candidate.path) ||
      !['typescript', 'tsx', 'css', 'html', 'json', 'markdown', 'sql', 'yaml', 'text'].includes(
        String(candidate.language),
      ) ||
      !str(candidate.content) ||
      !['materialized', 'manual', 'product-pal-approved'].includes(String(candidate.origin))
    )
      return failure('INVALID_VALUE', `source.files[${index}]`, 'Product source file is invalid.');
    paths.add(candidate.path);
    files.push(candidate as unknown as ProductSourceFileV1);
  }
  if (!paths.has(v.entrypoint))
    return failure(
      'INVALID_VALUE',
      'source.entrypoint',
      'Product source entrypoint does not resolve.',
    );
  return {
    packageName: v.packageName,
    entrypoint: v.entrypoint,
    revision: v.revision as number,
    files,
    scripts: v.scripts,
    dependencies: v.dependencies,
    devDependencies: v.devDependencies,
  };
};

export const parseProductPrototypeArtifact = (v: unknown): V1Result<ProductPrototypeArtifactV1> => {
  if (
    !rec(v) ||
    !exact(v, [
      'projectId',
      'upstreamDesignSnapshotId',
      'screens',
      'initialScreenId',
      'state',
      'mockData',
      'capabilities',
      'source',
      'implementation',
    ])
  )
    return failure('UNKNOWN_FIELD', '$', 'Product prototype fields are not exact.');
  if (
    !id(v.projectId) ||
    !id(v.upstreamDesignSnapshotId) ||
    !Array.isArray(v.screens) ||
    !id(v.initialScreenId) ||
    !rec(v.state) ||
    !rec(v.mockData) ||
    !Array.isArray(v.capabilities) ||
    !v.capabilities.every(nonEmpty)
  )
    return failure('INVALID_VALUE', '$', 'Product prototype identity and collections are invalid.');
  const screens: ProductPrototypeScreenV1[] = [];
  const ids = new Set<string>();
  const nodeIds = new Set<string>();
  for (const [index, item] of v.screens.entries()) {
    const parsed = parseScreen(item, `screens[${index}]`);
    if (!('id' in parsed)) return parsed;
    if (ids.has(parsed.id))
      return failure('INVALID_VALUE', `screens[${index}].id`, 'Screen IDs must be unique.');
    ids.add(parsed.id);
    parsed.nodeIds.forEach((nodeId) => nodeIds.add(nodeId));
    screens.push(parsed);
  }
  if (!ids.has(v.initialScreenId))
    return failure('INVALID_VALUE', 'initialScreenId', 'Initial screen does not resolve.');
  for (const [key, value] of Object.entries(v.state)) {
    if (!keyPath(key) || !jsonValue(value) || hasExecutableSource(value))
      return failure(
        'INVALID_VALUE',
        `state.${key}`,
        'State contains an unsupported key or value.',
      );
  }
  for (const [key, value] of Object.entries(v.mockData)) {
    if (!keyPath(key) || !jsonValue(value) || hasExecutableSource(value))
      return failure(
        'INVALID_VALUE',
        `mockData.${key}`,
        'Mock data contains an unsupported key or value.',
      );
  }
  for (const screen of screens)
    for (const action of screen.actions) {
      if (action.type === 'navigate' && !ids.has(action.screenId))
        return failure(
          'INVALID_VALUE',
          `screens.${screen.id}.actions`,
          'Navigation target does not resolve.',
        );
      if (action.type === 'setState' && !(action.key in v.state))
        return failure(
          'INVALID_VALUE',
          `screens.${screen.id}.actions`,
          'Action addresses undeclared state.',
        );
      if (action.type === 'submitInput' && !(action.key in v.state))
        return failure(
          'INVALID_VALUE',
          `screens.${screen.id}.actions`,
          'Input addresses undeclared state.',
        );
    }
  const source = v.source === undefined ? undefined : parseSource(v.source);
  if (source !== undefined && 'ok' in source) return source;
  if (
    v.implementation !== undefined &&
    (!isImplementationSpec(v.implementation) || v.implementation.projectId !== v.projectId)
  )
    return failure('INVALID_VALUE', 'implementation', 'Product implementation spec is invalid.');
  return {
    ok: true,
    value: {
      projectId: v.projectId,
      upstreamDesignSnapshotId: v.upstreamDesignSnapshotId,
      screens,
      initialScreenId: v.initialScreenId,
      state: v.state as Readonly<Record<string, JsonValue>>,
      mockData: v.mockData as Readonly<Record<string, JsonValue>>,
      capabilities: v.capabilities,
      ...(source === undefined ? {} : { source }),
      ...(v.implementation === undefined
        ? {}
        : { implementation: v.implementation as ImplementationSpecV1 }),
    },
  };
};

export const productPrototypeArtifactCodec: ArtifactCodec<JsonValue> = Object.freeze({
  artifactType: PRODUCT_PROTOTYPE_ARTIFACT_TYPE,
  arena: 'product',
  schemaVersion: PRODUCT_PROTOTYPE_SCHEMA_VERSION,
  decode: (value: unknown) =>
    parseProductPrototypeArtifact(value) as unknown as ArtifactCodecResult<JsonValue>,
  encode: (value: JsonValue) => value,
});
export const productPrototypeCodec = productPrototypeArtifactCodec;
