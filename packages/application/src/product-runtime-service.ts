import {
  containsExecutableSource,
  isJsonValue,
  validateProductPrototype,
  type ProductActionV1,
  type ProductPrototypeArtifactV1,
} from '@vibeproductpal/domain';
import type { JsonValue } from '@vibeproductpal/domain';

export interface ProductRuntimeView {
  readonly screenId: string;
  readonly route: string;
  readonly title: string;
  readonly state: Readonly<Record<string, JsonValue>>;
  readonly mockData: Readonly<Record<string, JsonValue>>;
  readonly eventLog: readonly ProductRuntimeEvent[];
}
export type ProductRuntimeEvent = {
  readonly sequence: number;
  readonly type: 'navigation' | 'state.changed' | 'input.submitted' | 'noop' | 'runtime.error';
  readonly detail: Readonly<Record<string, JsonValue>>;
};
export type ProductRuntimeInput =
  | { readonly type: 'action'; readonly action: ProductActionV1 }
  | { readonly type: 'input'; readonly key: string; readonly value: JsonValue }
  | { readonly type: 'rebuild' };
export type ProductRuntimeErrorCode =
  | 'INVALID_ARTIFACT'
  | 'SCREEN_NOT_FOUND'
  | 'UNDECLARED_STATE'
  | 'INVALID_ACTION'
  | 'UNSUPPORTED_CONSTRUCT';
export interface ProductRuntimeError {
  readonly code: ProductRuntimeErrorCode;
  readonly message: string;
}
export type ProductRuntimeResult =
  | { readonly ok: true; readonly view: ProductRuntimeView }
  | { readonly ok: false; readonly error: ProductRuntimeError; readonly view: ProductRuntimeView };
const clone = (value: JsonValue): JsonValue =>
  Array.isArray(value)
    ? value.map(clone)
    : value !== null && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).map(([key, child]) => [key, clone(child)]))
      : value;
const validKey = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim() !== '' &&
  !value.includes('..') &&
  !value.includes('(') &&
  !value.includes(')') &&
  !['__proto__', 'constructor', 'prototype'].includes(value);
const hasOwn = (value: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);
const exactKeys = (value: Record<string, unknown>, allowed: readonly string[]): boolean =>
  Object.getOwnPropertySymbols(value).length === 0 &&
  Object.keys(value).every((key) => allowed.includes(key));
const isAllowedAction = (value: unknown): value is ProductActionV1 => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const action = value as Record<string, unknown>;
  if (action.type === 'noop') return exactKeys(action, ['type']);
  if (action.type === 'navigate')
    return exactKeys(action, ['type', 'screenId']) && typeof action.screenId === 'string';
  if (action.type === 'setState')
    return (
      exactKeys(action, ['type', 'key', 'value']) &&
      validKey(action.key) &&
      isJsonValue(action.value) &&
      !containsExecutableSource(action.value)
    );
  if (action.type === 'submitInput')
    return exactKeys(action, ['type', 'key']) && validKey(action.key);
  return false;
};
const createState = (source: Readonly<Record<string, JsonValue>>): Record<string, JsonValue> =>
  Object.assign(
    Object.create(null) as Record<string, JsonValue>,
    Object.fromEntries(Object.entries(source).map(([key, value]) => [key, clone(value)])),
  );

/** A closed data interpreter. There is deliberately no eval, dynamic import, filesystem, or network path here. */
export class ProductRuntimeService {
  private readonly initial: ProductPrototypeArtifactV1;
  private currentScreenId: string;
  private state: Record<string, JsonValue>;
  private sequence = 0;
  private events: ProductRuntimeEvent[] = [];
  public constructor(artifact: ProductPrototypeArtifactV1) {
    const valid = validateProductPrototype(artifact, artifact.projectId);
    if (!valid.ok) throw new TypeError(valid.error.message);
    this.initial = artifact;
    this.currentScreenId = artifact.initialScreenId;
    this.state = createState(artifact.state);
  }
  public getView = (): ProductRuntimeView => {
    const screen = this.initial.screens.find((item) => item.id === this.currentScreenId);
    if (screen === undefined) throw new Error('The current Product screen is unavailable.');
    return {
      screenId: screen.id,
      route: screen.route,
      title: screen.title,
      state: Object.freeze(
        Object.fromEntries(Object.entries(this.state).map(([key, value]) => [key, clone(value)])),
      ),
      mockData: this.initial.mockData,
      eventLog: Object.freeze(
        this.events.map((event) => ({ ...event, detail: { ...event.detail } })),
      ),
    };
  };
  public dispatch = (input: ProductRuntimeInput): ProductRuntimeResult => {
    const candidate = input as unknown as Record<string, unknown> | null;
    if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate))
      return this.reject('INVALID_ACTION', 'The runtime input is not a supported data command.');
    if (candidate.type === 'rebuild') {
      if (!exactKeys(candidate, ['type']))
        return this.reject('INVALID_ACTION', 'The rebuild command contains unsupported fields.');
      this.currentScreenId = this.initial.initialScreenId;
      this.state = createState(this.initial.state);
      this.events = [];
      this.sequence = 0;
      return { ok: true, view: this.getView() };
    }
    if (candidate.type === 'input') {
      if (
        !exactKeys(candidate, ['type', 'key', 'value']) ||
        !validKey(candidate.key) ||
        !isJsonValue(candidate.value) ||
        containsExecutableSource(candidate.value)
      )
        return this.reject('UNSUPPORTED_CONSTRUCT', 'The input command is not valid bounded data.');
      if (!hasOwn(this.state, candidate.key))
        return this.reject('UNDECLARED_STATE', 'The input key is not declared by the prototype.');
      this.state[candidate.key] = clone(candidate.value);
      this.events.push({
        sequence: ++this.sequence,
        type: 'state.changed',
        detail: { key: candidate.key, value: clone(candidate.value) },
      });
      return { ok: true, view: this.getView() };
    }
    if (!exactKeys(candidate, ['type', 'action']) || !isAllowedAction(candidate.action))
      return this.reject('INVALID_ACTION', 'The action is not allowlisted.');
    const action = candidate.action;
    if (action.type === 'navigate') {
      if (!this.initial.screens.some((screen) => screen.id === action.screenId))
        return this.reject('SCREEN_NOT_FOUND', 'The navigation target does not exist.');
      this.currentScreenId = action.screenId;
      this.events.push({
        sequence: ++this.sequence,
        type: 'navigation',
        detail: { screenId: action.screenId },
      });
      return { ok: true, view: this.getView() };
    }
    if (action.type === 'setState') {
      if (!hasOwn(this.state, action.key))
        return this.reject('UNDECLARED_STATE', 'The state key is not declared by the prototype.');
      this.state[action.key] = clone(action.value);
      this.events.push({
        sequence: ++this.sequence,
        type: 'state.changed',
        detail: { key: action.key, value: clone(action.value) },
      });
      return { ok: true, view: this.getView() };
    }
    if (action.type === 'submitInput') {
      if (!hasOwn(this.state, action.key))
        return this.reject('UNDECLARED_STATE', 'The input key is not declared by the prototype.');
      this.events.push({
        sequence: ++this.sequence,
        type: 'input.submitted',
        detail: { key: action.key, value: clone(this.state[action.key]!) },
      });
      return { ok: true, view: this.getView() };
    }
    this.events.push({ sequence: ++this.sequence, type: 'noop', detail: {} });
    return { ok: true, view: this.getView() };
  };

  private reject = (code: ProductRuntimeErrorCode, message: string): ProductRuntimeResult => {
    this.events.push({
      sequence: ++this.sequence,
      type: 'runtime.error',
      detail: { code, message },
    });
    return { ok: false, error: { code, message }, view: this.getView() };
  };
}

export const createProductRuntime = (artifact: ProductPrototypeArtifactV1): ProductRuntimeService =>
  new ProductRuntimeService(artifact);
