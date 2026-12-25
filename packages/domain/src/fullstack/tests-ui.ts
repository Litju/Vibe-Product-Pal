import type {
  AcceptancePredicate,
  GeneratedFile,
  ImplementationSpecV1,
} from '../implementation-spec';
import type { EntityField, SystemDataModel, SystemEntity } from '../system-data-model';
import { swap } from './access-server';
import { UI_SESSION, uiAuthTest } from './access-tests';
import { componentPrefix } from './client-entity';

const lit = (value: unknown): string => JSON.stringify(value);

/**
 * tests/ui.test.tsx. Only what the spec can assert without a browser: the app
 * renders, a screen whose route is an entity's collection reaches the API client, links
 * lead to each screen, and a filled form sends its values and says they were saved. The
 * server here is a stand-in; the external qualifier repeats this in a real browser.
 *
 * Derived ui-screen predicates target the design screen id; the route is read from
 * the statement ("renders at /rooms."). A screen whose route is neither `/` nor an
 * entity's collection cannot be asserted from the spec, so it gets no test and is
 * reported as not-covered rather than given a test that cannot fail.
 */
const HEADER = [
  '// @vitest-environment jsdom',
  "import { afterEach, describe, expect, it, vi } from 'vitest';",
  "import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';",
  "import App from '../src/App.tsx';",
  '',
  'const jsonResponse = (body: unknown): Response =>',
  "  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });",
  '',
  'const urlsOf = (spy: { mock: { calls: unknown[][] } }): string[] =>',
  '  spy.mock.calls.map((call) => String(call[0]));',
  '',
  '/** Follows real links from the start page until one leads to the wanted route, then clicks it. */',
  'const followLinksTo = async (route: string): Promise<ParentNode> => {',
  "  const seen = new Set([route === '/' ? '/not-a-page' : '/']);",
  '  for (const path of seen) {',
  '    cleanup();',
  "    window.history.pushState({}, '', path);",
  '    const { container } = render(<App />);',
  '    const links = [...container.querySelectorAll<HTMLAnchorElement>(\'a[href^="/"]\')];',
  "    const wanted = links.find((link) => link.getAttribute('href') === route);",
  '    if (wanted !== undefined) {',
  '      fireEvent.click(wanted);',
  '      return container;',
  '    }',
  "    for (const link of links) seen.add(link.getAttribute('href') ?? '/');",
  '  }',
  "  throw new Error('No link leads to ' + route + '.');",
  '};',
  '',
  'type Row = Record<string, unknown>;',
  '',
  '/** A stand-in for the API: one row of everything, and it keeps what is sent. */',
  'const standInApi = (seed: Record<string, Row>) => {',
  '  const rows = Object.fromEntries(Object.entries(seed).map(([name, row]) => [name, [row]]));',
  '  const sent: { plural: string; body: Row }[] = [];',
  '  const answer = async (input: unknown, init?: RequestInit): Promise<Response> => {',
  "    const [, , plural = '', id] = new URL(String(input), 'http://app.test').pathname.split('/');",
  '    const list = (rows[plural] ??= []);',
  "    if (init?.method === 'POST') {",
  '      const body = JSON.parse(String(init.body)) as Row;',
  '      sent.push({ plural, body });',
  '      list.push({ ...list[0], ...body, id: list.length + 1 });',
  '      return jsonResponse(list.at(-1));',
  '    }',
  '    if (id !== undefined) return jsonResponse(list.find((row) => String(row.id) === id));',
  '    return jsonResponse({ items: list, total: list.length });',
  '  };',
  '  return { answer, sent };',
  '};',
  '',
].join('\n');

const SIGNED_IN_HEADER =
  (
    [
      [
        "import { afterEach, describe, expect, it, vi } from 'vitest';",
        "import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';",
      ],
      [
        "import App from '../src/App.tsx';\n",
        "import App from '../src/App.tsx';\nimport { setSession, type Session } from '../src/auth/session.ts';\n",
      ],
    ] as const
  ).reduce((text, [from, to]) => swap(text, from, to), HEADER) +
  '\n' +
  UI_SESSION;

/** An address in single quotes. Entity plurals are snake_case, so nothing needs escaping. */
const quoted = (address: string): string => "'" + address + "'";

/** The route a screen or navigation predicate names in its statement, or null. */
export const routeOf = (predicate: AcceptancePredicate): string | null => {
  const match = / at (\/\S*?)\.?$/.exec(predicate.statement);
  return match?.[1] ?? null;
};

const titled = (predicate: AcceptancePredicate): string =>
  lit('[' + predicate.id + '] ' + predicate.statement);

const screenTest = (predicate: AcceptancePredicate, plural: string): string =>
  [
    '  it(' + titled(predicate) + ', async () => {',
    '    const spy = vi.fn(async () => jsonResponse({ items: [], total: 0 }));',
    "    vi.stubGlobal('fetch', spy);",
    "    window.history.pushState({}, '', " + lit('/' + plural) + ');',
    '    render(<App />);',
    '    await waitFor(() => expect(urlsOf(spy).some((url) => url.includes(' +
      lit('/api/' + plural) +
      '))).toBe(true));',
    '  }, 60000);',
  ].join('\n');

const shownTest = (predicate: AcceptancePredicate, address: string): string =>
  [
    '  it(' + titled(predicate) + ', () => {',
    "    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ items: [], total: 0 })));",
    "    window.history.pushState({}, '', " + quoted(address) + ');',
    '    const { container } = render(<App />);',
    // The shell or an error message also has text; only this screen carries its own id.
    '    const shown = container.querySelector(' +
      lit('main[data-screen="' + predicate.target + '"]') +
      ');',
    '    expect(shown?.textContent?.trim().length ?? 0).toBeGreaterThan(0);',
    '  });',
  ].join('\n');

/** The ui-screen predicates the UI suite can assert, with the test for each. */
export const assertableScreens = (
  model: SystemDataModel,
  predicates: readonly AcceptancePredicate[],
): { predicate: AcceptancePredicate; test: string }[] => {
  const out: { predicate: AcceptancePredicate; test: string }[] = [];
  for (const predicate of predicates) {
    if (predicate.kind !== 'ui-screen') continue;
    const route = routeOf(predicate);
    if (route === '/') {
      out.push({ predicate, test: shownTest(predicate, '/') });
      continue;
    }
    const entity = model.entities.find(
      (candidate) => route !== null && route === '/' + candidate.plural,
    );
    if (entity === undefined) continue;
    // Rows that the API does not list cannot be asked for, so the screen itself has to do.
    const test = entity.operations.includes('list')
      ? screenTest(predicate, entity.plural)
      : shownTest(predicate, '/' + entity.plural);
    out.push({ predicate, test });
  }
  return out;
};

const navigationTest = (predicate: AcceptancePredicate, route: string): string =>
  [
    '  it(' + titled(predicate) + ', async () => {',
    "    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ items: [], total: 0 })));",
    '    const page = await followLinksTo(' + lit(route) + ');',
    '    await waitFor(() => expect(page.querySelector(' +
      lit('main[data-screen="' + predicate.target + '"]') +
      ')).not.toBeNull());',
    '  }, 60000);',
  ].join('\n');

const pick = (field: EntityField): number =>
  Math.min(Math.max(field.min ?? 1, 1), field.max ?? Number.MAX_SAFE_INTEGER);

/** What a person types into one control, and what the API should receive for it. */
const entryFor = (field: EntityField, index: number): { type: string; send?: unknown } | null => {
  switch (field.type) {
    case 'text': {
      const text = ('Sample ' + field.label).slice(0, field.maxLength ?? 60).trim();
      return { type: text, send: text };
    }
    case 'integer':
    case 'number':
      return { type: String(pick(field)), send: pick(field) };
    case 'date':
      return {
        type: '2031-05-' + String(10 + (index % 18)),
        send: '2031-05-' + (10 + (index % 18)),
      };
    case 'datetime':
      return { type: '2031-05-' + String(10 + (index % 18)) + 'T09:00' };
    default:
      // A checkbox needs nothing; a choice takes the first option it offers.
      return null;
  }
};

const seedRow = (entity: SystemEntity): Record<string, unknown> => ({
  id: 1,
  created_at: '2031-01-01T00:00:00.000Z',
  updated_at: '2031-01-01T00:00:00.000Z',
  ...Object.fromEntries(
    entity.fields.map((field) => [
      field.name,
      field.type === 'text'
        ? 'Existing ' + field.label
        : field.type === 'date'
          ? '2031-01-01'
          : field.type === 'datetime'
            ? '2031-01-01T00:00:00.000Z'
            : field.type === 'boolean'
              ? false
              : field.type === 'enum'
                ? (field.values?.[0] ?? '')
                : field.type === 'reference'
                  ? 1
                  : pick(field),
    ]),
  ),
});

/** Every path at which the generated App shows the screen in this file. */
const routesServing = (screen: string, client: readonly GeneratedFile[]): string[] => {
  const component = /export function (\w+)\(/.exec(screen)?.[1];
  const app = client.find(({ path }) => path === 'src/App.tsx')?.content ?? '';
  return app.split('\n').flatMap((line) => {
    const path = /path: ("(?:[^"\\]|\\.)*")/.exec(line)?.[1];
    return path !== undefined && line.includes('Screen: ' + component + ' }')
      ? [JSON.parse(path) as string]
      : [];
  });
};

interface FormPlace {
  readonly path: string;
  readonly formId: string;
  readonly fields: readonly string[];
}

/** Where the generated client put the form that creates an entity, or null when it has none. */
const createFormOf = (entity: SystemEntity, client: readonly GeneratedFile[]): FormPlace | null => {
  for (const { path, content } of client) {
    if (!path.startsWith('src/screens/')) continue;
    const name = componentPrefix(entity) + 'Form mode="create" fields={';
    const start = content.indexOf('<' + name);
    if (start < 0) continue;
    const props = /^(\[[^\]]*\])\} formId=\{"([^"]+)"\}/.exec(
      content.slice(start + name.length + 1),
    );
    const route = routesServing(content, client)[0];
    if (props === null || route === undefined) continue;
    return {
      path: route,
      formId: props[2]!,
      fields: JSON.parse(props[1]!) as string[],
    };
  }
  return null;
};

const formTest = (
  predicate: AcceptancePredicate,
  entity: SystemEntity,
  model: SystemDataModel,
  form: FormPlace,
): string => {
  const fields = form.fields.flatMap(
    (name) => entity.fields.find((field) => field.name === name) ?? [],
  );
  // A label is read as a person sees it: with single spaces.
  const seen = fields.map((field) =>
    (field.required ? field.label + ' (required)' : field.label).trim().replace(/\s+/gu, ' '),
  );
  const control = (index: number, type = ''): string => {
    const nth = seen.slice(0, index).filter((label) => label === seen[index]).length;
    return seen.filter((label) => label === seen[index]).length === 1
      ? 'within(form).getByLabelText' + type + '(' + lit(seen[index]) + ')'
      : 'within(form).getAllByLabelText' + type + '(' + lit(seen[index]) + ')[' + nth + ']!';
  };
  const entries = fields.map((field, index) => ({
    control: control(index),
    select: control(index, '<HTMLSelectElement>'),
    choice: field.type === 'enum' || field.type === 'reference',
    skip: field.type === 'boolean',
    name: field.name,
    ...entryFor(field, index),
  }));
  const expected = Object.fromEntries(
    entries.filter((entry) => entry.send !== undefined).map((entry) => [entry.name, entry.send]),
  );
  return [
    '  it(' + titled(predicate) + ', async () => {',
    '    const api = standInApi(' +
      lit(Object.fromEntries(model.entities.map((item) => [item.plural, seedRow(item)]))) +
      ');',
    "    vi.stubGlobal('fetch', vi.fn(api.answer));",
    "    window.history.pushState({}, '', " + lit(form.path) + ');',
    '    const { container } = render(<App />);',
    '    const form = container.querySelector<HTMLFormElement>(' +
      lit('form[data-form="' + form.formId + '"]') +
      ');',
    "    if (form === null) throw new Error('The form is not on its screen.');",
    ...entries
      .filter((entry) => !entry.skip)
      .flatMap((entry) =>
        entry.choice
          ? [
              '    await waitFor(() => expect(' +
                entry.select +
                '.options.length).toBeGreaterThan(1));',
              '    fireEvent.change(' +
                entry.control +
                ', { target: { value: ' +
                entry.select +
                '.options[1]?.value } });',
            ]
          : [
              '    fireEvent.change(' +
                entry.control +
                ', { target: { value: ' +
                lit(entry.type) +
                ' } });',
            ],
      ),
    '    fireEvent.submit(form);',
    '    await waitFor(() => expect(api.sent.length).toBe(1));',
    '    expect(api.sent[0]?.plural).toBe(' + lit(entity.plural) + ');',
    '    expect(api.sent[0]?.body).toMatchObject(' + lit(expected) + ');',
    '    await waitFor(() => expect(form.textContent).toContain(' +
      lit(entity.label + ' saved.') +
      '));',
    '  }, 60000);',
  ].join('\n');
};

/** Tests for what a person does in the app: follow links to each screen and send each form. */
const interactionTests = (
  spec: ImplementationSpecV1,
  client: readonly GeneratedFile[],
): string[] => {
  const model = spec.dataModel;
  return spec.predicates.flatMap((predicate) => {
    if (predicate.kind === 'ui-navigation') {
      const screen = client.find(
        ({ path, content }) =>
          path.startsWith('src/screens/') &&
          content.includes('data-screen=' + lit(predicate.target)),
      );
      // The address is the one the plan names. A screen the client also serves elsewhere, for
      // example at '/', is not reached by a link to that other address.
      const named = routeOf(predicate);
      const route = named === null ? null : named.replace(/(?<=.)[/]+$/u, '');
      return screen === undefined ||
        route === null ||
        !routesServing(screen.content, client).includes(route)
        ? []
        : [navigationTest(predicate, route)];
    }
    if (predicate.kind !== 'ui-form-submit') return [];
    const entity = model.entities.find(({ name }) => name === predicate.target.split('.')[0]);
    const form = entity === undefined ? null : createFormOf(entity, client);
    return entity === undefined || form === null ? [] : [formTest(predicate, entity, model, form)];
  });
};

export const uiTestSource = (
  spec: ImplementationSpecV1,
  client: readonly GeneratedFile[] = [],
): string => {
  const tests = [
    ...assertableScreens(spec.dataModel, spec.predicates).map((entry) => entry.test),
    ...interactionTests(spec, client),
    ...spec.predicates.flatMap((predicate) =>
      predicate.kind === 'ui-auth' ? (uiAuthTest(predicate) ?? []) : [],
    ),
  ];
  const signedIn = spec.dataModel.access !== undefined;
  return [
    signedIn ? SIGNED_IN_HEADER : HEADER,
    "describe('generated UI', () => {",
    ...(signedIn ? ['  beforeEach(() => setSession(ADMIN));'] : []),
    '  afterEach(() => {',
    '    cleanup();',
    '    vi.unstubAllGlobals();',
    "    window.history.pushState({}, '', '/');",
    '  });',
    "  it('renders the application shell', () => {",
    "    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ items: [], total: 0 })));",
    '    const { container } = render(<App />);',
    '    expect(container.innerHTML.length).toBeGreaterThan(0);',
    '  });',
    ...tests,
    '});',
    '',
  ].join('\n');
};
