import type { EntityField, SystemDataModel, SystemEntity } from '../system-data-model';
import { apiKey, componentPrefix, labelFunction, type EntityUsage } from './client-entity';
import { literal, pascalCase } from './client-util';

const enumValues = (field: EntityField): readonly string[] => field.values ?? [];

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
  return '  ' + field.name + ': { ' + parts.join(', ') + ' },';
};

const filterRule = (field: EntityField): string => {
  const asChoice = field.type === 'boolean';
  const parts = [
    'name: ' + literal(field.name),
    'label: ' + literal(field.label),
    'type: ' + literal(asChoice ? 'enum' : field.type),
    'required: false',
  ];
  if (asChoice) parts.push('options: ["true", "false"]');
  else if (field.type === 'enum') parts.push('options: ' + literal([...enumValues(field)]));
  return '  ' + field.name + ': { ' + parts.join(', ') + ' },';
};

const transitionOf = (entity: SystemEntity) => {
  const found = entity.invariants.find((invariant) => invariant.kind === 'transitions');
  return found?.kind === 'transitions' ? found : undefined;
};

const comment = (text: string): string => '/** ' + text.replace(/\*\//g, '* /') + ' */';

/**
 * The TSX module for one entity: its field rules, its state transitions, its
 * reference loaders, and the components a screen places: table, form, filter,
 * metric and detail. These are real components that call the API, not
 * descriptions of one.
 */
export const entityModule = (
  entity: SystemEntity,
  model: SystemDataModel,
  usage: EntityUsage,
): string => {
  const P = componentPrefix(entity);
  /** With an access contract, a component asks what the role may do before it shows a control. */
  const signedIn = model.access !== undefined;
  const component = (name: string) =>
    signedIn ? 'function ' + P + name + 'View' : 'export function ' + P + name;
  const when = (condition: string, control: string) =>
    signedIn ? '{' + condition + ' ? ' + control + ' : null}' : control;
  const key = apiKey(entity);
  const label = labelFunction(entity);
  const canEdit = entity.operations.includes('update');
  const canDelete = entity.operations.includes('delete');
  const fields = entity.fields;
  const transition = transitionOf(entity);
  const transitionField =
    transition === undefined ? undefined : fields.find((field) => field.name === transition.field);
  const T = pascalCase(transition?.field ?? 'state');
  const TR = (transition?.field ?? 'state').toUpperCase();
  const numeric = fields.filter((field) => field.type === 'integer' || field.type === 'number');
  const filters = usage.filterFields
    .map((name) => fields.find((field) => field.name === name))
    .filter((field): field is EntityField => field !== undefined);
  const references = fields.flatMap((field) => {
    if (field.type !== 'reference' || field.references === undefined) return [];
    const target = model.entities.find((candidate) => candidate.name === field.references);
    return target === undefined ? [] : [{ field, target }];
  });
  const labelImports = [label, ...references.map(({ target }) => labelFunction(target))].filter(
    (value, index, all) => all.indexOf(value) === index,
  );
  const union = (names: readonly string[]) =>
    names.length === 0 ? 'never' : names.map(literal).join(' | ');
  const filterVars = filters.map((field) => field.name + 'Filter');
  const plural = literal(entity.plural);
  const out: string[] = [];

  out.push(
    "import { useEffect, useId, useRef, useState, type FormEvent } from 'react';",
    'import { api, ApiError, messageOf, onDataChanged, type ApiPage, type ' +
      P +
      ', type ' +
      P +
      'Input, ' +
      labelImports.join(', ') +
      " } from '../api';",
    "import { FieldInput, type ChoiceOption } from '../components/FieldInput';",
    "import { displayValue, emptyValues, numberFrom, payloadFrom, validateValues, valuesFromRow, type FieldRule, type FormValues } from '../components/forms';",
    "import { useReferenceOptions, type ReferenceLoaders } from '../components/useReferenceOptions';",
    "import { ErrorMessage, StatusMessage } from '../components/Feedback';",
    "import { useSearchParam } from '../router';",
    ...(signedIn ? ["import { usePermissions } from '../auth/permissions';"] : []),
    '',
    comment(entity.description),
    'export type ' + P + 'Field = ' + union(fields.map((field) => field.name)) + ';',
    'export type ' + P + 'NumericField = ' + union(numeric.map((field) => field.name)) + ';',
    'export type ' + P + 'FilterField = ' + union(filters.map((field) => field.name)) + ';',
    '',
    'const LIMIT = 50;',
    '',
    'const RULES: Readonly<Record<' + P + 'Field, FieldRule>> = {',
    ...fields.map(fieldRule),
    '};',
    '',
    'const FILTER_RULES: Readonly<Record<' + P + 'FilterField, FieldRule>> = {',
    ...filters.map(filterRule),
    '};',
    '',
  );

  if (transition !== undefined) {
    const edges: Record<string, string[]> = {};
    for (const edge of transition.allowed) (edges[edge.from] ??= []).push(edge.to);
    out.push(
      'const ' + TR + '_INITIAL = ' + literal(transition.initial) + ';',
      'const ' + TR + '_TRANSITIONS: Readonly<Record<string, readonly string[]>> = {',
      ...Object.entries(edges).map(([from, to]) => '  ' + literal(from) + ': ' + literal(to) + ','),
      '};',
      '',
      '/** The state a row is in, followed by the states it may move to. */',
      'export function allowed' + T + 'From(current: string): string[] {',
      '  return [current].concat(' + TR + '_TRANSITIONS[current] ?? []);',
      '}',
      '',
    );
  }

  out.push(
    'const REFERENCE_LOADERS: ReferenceLoaders = {',
    ...references.map(
      ({ field, target }) =>
        '  ' +
        literal(field.name) +
        ': () => api.' +
        apiKey(target) +
        '.list({ limit: 200 }).then((page) => page.items.map((item) => ({ value: String(item.id), label: ' +
        labelFunction(target) +
        '(item) }))),',
    ),
    '};',
    '',
  );

  // Table
  out.push(
    'type ' + P + 'TableState =',
    "  | { readonly status: 'loading' }",
    "  | { readonly status: 'ready'; readonly page: ApiPage<" + P + '> }',
    "  | { readonly status: 'error'; readonly message: string };",
    '',
    comment(
      'Rows with paging, filters read from the address bar, and only the row actions the API allows.',
    ),
    component('Table') + '({ columns }: { readonly columns: readonly ' + P + 'Field[] }) {',
    ...(signedIn ? ['  const may = usePermissions(' + literal(entity.name) + ');'] : []),
    '  const [state, setState] = useState<' + P + "TableState>({ status: 'loading' });",
    '  const [offset, setOffset] = useState(0);',
    '  const [reloadKey, setReloadKey] = useState(0);',
    '  const references = useReferenceOptions(REFERENCE_LOADERS);',
    "  // A reference shows the chosen row's label when it is loaded, and the id otherwise.",
    '  const referenceLabel = (column: ' + P + 'Field, value: unknown): string => {',
    '    const state = references[column];',
    "    if (state?.status === 'ready') {",
    '      const choice = state.options.find((option) => option.value === String(value));',
    '      if (choice !== undefined) return choice.label;',
    '    }',
    '    return displayValue(RULES[column], value);',
    '  };',
  );
  const rowActionState = canDelete || transition !== undefined;
  if (rowActionState)
    out.push(
      '  const [busyId, setBusyId] = useState<number | null>(null);',
      '  const [rowError, setRowError] = useState<{ readonly id: number; readonly message: string } | null>(null);',
    );
  if (canDelete)
    out.push(
      '  const [confirmId, setConfirmId] = useState<number | null>(null);',
      '  const cancelRef = useRef<HTMLButtonElement | null>(null);',
    );
  if (canEdit) out.push("  const [, setEditId] = useSearchParam('edit');");
  if (usage.viewable) out.push("  const [, setViewId] = useSearchParam('view');");
  for (const field of filters)
    out.push('  const [' + field.name + 'Filter] = useSearchParam(' + literal(field.name) + ');');
  if (filters.length > 0)
    out.push('  useEffect(() => {', '    setOffset(0);', '  }, [' + filterVars.join(', ') + ']);');
  out.push(
    '  useEffect(() => {',
    '    const controller = new AbortController();',
    "    setState({ status: 'loading' });",
    '    api.' +
      key +
      '.list({ limit: LIMIT, offset' +
      filters.map((field) => ', ' + field.name + ': ' + field.name + 'Filter').join('') +
      ' }, controller.signal)',
    "      .then((page) => setState({ status: 'ready', page }))",
    '      .catch((error: unknown) => {',
    "        if (!controller.signal.aborted) setState({ status: 'error', message: messageOf(error) });",
    '      });',
    '    return () => controller.abort();',
    '  }, [offset, reloadKey' + filterVars.map((name) => ', ' + name).join('') + ']);',
    '  useEffect(() => onDataChanged(' +
      plural +
      ', () => setReloadKey((value) => value + 1)), []);',
  );
  if (canDelete)
    out.push(
      '  useEffect(() => {',
      '    if (confirmId !== null) cancelRef.current?.focus();',
      '  }, [confirmId]);',
      '  async function remove(row: ' + P + ') {',
      '    setBusyId(row.id);',
      '    setRowError(null);',
      '    try {',
      '      await api.' + key + '.remove(row.id);',
      '      setConfirmId(null);',
      '    } catch (error) {',
      '      setRowError({ id: row.id, message: messageOf(error) });',
      '    } finally {',
      '      setBusyId(null);',
      '    }',
      '  }',
    );
  if (transition !== undefined && transitionField !== undefined)
    out.push(
      '  async function changeState(row: ' + P + ', next: string) {',
      '    setBusyId(row.id);',
      '    setRowError(null);',
      '    try {',
      '      await api.' +
        key +
        '.update(row.id, { ' +
        transitionField.name +
        ': next as ' +
        P +
        '["' +
        transitionField.name +
        '"] });',
      '    } catch (error) {',
      '      setRowError({ id: row.id, message: messageOf(error) });',
      '    } finally {',
      '      setBusyId(null);',
      '    }',
      '  }',
    );

  const rowButtons: string[] = [];
  if (usage.viewable)
    rowButtons.push(
      '<button type="button" className="button" onClick={() => setViewId(String(row.id), \'push\')}>View<span className="visually-hidden"> {' +
        label +
        '(row)}</span></button>',
    );
  if (canEdit)
    rowButtons.push(
      when(
        "may.can('update', row)",
        '<button type="button" className="button" onClick={() => setEditId(String(row.id), \'push\')}>Edit<span className="visually-hidden"> {' +
          label +
          '(row)}</span></button>',
      ),
    );
  if (canDelete)
    rowButtons.push(
      when(
        "may.can('delete', row)",
        '<button type="button" className="button danger" onClick={() => setConfirmId(row.id)}>Delete<span className="visually-hidden"> {' +
          label +
          '(row)}</span></button>',
      ),
    );

  const cellValue =
    transition !== undefined && transitionField !== undefined
      ? [
          '{column === ' +
            literal(transitionField.name) +
            (signedIn ? " && may.can('update', row)" : '') +
            ' ? (',
          '                      <select',
          '                        aria-label={"Change state of " + ' + label + '(row)}',
          '                        value={String(row.' + transitionField.name + ')}',
          '                        disabled={busyId === row.id}',
          '                        onChange={(event) => void changeState(row, event.target.value)}',
          '                      >',
          '                        {allowed' +
            T +
            'From(String(row.' +
            transitionField.name +
            '))' +
            (signedIn
              ? '.filter((option) => option === row.' +
                transitionField.name +
                ' || may.canSet(column, option))'
              : '') +
            '.map((option) => (',
          '                          <option key={option} value={option}>{option}</option>',
          '                        ))}',
          '                      </select>',
          '                    ) : referenceLabel(column, row[column])}',
        ].join('\n')
      : '{referenceLabel(column, row[column])}';

  out.push(
    "  if (state.status === 'loading') return <StatusMessage>Loading…</StatusMessage>;",
    "  if (state.status === 'error') return <ErrorMessage message={state.message} onRetry={() => setReloadKey((value) => value + 1)} />;",
    '  const { items, total } = state.page;',
    '  const filtered = ' +
      (filterVars.length === 0
        ? 'false'
        : filterVars.map((name) => name + " !== ''").join(' || ')) +
      ';',
    '  return (',
    '    <div className="collection">',
    '      <div className="table-wrap">',
    '        <table className="data-table">',
    '          <caption className="visually-hidden">{' +
      literal(entity.label + ' rows') +
      '}</caption>',
    '          <thead>',
    '            <tr>',
    '              {columns.map((column) => (',
    '                <th key={column} scope="col">{RULES[column].label}</th>',
    '              ))}',
    '              <th scope="col"><span className="visually-hidden">Actions</span></th>',
    '            </tr>',
    '          </thead>',
    '          <tbody>',
    '            {items.map((row) => (',
    '              <tr key={row.id}>',
    '                {columns.map((column) => (',
    '                  <td key={column} data-label={RULES[column].label}>',
    '                    ' + cellValue,
    '                  </td>',
    '                ))}',
    '                <td data-label="Actions">',
  );
  if (canDelete)
    out.push(
      '                  {confirmId === row.id ? (',
      '                    <div className="confirm" role="group" aria-label={"Delete " + ' +
        label +
        '(row) + "?"}>',
      '                      <p>{"Delete " + ' + label + '(row) + "? This cannot be undone."}</p>',
      '                      <button type="button" className="button danger" disabled={busyId === row.id} onClick={() => void remove(row)}>Confirm delete</button>',
      '                      <button type="button" className="button" ref={cancelRef} onClick={() => setConfirmId(null)}>Cancel</button>',
      '                    </div>',
      '                  ) : (',
      '                    <div className="row-actions">',
      ...rowButtons.map((button) => '                      ' + button),
      '                    </div>',
      '                  )}',
    );
  else
    out.push(
      '                  <div className="row-actions">',
      ...rowButtons.map((button) => '                    ' + button),
      '                  </div>',
    );
  if (rowActionState)
    out.push(
      '                  {rowError?.id === row.id ? <p className="field-error">{rowError.message}</p> : null}',
    );
  out.push(
    '                </td>',
    '              </tr>',
    '            ))}',
    '          </tbody>',
    '        </table>',
    '      </div>',
    '      {items.length === 0 ? <StatusMessage>{filtered ? "Nothing matches these filters." : "Nothing here yet."}</StatusMessage> : null}',
    '      <nav className="pager" aria-label="Pages">',
    '        <button type="button" className="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - LIMIT))}>Previous</button>',
    '        <span>{"Showing " + (total === 0 ? 0 : offset + 1) + "–" + (offset + items.length) + " of " + total}</span>',
    '        <button type="button" className="button" disabled={offset + items.length >= total} onClick={() => setOffset(offset + LIMIT)}>Next</button>',
    '      </nav>',
    '    </div>',
    '  );',
    '}',
    '',
  );

  // Form
  out.push(
    comment(
      'Create or edit one row. Checks in the browser, shows the server field errors, and keeps the values when a save fails.',
    ),
    component('Form') + '({ mode, id, fields, formId, submitLabel = "Save" }: {',
    "  readonly mode: 'create' | 'edit';",
    '  readonly id?: number;',
    '  readonly fields: readonly ' + P + 'Field[];',
    '  readonly formId: string;',
    '  readonly submitLabel?: string;',
    '}) {',
    ...(signedIn ? ['  const may = usePermissions(' + literal(entity.name) + ');'] : []),
    '  const uid = useId();',
    "  const [, setEditId] = useSearchParam('edit');",
    '  const references = useReferenceOptions(REFERENCE_LOADERS);',
    '  const rules = fields.map((field) => RULES[field]);',
    '  const [row, setRow] = useState<' + P + ' | null>(null);',
    '  const [loadError, setLoadError] = useState<string | null>(null);',
    '  const [values, setValues] = useState<FormValues>(() => emptyValues(rules));',
    '  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});',
    '  const [formError, setFormError] = useState<string | null>(null);',
    '  const [saved, setSaved] = useState<string | null>(null);',
    '  const [pending, setPending] = useState(false);',
    '  const inputs = useRef<Record<string, HTMLElement | null>>({});',
    '',
    '  useEffect(() => {',
    "    if (mode !== 'edit' || id === undefined) return undefined;",
    '    const controller = new AbortController();',
    '    setLoadError(null);',
    '    api.' + key + '.get(id, controller.signal)',
    '      .then((loaded) => {',
    '        setRow(loaded);',
    '        setValues(valuesFromRow(loaded, rules));',
    '      })',
    '      .catch((error: unknown) => {',
    '        if (!controller.signal.aborted) setLoadError(messageOf(error));',
    '      });',
    '    return () => controller.abort();',
    '  }, [mode, id]);',
    '',
    '  const choicesFor = (name: string): ChoiceOption[] | undefined => {',
  );
  if (transition !== undefined && transitionField !== undefined)
    out.push(
      '    if (name === ' + literal(transitionField.name) + ') {',
      '      const states = row === null ? [' +
        TR +
        '_INITIAL] : allowed' +
        T +
        'From(String(row.' +
        transitionField.name +
        '));',
      '      return states' +
        (signedIn
          ? '.filter((state) => state === row?.' +
            transitionField.name +
            ' || may.canSet(name, state))'
          : '') +
        '.map((state) => ({ value: state, label: state }));',
      '    }',
    );
  out.push(
    '    const reference = references[name];',
    "    return reference?.status === 'ready' ? [...reference.options] : undefined;",
    '  };',
    '',
    '  async function submit(event: FormEvent<HTMLFormElement>) {',
    '    event.preventDefault();',
    '    if (pending) return;',
    '    const found = validateValues(values, rules);',
    '    setErrors(found);',
    '    setFormError(null);',
    '    setSaved(null);',
    '    const first = rules.find((rule) => found[rule.name] !== undefined);',
    '    if (first !== undefined) {',
    '      inputs.current[first.name]?.focus();',
    '      return;',
    '    }',
    '    const input = payloadFrom(values, rules) as unknown as ' + P + 'Input;',
    '    setPending(true);',
    '    try {',
    "      if (mode === 'edit' && id !== undefined) {",
    '        await api.' + key + '.update(id, input);',
    '        setEditId(null);',
    '      } else {',
    '        await api.' + key + '.create(input);',
    '        setValues(emptyValues(rules));',
    '        setSaved(' + literal(entity.label + ' saved.') + ');',
    '      }',
    '    } catch (error) {',
    '      if (error instanceof ApiError && Object.keys(error.fields).length > 0) {',
    '        const serverErrors: Record<string, string> = {};',
    '        for (const [name, message] of Object.entries(error.fields)) {',
    '          if (rules.some((rule) => rule.name === name)) serverErrors[name] = message;',
    '        }',
    '        setErrors(serverErrors);',
    '        const firstServer = rules.find((rule) => serverErrors[rule.name] !== undefined);',
    '        if (firstServer !== undefined) inputs.current[firstServer.name]?.focus();',
    '      }',
    '      setFormError(messageOf(error));',
    '    } finally {',
    '      setPending(false);',
    '    }',
    '  }',
    '',
    "  if (mode === 'edit' && row === null)",
    '    return loadError === null ? <StatusMessage>Loading…</StatusMessage> : <ErrorMessage message={loadError} />;',
    '  return (',
    '    <form id={formId} data-form={formId} className="entity-form" noValidate onSubmit={submit} aria-labelledby={uid + \'--heading\'}>',
    "      <h2 id={uid + '--heading'}>{mode === 'edit' ? " +
      literal('Edit ' + entity.label) +
      ' : ' +
      literal('New ' + entity.label) +
      '}</h2>',
    '      {rules.map((rule) => {',
    '        const reference = references[rule.name];',
    '        return (',
    '          <FieldInput',
    '            key={rule.name}',
    '            rule={rule}',
    "            id={uid + '-' + rule.name}",
    "            value={values[rule.name] ?? ''}",
    '            error={errors[rule.name]}',
    '            options={choicesFor(rule.name)}',
    "            optionsLoading={reference?.status === 'loading'}",
    "            optionsMessage={reference?.status === 'error' ? reference.message : undefined}",
    '            inputRef={(element) => {',
    '              inputs.current[rule.name] = element;',
    '            }}',
    '            onChange={(next) => setValues((previous) => ({ ...previous, [rule.name]: next }))}',
    '          />',
    '        );',
    '      })}',
    '      {formError === null ? null : <ErrorMessage message={formError} />}',
    '      {saved === null ? null : <StatusMessage>{saved}</StatusMessage>}',
    '      <div className="actions">',
    '        <button type="submit" className="button primary" disabled={pending}>{pending ? \'Saving…\' : submitLabel}</button>',
    "        {mode === 'edit' ? (",
    '          <button type="button" className="button" onClick={() => setEditId(null)}>Cancel</button>',
    '        ) : null}',
    '      </div>',
    '    </form>',
    '  );',
    '}',
    '',
  );

  // Filter, metric and detail
  out.push(
    comment('One filter control, bound to the address bar so it survives a reload.'),
    component('Filter') + '({ field }: { readonly field: ' + P + 'FilterField }) {',
    '  const uid = useId();',
    '  const [value, setValue] = useSearchParam(field);',
    '  const references = useReferenceOptions(REFERENCE_LOADERS);',
    '  const reference = references[field];',
    '  return (',
    '    <FieldInput',
    '      rule={FILTER_RULES[field]}',
    '      id={uid}',
    '      value={value}',
    '      emptyLabel="All"',
    "      options={reference?.status === 'ready' ? reference.options : undefined}",
    "      optionsLoading={reference?.status === 'loading'}",
    "      optionsMessage={reference?.status === 'error' ? reference.message : undefined}",
    "      onChange={(next) => setValue(String(next), 'push')}",
    '    />',
    '  );',
    '}',
    '',
    comment(
      'One aggregate over the rows the client reads. Sums and averages use the first 200 rows and say so.',
    ),
    component('Metric') +
      "({ op, field }: { readonly op: 'count' | 'sum' | 'avg'; readonly field?: " +
      P +
      'NumericField }) {',
    "  const [state, setState] = useState<{ readonly status: 'loading' } | { readonly status: 'ready'; readonly value: number | null; readonly note: string } | { readonly status: 'error'; readonly message: string }>({ status: 'loading' });",
    '  const [version, setVersion] = useState(0);',
    '  useEffect(() => onDataChanged(' + plural + ', () => setVersion((value) => value + 1)), []);',
    '  useEffect(() => {',
    '    const controller = new AbortController();',
    "    setState({ status: 'loading' });",
    '    api.' + key + ".list({ limit: op === 'count' ? 1 : 200 }, controller.signal)",
    '      .then((page) => {',
    "        if (op === 'count') {",
    "          setState({ status: 'ready', value: page.total, note: '' });",
    '          return;',
    '        }',
    '        const numbers = page.items.map((item) => numberFrom(item, field));',
    '        const sum = numbers.reduce((total, value) => total + value, 0);',
    "        const value = op === 'sum' ? sum : numbers.length === 0 ? null : sum / numbers.length;",
    "        const note = page.total > page.items.length ? 'Based on the first ' + page.items.length + ' of ' + page.total + ' rows.' : '';",
    "        setState({ status: 'ready', value, note });",
    '      })',
    '      .catch((error: unknown) => {',
    "        if (!controller.signal.aborted) setState({ status: 'error', message: messageOf(error) });",
    '      });',
    '    return () => controller.abort();',
    '  }, [op, field, version]);',
    '  if (state.status === \'loading\') return <p className="metric-value">…</p>;',
    "  if (state.status === 'error') return <ErrorMessage message={state.message} />;",
    '  return (',
    '    <>',
    '      <p className="metric-value">{state.value === null ? \'—\' : state.value.toLocaleString()}</p>',
    '      {state.note === \'\' ? null : <p className="hint">{state.note}</p>}',
    '    </>',
    '  );',
    '}',
    '',
    comment('A read-only view of one row, opened from the table.'),
    component('Detail') +
      '({ id, fields }: { readonly id: number; readonly fields: readonly ' +
      P +
      'Field[] }) {',
    "  const [, setViewId] = useSearchParam('view');",
    "  const [state, setState] = useState<{ readonly status: 'loading' } | { readonly status: 'ready'; readonly row: " +
      P +
      " } | { readonly status: 'error'; readonly message: string }>({ status: 'loading' });",
    '  useEffect(() => {',
    '    const controller = new AbortController();',
    "    setState({ status: 'loading' });",
    '    api.' + key + '.get(id, controller.signal)',
    "      .then((row) => setState({ status: 'ready', row }))",
    '      .catch((error: unknown) => {',
    "        if (!controller.signal.aborted) setState({ status: 'error', message: messageOf(error) });",
    '      });',
    '    return () => controller.abort();',
    '  }, [id]);',
    "  if (state.status === 'loading') return <StatusMessage>Loading…</StatusMessage>;",
    "  if (state.status === 'error') return <ErrorMessage message={state.message} />;",
    '  return (',
    '    <section className="detail" aria-label={' + label + '(state.row)}>',
    '      <h2>{' + label + '(state.row)}</h2>',
    '      <dl>',
    '        {fields.map((field) => (',
    '          <div key={field} className="detail-row">',
    '            <dt>{RULES[field].label}</dt>',
    '            <dd>{displayValue(RULES[field], state.row[field])}</dd>',
    '          </div>',
    '        ))}',
    '      </dl>',
    '      <button type="button" className="button" onClick={() => setViewId(null)}>Close</button>',
    '    </section>',
    '  );',
    '}',
    '',
  );
  if (signedIn) {
    const refusal = (what: string) =>
      '<p className="hint">{' +
      literal('Your role cannot ' + what + ' ' + entity.label + '.') +
      '}</p>';
    const wrap = (name: string, allowed: string, otherwise: string) => [
      'export function ' + P + name + '(props: Parameters<typeof ' + P + name + 'View>[0]) {',
      '  const may = usePermissions(' + literal(entity.name) + ');',
      '  return ' + allowed + ' ? <' + P + name + 'View {...props} /> : ' + otherwise + ';',
      '}',
      '',
    ];
    out.push(
      '// What a role may not do is not shown. The server refuses it in any case.',
      '',
      ...wrap('Table', "may.can('list')", refusal('see')),
      ...wrap(
        'Form',
        "may.can(props.mode === 'edit' ? 'update' : 'create')",
        refusal('add or change'),
      ),
      ...wrap('Filter', "may.can('list')", 'null'),
      ...wrap('Metric', "may.can('list')", '<p className="metric-value">—</p>'),
      ...wrap('Detail', "may.can('read')", refusal('see')),
    );
  }
  return out.join('\n');
};
