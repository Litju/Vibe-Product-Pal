/** One page that never loads anew. The part after the # says what is shown. */
const view = document.querySelector('#view');
const sheet = document.querySelector('#sheet');
const menu = document.querySelector('#menu');
let things = [];
const state = { page: 1, only: '', look: '' };

const html = (text) => String(text ?? '').replace(/[&<>"]/g, (sign) => `&#${sign.codePointAt(0)};`);
const human = (name) => {
  const text = name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[-_]/g, ' ')
    .toLowerCase()
    .replace(/ id$/, '');
  return text[0].toUpperCase() + text.slice(1);
};
const thingOf = (plural) => things.find((thing) => thing.plural === plural);

const call = async (path, options = {}) => {
  const response = await fetch(path, {
    ...options,
    headers: { 'content-type': 'application/json' },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const body = response.status === 204 ? undefined : await response.json();
  if (!response.ok) throw new Error(body.title);
  return body;
};
/** All pages of a list, by the link each page has to the next one. */
const everything = async (plural) => {
  const rows = [];
  for (let path = `/backend/${plural}`; path !== null; ) {
    const { results, next } = await call(path);
    rows.push(...results);
    path = next;
  }
  return rows;
};

const say = (field, value, names) => {
  if (field.type === 'link') return names[value] ?? '';
  if (field.type === 'moment') return value.replace('T', ', ');
  return value ?? '';
};
const day = (offset) => {
  const now = new Date();
  now.setUTCDate(now.getUTCDate() - ((now.getUTCDay() + 6) % 7) + offset * 7);
  return now.toISOString().slice(0, 10);
};
const PERIODS = {
  all: ['All weeks', () => true],
  current: ['This week', (on) => on >= day(0) && on < day(1)],
  previous: ['Last week', (on) => on >= day(-1) && on < day(0)],
};

/** What stands in a form for one field. */
const inputs = (field, parents) => {
  const title = html(human(field.name));
  const { name } = field;
  if (field.type === 'choice')
    return `<fieldset><legend>${title}</legend>${field.values
      .map(
        (value) =>
          `<label><input type="radio" name="${name}" value="${html(value)}" required> ${html(value)}</label> `,
      )
      .join('')}</fieldset>`;
  if (field.type === 'link')
    return `<p><label for="${name}">${title}</label><br><select id="${name}" name="${name}" required><option value="">Choose one</option>${parents[
      field.to
    ]
      .map((row) => `<option value="${row.id}">${html(row[thingOf(field.to).titleField])}</option>`)
      .join('')}</select></p>`;
  if (field.type === 'moment')
    return `<fieldset><legend>${title}</legend><label>Day <input type="date" name="${name}" required></label> <label>Time <input type="time" name="${name}" required></label></fieldset>`;
  if (field.maxLength > 1000)
    return `<p><label for="${name}">${title}</label><br><textarea id="${name}" name="${name}" rows="4"></textarea></p>`;
  const kind = { date: 'date', number: 'number', integer: 'number' }[field.type] ?? 'text';
  return `<p><label for="${name}">${title}</label><br><input id="${name}" name="${name}" type="${kind}"${kind === 'number' ? ' step="any"' : ''}></p>`;
};
const openSheet = (thing, parents) => {
  const title = `New ${human(thing.name).toLowerCase()}`;
  const fields = thing.fields.filter((field) => field.default === undefined);
  sheet.innerHTML = `<h2 id="sheet-title">${html(title)}</h2><form>${fields
    .map((field) => inputs(field, parents))
    .join('')}<button type="button" value="close">Cancel</button> <button>Keep it</button></form>`;
  sheet.querySelector('[value=close]').onclick = () => sheet.close();
  sheet.querySelector('form').onsubmit = async (event) => {
    event.preventDefault();
    const data = new FormData(event.target);
    const body = {};
    for (const field of fields) {
      const typed = data.getAll(field.name).join('T');
      if (typed !== '') body[field.name] = field.type === 'integer' ? Number(typed) : typed;
    }
    try {
      await call(`/backend/${thing.plural}`, { method: 'POST', body });
      sheet.close();
    } catch (error) {
      alert(error.message);
      return;
    }
    await show();
  };
  sheet.showModal();
};

const marked = (text) => {
  const at = text.toLowerCase().indexOf(state.look.toLowerCase());
  return state.look === '' || at < 0
    ? html(text)
    : `${html(text.slice(0, at))}<mark>${html(text.slice(at, at + state.look.length))}</mark>${html(text.slice(at + state.look.length))}`;
};
const tiles = (thing, rows) =>
  (thing.figures ?? [])
    .filter(({ by }) => by !== undefined)
    .map((figure) => {
      const groups = Object.entries(Object.groupBy(rows, (row) => row[figure.by]));
      const size = (own) =>
        figure.sum === undefined
          ? own.length
          : own.reduce((sum, row) => sum + Number(row[figure.sum]), 0).toFixed(2);
      return `<h2>${html(figure.label)}</h2><div class="tiles">${groups
        .map(
          ([name, own]) =>
            `<div class="tile"><strong>${size(own)}</strong><span>${html(name)}</span></div>`,
        )
        .join('')}</div>`;
    })
    .join('');

const showList = async (thing) => {
  let rows = await everything(thing.plural);
  const parents = {};
  const names = {};
  for (const { to } of thing.fields.filter((field) => field.type === 'link')) {
    parents[to] = await everything(to);
    for (const row of parents[to]) names[row.id] = row[thingOf(to).titleField];
  }
  const children = {};
  for (const { from } of thing.figures ?? [])
    if (from !== undefined) children[from] = await everything(from);

  const single = human(thing.name).toLowerCase();
  const parts = [`<h1>${html(human(thing.plural))}</h1>`, tiles(thing, rows)];
  parts.push(`<p><button type="button" id="new">+ New ${html(single)}</button></p>`);
  const total = rows.length;
  for (const name of thing.filters ?? []) {
    const field = thing.fields.find((one) => one.name === name);
    const choices =
      field.type === 'link'
        ? parents[field.to].map((row) => [row.id, names[row.id]])
        : field.values.map((value) => [value, value]);
    parts.push(
      `<ul class="tabs" aria-label="Show only">${[['', 'All of them'], ...choices]
        .map(
          ([value, text]) =>
            `<li><button type="button" data-only="${html(value)}" aria-pressed="${value === state.only}">${html(text)}</button></li>`,
        )
        .join('')}</ul>`,
    );
    if (state.only !== '') rows = rows.filter((row) => row[name] === state.only);
  }
  if (thing.search !== undefined) {
    parts.push(
      `<p><label>Find <input id="look" type="search" value="${html(state.look)}"></label></p>`,
    );
    rows = rows.filter((row) =>
      row[thing.titleField].toLowerCase().includes(state.look.toLowerCase()),
    );
  }
  if (thing.period !== undefined) {
    const chosen = localStorage.getItem('period') ?? 'all';
    parts.push(
      `<fieldset><legend>Period</legend>${Object.entries(PERIODS)
        .map(
          ([key, [text]]) =>
            `<label><input type="radio" name="period" value="${key}"${key === chosen ? ' checked' : ''}> ${text}</label> `,
        )
        .join('')}</fieldset>`,
    );
    rows = rows.filter((row) => PERIODS[chosen][1](row[thing.period.field]));
  }
  const size = 6;
  const last = Math.max(1, Math.ceil(rows.length / size));
  state.page = Math.min(state.page, last);
  for (const row of rows.slice((state.page - 1) * size, state.page * size)) {
    const opens = thing.detail !== undefined || thing.decide !== undefined;
    const title = thing.titleField === 'id' ? '' : marked(String(row[thing.titleField]));
    const lines = thing.fields
      .filter(({ name }) => name !== thing.titleField)
      .map((field) => `${html(human(field.name))}: ${html(say(field, row[field.name], names))}`);
    for (const figure of thing.figures ?? [])
      if (figure.from !== undefined) {
        const own = children[figure.from].filter((child) => child[figure.link] === row.id);
        lines.push(
          `<b>${figure.sum === undefined ? own.length : own.reduce((sum, child) => sum + Number(child[figure.sum]), 0)}</b> ${html(figure.label.toLowerCase())}`,
        );
      }
    const low = thing.mark && row[thing.mark.left] <= row[thing.mark.right];
    parts.push(
      `<article class="card"><h3>${opens ? `<a href="#/${thing.plural}/${row.id}">${title}</a>` : title} ${low ? `<span class="badge">${html(thing.mark.word)}</span>` : ''}</h3>${lines.join('<br>')}</article>`,
    );
  }
  if (total === 0) parts.push(`<p>Add your first ${html(single)} to get started.</p>`);
  else if (rows.length === 0) parts.push('<p>Nothing fits.</p>');
  if (last > 1)
    parts.push(
      `<p><button type="button" data-step="-1"${state.page === 1 ? ' disabled' : ''}>Previous</button> Part ${state.page} of ${last} <button type="button" data-step="1"${state.page === last ? ' disabled' : ''}>Next</button></p>`,
    );
  view.innerHTML = parts.join('');

  view.querySelector('#new').onclick = () => openSheet(thing, parents);
  for (const button of view.querySelectorAll('[data-only]'))
    button.onclick = () => {
      Object.assign(state, { only: button.dataset.only, page: 1 });
      void show();
    };
  for (const button of view.querySelectorAll('[data-step]'))
    button.onclick = () => {
      state.page += Number(button.dataset.step);
      void show();
    };
  for (const radio of view.querySelectorAll('[name=period]'))
    radio.onchange = () => {
      localStorage.setItem('period', radio.value);
      state.page = 1;
      void show();
    };
  let timer;
  const look = view.querySelector('#look');
  if (look !== null)
    look.oninput = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        Object.assign(state, { look: look.value, page: 1 });
        await show();
        view.querySelector('#look').focus();
      }, 250);
    };
};

const showOne = async (thing, id) => {
  const row = await call(`/backend/${thing.plural}/${id}`);
  const title = html(row[thing.titleField]);
  const parts = [`<p><a href="#/${thing.plural}">Back</a></p><h1>${title}</h1>`];
  if (thing.detail !== undefined) {
    const child = thingOf(thing.detail.from);
    const own = (await everything(child.plural)).filter((one) => one[thing.detail.link] === row.id);
    for (const one of own)
      parts.push(
        `<article class="card">${child.fields
          .filter(({ type }) => type !== 'link')
          .map((field) => `${html(human(field.name))}: ${html(say(field, one[field.name], {}))}`)
          .join('<br>')}</article>`,
      );
    if (own.length === 0) parts.push('<p>Nothing belongs to it so far.</p>');
  }
  if (thing.decide !== undefined) {
    const { field, allowed } = thing.rules.find(({ kind }) => kind === 'flow');
    parts.push(`<p>Now: ${html(row[field])}</p>`);
    for (const [, to] of allowed.filter(([from]) => from === row[field]))
      parts.push(`<button type="button" data-to="${html(to)}">Set to ${html(to)}</button> `);
  }
  view.innerHTML = parts.join('');
  for (const button of view.querySelectorAll('[data-to]'))
    button.onclick = async () => {
      if (!confirm(`Really? "${row[thing.titleField]}" becomes ${button.dataset.to}.`)) return;
      const { field } = thing.rules.find(({ kind }) => kind === 'flow');
      await call(`/backend/${thing.plural}/${id}`, {
        method: 'PATCH',
        body: { [field]: button.dataset.to },
      }).catch((error) => alert(error.message));
      await show();
    };
};

const show = async () => {
  const [, plural, id] = location.hash.split('/');
  const thing = thingOf(plural);
  try {
    if (thing === undefined) view.innerHTML = '<h1>Welcome</h1><p>Where would you like to go?</p>';
    else if (id === undefined) await showList(thing);
    else await showOne(thing, id);
  } catch {
    view.innerHTML =
      '<p role="status">Something went wrong on the way. Please come back later.</p>';
  }
};

menu.onclick = () =>
  menu.setAttribute('aria-expanded', String(menu.getAttribute('aria-expanded') !== 'true'));
addEventListener('hashchange', () => {
  Object.assign(state, { page: 1, only: '', look: '' });
  menu.setAttribute('aria-expanded', 'false');
  void show();
});
const model = await call('things.json');
({ things } = model);
document.title = model.title;
document.querySelector('.brand').textContent = model.title;
document.querySelector('#lists').innerHTML = things
  .map(({ plural }) => `<li><a href="#/${plural}">${html(human(plural))}</a></li>`)
  .join('');
await show();
