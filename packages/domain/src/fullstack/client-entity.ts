import type { EntityField, SystemDataModel, SystemEntity } from '../system-data-model';
import { swap } from './access-server';
import { camelCase, kebabCase, literal, pascalCase } from './client-util';

/** What the screens of a design ask of one entity, so its module only has what is used. */
export interface EntityUsage {
  /** A design detail view exists for this entity. */
  readonly viewable: boolean;
  /** Fields that a design filter binds to, in first-seen order. */
  readonly filterFields: readonly string[];
}

export const entityModulePath = (entity: SystemEntity): string =>
  `src/entities/${kebabCase(entity.plural)}.tsx`;

/** Key of the entity inside the typed `api` object. */
export const apiKey = (entity: SystemEntity): string => camelCase(entity.plural);

/** Name of the exported label function for rows of an entity. */
export const labelFunction = (entity: SystemEntity): string => `${camelCase(entity.name)}Label`;

export const componentPrefix = (entity: SystemEntity): string => pascalCase(entity.name);

const hasOperation = (entity: SystemEntity, operation: string): boolean =>
  entity.operations.includes(operation as never);

const enumValues = (field: EntityField): readonly string[] => field.values ?? [];

const tsType = (field: EntityField): string => {
  if (field.type === 'enum')
    return enumValues(field).length === 0 ? 'string' : enumValues(field).map(literal).join(' | ');
  if (field.type === 'boolean') return 'boolean';
  if (field.type === 'integer' || field.type === 'number' || field.type === 'reference')
    return 'number';
  return 'string';
};

const rowType = (field: EntityField): string =>
  field.required ? tsType(field) : `${tsType(field)} | null`;

/** The first transitions invariant on a field: the states it may move between. */
const transitionsOn = (entity: SystemEntity, field: string) => {
  const found = entity.invariants.find(
    (invariant) => invariant.kind === 'transitions' && invariant.field === field,
  );
  return found?.kind === 'transitions' ? found : undefined;
};

const fieldRule = (field: EntityField): string => {
  const parts = [
    'name: ' + literal(field.name),
    'label: ' + literal(field.label),
    'type: ' + literal(field.type),
    'required: ' + (field.required ? 'true' : 'false'),
  ];
  if (field.min !== undefined) parts.push('min: ' + field.min);
  if (field.max !== undefined) parts.push('max: ' + field.max);
  if (field.maxLength !== undefined) parts.push('maxLength: ' + field.maxLength);
  if (field.type === 'enum') parts.push('options: ' + literal([...enumValues(field)]));
  if (field.defaultValue !== undefined) parts.push('initial: ' + literal(field.defaultValue));
  return '  ' + field.name.replace(/[^A-Za-z0-9_]/g, '_') + ': { ' + parts.join(', ') + ' },';
};

/** The typed client for every entity, from the same model the server is generated from. */
export const apiModule = (model: SystemDataModel): string => {
  const signedIn = model.access !== undefined;
  const sections: string[] = [signedIn ? apiCoreWithSessions() : API_CORE];
  const keys: string[] = [];
  for (const entity of model.entities) {
    const pascal = componentPrefix(entity);
    const key = apiKey(entity);
    const variable = key + 'Api';
    const rowFields = entity.fields.map(
      (field) => '  readonly ' + field.name + ': ' + rowType(field) + ';',
    );
    const inputFields = entity.fields.map(
      (field) =>
        '  readonly ' +
        field.name +
        (field.required ? ': ' + tsType(field) : '?: ' + tsType(field) + ' | null') +
        ';',
    );
    // The contract filters by equality on enum, reference and boolean fields only.
    const filterFields = entity.fields.filter((field) =>
      ['enum', 'reference', 'boolean'].includes(field.type),
    );
    const listQuery = [
      '  readonly limit?: number;',
      '  readonly offset?: number;',
      ...filterFields.map((field) => '  readonly ' + field.name + '?: string;'),
    ];
    const label =
      entity.fields.find((field) => field.type === 'text' && field.required) ??
      entity.fields.find((field) => field.type === 'text');
    const labelBody =
      label === undefined
        ? '  return ' + literal(entity.label + ' #') + ' + row.id;'
        : '  const text = row.' +
          label.name +
          ' ?? "";\n  return text.trim() !== "" ? text : ' +
          literal(entity.label + ' #') +
          ' + row.id;';
    keys.push('  ' + key + ': ' + variable + ',');
    sections.push(
      [
        '/** ' + entity.description.replace(/\*\//g, '* /') + ' */',
        'export interface ' + pascal + ' {',
        '  readonly id: number;',
        ...(signedIn ? ['  readonly created_by: number;'] : []),
        ...rowFields,
        '  readonly created_at: string;',
        '  readonly updated_at: string;',
        '}',
        '',
        'export interface ' + pascal + 'Input {',
        ...inputFields,
        '}',
        '',
        'export type ' + pascal + 'ListQuery = {',
        ...listQuery,
        '};',
        '',
        'export function ' + labelFunction(entity) + '(row: ' + pascal + '): string {',
        labelBody,
        '}',
        '',
        'const ' + variable + ' = {',
        '  list: (query: ' + pascal + 'ListQuery = {}, signal?: AbortSignal) =>',
        '    request<ApiPage<' + pascal + '>>("GET", "/' + entity.plural + '", { query, signal }),',
        '  get: (id: number, signal?: AbortSignal) =>',
        '    request<' + pascal + '>("GET", "/' + entity.plural + '/" + id, { signal }),',
        '  create: (input: ' + pascal + 'Input) =>',
        '    request<' +
          pascal +
          '>("POST", "/' +
          entity.plural +
          '", { body: input }).then((row) => {',
        '      notifyChanged(' + literal(entity.plural) + ');',
        '      return row;',
        '    }),',
        '  update: (id: number, patch: Partial<' + pascal + 'Input>) =>',
        '    request<' +
          pascal +
          '>("PATCH", "/' +
          entity.plural +
          '/" + id, { body: patch }).then((row) => {',
        '      notifyChanged(' + literal(entity.plural) + ');',
        '      return row;',
        '    }),',
        '  remove: (id: number) =>',
        '    request<void>("DELETE", "/' + entity.plural + '/" + id).then(() => {',
        '      notifyChanged(' + literal(entity.plural) + ');',
        '    }),',
        '};',
      ].join('\n'),
    );
  }
  sections.push('export const api = {\n' + keys.join('\n') + '\n};');
  return sections.join('\n\n') + '\n';
};

const API_CORE = String.raw`// Generated from the accepted data model. This is the only module that calls fetch.

export interface ApiErrorBody {
  readonly code: string;
  readonly message: string;
  readonly fields?: Readonly<Record<string, string>>;
}

/** A failed request: the status, the envelope code, and any per-field messages. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields: Readonly<Record<string, string>>;

  constructor(status: number, code: string, message: string, fields: Readonly<Record<string, string>>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export interface ApiPage<T> {
  readonly items: readonly T[];
  readonly total: number;
}

type Query = Readonly<Record<string, string | number | boolean | undefined>>;

const FALLBACK_CODES: Readonly<Record<number, string>> = {
  400: 'MALFORMED_REQUEST',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  422: 'VALIDATION_FAILED',
};

export function messageOf(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message;
  return 'Something went wrong. Try again.';
}

const changeListeners = new Map<string, Set<() => void>>();

/** Runs the listener after this client changes rows of the entity. Returns an unsubscribe. */
export function onDataChanged(entity: string, listener: () => void): () => void {
  const listeners = changeListeners.get(entity) ?? new Set<() => void>();
  listeners.add(listener);
  changeListeners.set(entity, listeners);
  return () => {
    listeners.delete(listener);
  };
}

function notifyChanged(entity: string): void {
  for (const listener of changeListeners.get(entity) ?? []) listener();
}

function readEnvelope(value: unknown): ApiErrorBody | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const error = (value as { error?: unknown }).error;
  if (error === null || typeof error !== 'object') return undefined;
  const { code, message, fields } = error as Record<string, unknown>;
  if (typeof code !== 'string' || typeof message !== 'string') return undefined;
  const fieldMessages: Record<string, string> = {};
  if (fields !== null && typeof fields === 'object')
    for (const [name, text] of Object.entries(fields)) if (typeof text === 'string') fieldMessages[name] = text;
  return { code, message, fields: fieldMessages };
}

async function request<T>(
  method: string,
  path: string,
  options: { readonly query?: Query; readonly body?: unknown; readonly signal?: AbortSignal } = {},
): Promise<T> {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(options.query ?? {}))
    if (value !== undefined && value !== '') search.set(key, String(value));
  const query = search.toString();
  const url = '/api' + path + (query === '' ? '' : '?' + query);
  const init: RequestInit = { method, headers: { accept: 'application/json' }, signal: options.signal };
  if (options.body !== undefined) {
    init.headers = { accept: 'application/json', 'content-type': 'application/json' };
    init.body = JSON.stringify(options.body);
  }
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (cause) {
    if (options.signal?.aborted) throw cause;
    throw new ApiError(0, 'NETWORK', 'The server could not be reached. Check the connection and try again.', {});
  }
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  let parsed: unknown = null;
  if (text !== '') {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) {
    const envelope = readEnvelope(parsed);
    throw new ApiError(
      response.status,
      envelope?.code ?? FALLBACK_CODES[response.status] ?? 'REQUEST_FAILED',
      envelope?.message ?? 'The request failed with status ' + response.status + '.',
      envelope?.fields ?? {},
    );
  }
  return parsed as T;
}
`;

/** With accounts, other modules send requests too, and a session that has ended is noticed anywhere. */
const apiCoreWithSessions = (): string =>
  (
    [
      ['async function request<T>(', 'export async function request<T>('],
      [
        'function readEnvelope(',
        [
          'const signedOutListeners = new Set<() => void>();',
          '',
          '/** Runs the listener when the server says that nobody is signed in any more. */',
          'export function onSignedOut(listener: () => void): void {',
          '  signedOutListeners.add(listener);',
          '}',
          '',
          'function readEnvelope(',
        ].join('\n'),
      ],
      [
        '    const envelope = readEnvelope(parsed);\n',
        "    const envelope = readEnvelope(parsed);\n    if (envelope?.code === 'UNAUTHENTICATED') for (const listener of signedOutListeners) listener();\n",
      ],
    ] as const
  ).reduce((text, [from, to]) => swap(text, from, to), API_CORE);
