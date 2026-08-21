import { cloneArtifactJsonValue } from './artifacts';
import type { JsonValue } from './model';

export type JsonValuePathToken =
  | { readonly type: 'key'; readonly key: string }
  | { readonly type: 'index'; readonly index: number };

export type JsonValuePath = readonly JsonValuePathToken[];

export type JsonValuePathOperation =
  | { readonly type: 'set'; readonly path: JsonValuePath; readonly value: JsonValue }
  | { readonly type: 'remove'; readonly path: JsonValuePath }
  | {
      readonly type: 'insert';
      readonly path: JsonValuePath;
      readonly index: number;
      readonly value: JsonValue;
    };

export interface JsonValuePathFailure {
  readonly code: 'PATH_CONFLICT';
  readonly path: JsonValuePath;
  readonly message: string;
}

export type JsonValuePathResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: JsonValuePathFailure };

export interface JsonValueOperationsFailure extends JsonValuePathFailure {
  readonly operationIndex: number;
}

export type JsonValueOperationsResult =
  | { readonly ok: true; readonly value: JsonValue }
  | { readonly ok: false; readonly error: JsonValueOperationsFailure };

const failure = (
  path: JsonValuePath,
  message: string,
): { readonly ok: false; readonly error: JsonValuePathFailure } => ({
  ok: false,
  error: { code: 'PATH_CONFLICT', path, message },
});

type MutableJsonValue =
  | string
  | number
  | boolean
  | null
  | MutableJsonValue[]
  | { [key: string]: MutableJsonValue };

const isObject = (value: MutableJsonValue): value is { [key: string]: MutableJsonValue } =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const mutableClone = (value: JsonValue): MutableJsonValue =>
  cloneArtifactJsonValue(value) as unknown as MutableJsonValue;

const resolveChild = (
  current: MutableJsonValue,
  token: JsonValuePathToken,
  path: JsonValuePath,
): JsonValuePathResult<MutableJsonValue> => {
  if (token.type === 'index') {
    if (!Array.isArray(current) || token.index >= current.length)
      return failure(path, 'The path index does not exist in an array.');
    return { ok: true, value: current[token.index]! };
  }
  if (!isObject(current) || !Object.prototype.hasOwnProperty.call(current, token.key))
    return failure(path, 'The path key does not exist in an object.');
  return { ok: true, value: current[token.key]! };
};

const setValue = (
  input: JsonValue,
  path: JsonValuePath,
  value: JsonValue,
): JsonValuePathResult<JsonValue> => {
  const root = mutableClone(input);
  if (path.length === 0) return { ok: true, value: mutableClone(value) };
  let current = root;
  for (let index = 0; index < path.length; index += 1) {
    const token = path[index]!;
    const last = index === path.length - 1;
    if (token.type === 'index') {
      if (!Array.isArray(current) || token.index >= current.length)
        return failure(path.slice(0, index + 1), 'The set path index does not exist in an array.');
      if (last) {
        current[token.index] = mutableClone(value);
        return { ok: true, value: root };
      }
      current = current[token.index]!;
      continue;
    }
    if (!isObject(current))
      return failure(path.slice(0, index + 1), 'The set path requires an object.');
    if (last) {
      current[token.key] = mutableClone(value);
      return { ok: true, value: root };
    }
    if (!Object.prototype.hasOwnProperty.call(current, token.key))
      return failure(path.slice(0, index + 1), 'The set path has a missing intermediate key.');
    current = current[token.key]!;
  }
  return failure(path, 'The set path is invalid.');
};

const removeValue = (input: JsonValue, path: JsonValuePath): JsonValuePathResult<JsonValue> => {
  if (path.length === 0) return failure(path, 'The root value cannot be removed.');
  const root = mutableClone(input);
  let current = root;
  for (let index = 0; index < path.length - 1; index += 1) {
    const child = resolveChild(current, path[index]!, path.slice(0, index + 1));
    if (!child.ok) return child;
    current = child.value;
  }
  const token = path[path.length - 1]!;
  if (token.type === 'index') {
    if (!Array.isArray(current) || token.index >= current.length)
      return failure(path, 'The remove path index does not exist in an array.');
    current.splice(token.index, 1);
    return { ok: true, value: root };
  }
  if (!isObject(current) || !Object.prototype.hasOwnProperty.call(current, token.key))
    return failure(path, 'The remove path key does not exist in an object.');
  delete current[token.key];
  return { ok: true, value: root };
};

const insertValue = (
  input: JsonValue,
  path: JsonValuePath,
  index: number,
  value: JsonValue,
): JsonValuePathResult<JsonValue> => {
  const root = mutableClone(input);
  let current = root;
  for (let cursor = 0; cursor < path.length; cursor += 1) {
    const child = resolveChild(current, path[cursor]!, path.slice(0, cursor + 1));
    if (!child.ok) return child;
    current = child.value;
  }
  if (!Array.isArray(current)) return failure(path, 'The insert path must resolve to an array.');
  if (!Number.isSafeInteger(index) || index < 0 || index > current.length)
    return failure(path, 'The insert index must be within the target array.');
  current.splice(index, 0, mutableClone(value));
  return { ok: true, value: root };
};

export const applyJsonValueOperation = (
  input: JsonValue,
  operation: JsonValuePathOperation,
): JsonValuePathResult<JsonValue> => {
  if (operation.type === 'set') return setValue(input, operation.path, operation.value);
  if (operation.type === 'remove') return removeValue(input, operation.path);
  if (operation.type === 'insert')
    return insertValue(input, operation.path, operation.index, operation.value);
  return failure([], 'The JSON value operation is unsupported.');
};

export const applyJsonValueOperations = (
  input: JsonValue,
  operations: readonly JsonValuePathOperation[],
): JsonValueOperationsResult => {
  let current = mutableClone(input);
  for (const [operationIndex, operation] of operations.entries()) {
    const result = applyJsonValueOperation(current, operation);
    if (!result.ok)
      return {
        ok: false,
        error: { ...result.error, operationIndex },
      };
    current = result.value as unknown as MutableJsonValue;
  }
  return { ok: true, value: current };
};
