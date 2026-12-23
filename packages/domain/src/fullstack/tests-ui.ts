import type { AcceptancePredicate, ImplementationSpecV1 } from '../implementation-spec';
import type { SystemDataModel } from '../system-data-model';

const lit = (value: unknown): string => JSON.stringify(value);

/**
 * tests/ui.test.tsx. Only what the spec can assert without a browser: the app
 * renders, and a screen whose route is an entity's collection reaches the API
 * client. Navigation and form submission need a real browser and are covered by the
 * external qualifier, so no ui-navigation or ui-form-submit test is emitted here.
 *
 * Derived ui-screen predicates target the design screen id; the route is read from
 * the statement ("renders at /rooms."). A screen whose route is neither `/` nor an
 * entity's collection cannot be asserted from the spec, so it gets no test and is
 * reported as not-covered rather than given a test that cannot fail.
 */
const HEADER = [
  '// @vitest-environment jsdom',
  "import { afterEach, describe, expect, it, vi } from 'vitest';",
  "import { cleanup, render, waitFor } from '@testing-library/react';",
  "import { fireEvent } from '@testing-library/react';",
  "import App from '../src/App.tsx';",
  '',
  'const jsonResponse = (body: unknown): Response =>',
  "  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });",
  '',
  'const urlsOf = (spy: { mock: { calls: unknown[][] } }): string[] =>',
  '  spy.mock.calls.map((call) => String(call[0]));',
  '',
].join('\n');

/** The route a screen predicate names in its statement, or null. */
export const routeOf = (predicate: AcceptancePredicate): string | null => {
  const match = /renders at (\/\S*?)\.?$/.exec(predicate.statement);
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

const rootTest = (predicate: AcceptancePredicate): string =>
  [
    '  it(' + titled(predicate) + ', () => {',
    "    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ items: [], total: 0 })));",
    "    window.history.pushState({}, '', '/');",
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
      out.push({ predicate, test: rootTest(predicate) });
      continue;
    }
    const entity = model.entities.find(
      (candidate) => route !== null && route === '/' + candidate.plural,
    );
    if (entity) out.push({ predicate, test: screenTest(predicate, entity.plural) });
  }
  return out;
};

export const uiTestSource = (spec: ImplementationSpecV1): string => {
  const tests = assertableScreens(spec.dataModel, spec.predicates).map((entry) => entry.test);
  return [
    HEADER,
    "describe('generated UI', () => {",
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
