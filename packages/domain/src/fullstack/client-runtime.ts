/**
 * Shared, entity-independent source for a generated client. These files are
 * the same for every design; everything that depends on the design or the data
 * model is produced by client-entity.ts and client-screens.ts.
 *
 * The strings are raw: they contain no template interpolation and no backticks,
 * so they are emitted byte for byte.
 */

export const ROUTER_TS = String.raw`import { useCallback, useEffect, useState } from 'react';

const CHANGE_EVENT = 'vpp:location-change';

interface HistoryState {
  readonly depth?: number;
}

/** Moves to another in-app address and tells every listener about it. */
export function navigateTo(href: string, mode: 'push' | 'replace' = 'push'): void {
  // Going to the address already shown adds no history entry.
  if (href === window.location.pathname + window.location.search) return;
  const state = window.history.state as HistoryState | null;
  const depth = typeof state?.depth === 'number' ? state.depth : 0;
  if (mode === 'replace') window.history.replaceState({ depth }, '', href);
  else window.history.pushState({ depth: depth + 1 }, '', href);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Goes back when this app has history of its own, otherwise to the start. */
export function goBack(): void {
  const state = window.history.state as HistoryState | null;
  if (typeof state?.depth === 'number' && state.depth > 0) window.history.back();
  else navigateTo('/');
}

export interface AppLocation {
  readonly pathname: string;
  readonly search: string;
}

const currentLocation = (): AppLocation => ({
  pathname: window.location.pathname,
  search: window.location.search,
});

/** The current pathname and query, updated on back, forward and in-app navigation. */
export function useLocation(): AppLocation {
  const [location, setLocation] = useState<AppLocation>(currentLocation);
  useEffect(() => {
    const update = () => setLocation(currentLocation());
    window.addEventListener('popstate', update);
    window.addEventListener(CHANGE_EVENT, update);
    return () => {
      window.removeEventListener('popstate', update);
      window.removeEventListener(CHANGE_EVENT, update);
    };
  }, []);
  return location;
}

/**
 * A query parameter kept in the address bar, so a filter or an open row
 * survives a reload and the back button returns to the previous value.
 */
export function useSearchParam(
  name: string,
): readonly [string, (value: string | null, mode?: 'push' | 'replace') => void] {
  const location = useLocation();
  const value = new URLSearchParams(location.search).get(name) ?? '';
  const set = useCallback(
    (next: string | null, mode: 'push' | 'replace' = 'replace') => {
      const params = new URLSearchParams(window.location.search);
      if (next === null || next === '') params.delete(name);
      else params.set(name, next);
      const query = params.toString();
      navigateTo(window.location.pathname + (query === '' ? '' : '?' + query), mode);
    },
    [name],
  );
  return [value, set] as const;
}
`;

export const FORMS_TS = String.raw`export type FieldType =
  | 'text'
  | 'integer'
  | 'number'
  | 'boolean'
  | 'date'
  | 'datetime'
  | 'enum'
  | 'reference';

/** What the form and the table need to know about one field. */
export interface FieldRule {
  readonly name: string;
  readonly label: string;
  readonly type: FieldType;
  readonly required: boolean;
  readonly min?: number;
  readonly max?: number;
  readonly maxLength?: number;
  readonly options?: readonly string[];
  readonly initial?: string | number | boolean;
}

/** Form state. Numbers, dates and references are kept as the text the input shows. */
export type FormValues = Readonly<Record<string, string | boolean>>;

const rangeText = (rule: FieldRule): string => {
  if (rule.min !== undefined && rule.max !== undefined)
    return ' from ' + rule.min + ' to ' + rule.max;
  if (rule.min !== undefined) return ' of at least ' + rule.min;
  if (rule.max !== undefined) return ' of at most ' + rule.max;
  return '';
};

/** A short line under the label that says what is accepted. */
export function hintFor(rule: FieldRule): string {
  if (rule.type === 'integer') return 'Whole number' + rangeText(rule) + '.';
  if (rule.type === 'number') return 'Number' + rangeText(rule) + '.';
  if (rule.type === 'text' && rule.maxLength !== undefined)
    return 'Up to ' + rule.maxLength + ' characters.';
  return '';
}

export function emptyValues(rules: readonly FieldRule[]): FormValues {
  return Object.fromEntries(
    rules.map((rule) => [
      rule.name,
      rule.type === 'boolean' ? rule.initial === true : rule.initial === undefined ? '' : String(rule.initial),
    ]),
  );
}

/** Converts an ISO timestamp to the local value a datetime-local input takes. */
export function toLocalInput(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    date.getFullYear() +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    'T' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes())
  );
}

export function valuesFromRow(row: object, rules: readonly FieldRule[]): FormValues {
  const source = row as Record<string, unknown>;
  return Object.fromEntries(
    rules.map((rule) => {
      const raw = source[rule.name];
      if (rule.type === 'boolean') return [rule.name, raw === true];
      if (raw === null || raw === undefined) return [rule.name, ''];
      if (rule.type === 'datetime') return [rule.name, toLocalInput(String(raw))];
      return [rule.name, String(raw)];
    }),
  );
}

/** Field messages for the first problems found. Empty when the form may be sent. */
export function validateValues(
  values: FormValues,
  rules: readonly FieldRule[],
): Record<string, string> {
  const found: Record<string, string> = {};
  for (const rule of rules) {
    if (rule.type === 'boolean') continue;
    const text = String(values[rule.name] ?? '').trim();
    if (text === '') {
      if (rule.required) found[rule.name] = rule.label + ' is required.';
      continue;
    }
    if (rule.type === 'text') {
      if (rule.maxLength !== undefined && text.length > rule.maxLength)
        found[rule.name] = rule.label + ' must be ' + rule.maxLength + ' characters or fewer.';
    } else if (rule.type === 'integer' || rule.type === 'number') {
      const number = Number(text);
      if (!Number.isFinite(number)) found[rule.name] = rule.label + ' must be a number.';
      else if (rule.type === 'integer' && !Number.isInteger(number))
        found[rule.name] = rule.label + ' must be a whole number.';
      else if (rule.min !== undefined && number < rule.min)
        found[rule.name] = rule.label + ' must be at least ' + rule.min + '.';
      else if (rule.max !== undefined && number > rule.max)
        found[rule.name] = rule.label + ' must be at most ' + rule.max + '.';
    } else if (rule.type === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) found[rule.name] = rule.label + ' must be a date.';
    } else if (rule.type === 'datetime') {
      if (!Number.isFinite(Date.parse(text))) found[rule.name] = rule.label + ' must be a date and time.';
    } else if (rule.type === 'enum') {
      if (rule.options !== undefined && !rule.options.includes(text))
        found[rule.name] = 'Choose one of the listed values for ' + rule.label + '.';
    } else if (rule.type === 'reference') {
      if (!/^\d+$/.test(text)) found[rule.name] = 'Choose ' + rule.label + ' from the list.';
    }
  }
  return found;
}

/** The JSON body for a create or update. Empty optional fields are sent as null. */
export function payloadFrom(values: FormValues, rules: readonly FieldRule[]): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const rule of rules) {
    const raw = values[rule.name];
    if (rule.type === 'boolean') {
      payload[rule.name] = raw === true;
      continue;
    }
    const text = String(raw ?? '').trim();
    if (text === '') payload[rule.name] = null;
    else if (rule.type === 'integer' || rule.type === 'number' || rule.type === 'reference')
      payload[rule.name] = Number(text);
    else if (rule.type === 'datetime') payload[rule.name] = new Date(text).toISOString();
    else payload[rule.name] = text;
  }
  return payload;
}

/** The text a table cell shows for one value. */
export function displayValue(rule: FieldRule | undefined, value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (rule?.type === 'datetime' && typeof value === 'string') {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date.toLocaleString();
  }
  return String(value);
}

/** A numeric field of a row, or zero when it is not a number. */
export function numberFrom(row: object, name: string | undefined): number {
  if (name === undefined) return 0;
  const number = Number((row as Record<string, unknown>)[name]);
  return Number.isFinite(number) ? number : 0;
}
`;

export const FIELD_INPUT_TSX = String.raw`import type { FieldRule } from './forms';
import { hintFor } from './forms';

export interface ChoiceOption {
  readonly value: string;
  readonly label: string;
}

export interface FieldInputProps {
  readonly rule: FieldRule;
  readonly id: string;
  readonly value: string | boolean;
  readonly error?: string;
  readonly options?: readonly ChoiceOption[];
  readonly optionsLoading?: boolean;
  readonly optionsMessage?: string;
  readonly emptyLabel?: string;
  readonly inputRef?: (element: HTMLElement | null) => void;
  readonly onChange: (value: string | boolean) => void;
}

/** One labelled control, chosen by the field type. Errors are linked by aria-describedby. */
export function FieldInput(props: FieldInputProps) {
  const { rule, id, value, error, onChange } = props;
  const hint = hintFor(rule);
  const hintId = id + '-hint';
  const errorId = id + '-error';
  const describedBy = [hint === '' ? '' : hintId, error === undefined ? '' : errorId]
    .filter((item) => item !== '')
    .join(' ');
  const label = rule.required ? rule.label + ' (required)' : rule.label;
  const invalid = error !== undefined;

  if (rule.type === 'boolean')
    return (
      <div className="field field-checkbox">
        <input
          id={id}
          type="checkbox"
          checked={value === true}
          ref={props.inputRef}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={describedBy === '' ? undefined : describedBy}
          onChange={(event) => onChange(event.target.checked)}
        />
        <label htmlFor={id}>{rule.label}</label>
        {hint === '' ? null : <p id={hintId} className="hint">{hint}</p>}
        {invalid ? <p id={errorId} className="field-error">{error}</p> : null}
      </div>
    );

  if (rule.type === 'enum' || rule.type === 'reference') {
    const choices: readonly ChoiceOption[] =
      props.options ?? (rule.options ?? []).map((item) => ({ value: item, label: item }));
    return (
      <div className="field">
        <label htmlFor={id}>{label}</label>
        {hint === '' ? null : <p id={hintId} className="hint">{hint}</p>}
        <select
          id={id}
          className="input"
          value={String(value)}
          required={rule.required}
          disabled={props.optionsLoading === true}
          ref={props.inputRef}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={describedBy === '' ? undefined : describedBy}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">{props.emptyLabel ?? (props.optionsLoading ? 'Loading…' : 'Choose…')}</option>
          {choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
        {props.optionsMessage === undefined ? null : (
          <p className="field-error">{props.optionsMessage}</p>
        )}
        {invalid ? <p id={errorId} className="field-error">{error}</p> : null}
      </div>
    );
  }

  const numeric = rule.type === 'integer' || rule.type === 'number';
  const inputType = numeric
    ? 'number'
    : rule.type === 'date'
      ? 'date'
      : rule.type === 'datetime'
        ? 'datetime-local'
        : 'text';
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint === '' ? null : <p id={hintId} className="hint">{hint}</p>}
      <input
        id={id}
        className="input"
        type={inputType}
        value={String(value)}
        required={rule.required}
        min={numeric ? rule.min : undefined}
        max={numeric ? rule.max : undefined}
        step={rule.type === 'integer' ? 1 : rule.type === 'number' ? 'any' : undefined}
        maxLength={rule.type === 'text' ? rule.maxLength : undefined}
        ref={props.inputRef}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={describedBy === '' ? undefined : describedBy}
        onChange={(event) => onChange(event.target.value)}
      />
      {invalid ? <p id={errorId} className="field-error">{error}</p> : null}
    </div>
  );
}
`;

export const USE_REFERENCE_OPTIONS_TS = String.raw`import { useEffect, useState } from 'react';
import { messageOf } from '../api';
import type { ChoiceOption } from './FieldInput';

export type ReferenceState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly options: readonly ChoiceOption[] }
  | { readonly status: 'error'; readonly message: string };

export type ReferenceLoaders = Readonly<Record<string, () => Promise<readonly ChoiceOption[]>>>;

/**
 * Loads the choices for every reference field once, when the component mounts.
 * The loaders are module constants, so the effect never reruns.
 */
export function useReferenceOptions(
  loaders: ReferenceLoaders,
): Readonly<Record<string, ReferenceState>> {
  const [states, setStates] = useState<Readonly<Record<string, ReferenceState>>>(() =>
    Object.fromEntries(
      Object.keys(loaders).map((name) => [name, { status: 'loading' } as ReferenceState]),
    ),
  );
  useEffect(() => {
    let active = true;
    for (const name of Object.keys(loaders)) {
      const load = loaders[name];
      if (load === undefined) continue;
      load()
        .then((options) => {
          if (active) setStates((previous) => ({ ...previous, [name]: { status: 'ready', options } }));
        })
        .catch((error: unknown) => {
          if (active)
            setStates((previous) => ({
              ...previous,
              [name]: { status: 'error', message: messageOf(error) },
            }));
        });
    }
    return () => {
      active = false;
    };
  }, [loaders]);
  return states;
}
`;

export const FEEDBACK_TSX = String.raw`import type { ReactNode } from 'react';

export function StatusMessage({ children }: { children: ReactNode }) {
  return <p className="status" role="status">{children}</p>;
}

export function ErrorMessage({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="alert" role="alert">
      <p>{message}</p>
      {onRetry === undefined ? null : (
        <button type="button" className="button" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}
`;

export const APP_ERROR_BOUNDARY_TSX = String.raw`import { Component, type ErrorInfo, type ReactNode } from 'react';
import { ErrorMessage } from './Feedback';

/** Shows what went wrong when a screen throws. Without it React would leave the page empty. */
export class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('A screen failed to render.', error, info.componentStack);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <ErrorMessage
        message="This screen could not be shown because of an error in the app."
        onRetry={() => window.location.reload()}
      />
    );
  }
}
`;

export const APP_LINK_TSX = String.raw`import type { MouseEvent, ReactNode } from 'react';
import { navigateTo } from '../router';

/** An in-app link: a normal anchor that navigates without reloading the page. */
export function AppLink({
  to,
  className,
  dataNode,
  children,
}: {
  to: string;
  className?: string;
  dataNode?: string;
  children: ReactNode;
}) {
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigateTo(to);
  };
  return (
    <a href={to} className={className} data-node={dataNode} onClick={handleClick}>
      {children}
    </a>
  );
}
`;

export const NOT_FOUND_TSX = String.raw`import { AppLink } from './AppLink';

export function NotFound({ path }: { path: string }) {
  return (
    <main id="main" className="screen" tabIndex={-1}>
      <h1>Page not found</h1>
      <p>
        Nothing is designed at <code>{path}</code>.
      </p>
      <AppLink to="/" className="button">
        Go to the start page
      </AppLink>
    </main>
  );
}
`;
