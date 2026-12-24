import type {
  AcceptancePredicate,
  ImplementationSpecV1,
  PredicateObservation,
} from '@vibeproductpal/domain';
import {
  APP_VIEWPORTS,
  type AppBrowserStep,
  type AppPageReport,
  type RunningAppBrowserPort,
} from '../app-browser';
import { FormEntries, type AcceptanceClient, type FormEntry } from './form-entries.mjs';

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

/** One element of a page outline, as the browser writes it. */
const ELEMENT = /^( *)([a-z]+)(?: "(.*?)")?(?: = "| \(|$)/u;
/** Marks of a required field that belong to its label on the page, not in the plan. */
const plainLabel = (text: string) => text.replace(/\s*(?:\(required\)|\*)\s*$/iu, '').trim();
const CONTROLS = new Set([
  'textbox',
  'searchbox',
  'spinbutton',
  'combobox',
  'listbox',
  'date',
  'datetime',
]);
/** What a page tells somebody after a form was sent. */
const ANNOUNCED = /^\s*(?:alert|status|text)\b/u;
const LINES = /\n/u;
const SAVE_WITHIN_MS = 15_000;
/** Buttons next to a form that do not send it. */
const NOT_SENDING = /cancel|reset|clear|close|back|delete|remove/iu;

type Steps = readonly AppBrowserStep[];

/** The steps with which a person fills in and sends the form that has all these fields. */
const stepsForForm = (outline: string, entries: readonly FormEntry[]): Steps | null => {
  const elements = outline.split('\n').flatMap((line) => {
    const found = ELEMENT.exec(line);
    return found === null
      ? []
      : [{ depth: found[1]!.length, role: found[2]!, name: found[3] ?? '' }];
  });
  /** Which one of several elements with the same name it is, counted over the whole page. */
  const nth = (at: number, same: (element: (typeof elements)[number]) => boolean) =>
    elements.slice(0, at + 1).filter(same).length;
  const forms = elements.flatMap(({ role, depth }, start) => {
    if (role !== 'form') return [];
    const after = elements.slice(start + 1).findIndex((element) => element.depth <= depth);
    return [{ start: start + 1, end: after < 0 ? elements.length : start + 1 + after }];
  });
  // A form without a name of its own is not announced as one, so the whole page is tried last.
  for (const { start, end } of [...forms, { start: 0, end: elements.length }]) {
    const steps: AppBrowserStep[] = [];
    let last = start;
    let complete = true;
    for (const { label, required, choose, value } of entries) {
      const at = elements.findIndex(
        ({ role, name }, index) =>
          index >= start &&
          index < end &&
          CONTROLS.has(role) &&
          plainLabel(name).toLowerCase() === label.toLowerCase(),
      );
      if (at < 0) {
        complete &&= !required;
        continue;
      }
      last = Math.max(last, at);
      const { name } = elements[at]!;
      const target = {
        label: name,
        nth: nth(at, (element) => CONTROLS.has(element.role) && element.name === name),
      };
      steps.push(
        choose ? { action: 'select', target, option: value } : { action: 'fill', target, value },
      );
    }
    const button = elements.findIndex(
      ({ role, name }, index) =>
        index > last && index < end && role === 'button' && name !== '' && !NOT_SENDING.test(name),
    );
    if (!complete || steps.length === 0 || button < 0) continue;
    const { name } = elements[button]!;
    return [
      ...steps,
      {
        action: 'click',
        target: {
          role: 'button',
          name,
          nth: nth(button, (element) => element.role === 'button' && element.name === name),
        },
      },
    ];
  }
  return null;
};

/**
 * Looks at every planned screen at its own address, follows a link to it, and fills in the forms. The page is read
 * by the host's browser; what the app says about itself is only compared, never believed.
 * A link under another name than the screen's is not a failure, only something not observed.
 * What a form saved is read back over HTTP, not from the page.
 */
export const observeScreens = async (input: {
  readonly spec: ImplementationSpecV1;
  readonly url: string;
  readonly browser: RunningAppBrowserPort;
  /** For an app with sign-in: an account to type into its own sign-in form. */
  readonly account?: {
    readonly email: string;
    readonly password: string;
    readonly client: AcceptanceClient;
  };
  /** How long a form that was sent may take to save. */
  readonly saveWithinMs?: number;
}): Promise<readonly PredicateObservation[]> => {
  const { spec, url, browser, account, saveWithinMs = SAVE_WITHIN_MS } = input;
  const named = (kind: AcceptancePredicate['kind']) =>
    spec.predicates.flatMap((predicate) =>
      predicate.kind === kind ? (screenOf(predicate) ?? []) : [],
    );
  const screens = named('ui-screen');
  const observations: PredicateObservation[] = [];
  const observe = async (
    { predicate }: Pick<NamedScreen, 'predicate'>,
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
  /** Every visit is a new browser profile, so each one signs in like a person would. */
  const signIn: readonly AppBrowserStep[] =
    account === undefined
      ? []
      : [
          { action: 'fill', target: { label: 'Email' }, value: account.email },
          { action: 'fill', target: { label: 'Password' }, value: account.password },
          { action: 'click', target: { role: 'button', name: 'Sign in' } },
        ];
  const visit = async (path: string, then: Steps = []) => {
    const report = await browser.visit({
      origin: url,
      path: account === undefined ? path : '/',
      viewport: APP_VIEWPORTS[1280],
      steps: [
        ...signIn,
        ...(account === undefined ? [] : [{ action: 'navigate' as const, path }]),
        ...then,
      ],
      screenshot: false,
    });
    const stopped = report.steps.slice(0, report.steps.length - then.length).find(({ ok }) => !ok);
    if (stopped !== undefined) throw new Error(`Not reached: ${stopped.detail}`);
    return report;
  };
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
      // Looking changes nothing, so a page that did not answer in time is opened once more.
      const { page } = await visit(screen.route).catch(() => visit(screen.route));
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
      const { steps, page } = await visit(from, [
        { action: 'click', target: { role: 'link', name: screen.name, nth: 1 } },
      ]);
      const clicked = steps.at(-1);
      return clicked?.ok === true
        ? judge(page, screen, `The link on ${from}`)
        : { status: 'not-observed', detail: clicked?.detail ?? 'No link was tried.' };
    });

  const forms = spec.predicates.filter(({ kind }) => kind === 'ui-form-submit');
  if (forms.length === 0) return observations;
  const { entities } = spec.dataModel;
  const entries = new FormEntries({
    url,
    entities,
    ...(account === undefined ? {} : { client: account.client }),
  });
  for (const predicate of forms)
    await observe({ predicate }, async () => {
      const unseen = (detail: string) => ({ status: 'not-observed' as const, detail });
      const entity = entities.find(({ name }) => name === predicate.target.split('.')[0]);
      if (entity === undefined) return unseen('The plan names no such data.');
      const values = await entries.entriesFor(entity);
      // A form may be on any screen: the plan says it exists, not where.
      const found = [...outlines].flatMap(([outline, route]) => {
        const steps = stepsForForm(outline, values);
        return steps === null ? [] : [{ route, steps }];
      })[0];
      if (found === undefined)
        return unseen(
          `No planned screen shows a form with every required field of ${entity.label}.`,
        );
      const before = await entries.rows(entity);
      if (before === null) return unseen(`The rows of ${entity.label} cannot all be listed.`);
      const known = new Set(before.map(({ id }) => id));
      const { steps, page } = await visit(found.route, found.steps);
      const stopped = steps.find(({ ok }) => !ok);
      if (stopped !== undefined) return unseen(`The form was not filled in: ${stopped.detail}`);
      const newRows = async () =>
        (await entries.rows(entity))?.filter(({ id }) => !known.has(id)) ?? [];
      // A busy computer answers late. The app may still be saving when the visit has ended.
      const until = Date.now() + saveWithinMs;
      let added = await newRows();
      while (added.length === 0 && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        added = await newRows();
      }
      const said = page.outline
        .split(LINES)
        .filter((line) => ANNOUNCED.test(line))
        .map((line) => line.trim());
      const why = [...page.failedRequests.slice(0, 1), ...said.slice(0, 3)].join('; ');
      if (added.length !== 1)
        return {
          status: 'failed',
          detail: `The form on ${found.route} was sent and ${added.length === 0 ? 'nothing was' : `${added.length} rows were`} saved.${why === '' ? '' : ` The page says: ${why}`}`,
        };
      const used = new Set(
        found.steps.flatMap((step) =>
          step.action === 'fill' || step.action === 'select'
            ? 'label' in step.target
              ? [plainLabel(step.target.label).toLowerCase()]
              : []
            : [],
        ),
      );
      const wrong = values.filter(
        ({ name, label, holds }) => used.has(label.toLowerCase()) && !holds(added[0]![name]),
      );
      return wrong.length === 0
        ? { status: 'proved', detail: `The form on ${found.route} saved what was entered.` }
        : {
            status: 'failed',
            detail: `The form on ${found.route} did not save what was entered in ${wrong.map(({ label }) => label).join(', ')}.`,
          };
    });
  return observations;
};
