import type { AcceptancePredicate, ImplementationSpecV1 } from '../implementation-spec';
import { entityFor } from './tests-api';

const lit = (value: unknown): string => JSON.stringify(value);

/**
 * tests/ui.test.tsx. Only what the spec can assert without a browser: the app
 * renders, and each entity's screen reaches the API client. Navigation and form
 * submission need a real browser and are covered by the external qualifier, so
 * no ui-navigation or ui-form-submit test is emitted here.
 */
const HEADER = [
  '// @vitest-environment jsdom',
  "import { afterEach, describe, expect, it, vi } from 'vitest';",
  "import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';",
  "import App from '../src/App.tsx';",
  '',
  'const jsonResponse = (body: unknown): Response =>',
  "  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });",
  '',
  'const urlsOf = (spy: { mock: { calls: unknown[][] } }): string[] =>',
  '  spy.mock.calls.map((call) => String(call[0]));',
  '',
].join('\n');

const screenTest = (predicate: AcceptancePredicate, label: string, plural: string): string =>
  [
    '  it(' + lit('[' + predicate.id + '] ' + predicate.statement) + ', async () => {',
    '    const spy = vi.fn(async () => jsonResponse({ items: [], total: 0 }));',
    "    vi.stubGlobal('fetch', spy);",
    "    window.history.pushState({}, '', " + lit('/' + plural) + ');',
    '    render(<App />);',
    '    await waitFor(() => expect(urlsOf(spy).some((url) => url.includes(' +
      lit('/api/' + plural) +
      '))).toBe(true));',
    '  }, 60000);',
  ].join('\n');

export const uiTestSource = (spec: ImplementationSpecV1): string => {
  const screens = spec.predicates.filter((predicate) => predicate.kind === 'ui-screen');
  const tests = screens.map((predicate) => {
    const entity = entityFor(spec.dataModel, predicate.target);
    if (!entity) {
      return [
        '  it(' + lit('[' + predicate.id + '] ' + predicate.statement) + ', () => {',
        '    throw new Error(' +
          lit('predicate target does not resolve to an entity: ' + predicate.target) +
          ');',
        '  });',
      ].join('\n');
    }
    return screenTest(predicate, entity.label, entity.plural);
  });
  return [
    HEADER,
    "describe('generated UI', () => {",
    '  afterEach(() => {',
    '    cleanup();',
    '    vi.unstubAllGlobals();',
    "    window.history.pushState({}, '', '/');",
    '  });',
    "  it('renders the application', () => {",
    "    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ items: [], total: 0 })));",
    '    const { container } = render(<App />);',
    '    expect(container.innerHTML.length).toBeGreaterThan(0);',
    '  });',
    ...tests,
    '});',
    '',
  ].join('\n');
};
