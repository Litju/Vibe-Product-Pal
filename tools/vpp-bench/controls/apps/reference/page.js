/** The page. It is built from the model and talks only to the API. */
const main = document.querySelector('main');
const nav = document.querySelector('nav');
let model;

const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props))
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (value !== undefined && value !== false)
      node.setAttribute(name, value === true ? '' : value);
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
};
const api = async (method, path, body) => {
  const response = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const reply = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(reply?.error?.message ?? 'The request was refused.');
  return reply;
};
const rowsOf = async (plural) => (await api('GET', `/api/${plural}`)).items;
const day = (date) => date.toISOString().slice(0, 10);
const monday = () => {
  const now = new Date();
  now.setUTCDate(now.getUTCDate() - ((now.getUTCDay() + 6) % 7));
  return now;
};
const inPeriod = (value, period) => {
  if (period === 'all') return true;
  const first = monday();
  if (period === 'last') first.setUTCDate(first.getUTCDate() - 7);
  const next = new Date(first);
  next.setUTCDate(next.getUTCDate() + 7);
  return value >= day(first) && value < day(next);
};

const control = (field, links) => {
  const id = `field-${field.name}`;
  const label = el('label', { for: id }, field.label);
  const common = { id, name: field.name };
  let input;
  if (field.type === 'choice')
    input = el('select', common, ...field.values.map((value) => el('option', { value }, value)));
  else if (field.type === 'link')
    input = el(
      'select',
      common,
      ...links[field.to].map((row) =>
        el('option', { value: row.id }, String(row[titleOf(field.to)])),
      ),
    );
  else
    input = el('input', {
      ...common,
      type:
        { number: 'number', integer: 'number', date: 'date', moment: 'datetime-local' }[
          field.type
        ] ?? 'text',
      step: field.type === 'number' ? 'any' : undefined,
    });
  return el('div', { class: 'field' }, label, input);
};
const titleOf = (plural) => model.entities.find((entity) => entity.plural === plural).titleField;
const valueOf = (field, text) => {
  if (text === '') return undefined;
  if (field.type === 'number' || field.type === 'integer' || field.type === 'link')
    return Number(text);
  if (field.type === 'moment') return new Date(`${text}Z`).toISOString();
  return text;
};
const shown = (field, value, links) => {
  if (field.type === 'link')
    return String(links[field.to].find((row) => row.id === value)?.[titleOf(field.to)] ?? '');
  if (field.type === 'moment') return String(value).slice(0, 16).replace('T', ' ');
  if (field.type === 'number') return Number(value).toFixed(2);
  return String(value ?? '');
};

const showEntity = async (entity) => {
  const state = new URLSearchParams(location.search);
  const remember = () => history.replaceState(null, '', `?${state}`);
  const message = el('p', { role: 'alert' });
  const body = el('div');
  main.replaceChildren(el('h1', {}, `${entity.label} list`), message, body);

  const draw = async () => {
    let rows;
    const links = {};
    const children = {};
    try {
      rows = await rowsOf(entity.plural);
      for (const field of entity.fields)
        if (field.to !== undefined) links[field.to] = await rowsOf(field.to);
      for (const figure of entity.figures ?? [])
        if (figure.from !== undefined) children[figure.from] = await rowsOf(figure.from);
      if (entity.detail !== undefined)
        children[entity.detail.from] = await rowsOf(entity.detail.from);
    } catch {
      body.replaceChildren(
        el('p', { role: 'alert' }, 'The records could not be loaded. Please try again.'),
      );
      return;
    }
    const parts = [];

    const form = el(
      'form',
      {
        onsubmit: async (event) => {
          event.preventDefault();
          const data = new FormData(form);
          const sent = {};
          for (const field of entity.fields) {
            const value = valueOf(field, data.get(field.name) ?? '');
            if (value !== undefined) sent[field.name] = value;
          }
          message.textContent = '';
          try {
            await api('POST', `/api/${entity.plural}`, sent);
          } catch (error) {
            message.textContent = error.message;
            return;
          }
          await draw();
        },
      },
      el('h2', {}, `Add ${entity.label.toLowerCase()}`),
      ...entity.fields
        .filter((field) => field.default === undefined)
        .map((field) => control(field, links)),
      el('button', { type: 'submit' }, 'Save'),
    );
    parts.push(form);

    for (const name of entity.filters ?? []) {
      const field = entity.fields.find((item) => item.name === name);
      const options =
        field.type === 'link'
          ? links[field.to].map((row) => [String(row.id), String(row[titleOf(field.to)])])
          : field.values.map((value) => [value, value]);
      const select = el(
        'select',
        {
          id: `show-${name}`,
          onchange: () => {
            state.set(name, select.value);
            remember();
            void draw();
          },
        },
        el('option', { value: '' }, 'All'),
        ...options.map(([value, text]) =>
          el('option', { value, selected: state.get(name) === value }, text),
        ),
      );
      parts.push(
        el(
          'div',
          { class: 'field' },
          el('label', { for: `show-${name}` }, `Show ${field.label.toLowerCase()}`),
          select,
        ),
      );
      if ((state.get(name) ?? '') !== '')
        rows = rows.filter((row) => String(row[name]) === state.get(name));
    }

    if (entity.search !== undefined) {
      const input = el('input', { id: 'search', type: 'search', value: state.get('find') ?? '' });
      input.addEventListener('input', async () => {
        state.set('find', input.value);
        remember();
        await draw();
        const again = document.querySelector('#search');
        again?.focus();
        again?.setSelectionRange(again.value.length, again.value.length);
      });
      parts.push(el('div', { class: 'field' }, el('label', { for: 'search' }, 'Search'), input));
      const text = (state.get('find') ?? '').toLowerCase();
      rows = rows.filter((row) => String(row[entity.titleField]).toLowerCase().includes(text));
    }

    if (entity.period !== undefined) {
      const chosen = state.get('period') ?? 'all';
      const select = el(
        'select',
        {
          id: 'period',
          onchange: () => {
            state.set('period', select.value);
            remember();
            void draw();
          },
        },
        ...[
          ['all', 'All weeks'],
          ['this', 'This week'],
          ['last', 'Last week'],
        ].map(([value, text]) => el('option', { value, selected: value === chosen }, text)),
      );
      parts.push(el('div', { class: 'field' }, el('label', { for: 'period' }, 'Period'), select));
      rows = rows.filter((row) => inPeriod(row[entity.period.field], chosen));
    }

    const opened = state.get('open');
    if (entity.detail !== undefined && opened !== null) {
      const { from, link } = entity.detail;
      const child = model.entities.find((item) => item.plural === from);
      const own = children[from].filter((row) => String(row[link]) === opened);
      parts.push(
        el(
          'section',
          {},
          el(
            'h2',
            {},
            `${child.label} of ${rows.find((row) => String(row.id) === opened)?.[entity.titleField]}`,
          ),
          el(
            'ul',
            {},
            ...own.map((row) =>
              el(
                'li',
                {},
                child.fields
                  .filter((field) => field.type !== 'link')
                  .map((field) => `${field.label}: ${shown(field, row[field.name], links)}`)
                  .join(', '),
              ),
            ),
          ),
        ),
      );
    }

    for (const figure of entity.figures ?? []) {
      if (figure.by === undefined) continue;
      const sums = new Map();
      for (const row of rows)
        sums.set(
          row[figure.by],
          (sums.get(row[figure.by]) ?? 0) + (figure.sum === undefined ? 1 : row[figure.sum]),
        );
      parts.push(
        el(
          'section',
          {},
          el('h2', {}, figure.label),
          el(
            'ul',
            {},
            ...[...sums].map(([name, sum]) =>
              el('li', {}, `${name}: ${figure.sum === undefined ? sum : sum.toFixed(2)}`),
            ),
          ),
        ),
      );
    }

    if (rows.length === 0) parts.push(el('p', {}, `There are no ${entity.plural} yet.`));
    else {
      const per = (entity.figures ?? []).filter((figure) => figure.from !== undefined);
      const head = [
        ...entity.fields.map(({ label }) => label),
        ...per.map(({ label }) => label),
        ...(entity.mark || entity.detail || entity.decide ? ['More'] : []),
      ];
      parts.push(
        el(
          'div',
          { class: 'scroll', tabindex: '0', role: 'region', 'aria-label': `${entity.label} table` },
          el(
            'table',
            {},
            el('thead', {}, el('tr', {}, ...head.map((text) => el('th', { scope: 'col' }, text)))),
            el(
              'tbody',
              {},
              ...rows.map((row) => {
                const more = [];
                if (entity.mark !== undefined && row[entity.mark.left] <= row[entity.mark.right])
                  more.push(entity.mark.word);
                if (entity.detail !== undefined)
                  more.push(
                    el(
                      'button',
                      {
                        type: 'button',
                        onclick: () => {
                          state.set('open', row.id);
                          remember();
                          void draw();
                        },
                      },
                      `Open ${row[entity.titleField]}`,
                    ),
                  );
                if (entity.decide !== undefined) {
                  const { field } = entity.decide;
                  const flow = entity.rules.find(({ kind }) => kind === 'flow');
                  for (const [, to] of flow.allowed.filter(([from]) => from === row[field]))
                    more.push(
                      el(
                        'button',
                        {
                          type: 'button',
                          onclick: async () => {
                            message.textContent = '';
                            try {
                              await api('PATCH', `/api/${entity.plural}/${row.id}`, {
                                [field]: to,
                              });
                            } catch (error) {
                              message.textContent = error.message;
                            }
                            await draw();
                          },
                        },
                        `Move ${row[entity.titleField]} to ${to}`,
                      ),
                    );
                }
                return el(
                  'tr',
                  {},
                  ...entity.fields.map((field) =>
                    el('td', {}, shown(field, row[field.name], links)),
                  ),
                  ...per.map((figure) => {
                    const own = children[figure.from].filter(
                      (child) => child[figure.link] === row.id,
                    );
                    return el(
                      'td',
                      {},
                      String(
                        figure.sum === undefined
                          ? own.length
                          : own.reduce((sum, child) => sum + child[figure.sum], 0),
                      ),
                    );
                  }),
                  head.at(-1) === 'More' ? el('td', {}, ...more) : null,
                );
              }),
            ),
          ),
        ),
      );
    }
    body.replaceChildren(...parts);
  };
  await draw();
};

const start = async () => {
  model = await (await fetch('/api/model')).json();
  document.title = model.title;
  nav.replaceChildren(
    ...model.entities.map((entity) =>
      el(
        'a',
        { href: `/${entity.plural}` },
        entity.plural[0].toUpperCase() + entity.plural.slice(1),
      ),
    ),
  );
  const entity = model.entities.find(({ plural }) => plural === location.pathname.slice(1));
  if (entity === undefined)
    main.replaceChildren(el('h1', {}, model.title), el('p', {}, 'Choose a list above.'));
  else await showEntity(entity);
};
start().catch(() =>
  main.replaceChildren(
    el('p', { role: 'alert' }, 'The app could not be loaded. Please try again.'),
  ),
);
