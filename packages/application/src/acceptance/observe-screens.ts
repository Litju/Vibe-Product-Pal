import type {
  AcceptancePredicate,
  ImplementationSpecV1,
  PredicateObservation,
} from '@vibeproductpal/domain';
import { APP_VIEWPORTS, type AppPageReport, type RunningAppBrowserPort } from '../app-browser';

interface NamedScreen {
  readonly predicate: AcceptancePredicate;
  readonly route: string;
  readonly name: string;
}

/** A screen or navigation predicate names a screen in quotes and ends with its address. */
const screenOf = (predicate: AcceptancePredicate): NamedScreen | null => {
  const route = / at (\/\S*?)\.?$/u.exec(predicate.statement)?.[1];
  const name = /"(.+)"/u.exec(predicate.statement)?.[1];
  return route === undefined || name === undefined
    ? null
    : { predicate, route: route.length > 1 ? route.replace(/[/]+$/u, '') : route, name };
};

/** What tells a person which screen this is: the page title or one of its headings. */
const shows = (page: AppPageReport, name: string): boolean => {
  const wanted = name.trim().toLowerCase();
  const headings = page.outline.split('\n').filter((line) => /^\s*heading\b/u.test(line));
  return [page.title, ...headings].some((text) => text.toLowerCase().includes(wanted));
};
const pathOnly = (path: string): string => path.split(/[?#]/u)[0]!.replace(/(?<=.)[/]+$/u, '');

/**
 * Looks at every planned screen at its own address, and follows a link to it. The page is read
 * by the host's browser; what the app says about itself is only compared, never believed.
 * A link under another name than the screen's is not a failure, only something not observed.
 */
export const observeScreens = async (input: {
  readonly spec: ImplementationSpecV1;
  readonly url: string;
  readonly browser: RunningAppBrowserPort;
}): Promise<readonly PredicateObservation[]> => {
  const { spec, url, browser } = input;
  const named = (kind: AcceptancePredicate['kind']) =>
    spec.predicates.flatMap((predicate) =>
      predicate.kind === kind ? (screenOf(predicate) ?? []) : [],
    );
  const screens = named('ui-screen');
  const observations: PredicateObservation[] = [];
  const observe = async (
    { predicate }: NamedScreen,
    look: () => Promise<Omit<PredicateObservation, 'predicateId'>>,
  ) => {
    let seen: Omit<PredicateObservation, 'predicateId'>;
    try {
      seen = await look();
    } catch (caught) {
      const why = caught instanceof Error ? caught.message : 'The browser did not answer.';
      seen = { status: 'not-observed', detail: why };
    }
    observations.push({ predicateId: predicate.id, ...seen });
  };
  const visit = (path: string, link?: string) =>
    browser.visit({
      origin: url,
      path,
      viewport: APP_VIEWPORTS[1280],
      steps:
        link === undefined
          ? []
          : [{ action: 'click', target: { role: 'link', name: link, nth: 1 } }],
      screenshot: false,
    });
  const judge = (page: AppPageReport, { route, name }: NamedScreen, how: string) => {
    if (page.httpStatus !== null && page.httpStatus !== 200)
      return { status: 'failed' as const, detail: `${route} answered ${page.httpStatus}.` };
    if (pathOnly(page.path) !== route)
      return { status: 'failed' as const, detail: `${how} led to ${pathOnly(page.path)}.` };
    return shows(page, name)
      ? { status: 'proved' as const, detail: `${how} shows "${name}".` }
      : { status: 'failed' as const, detail: `${route} names no screen "${name}".` };
  };

  const outlines = new Map<string, string>();
  for (const screen of screens)
    await observe(screen, async () => {
      const { page } = await visit(screen.route);
      const seen = judge(page, screen, screen.route);
      const twin = outlines.get(page.outline);
      outlines.set(page.outline, screen.route);
      return seen.status === 'proved' && twin !== undefined && twin !== screen.route
        ? { status: 'failed', detail: `${screen.route} shows exactly what ${twin} shows.` }
        : seen;
    });
  for (const screen of named('ui-navigation'))
    await observe(screen, async () => {
      const from = screen.route === '/' ? screens.find(({ route }) => route !== '/')?.route : '/';
      if (from === undefined) {
        const { page } = await visit('/');
        return judge(page, screen, 'Opening the app');
      }
      const { steps, page } = await visit(from, screen.name);
      return steps[0]?.ok === true
        ? judge(page, screen, `The link on ${from}`)
        : { status: 'not-observed', detail: steps[0]?.detail ?? 'No link was tried.' };
    });
  return observations;
};
