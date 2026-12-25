import { randomBytes } from 'node:crypto';
import type {
  AcceptancePredicate,
  DesignSceneArtifactV1,
  ImplementationSpecV1,
  PredicateObservation,
  SystemEntity,
} from '@vibeproductpal/domain';
import {
  APP_FIELD_ROLES,
  APP_VIEWPORTS,
  type AppBrowserStep,
  type AppPageReport,
  type RunningAppBrowserPort,
} from '../app-browser';
import { FormEntries, type AcceptanceClient, type FormEntry } from './form-entries.mjs';
import {
  FURTHER_ROWS,
  holdsText,
  isFallback,
  listingsOf,
  unplannedAddress,
} from './screen-evidence.mjs';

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
/** Lists that are paged further than this are not searched to the end. */
const MAX_PAGES = 6;
/** What a form for changing a row is called, and one for adding a row. */
const CHANGES = /\b(?:edit|update|change|modify|rename)\b/iu;
const ADDS = /\b(?:new|add|create)\b/iu;
/** Buttons next to a form that do not send it. */
const NOT_SENDING = /^(?:cancel|reset|clear|close|(?:go )?back|delete|discard|remove)\b/iu;

/** A page with more forms than this for the same fields is not tried to the end. */
const MAX_FORMS = 3;

type Seen = Omit<PredicateObservation, 'predicateId'>;
type Steps = readonly AppBrowserStep[];
interface FormSteps {
  readonly steps: Steps;
  /** The button that was taken for the one that sends the form. */
  readonly button: string;
  /** False when the form has other buttons that could be the one. */
  readonly certain: boolean;
  /** Higher when its name says that it changes a row, lower when it says that it adds one. */
  readonly rank: number;
}

const elementsOf = (outline: string) =>
  outline.split('\n').flatMap((line) => {
    const found = ELEMENT.exec(line);
    return found === null
      ? []
      : [{ depth: found[1]!.length, role: found[2]!, name: found[3] ?? '', line }];
  });

/** What a page shows of its rows: a choice of a list is not a row, though it can name one. */
const rowsShownIn = (outline: string): string =>
  elementsOf(outline)
    .filter(({ role }) => !['option', 'combobox', 'listbox', 'menulistpopup'].includes(role))
    .map(({ line }) => line)
    .join('\n');

/** The control that turns to further rows, when the page has one that works. */
const furtherRows = (outline: string): AppBrowserStep | null => {
  const elements = elementsOf(outline);
  const at = elements.findIndex(
    ({ role, name, line }) =>
      (role === 'button' || role === 'link') &&
      FURTHER_ROWS.test(name) &&
      !/\([^()]*\bdisabled\b[^()]*\)$/u.test(line),
  );
  if (at < 0) return null;
  const { role, name } = elements[at]!;
  const nth = elements.slice(0, at + 1).filter((one) => one.role === role && one.name === name);
  return { action: 'click', target: { role, name, nth: nth.length } };
};

/**
 * The steps with which a person fills in and sends each form that has all these fields.
 */
const stepsForForms = (outline: string, entries: readonly FormEntry[]): readonly FormSteps[] => {
  const elements = elementsOf(outline);
  // A field can hold elements of its own: a date field has a button that opens its calendar.
  const partOfField = new Set<number>();
  elements.forEach(({ role, depth }, at) => {
    if (!APP_FIELD_ROLES.has(role)) return;
    for (let inside = at + 1; (elements[inside]?.depth ?? 0) > depth; inside += 1)
      partOfField.add(inside);
  });
  /** Which one of several elements with the same name it is, counted over the whole page. */
  const nth = (at: number, same: (element: (typeof elements)[number]) => boolean) =>
    elements.slice(0, at + 1).filter(same).length;
  const forms = elements.flatMap(({ role, depth }, start) => {
    if (role !== 'form') return [];
    const after = elements.slice(start + 1).findIndex((element) => element.depth <= depth);
    return [{ start: start + 1, end: after < 0 ? elements.length : start + 1 + after }];
  });
  const complete: FormSteps[] = [];
  // A form without a name of its own is not announced as one, so the whole page is tried last.
  for (const { start, end } of [...forms, { start: 0, end: elements.length }]) {
    if (start === 0 && complete.length > 0) break;
    const steps: AppBrowserStep[] = [];
    let last = start;
    let whole = true;
    for (const { label, required, choose, value } of entries) {
      const at = elements.findIndex(
        ({ role, name }, index) =>
          index >= start &&
          index < end &&
          CONTROLS.has(role) &&
          !partOfField.has(index) &&
          plainLabel(name).toLowerCase() === label.toLowerCase(),
      );
      if (at < 0) {
        whole &&= !required;
        continue;
      }
      last = Math.max(last, at);
      const { name } = elements[at]!;
      const target = {
        label: name,
        nth: nth(at, (element) => APP_FIELD_ROLES.has(element.role) && element.name === name),
      };
      steps.push(
        choose ? { action: 'select', target, option: value } : { action: 'fill', target, value },
      );
    }
    const buttons = elements.flatMap(({ role, name }, index) =>
      index >= start &&
      index < end &&
      role === 'button' &&
      name !== '' &&
      !partOfField.has(index) &&
      !NOT_SENDING.test(name)
        ? [index]
        : [],
    );
    const button = buttons.find((index) => index > last);
    if (!whole || steps.length === 0 || button === undefined) continue;
    const { name } = elements[button]!;
    const called = `${elements[start - 1]?.role === 'form' ? elements[start - 1]!.name : ''} ${name}`;
    complete.push({
      rank: Number(CHANGES.test(called)) - Number(ADDS.test(called)),
      button: name,
      certain: buttons.length === 1,
      steps: [
        ...steps,
        {
          action: 'click',
          target: {
            role: 'button',
            name,
            nth: nth(button, (element) => element.role === 'button' && element.name === name),
          },
        },
      ],
    });
  }
  return complete;
};

/**
 * Looks at every planned screen at its own address, follows a link to it, and fills in the forms. The page is read
 * by the host's browser; what the app says about itself is only compared, never believed.
 * A link under another name than the screen's is not a failure, only something not observed.
 * What a form saved is read back over HTTP, not from the page. A form fails only for what the app was
 * seen to do: when the rows cannot be read, or the wrong button may have been used, it is not observed.
 * A saved row also has to appear on a screen whose design lists it by a text that was entered.
 */
export const observeScreens = async (input: {
  readonly spec: ImplementationSpecV1;
  readonly url: string;
  readonly browser: RunningAppBrowserPort;
  /** The approved design the plan was made from. It says which screen lists what. */
  readonly design?: Pick<DesignSceneArtifactV1, 'screens' | 'nodes'>;
  /** For an app with sign-in: an account to type into its own sign-in form. */
  readonly account?: {
    readonly email: string;
    readonly password: string;
    readonly client: AcceptanceClient;
  };
  /** How long a form that was sent may take to save. */
  readonly saveWithinMs?: number;
  /** No visit begins after this moment, in milliseconds since 1970. */
  readonly until?: number;
}): Promise<readonly PredicateObservation[]> => {
  const {
    spec,
    url,
    browser,
    design,
    account,
    saveWithinMs = SAVE_WITHIN_MS,
    until = Infinity,
  } = input;
  const named = (kind: AcceptancePredicate['kind']) =>
    spec.predicates.flatMap((predicate) =>
      predicate.kind === kind ? (screenOf(predicate) ?? []) : [],
    );
  const screens = named('ui-screen');
  const observations: PredicateObservation[] = [];
  const observe = async (
    { predicate }: Pick<NamedScreen, 'predicate'>,
    find: () => Promise<Seen>,
  ) => {
    let seen: Seen;
    try {
      seen = await find();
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
    if (Date.now() > until) throw new Error('The time for this check ran out.');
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
  // Looking changes nothing, so a page that did not answer in time is opened once more.
  const look = async (path: string) => (await visit(path).catch(() => visit(path))).page;
  const token = `x${randomBytes(3).toString('hex')}`;
  const unplanned = new Map<string, AppPageReport>();
  /** What the app shows at an address like this one that nobody planned. */
  const beside = async (path: string) => {
    const known = unplanned.get(path) ?? (await look(path));
    unplanned.set(path, known);
    return known;
  };
  const judge = async (page: AppPageReport, { route, name }: NamedScreen, how: string) => {
    if (page.httpStatus !== null && page.httpStatus !== 200)
      return { status: 'failed' as const, detail: `${route} answered ${page.httpStatus}.` };
    if (pathOnly(page.path) !== route)
      return { status: 'failed' as const, detail: `${how} led to ${pathOnly(page.path)}.` };
    if (!shows(page, name))
      return { status: 'failed' as const, detail: `${route} names no screen "${name}".` };
    // A fallback can repeat the address, and so say the name of a screen that does not exist.
    const other = unplannedAddress(route, token);
    if (other !== null) {
      const fallback = await beside(other);
      if (isFallback({ path: route, text: page.outline }, { path: other, text: fallback.outline }))
        return page.outlineTruncated
          ? {
              status: 'not-observed' as const,
              detail: `${route} is too long to tell from an address nobody planned.`,
            }
          : {
              status: 'failed' as const,
              detail: `${route} shows only what the app shows for any address, such as ${other}.`,
            };
    }
    return { status: 'proved' as const, detail: `${how} shows "${name}".` };
  };
  /** Whether a screen shows one of the texts. Null when its rows go on after what was looked at. */
  const lists = async (route: string, texts: readonly string[]): Promise<boolean | null> => {
    const turns: AppBrowserStep[] = [];
    let again = true;
    for (;;) {
      const { page, steps } = await visit(route, turns);
      if (steps.some(({ ok }) => !ok)) return null;
      const shown = rowsShownIn(page.outline);
      if (texts.some((text) => holdsText(shown, text))) return true;
      const further = furtherRows(page.outline);
      if (page.outlineTruncated) return null;
      if (further === null) {
        // A list that was still loading gets a second look.
        if (!again) return false;
        again = false;
        continue;
      }
      if (turns.length >= MAX_PAGES) return null;
      turns.push(further);
    }
  };

  const outlines = new Map<string, string>();
  for (const screen of screens)
    await observe(screen, async () => {
      const page = await look(screen.route);
      const seen = await judge(page, screen, screen.route);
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
  const unseen = (detail: string) => ({ status: 'not-observed' as const, detail });
  const entries = new FormEntries({
    url,
    entities,
    ...(account === undefined ? {} : { client: account.client }),
  });
  /** Null when the form turned out to change a row: taking it was the evaluator's mistake. */
  const tryForm = async (
    entity: SystemEntity,
    values: readonly FormEntry[],
    found: FormSteps & { readonly route: string },
  ): Promise<Seen | null> => {
    const before = await entries.rows(entity);
    if (before === null) return unseen(`The rows of ${entity.label} cannot all be listed.`);
    const known = new Set(before.map(({ id }) => id));
    const { steps, page } = await visit(found.route, found.steps);
    const stopped = steps.find(({ ok }) => !ok);
    if (stopped !== undefined) return unseen(`The form was not filled in: ${stopped.detail}`);
    /** Null when the rows could not be read, which says nothing about what was saved. */
    const newRows = async () => {
      const rows = await entries.rows(entity).catch(() => null);
      return rows?.filter(({ id }) => !known.has(id)) ?? null;
    };
    const sent = steps.at(-1)?.sent ?? [];
    const changed = sent.length > 0 && sent.every((line) => /^(?:PATCH|PUT) /u.test(line));
    // A busy computer answers late. The app may still be saving when the visit has ended.
    const until = Date.now() + (changed ? 0 : saveWithinMs);
    let added = await newRows();
    while ((added === null || added.length === 0) && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      added = await newRows();
    }
    if (added === null)
      return unseen(
        `The rows of ${entity.label} could not be read back, so what the form saved is not known.`,
      );
    if (added.length === 0 && changed) return null;
    const pressed = `"${found.button}"`;
    if (added.length === 0 && sent.length === 0 && !found.certain)
      return unseen(
        `${pressed} on ${found.route} sent nothing. The form has other buttons, so it may not be the one that saves.`,
      );
    const said = page.outline
      .split(LINES)
      .filter((line) => ANNOUNCED.test(line))
      .map((line) => line.trim());
    const why = [...sent.slice(0, 2), ...said.slice(0, 3)].join('; ');
    if (added.length !== 1)
      return {
        status: 'failed',
        detail: `${sent.length === 0 ? `${pressed} on ${found.route} sent nothing` : `The form on ${found.route} was sent`} and ${added.length === 0 ? 'nothing was' : `${added.length} rows were`} saved.${why === '' ? '' : ` Seen: ${why}`}`,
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
    const entered = values.filter(({ label }) => used.has(label.toLowerCase()));
    const wrong = entered.filter(({ name, holds }) => !holds(added[0]![name]));
    if (wrong.length > 0)
      return {
        status: 'failed',
        detail: `The form on ${found.route} did not save what was entered in ${wrong.map(({ label }) => label).join(', ')}.`,
      };
    const saved = `The form on ${found.route} saved what was entered`;
    const texts = new Set(
      entity.fields.filter(({ type }) => type === 'text').map(({ name }) => name),
    );
    const listings = listingsOf(design, entity, spec.dataModel.access)
      .map(({ route, fields }) => ({
        route,
        texts: entered
          .filter(({ name }) => texts.has(name) && fields.includes(name))
          .map(({ value }) => value),
      }))
      .filter(
        (listing) =>
          listing.texts.length > 0 && screens.some(({ route }) => route === listing.route),
      );
    if (listings.length === 0)
      return {
        status: 'proved',
        detail: `${saved}. No planned screen lists a text of it, so only the saving was looked at.`,
      };
    let unsure = false;
    for (const listing of listings) {
      const listed = await lists(listing.route, listing.texts).catch(() => null);
      if (listed === true)
        return { status: 'proved', detail: `${saved}, and ${listing.route} lists it.` };
      unsure ||= listed === null;
    }
    const where = listings.map(({ route }) => route).join(' and ');
    return unsure
      ? unseen(`${saved}, but not all rows of ${where} could be looked at.`)
      : { status: 'failed', detail: `${saved}, but ${where} should list it and does not.` };
  };
  for (const predicate of forms)
    await observe({ predicate }, async () => {
      const entity = entities.find(({ name }) => name === predicate.target.split('.')[0]);
      if (entity === undefined) return unseen('The plan names no such data.');
      const values = await entries.entriesFor(entity);
      // A form may be on any screen: the plan says it exists, not where. One that is named for
      // changing a row is tried last.
      const found = [...outlines]
        .flatMap(([outline, route]) =>
          stepsForForms(outline, values).map((form) => ({ route, ...form })),
        )
        .sort((left, right) => left.rank - right.rank);
      if (found.length === 0)
        return unseen(
          `No planned screen shows a form with every required field of ${entity.label}.`,
        );
      let seen: Seen = unseen('No form was tried.');
      for (const form of found.slice(0, MAX_FORMS)) {
        const tried = await tryForm(entity, values, form);
        seen = tried ?? unseen(`The form on ${form.route} changes a row and adds none.`);
        if (tried !== null) break;
      }
      return seen;
    });
  return observations;
};
