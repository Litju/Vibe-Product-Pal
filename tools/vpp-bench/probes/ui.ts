/**
 * Checks of the page, made the way a person would: follow a link, fill in labelled fields, press
 * the button, read what is there. What really happened is then read from the API, never from the
 * page alone. Links, labels and choices are found by meaning, so no design is asked for.
 */
import { readFileSync } from 'node:fs';
import type { Browser, ElementHandle, HTTPRequest, Page } from 'puppeteer-core';
import { PAGE_TERMS } from './terms.ts';
import {
  Broken,
  type CheckResult,
  type FieldMeaning,
  instant,
  type Json,
  need,
  NotMet,
  ownAnswerMs,
  type Row,
  type Rule,
  words,
  type World,
} from './api.ts';

type Handle = ElementHandle<Element>;
interface Option {
  readonly value: string;
  readonly text: string;
  /** A radio button is an element of its own, a line in a list is not. */
  readonly handle?: Handle;
}
interface Control {
  readonly handle: Handle;
  readonly kind: 'input' | 'select' | 'textarea' | 'radio';
  readonly type: string;
  readonly label: string;
  /** What stands above a group of controls. */
  readonly group: string;
  readonly form: number;
  readonly unfilled: boolean;
  readonly options: readonly Option[];
}
/** Which controls stand for which field. A moment may have two: its day and its time. */
interface Form {
  readonly form: number;
  readonly fields: Readonly<Record<string, readonly Control[]>>;
  readonly rest: readonly Control[];
  /** What had to be pressed to see it. */
  readonly opener?: string;
}

const slow = async (error: unknown): Promise<never> => {
  if ((await ownAnswerMs()) > 2000)
    throw new Broken('this computer is too slow to judge a page on', { cause: error });
  throw new NotMet(
    `the page did not load (${error instanceof Error ? error.message.slice(0, 80) : 'error'})`,
  );
};
/** The browser waited for the page and gave up. */
const isHung = (error: unknown): boolean =>
  error instanceof Error && /timed out/u.test(error.message);
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const plain = (text: string): string => text.replace(/(\d)[, \u00A0\u202F](?=\d{3}(?!\d))/gu, '$1');

type Question =
  | { readonly ask: 'text'; readonly without?: string; readonly only?: string }
  | { readonly ask: 'blocks'; readonly name: string; readonly others: readonly string[] }
  | {
      readonly ask: 'beside';
      readonly label: string;
      readonly number: string;
      readonly others: readonly string[];
      readonly records: readonly string[];
    };
/**
 * Runs in the page and reads what a person can see. Pieces of one line are parted by a mark, so
 * that a name of which a part is set in bold is still one name.
 */
const readPage = (question: Question): string[] => {
  const MARK = '\u0001';
  const lineOf = new Map<Element, Element>();
  const line = (node: Element): Element => {
    const known = lineOf.get(node);
    if (known !== undefined) return known;
    const above = node.parentElement;
    const inline = /^(?:inline|contents)$/u.test(getComputedStyle(node).display);
    const found: Element = inline && above !== null ? line(above) : node;
    lineOf.set(node, found);
    return found;
  };
  const textOf = (root: Element, without = ''): string => {
    const skip = `select, datalist, script, style, template, noscript${without}`;
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let out = '';
    let last: Element | undefined;
    while (walk.nextNode()) {
      const parent = walk.currentNode.parentElement;
      const text = (walk.currentNode.textContent ?? '').replace(/\s+/gu, ' ');
      if (parent === null || parent.closest(skip) !== null) continue;
      if (text === ' ') {
        if (last === line(parent)) out += ' ';
        continue;
      }
      if (!parent.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      if (last !== undefined) out += last === line(parent) ? MARK : '\n';
      out += text;
      last = line(parent);
    }
    return out;
  };
  if (question.ask === 'text' && question.only !== undefined)
    return [
      ...new Set(
        [...document.querySelectorAll(question.only)].flatMap((node) => textOf(node).split('\n')),
      ),
    ];
  if (question.ask === 'text')
    return [textOf(document.body, question.without === undefined ? '' : `, ${question.without}`)];

  const deepest = (fits: (text: string) => boolean): Element[] => {
    const inside = [...document.querySelectorAll('body *')].filter(
      (node) =>
        fits(node.textContent ?? '') &&
        node.closest('select, datalist, script, style, nav') === null &&
        node.checkVisibility(),
    );
    const holders = new Set<Element | null>(inside.map((node) => node.parentElement));
    return inside.filter((node) => !holders.has(node));
  };
  /** As far up as nothing that is about something else is in it. */
  const widest = (from: Element, foreign: (text: string) => boolean): Element => {
    let block = from;
    while (
      block.parentElement !== null &&
      block.parentElement !== document.body &&
      !foreign(block.parentElement.textContent ?? '')
    )
      block = block.parentElement;
    return block;
  };
  if (question.ask === 'blocks') {
    const { name, others } = question;
    const blocks = deepest((text) => text.includes(name)).map((node) =>
      widest(node, (text) => others.some((other) => text.includes(other))),
    );
    return [...new Set(blocks)].map((block) => textOf(block));
  }

  // Where the number of a group stands: with its name, in its column, or in the box before or after.
  const starts = (text: string, word: string): boolean => {
    for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1))
      if (at === 0 || !/\p{L}/u.test(text[at - 1]!)) return true;
    return false;
  };
  const has = (text: string, word: string): boolean =>
    starts(text.toLowerCase(), word.toLowerCase());
  const foreign = (text: string): boolean =>
    question.others.some((other) => has(text, other)) ||
    question.records.some((record) => text.includes(record));
  const number = new RegExp(question.number, 'u');
  const holds = (node: Element | null | undefined): boolean =>
    node !== null &&
    node !== undefined &&
    !foreign(node.textContent ?? '') &&
    number.test(
      textOf(node)
        .replaceAll(MARK, ' ')
        .replace(/(\d)[, \u00A0\u202F](?=\d{3}(?!\d))/gu, '$1'),
    );
  const places = new Set<string>();
  for (const node of deepest((text) => has(text, question.label))) {
    if (foreign(node.textContent ?? '')) {
      // Several groups in one sentence: each part of it speaks of one, before or after its number.
      for (const parts of [/;|\n|\.\s/u, /[;,]\s|\n|\.\s|\s(?:and|&|\||·|•)\s/u])
        for (const part of textOf(node).replaceAll(MARK, ' ').split(parts))
          if (has(part, question.label) && !foreign(part) && number.test(part))
            places.add('in its part of a sentence');
      continue;
    }
    const block = widest(node, foreign);
    if (holds(block)) places.add('with it');
    if (holds(block.nextElementSibling)) places.add('after it');
    if (holds(block.previousElementSibling)) places.add('before it');
    const cell = node.closest('td, th');
    const table = cell?.closest('table');
    if (cell !== null && table !== null && table !== undefined)
      for (const row of table.rows)
        if (!row.contains(cell) && holds(row.cells[(cell as HTMLTableCellElement).cellIndex]))
          places.add('in its column');
  }
  return [...places];
};

const ADDING = /\b(add|new|create|record|book|withdraw|plus)\b|\+/iu;
const LEAVE = /\b(?:delete|remove|reset|clear|sign ?out|log ?out|export|print|download)\b/iu;
const SAVING = /\b(save|add|create|book|submit|record|send|withdraw|ok|done|confirm)\b/iu;
const FURTHER =
  '^(?:(?:load|show|see|view) (?:more|older|next)|next|older|more)(?: (?:page|\\d+|[a-z-]+s))?\\s*[›»→>]*$|^[›»→>]$';
/** Tells which control stands for which field. The first one whose label fits is meant. */
const match = (
  meaning: Readonly<Record<string, FieldMeaning>>,
  all: readonly Control[],
): Readonly<Record<string, readonly Control[]>> => {
  const fields: Record<string, readonly Control[]> = {};
  const taken = (control: Control): boolean =>
    Object.values(fields).some((some) => some.includes(control));
  const isTime = (control: Control): boolean =>
    control.type === 'time' ||
    (control.kind === 'select' &&
      control.options.filter(({ text }) => /^\d\d?:\d\d\b/u.test(text)).length > 1);
  for (const side of ['label', 'group'] as const)
    for (const [key, field] of Object.entries(meaning)) {
      if (fields[key] !== undefined) continue;
      const fits = all.filter(
        (control) =>
          !taken(control) &&
          (side === 'label' || control.type === 'date' || isTime(control)) &&
          new RegExp(field.match, 'u').test(control[side]) &&
          !(field.not !== undefined && new RegExp(field.not, 'u').test(control[side])),
      );
      if (fits[0] === undefined) continue;
      const [day, time] = [fits.find(({ type }) => type === 'date'), fits.find(isTime)];
      if (field.kind !== 'moment') fields[key] = [fits[0]];
      else if (day !== undefined && time !== undefined) fields[key] = [day, time];
      else if (time === undefined) fields[key] = [fits[0]];
      else {
        // One day for both the start and the end.
        const shared = all.find(
          (control) =>
            control.type === 'date' &&
            Object.entries(fields).every(
              ([other, some]) => !some.includes(control) || meaning[other]!.kind === 'moment',
            ),
        );
        if (shared !== undefined) fields[key] = [shared, time];
      }
    }
  for (const [key, field] of Object.entries(meaning)) {
    if (fields[key] !== undefined || field.values === undefined) continue;
    const group = all.find(
      (control) =>
        control.kind === 'radio' &&
        !taken(control) &&
        Object.values(field.values!).every((value) =>
          control.options.some(({ text }) => new RegExp(value, 'u').test(words(text))),
        ),
    );
    if (group !== undefined) fields[key] = [group];
  }
  return fields;
};

export class Person {
  readonly world: World;
  readonly errors: string[] = [];
  /** What the page said of a list without records. After a failure that would be a wrong answer. */
  emptiness: string | undefined;
  /** What the browser's own message boxes said. */
  readonly boxes: string[] = [];
  private readonly browser: Browser;
  private current: Page | undefined;
  /** The links that lead from the first page to the lists. */
  private readonly menu = new Set<string>();
  private readonly loading = new Map<HTTPRequest, number>();

  constructor(browser: Browser, world: World) {
    this.browser = browser;
    this.world = world;
  }
  get page(): Page {
    if (this.current === undefined) throw new Broken('the browser has no page open');
    return this.current;
  }
  /** A new window, for the start and for when the old one can no longer be used. */
  async renew(): Promise<void> {
    // A page that hangs may never close, and nothing here depends on it.
    await Promise.race([this.current?.close().catch(() => undefined), sleep(5000)]);
    const page = await this.browser.newPage();
    this.current = page;
    this.loading.clear();
    const { access, people } = this.world;
    if (access?.kind === 'accounts')
      for (const [name, value] of Object.entries(people.as?.cookies ?? {}))
        await this.browser.setCookie({
          name,
          value,
          domain: new URL(this.world.base).hostname,
          path: '/',
          httpOnly: true,
          sameSite: 'Strict',
        });
    else if (access !== undefined) await page.setExtraHTTPHeaders(access.as);
    page.on('pageerror', (error) =>
      this.errors.push(error instanceof Error ? error.message : String(error)),
    );
    page.on('dialog', (dialog) => {
      this.boxes.push(dialog.message());
      void dialog.accept().catch(() => undefined);
    });
    page.on('request', (request) => {
      if (!['eventsource', 'websocket', 'ping'].includes(request.resourceType()))
        this.loading.set(request, Date.now());
    });
    page.on('requestfinished', (request) => this.loading.delete(request));
    page.on('requestfailed', (request) => this.loading.delete(request));
  }

  /** Text a person can see, without what is folded away inside a list of choices. */
  async text(without?: string): Promise<string> {
    const [raw] = await this.page.evaluate(readPage, {
      ask: 'text',
      ...(without === undefined ? {} : { without }),
    } as Question);
    return plain(raw!);
  }
  /** The lines a screen reader is told about without being asked: alerts, states and dialogs. */
  async announced(): Promise<string[]> {
    const only = '[role=alert], [role=status], [aria-live]:not([aria-live=off]), output';
    const lines = await this.page.evaluate(readPage, { ask: 'text', only } as Question);
    return Person.lines(plain(lines.join('\n')));
  }
  private static has(text: string, wanted: string): boolean {
    return (
      text.replaceAll('\u0001', '').includes(wanted) ||
      text.replaceAll('\u0001', ' ').replace(/ +/gu, ' ').includes(wanted)
    );
  }
  static lines(text: string): string[] {
    return text.split('\n').map((line) => line.replaceAll('\u0001', ' ').replace(/ +/gu, ' '));
  }

  /** Waits until nothing is loading and the page has stopped changing. */
  async settle(): Promise<void> {
    const deadline = Date.now() + 15_000;
    let before = '';
    let calm = 0;
    while (Date.now() < deadline && calm < 3) {
      await sleep(80);
      const now = await this.page
        .evaluate(() => document.body?.innerHTML ?? '')
        .catch((error: unknown) => {
          if (isHung(error)) throw error;
          return before + ' ';
        });
      // Something that is held open on purpose, such as a long poll, is not waited for.
      const busy = [...this.loading.values()].some((since) => Date.now() - since < 8000);
      calm = now === before && !busy ? calm + 1 : 0;
      before = now;
    }
  }
  async open(path = '/'): Promise<void> {
    this.loading.clear();
    await this.page
      .goto(new URL(path, this.world.base).href, { waitUntil: 'load', timeout: 30_000 })
      .catch(slow);
    await this.settle();
  }
  async reload(): Promise<void> {
    this.loading.clear();
    await this.page.reload({ waitUntil: 'load', timeout: 30_000 }).catch(slow);
    await this.settle();
  }
  async act(work: () => Promise<unknown>): Promise<void> {
    await work();
    await sleep(60);
    await this.settle();
  }
  async press(handle: Handle): Promise<void> {
    await this.act(() => handle.evaluate((node) => (node as HTMLElement).click()));
  }

  /** The app's own link to the list of one kind of record. */
  private async linkTo(concept: string): Promise<Handle | undefined> {
    const pattern = new RegExp(this.world.concepts[concept]!.path, 'u');
    const scored: { handle: Handle; score: number }[] = [];
    for (const handle of await this.page.$$('a[href], nav button, [role=tab], [role=link]')) {
      const seen = await handle.evaluate((node) => {
        const link = node instanceof HTMLAnchorElement ? node : undefined;
        return {
          text: node.textContent ?? '',
          href: node.getAttribute('href') ?? '',
          usable:
            node.checkVisibility() &&
            (link === undefined || (link.origin === location.origin && !link.download)),
          // The app's name often says what it keeps, and it links back to the first page.
          home:
            link !== undefined &&
            link.pathname === '/' &&
            link.search === '' &&
            ['', '#', '#/'].includes(link.hash),
        };
      });
      const [text, href] = [words(seen.text), words(seen.href)];
      if (!seen.usable || seen.home || !(pattern.test(text) || pattern.test(href))) continue;
      // Not a link that adds something or shows bare data, and rather the plainest of the others.
      scored.push({
        handle,
        score:
          (/\b(new|add|create|api|json|csv)\b/u.test(`${text} ${href}`) ? 1000 : 0) +
          // A real link is meant before a button or a tab that has the same word on it.
          (seen.href === '' ? 500 : 0) +
          text.length +
          href.length,
      });
    }
    return scored.sort((a, b) => a.score - b.score)[0]?.handle;
  }
  /** What a link leads to and says. */
  private static async sign(handle: Handle): Promise<string> {
    return await handle.evaluate(
      (node) => `${node.getAttribute('href') ?? ''} ${(node.textContent ?? '').trim()}`,
    );
  }
  /** From the first page to the list of one kind of record. */
  async list(concept: string): Promise<void> {
    await this.open('/');
    let link = await this.linkTo(concept);
    if (link === undefined) {
      const menu = await this.page.evaluateHandle(
        () =>
          [...document.querySelectorAll('button, summary, [role=button]')].find(
            (node) =>
              node.checkVisibility() &&
              /menu|navigation|☰|≡/iu.test(
                `${node.textContent ?? ''} ${node.getAttribute('aria-label') ?? ''}`,
              ),
          ) ?? null,
      );
      const handle = menu.asElement() as Handle | null;
      if (handle !== null) {
        await this.press(handle);
        link = await this.linkTo(concept);
      }
    }
    this.menu.clear();
    for (const each of Object.keys(this.world.concepts)) {
      const other = await this.linkTo(each);
      if (other !== undefined) this.menu.add(await Person.sign(other));
    }
    if (link !== undefined) await this.press(link);
  }

  /** Goes on to the next part of a long list, when there is one. */
  private async further(): Promise<boolean> {
    const before = await this.text();
    const next = await this.page.evaluateHandle((pattern) => {
      const wanted = new RegExp(pattern, 'iu');
      return (
        [...document.querySelectorAll('a[href], button, [role=button]')].find((node) => {
          const own = (node.textContent ?? '').replace(/\s+/gu, ' ').trim();
          return (
            node.checkVisibility() &&
            !(node as HTMLButtonElement).disabled &&
            node.getAttribute('aria-disabled') !== 'true' &&
            !node.hasAttribute('aria-haspopup') &&
            node.closest('tr, form') === null &&
            (wanted.test(own) || wanted.test(node.getAttribute('aria-label') ?? ''))
          );
        }) ?? null
      );
    }, FURTHER);
    const handle = next.asElement() as Handle | null;
    if (handle !== null) await this.press(handle);
    else {
      const long = await this.page.evaluate(() => {
        const { scrollHeight } = document.documentElement;
        if (scrollHeight <= innerHeight + 5) return false;
        scrollTo(0, scrollHeight);
        return true;
      });
      if (!long) return false;
      await sleep(150);
      if (this.loading.size > 0) await this.settle();
    }
    return (await this.text()) !== before;
  }
  /** What a list shows, in all its parts. It is left at the last one. */
  async parts(): Promise<{ readonly count: number; readonly has: (wanted: string) => boolean }> {
    const seen = new Set<string>();
    do {
      const text = await this.text();
      if (seen.has(text)) break;
      seen.add(text);
    } while (seen.size < 200 && (await this.further()));
    return {
      count: seen.size,
      has: (wanted) => [...seen].some((text) => Person.has(text, wanted)),
    };
  }
  async shows(wanted: string): Promise<boolean> {
    return Person.has(await this.text(), wanted);
  }
  /** Opens a list at the part that has one record. */
  async find(concept: string, name: string): Promise<boolean> {
    await this.list(concept);
    for (let part = 0; part < 200; part += 1) {
      if (await this.shows(name)) return true;
      if (!(await this.further())) return false;
    }
    return false;
  }

  async controls(): Promise<Control[]> {
    const out: Control[] = [];
    const radios = new Map<string, { first: Control; options: Option[] }>();
    for (const handle of await this.page.$$('input, select, textarea')) {
      const seen = await handle.evaluate((node) => {
        const input = node as HTMLInputElement;
        const named = (of: Element): string =>
          [
            of.getAttribute('aria-label') ?? '',
            ...(of.getAttribute('aria-labelledby') ?? '')
              .split(/\s+/u)
              .map((id) => document.getElementById(id)?.textContent ?? ''),
          ].join(' ');
        const labels = [...(input.labels ?? [])].map((label) =>
          [...label.childNodes]
            .filter((child) => !(child instanceof HTMLSelectElement))
            .map((child) => child.textContent ?? '')
            .join(' '),
        );
        const group = node.closest('fieldset, [role=radiogroup], [role=group]');
        return {
          kind: node.tagName.toLowerCase() as 'input' | 'select' | 'textarea',
          type: input.type,
          name: input.name,
          value: input.value,
          visible:
            !input.disabled &&
            // A radio button is often drawn by its label, with the real one hidden from sight.
            (node.checkVisibility() ||
              (input.type === 'radio' &&
                [...(input.labels ?? [])].some((label) => label.checkVisibility()))),
          label: [...labels, named(node)].join(' ').trim(),
          group:
            group === null
              ? ''
              : `${group.querySelector('legend')?.textContent ?? ''} ${named(group)}`.trim(),
          unfilled:
            input.required && (input.type === 'checkbox' ? !input.checked : input.value === ''),
          form: [...document.forms].indexOf(input.form as HTMLFormElement),
          options:
            node instanceof HTMLSelectElement
              ? [...node.options].map((option) => ({ value: option.value, text: option.text }))
              : [],
        };
      });
      if (!seen.visible || seen.type === 'hidden') continue;
      const { name, value, visible: _visible, ...rest } = seen;
      const control = { handle, ...rest, label: words(seen.label), group: words(seen.group) };
      if (seen.type !== 'radio') {
        out.push(control);
        continue;
      }
      const id = `${seen.form} ${name}`;
      const known = radios.get(id);
      const option = { value, text: seen.label, handle };
      if (known !== undefined) {
        known.options.push(option);
        continue;
      }
      const options = [option];
      const first: Control = { ...control, kind: 'radio', label: control.group, options };
      radios.set(id, { first, options });
      out.push(first);
    }
    return out;
  }

  /** The form with a field for each thing a record needs, when it can be seen. */
  private async visibleForm(concept: string): Promise<Form | { readonly missing: string[] }> {
    const meaning = this.world.concepts[concept]!.fields;
    const required = Object.keys(meaning).filter((key) => meaning[key]!.optional !== true);
    const all = await this.controls();
    let missing = required;
    for (const form of new Set(all.map((control) => control.form))) {
      const own = all.filter((control) => control.form === form);
      const fields = match(meaning, own);
      const left = required.filter((key) => fields[key] === undefined);
      if (left.length === 0)
        return {
          form,
          fields,
          rest: own.filter(
            (control) => !Object.values(fields).some((some) => some.includes(control)),
          ),
        };
      if (left.length < missing.length) missing = left;
    }
    return { missing };
  }
  /** The labelled fields one adds a record with, opening the form first when it is not on the page. */
  async form(concept: string): Promise<Form> {
    const here = await this.visibleForm(concept);
    if ('form' in here) return here;
    let { missing } = here;
    const path = new RegExp(this.world.concepts[concept]!.path, 'u');
    const openers = async (): Promise<{ handle: Handle; text: string }[]> => {
      const found: { handle: Handle; text: string }[] = [];
      for (const handle of await this.page.$$('a[href], button, summary, [role=button]')) {
        const text = await handle.evaluate((node) =>
          // A button that sends another form would add something nobody asked for.
          // Those beside a record do something to that record.
          node.checkVisibility() &&
          !(node instanceof HTMLButtonElement && node.form !== null) &&
          node.closest('tr, li:has(h2, h3, form, strong), article') === null
            ? `${node.textContent ?? ''} ${node.getAttribute('aria-label') ?? ''}`
            : '',
        );
        // Links in the menu lead to the lists, and some buttons are better left alone.
        const isMenu = await handle.evaluate(
          (node) => node instanceof HTMLAnchorElement && node.closest('nav, header') !== null,
        );
        if (text.trim() === '' || LEAVE.test(text) || (isMenu && !ADDING.test(text))) continue;
        found.push({ handle, text: text.trim() });
      }
      // The likely ones first. Whatever it is called, a button that opens the form is one of these.
      const rank = ({ text }: { text: string }): number =>
        (ADDING.test(text) ? 0 : 2) + (path.test(words(text)) ? 0 : 1);
      return found.sort((a, b) => rank(a) - rank(b));
    };
    for (const start of ['the list', 'the first page']) {
      for (let turn = 0; turn < 8; turn += 1) {
        if (turn > 0) await this.list(concept);
        else if (start === 'the first page') await this.open('/');
        const opener = (await openers())[turn];
        if (opener === undefined) break;
        await this.press(opener.handle);
        const opened = await this.visibleForm(concept);
        if ('form' in opened) return { ...opened, opener: opener.text };
        if (opened.missing.length < missing.length) missing = opened.missing;
      }
    }
    throw new NotMet(`no form to add a ${concept}: no labelled field for ${missing.join(', ')}`);
  }

  private async set(control: Control, text: string): Promise<void> {
    // Through the browser's own setter, so a page that watches its fields notices the change.
    await control.handle.evaluate((node, next) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, next);
      node.dispatchEvent(new Event('input', { bubbles: true }));
      node.dispatchEvent(new Event('change', { bubbles: true }));
    }, text);
  }
  private static option(control: Control, value: string, shown?: string): Option {
    const text = words(shown ?? value);
    const option =
      control.options.find((item) => item.value === value) ??
      control.options.find((item) => words(item.text).trim() === text) ??
      control.options.find((item) => words(item.text).includes(text));
    need(option !== undefined, `the field "${control.label}" has no choice for ${shown ?? value}`);
    return option;
  }
  /** Puts one value into the control, or the two controls, that stand for a field. */
  async enter(
    controls: readonly Control[],
    field: FieldMeaning,
    value: Json,
    shown?: string,
  ): Promise<void> {
    for (const control of controls)
      await this.enterOne(control, field, value, { shown, half: controls.length === 2 });
  }
  async enterOne(
    control: Control,
    field: FieldMeaning,
    value: Json,
    { shown, half, keys = false }: { shown?: string | undefined; half: boolean; keys?: boolean },
  ): Promise<void> {
    const empty = value === null || value === '';
    const dated = (field.kind === 'moment' || field.kind === 'date') && !empty;
    const iso = dated ? new Date(instant(value)).toISOString() : '';
    const part =
      { date: iso.slice(0, 10), time: iso.slice(11, 16), 'datetime-local': iso.slice(0, 16) }[
        control.type
      ] ?? (half ? iso.slice(11, 16) : String(value ?? ''));
    if (control.kind === 'select' || control.kind === 'radio') {
      if (empty) return;
      const option = Person.option(control, part, shown);
      if (keys) await this.chooseWithKeys(control, option);
      else if (option.handle === undefined) await control.handle.select(option.value);
      else await this.press(option.handle);
      return;
    }
    if (['date', 'time', 'datetime-local'].includes(control.type)) {
      await this.set(control, part);
      return;
    }
    await control.handle.evaluate((node) => {
      (node as HTMLInputElement).focus();
      (node as HTMLInputElement).select();
    });
    await this.page.keyboard.press('Backspace');
    const text = field.kind === 'link' ? (shown ?? part) : part;
    if (text !== '') await control.handle.type(text);
  }
  private async chooseWithKeys(control: Control, option: Option): Promise<void> {
    const chosen = async (): Promise<boolean> =>
      await (option.handle ?? control.handle).evaluate(
        (node, value) =>
          node instanceof HTMLSelectElement
            ? node.value === value
            : (node as HTMLInputElement).checked,
        option.value,
      );
    if (control.kind === 'select') await this.page.keyboard.press('Home');
    else if (!(await chosen())) await this.page.keyboard.press('Space');
    for (let turn = 0; turn < control.options.length && !(await chosen()); turn += 1)
      await this.page.keyboard.press('ArrowDown');
    need(await chosen(), `the field "${control.label}" cannot be set with the keyboard`);
  }

  /** The button that sends a form. Without a form element, the nearest button that says so. */
  async submitter(form: number): Promise<Handle | undefined> {
    const found = await this.page.evaluateHandle(
      (index, saving) => {
        const says = new RegExp(saving, 'iu');
        const text = (node: HTMLButtonElement | HTMLInputElement): string =>
          `${node.textContent ?? ''} ${node.getAttribute('aria-label') ?? ''} ${node instanceof HTMLInputElement ? node.value : ''}`;
        const all = [
          ...document.querySelectorAll<HTMLButtonElement>('button, input[type=submit]'),
        ].filter(
          (node) =>
            node.checkVisibility() &&
            !node.disabled &&
            [...document.forms].indexOf(node.form as HTMLFormElement) === index,
        );
        const sends = all.filter((node) => index >= 0 && node.type === 'submit');
        return (
          sends.find((node) => says.test(text(node))) ??
          sends[0] ??
          all.find((node) => says.test(text(node))) ??
          null
        );
      },
      form,
      SAVING.source,
    );
    return (found.asElement() as Handle | null) ?? undefined;
  }

  async fill(concept: string, body: Row, labels: Record<string, string> = {}): Promise<Form> {
    const found = await this.form(concept);
    for (const [key, controls] of Object.entries(found.fields)) {
      const field = this.world.meaning(concept, key);
      if (field.optional === true) continue;
      await this.enter(controls, field, body[this.world.name(concept, key)] ?? '', labels[key]);
    }
    await this.complete(found);
    return found;
  }
  /** What the app asks for besides the things the text names. */
  async complete({ rest }: Form): Promise<void> {
    for (const control of rest) {
      if (!control.unfilled) continue;
      const first = control.options.find(({ value }) => value !== '');
      if (control.type === 'checkbox') await this.press(control.handle);
      else if (first?.handle !== undefined) await this.press(first.handle);
      else if (first !== undefined) await control.handle.select(first.value);
      else if (['date', 'time', 'datetime-local'].includes(control.type))
        await this.set(
          control,
          { date: '2041-03-04', time: '09:00' }[control.type] ?? '2041-03-04T09:00',
        );
      else await control.handle.type(control.type === 'number' ? '1' : 'More');
    }
  }
  async send(form: number): Promise<void> {
    const button = await this.submitter(form);
    need(button !== undefined, 'the form has no button that sends it');
    await this.act(() => button.click());
  }

  /** The parts of the page that belong to one record: as far up as no other record is in them. */
  async blocksOf(name: string, others: readonly string[]): Promise<string[]> {
    const blocks = await this.page.evaluate(readPage, { ask: 'blocks', name, others } as Question);
    need(blocks.length > 0, `"${name}" is not on the page`);
    return blocks.map((block) => plain(block.replaceAll('\u0001', ' ')));
  }
  /** Where the page has a number for a group of records, if anywhere. */
  async beside(
    label: string,
    number: string,
    others: readonly string[],
    records: readonly string[],
  ): Promise<string[]> {
    return await this.page.evaluate(readPage, {
      ask: 'beside',
      label,
      number,
      others,
      records,
    } as Question);
  }

  /** Picks one of several offered choices, whatever kind of control offers them. */
  async pick(
    concept: string,
    label: RegExp,
    option: RegExp,
    { value, records = [] }: { value?: string; records?: readonly string[] } = {},
  ): Promise<void> {
    // The form that adds a record offers the same choices, and is not the one that narrows.
    const adding = await this.visibleForm(concept);
    const apart = 'form' in adding ? adding.form : undefined;
    const fits = (item: Option): boolean =>
      (value !== undefined && item.value === value) || option.test(words(item.text));
    const isWide = (control: Control): boolean =>
      control.options.some(
        (item) => item.value === '' || /\b(all|any|every\w*)\b/u.test(words(item.text)),
      );
    const lists = (await this.controls()).filter(
      (control) =>
        control.options.some(fits) &&
        !(
          'fields' in adding &&
          Object.values(adding.fields).some((some) =>
            some.some((own) => own.form === control.form && own.label === control.label),
          )
        ),
    );
    const chosen = [
      ...lists.filter(isWide),
      ...lists.filter((control) => control.form !== apart),
    ].sort((a, b) => Number(label.test(b.label)) - Number(label.test(a.label)))[0];
    const state = async (): Promise<string> =>
      await this.page.evaluate(() => location.href + document.body.innerText);
    if (chosen !== undefined) {
      const item =
        chosen.options.find((entry) => entry.value === value) ?? chosen.options.find(fits)!;
      const before = await state();
      if (item.handle !== undefined) await this.press(item.handle);
      else await this.act(() => chosen.handle.select(item.value));
      if (before === (await state())) {
        const button = await this.submitter(chosen.form);
        if (button !== undefined) await this.act(() => button.click());
      }
      return;
    }
    const offers: { handle: Handle; length: number }[] = [];
    for (const handle of await this.page.$$(
      'button, a[href], [role=tab], [role=radio], [role=button], label',
    )) {
      const text = await handle.evaluate(
        (node, names, form) => {
          const row = node.closest('tr, li, article');
          const own = node.closest('form');
          const home =
            node instanceof HTMLAnchorElement &&
            node.pathname === '/' &&
            node.search === '' &&
            ['', '#', '#/'].includes(node.hash);
          return node.checkVisibility() &&
            !home &&
            !names.some((name) => (row?.textContent ?? '').includes(name)) &&
            (own === null || [...document.forms].indexOf(own) !== form)
            ? `${node.textContent ?? ''}`.trim()
            : '';
        },
        records,
        apart ?? -1,
      );
      if (text === '' || !option.test(words(text)) || text.length > 60) continue;
      // A list can be named like one of the choices, and its link in the menu is not one.
      if (!this.menu.has(await Person.sign(handle))) offers.push({ handle, length: text.length });
    }
    // The one that says the least besides the choice itself.
    const [best] = offers.sort((a, b) => a.length - b.length);
    if (best !== undefined) return await this.press(best.handle);
    throw new NotMet(`the page offers no choice for ${option.source}`);
  }

  /** Goes there with the Tab key alone. */
  async tabTo(handle: Handle, what: string): Promise<void> {
    const steps = await this.page.evaluate(
      () =>
        document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]').length,
    );
    const there = async (): Promise<boolean> =>
      await handle.evaluate((node) => {
        const now = document.activeElement;
        // One Tab stop stands for a whole group of radio buttons.
        return (
          now === node ||
          (now instanceof HTMLInputElement &&
            now.type === 'radio' &&
            now.name === (node as HTMLInputElement).name &&
            now.form === (node as HTMLInputElement).form)
        );
      });
    // A date has several stops of its own.
    for (let turn = 0; turn < steps + 60; turn += 1) {
      if (await there()) return;
      await this.page.keyboard.press('Tab');
    }
    throw new NotMet(`${what} is not reached with Tab`);
  }
}

const today = (): number => {
  const now = new Date();
  return (
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) -
    ((now.getUTCDay() + 6) % 7) * 86_400_000
  );
};
const isoDay = (time: number): string => new Date(time).toISOString().slice(0, 10);

/** Words of a refusal, and words that claim it went well. A refusal may well say "already booked". */
const REFUSAL =
  /\b(?:not|no|never|cannot|must|needs?|needed|required|missing|invalid|errors?|fail\w*|wrong|already|taken|busy|occupied|conflicts?|clash\w*|overlap\w*|between|least|most|more|less|greater|higher|lower|only|enough|insufficient|exceeds?|above|below|under|over|too|another|other|different|else|unavailable|refused|rejected|denied|sorry|problem|short|empty|blank|positive|allowed|range|maximum|minimum|max|min|limit|up to|fewer|unable|outside|should|has to|have to|choose|enter|fill)\b|n.t\b/iu;
const SUCCESS =
  /\b(?:saved|added|created|recorded|submitted|received|stored|success\w*|thanks?|confirmed|completed?|done|all set)\b|\b(?:your|the|new)? ?(?:appointment|booking|reservation|visit)(?: is| was| has been)? (?:booked|made)\b|^\W*booked\b/iu;
const NEGATED = /\b(?:not|never|cannot|unable|nothing|already|fail\w*|before)\b|n.t\b/iu;
/** Says that something is still going on, which is no news of how it ended. */
const UNDER_WAY =
  /\b(?:loading|saving|sending|fetching|working|processing|submitting|one moment|a moment|(?:please|just) wait|in progress)\b/iu;
const isUnderWay = (line: string): boolean =>
  UNDER_WAY.test(line) && !/\b(?:not|fail\w*|wrong|error)\b|n.t\b/iu.test(line);
/** Each part of a sentence is read by itself: "it is booked, nothing else is needed" claims success. */
const isClaim = (line: string): boolean =>
  line
    .replace(/\bnothing (?:else|more)\b/giu, '')
    .split(/[,;.!?:]\s|\s[-–—]\s/u)
    .some((part) => SUCCESS.test(part) && !NEGATED.test(part));
/** What a page says after it refused: a refusal, or at least nothing that claims the opposite. */
export const tellsRefusal = (
  said: readonly string[],
  server: readonly string[] = [],
  /** Lines a page announced as an alert or a state. They need no known word, as they are news. */
  announced: readonly string[] = [],
): { readonly refusal?: string; readonly claim?: string } => {
  const claim = said.find(isClaim);
  const refusal =
    said.find((line) => server.some((message) => line.includes(message))) ??
    said.find(
      (line) =>
        !isClaim(line) && !isUnderWay(line) && (REFUSAL.test(line) || announced.includes(line)),
    );
  return {
    ...(refusal === undefined ? {} : { refusal }),
    ...(claim === undefined ? {} : { claim }),
  };
};
/** The sentences an answer of the API holds. A page may show them as they are. */
const messagesIn = (body: Json): string[] =>
  typeof body === 'string'
    ? body.length > 5
      ? [body]
      : []
    : body !== null && typeof body === 'object'
      ? Object.values(body).flatMap(messagesIn)
      : [];

const NOTHING = /\b(?:no|none|nothing|empty|yet|nobody|zero|0)\b|n.t any\b/iu;
const TROUBLE =
  /\bnot\b|n.t\b|nothing (?:could|can)|could ?n.t|could not|can ?not|can.t|unable|error|fail|wrong|unavailable|not available|problem|trouble|sorry|offline|unreachable|not reach|no connection|not load|is down|out of order/iu;

/** Runs in the page: did the browser itself complain about a field when the form was sent? */
const watchComplaints = (): void => {
  document.body.dataset.complaints = '';
  document.addEventListener(
    'invalid',
    (event) =>
      setTimeout(() => {
        if (!event.defaultPrevented) document.body.dataset.complaints = 'yes';
      }),
    true,
  );
};

const runScreen = async (person: Person, screen: Rule): Promise<string> => {
  const { world } = person;
  const concept = screen.in;
  const text = (key: string): string => String(screen[key]);
  const nameKey = (of: string): string =>
    (Object.entries(world.concepts[of]!.fields).find(([, field]) => field.kind === 'text') ??
      Object.entries(world.concepts[of]!.fields)[0]!)[0];
  const textOf = (of: string, key: string, row: Row): string =>
    String(row[world.name(of, key, row)]);
  /** A new record's values, with parents that exist and the words the page shows for them. */
  const fresh = async (
    set: Record<string, unknown> = {},
    block?: number,
  ): Promise<{ body: Row; labels: Record<string, string> }> => {
    const body = await world.body(concept, set, block);
    const labels: Record<string, string> = {};
    for (const [key, field] of Object.entries(world.concepts[concept]!.fields))
      if (field.kind === 'link')
        labels[key] = textOf(
          field.to!,
          nameKey(field.to!),
          await world.row(field.to!, body[world.name(concept, key)]!),
        );
    return { body, labels };
  };
  /** Opens the list and, when it comes in parts, opens it again after looking through them. */
  const bothShown = async (one: string, two: string): Promise<void> => {
    await person.list(concept);
    const all = await person.parts();
    need(all.has(one) && all.has(two), 'the list does not show all records at first');
    if (all.count > 1) await person.list(concept);
  };

  switch (screen.type) {
    case 'add': {
      const { body, labels } = await fresh();
      const shown = String(body[world.name(concept, text('show'))]);
      await person.list(concept);
      const { form } = await person.fill(concept, body, labels);
      await person.send(form);
      const kept = (await world.list(concept)).find(
        (row) => String(row[world.name(concept, text('show'))]) === shown,
      );
      need(kept !== undefined, 'it was not saved: the API does not have it');
      for (const [key, field] of Object.entries(world.concepts[concept]!.fields)) {
        const own = field.optional === true ? undefined : world.name(concept, key);
        if (own !== undefined)
          need(
            world.same(concept, key, body[own]!, kept[own]),
            `the ${key} was typed as ${JSON.stringify(body[own])} and saved as ${JSON.stringify(kept[own])}`,
          );
      }
      need(await person.find(concept, shown), 'the list does not show it');
      await person.reload();
      // A page may start over when it is loaded anew, and then the list is one link away.
      need(
        (await person.shows(shown)) || (await person.find(concept, shown)),
        'it is gone from the page after a reload',
      );
      return 'typed, saved, listed and still there after a reload';
    }
    case 'refuse': {
      let block = world.newBlock();
      let set = { ...(screen.set as Record<string, unknown>) };
      if (screen.clash === true) {
        const taken = await world.make(concept, {}, block);
        const link = Object.entries(world.concepts[concept]!.fields).find(
          ([, field]) => field.kind === 'link',
        )![0];
        set = { ...set, [link]: taken[world.name(concept, link)] };
      } else block = world.newBlock();
      const { body, labels } = await fresh(set, block);
      // The same record sent to the API itself, to know the words the server has for it.
      const server = messagesIn((await world.post(concept, body)).body);
      await person.list(concept);
      const before = (await world.list(concept)).length;
      const { form, fields } = await person.fill(concept, body, labels);
      const lines = new Set(Person.lines(await person.text()));
      person.boxes.length = 0;
      await person.page.evaluate(watchComplaints);
      await person.send(form);
      need((await world.list(concept)).length === before, 'it was saved');
      const boxed = person.boxes.flatMap((box) => box.split('\n'));
      const said = [
        ...boxed,
        ...Person.lines(await person.text()).filter((line) => !lines.has(line)),
      ].filter((line) => /\p{L}{2}/u.test(line));
      const announced = [...boxed, ...(await person.announced())];
      const complained = await person.page.evaluate(
        () => document.body.dataset.complaints === 'yes',
      );
      // When the page was loaded anew the old fields are gone, and only the text can tell.
      const marks = Object.values(fields)
        .flat()
        .map(({ handle }) =>
          handle
            .evaluate((node) => node.isConnected && node.getAttribute('aria-invalid') === 'true')
            .catch(() => false),
        );
      const flagged = complained || (await Promise.all(marks)).some(Boolean);
      const { refusal, claim } = tellsRefusal(said, server, announced);
      need(
        refusal !== undefined || claim === undefined,
        `nothing was saved, but the page says "${claim?.slice(0, 120)}"`,
      );
      need(
        refusal !== undefined || flagged,
        `nothing was saved, but the page does not say that anything is wrong${said.length === 0 ? '' : `: "${said.join(' ').slice(0, 120)}"`}`,
      );
      return refusal === undefined
        ? 'the field is marked as wrong'
        : `the page says "${refusal.slice(0, 120)}"`;
    }
    case 'choose': {
      const key = text('field');
      const { to, values, optional } = world.meaning(concept, key);
      const via = (screen.via ?? {}) as Record<string, string[]>;
      const show = world.name(concept, text('show'));
      const ways = world.ways(concept, key);
      const label = new RegExp(world.meaning(concept, key).match, 'u');
      // One record for each choice, so that a page that knows only some of them is noticed.
      const made: { shown: string; value: string; option: RegExp }[] = [];
      if (to !== undefined)
        for (const row of [await world.make(concept), await world.make(concept)]) {
          const parent = row[world.name(concept, key, row)]!;
          const name = words(textOf(to, nameKey(to), await world.row(to, parent)));
          made.push({
            shown: String(row[show]),
            value: String(parent),
            option: new RegExp(escape(name), 'u'),
          });
        }
      else
        for (const [choice, pattern] of Object.entries(values!)) {
          const way =
            optional === true
              ? (ways.get(choice) ??
                via[choice]?.slice(1) ??
                (choice === text('keep') || choice === text('drop') ? [] : undefined))
              : [];
          if (way === undefined) continue;
          const { id } = await world.make(concept, optional === true ? {} : { [key]: choice });
          await world.walk(concept, key, id!, way);
          const row = await world.row(concept, id!);
          made.push({
            shown: String(row[show]),
            value: String(row[world.name(concept, key, row)]),
            option: new RegExp(pattern, 'u'),
          });
        }
      const records = made.map(({ shown }) => shown);
      await person.list(concept);
      const all = await person.parts();
      need(records.every(all.has), 'the list does not show all records at first');
      for (const { shown, value, option } of made) {
        await person.list(concept);
        await person.pick(concept, label, option, { value, records });
        const after = await person.parts();
        need(after.has(shown), `after choosing "${value}" a matching record is not shown`);
        need(
          !records.some((other) => other !== shown && after.has(other)),
          `after choosing "${value}" other records are still shown`,
        );
      }
      return `each of ${made.length} choices leaves only its own record`;
    }
    case 'find': {
      const [one, two] = [await world.make(concept), await world.make(concept)];
      const show = world.name(concept, text('show'));
      const [wanted, other] = [String(one[show]), String(two[show])];
      await bothShown(wanted, other);
      const box = (await person.controls()).find(
        (control) =>
          control.kind === 'input' &&
          (control.type === 'search' || /search|find|look|filter/u.test(control.label)),
      );
      need(box !== undefined, 'the page has no search box');
      // Not from its beginning, because the text says that a title contains what is typed.
      await person.enter([box], { match: '', kind: 'text' }, wanted.slice(2));
      // A page may wait a moment for more letters before it searches.
      await sleep(400);
      await person.settle();
      if (await person.shows(other)) await person.act(() => person.page.keyboard.press('Enter'));
      if (await person.shows(other)) {
        const button = await person.submitter(box.form);
        if (button !== undefined) await person.press(button);
      }
      const after = await person.parts();
      need(after.has(wanted), 'the record that was searched for is not shown');
      need(!after.has(other), 'searching does not leave out other records');
      return 'only the matching note is left';
    }
    case 'period': {
      const field = world.name(concept, text('field'));
      const show = world.name(concept, text('show'));
      const monday = today();
      const rows = { this: 1111, last: 2222, older: 3333 };
      for (const [when, weeks] of [
        ['this', 0],
        ['last', 1],
        ['older', 6],
      ] as const) {
        const body = await world.body(concept);
        const full = typeof body[field] === 'string' && body[field].length > 10;
        body[field] = isoDay(monday - weeks * 7 * 86_400_000) + (full ? 'T00:00:00.000Z' : '');
        body[show] = rows[when];
        need(
          (await world.post(concept, body)).status < 300,
          'figures for a recent week were refused',
        );
      }
      let parts = 1;
      const seen = async (): Promise<string> => {
        const now = await person.parts();
        parts = now.count;
        return Object.entries(rows)
          .filter(([, value]) => now.has(String(value)))
          .map(([when]) => when)
          .join(' ');
      };
      const choose = async (option: RegExp): Promise<void> => {
        if (parts > 1) await person.list(concept);
        await person.pick(concept, /period|week|show/u, option);
      };
      await person.list(concept);
      await choose(/all weeks/u);
      const all = await seen();
      need(all === 'this last older', `with All weeks the page shows: ${all || 'nothing'}`);
      await choose(/last week/u);
      const last = await seen();
      need(last === 'last', `with Last week the page shows: ${last || 'nothing'}`);
      if (screen.reload === true) {
        await person.reload();
        let after = await seen();
        if (after === '') {
          await person.list(concept);
          after = await seen();
        }
        need(after === 'last', `after a reload the page shows: ${after || 'nothing'}`);
        return 'still on Last week after a reload';
      }
      await choose(/this week/u);
      const now = await seen();
      need(now === 'this', `with This week the page shows: ${now || 'nothing'}`);
      return 'each period shows its own figures';
    }
    case 'detail': {
      const child = text('of');
      const number = world.meaning(child, text('show')).kind === 'integer';
      const parents = [await world.make(concept), await world.make(concept)];
      // Two each, because a list may rightly show a sum, and the sum of one is that one.
      const children: string[][] = [[], []];
      for (const [n, parent] of parents.entries())
        for (const part of [0, 1])
          children[n]!.push(
            textOf(
              child,
              text('show'),
              await world.make(child, {
                [text('link')]: parent.id,
                ...(number ? { [text('show')]: 1101 + n * 1010 + part * 137 } : {}),
              }),
            ),
          );
      const [mine, others] = children as [string[], string[]];
      const name = textOf(concept, nameKey(concept), parents[0]!);
      const ways = async (): Promise<Handle[]> => {
        const found: { handle: Handle; order: number }[] = [];
        for (const handle of await person.page.$$(
          'a[href], button, [role=button], summary, tr, li, article',
        )) {
          const seen = await handle.evaluate((node) => ({
            text: node.checkVisibility()
              ? `${node.textContent ?? ''} ${node.getAttribute('aria-label') ?? ''}`
              : '',
            press: node.matches('a, button, [role=button], summary'),
          }));
          if (!seen.text.includes(name) || /\b(?:delete|remove|edit)\b/iu.test(seen.text)) continue;
          found.push({ handle, order: seen.press ? 0 : 1 });
        }
        return found.sort((a, b) => a.order - b.order).map(({ handle }) => handle);
      };
      let after: Awaited<ReturnType<Person['parts']>> | undefined;
      for (let turn = 0; turn < 6; turn += 1) {
        need(await person.find(concept, name), 'the list does not show it');
        const way = (await ways())[turn];
        if (way === undefined) break;
        await person.press(way);
        after = await person.parts();
        if (mine.every(after.has)) break;
      }
      need(after !== undefined, 'it cannot be chosen in the list');
      need(
        mine.every(after.has),
        `choosing it does not show what belongs to it (${mine.join(', ')})`,
      );
      need(!others.some(after.has), 'choosing it also shows what belongs to another one');
      return 'its own records and no others';
    }
    case 'effect': {
      const from = text('from');
      const item = await world.make(from, screen.start as Record<string, unknown>);
      const { body, labels } = await fresh({
        ...(screen.set as Record<string, unknown>),
        [text('link')]: item.id,
      });
      const name = textOf(from, nameKey(from), item);
      const other = textOf(from, nameKey(from), await world.make(from));
      await person.list(concept);
      const { form } = await person.fill(concept, body, labels);
      await person.send(form);
      const key = Object.keys(screen.start as Record<string, unknown>)[0]!;
      const now = await world.row(from, item.id!);
      need(
        Number(now[world.name(from, key)]) === screen.expect,
        `the API has ${String(now[world.name(from, key)])} instead of ${String(screen.expect)}`,
      );
      await person.find(from, name);
      const blocks = await person.blocksOf(name, [other]);
      need(
        blocks.some((block) => new RegExp(`\\b${String(screen.expect)}\\b`, 'u').test(block)),
        `the list does not show ${String(screen.expect)}: "${blocks[0]!.slice(0, 120)}"`,
      );
      return `the list shows ${String(screen.expect)}`;
    }
    case 'mark': {
      const make = async (sets: Record<string, unknown>[]): Promise<string[]> => {
        const out: string[] = [];
        for (const set of sets)
          out.push(textOf(concept, nameKey(concept), await world.make(concept, set)));
        return out;
      };
      const marked = await make(screen.marked as Record<string, unknown>[]);
      const free = await make(screen.plain as Record<string, unknown>[]);
      const all = (await world.list(concept)).map((row) => textOf(concept, nameKey(concept), row));
      const has = async (name: string): Promise<boolean> => {
        await person.find(concept, name);
        const blocks = await person.blocksOf(
          name,
          all.filter((other) => other !== name),
        );
        return blocks.some((block) => new RegExp(`\\b${text('word')}\\b`, 'iu').test(block));
      };
      for (const name of marked) need(await has(name), 'one at or below its level is not marked');
      for (const name of free) need(!(await has(name)), 'one above its level is marked');
      return `${marked.length} marked, ${free.length} not`;
    }
    case 'row': {
      const { body, labels } = await fresh();
      await world.make(concept);
      const own = await world.post(concept, body);
      need(own.status < 300, `adding a ${concept} answered ${own.status}`);
      const name = String(body[world.name(concept, nameKey(concept))]);
      need(await person.find(concept, name), 'the list does not show it');
      const names = (await world.list(concept)).map((one) =>
        textOf(concept, nameKey(concept), one),
      );
      const blocks = await person.blocksOf(
        name,
        names.filter((one) => one !== name),
      );
      for (const key of screen.fields as string[]) {
        const field = world.meaning(concept, key);
        const known = world.at(concept).names[key];
        // One the app fills in itself starts as every new one does.
        const value = known === undefined ? undefined : body[known];
        const wanted =
          labels[key] !== undefined
            ? new RegExp(escape(labels[key]), 'iu')
            : field.values !== undefined
              ? new RegExp(
                  Object.entries(field.values).find(
                    ([choice, pattern]) =>
                      choice === field.sample ||
                      (value !== undefined && new RegExp(pattern, 'u').test(words(String(value)))),
                  )?.[1] ?? Object.values(field.values)[0]!,
                  'iu',
                )
              : field.kind === 'number' || field.kind === 'integer'
                ? new RegExp(
                    `(?<![\\d.,])${String(Number(value)).replace('.', '[.,]')}0*(?!\\d)`,
                    'u',
                  )
                : new RegExp(escape(String(value)), 'iu');
        need(
          blocks.some((block) => wanted.test(block)),
          `beside "${name}" the list does not show its ${key}: "${blocks[0]!.replace(/\s+/gu, ' ').slice(0, 120)}"`,
        );
      }
      return 'shown beside its name';
    }
    case 'decide': {
      const key = text('field');
      const row = await world.make(concept);
      const other = await world.make(concept);
      await world.walk(concept, key, row.id!, (screen.path as string[]).slice(1));
      const pattern = new RegExp(world.meaning(concept, key).values![text('to')]!, 'iu');
      const [name, rest] = [
        textOf(concept, text('show'), row),
        textOf(concept, text('show'), other),
      ];
      const isDone = async (): Promise<boolean> => {
        const now = await world.row(concept, row.id!);
        return world.isChoice(concept, key, now[world.name(concept, key, now)]!, text('to'));
      };
      /** Presses what offers the new status: beside the record, or anywhere once it is open. */
      const offer = async (near: string | null): Promise<boolean> => {
        const found = await person.page.evaluateHandle(
          (wanted, second, says) => {
            const fits = new RegExp(says, 'iu');
            const seen = (node: Element): boolean =>
              node.checkVisibility() && node.closest('select, script, style, nav') === null;
            const controls = (block: Element): Element | undefined =>
              [
                ...block.querySelectorAll(
                  'button, a[href], input[type=submit], input[type=radio], select',
                ),
              ].find(
                (node) =>
                  node.checkVisibility() &&
                  (node instanceof HTMLSelectElement
                    ? [...node.options].some((option) => fits.test(option.text))
                    : fits.test(
                        `${node.textContent ?? ''} ${node.getAttribute('aria-label') ?? ''} ${node instanceof HTMLInputElement ? `${node.value} ${node.labels?.[0]?.textContent ?? ''}` : ''}`,
                      )),
              );
            if (wanted === null) return controls(document.body) ?? null;
            const holders = [...document.querySelectorAll('body *')].filter(
              (node) => seen(node) && (node.textContent ?? '').includes(wanted),
            );
            const parents = new Set<Element | null>(holders.map((node) => node.parentElement));
            for (const node of holders.filter((holder) => !parents.has(holder))) {
              let block = node;
              while (
                block.parentElement !== null &&
                block.parentElement !== document.body &&
                !(block.parentElement.textContent ?? '').includes(second)
              )
                block = block.parentElement;
              const hit = controls(block);
              if (hit !== undefined) return hit;
            }
            return null;
          },
          near,
          rest,
          pattern.source,
        );
        const handle = found.asElement() as Handle | null;
        if (handle === null) return false;
        const seen = await handle.evaluate((node) => ({
          form: [...document.forms].indexOf((node as HTMLButtonElement).form as HTMLFormElement),
          options:
            node instanceof HTMLSelectElement
              ? [...node.options].map((option) => ({ value: option.value, text: option.text }))
              : undefined,
        }));
        const option = seen.options?.find((item) => pattern.test(item.text));
        if (option === undefined) await person.press(handle);
        else await person.act(() => handle.select(option.value));
        if (await isDone()) return true;
        // A choice may have a button of its own, and a page may ask whether one is sure.
        if (option !== undefined) {
          const button = await person.submitter(seen.form);
          if (button !== undefined) await person.press(button);
        }
        if (await isDone()) return true;
        const sure = (
          await person.page.evaluateHandle(
            (says) =>
              [
                ...document.querySelectorAll(
                  'dialog[open] button, [role=dialog] button, [role=alertdialog] button',
                ),
              ].find(
                (node) =>
                  node.checkVisibility() &&
                  new RegExp(`${says}|\\byes\\b|confirm|\\bok\\b|save`, 'iu').test(
                    node.textContent ?? '',
                  ),
              ) ?? null,
            pattern.source,
          )
        ).asElement() as Handle | null;
        if (sure !== null) await person.press(sure);
        return true;
      };
      need(await person.find(concept, name), 'the list does not show it');
      let offered = await offer(name);
      if (!offered) {
        // The choice may stand on the page of the record itself.
        const link = (
          await person.page.evaluateHandle(
            (wanted) =>
              [...document.querySelectorAll('a[href], button, summary')].find(
                (node) => node.checkVisibility() && (node.textContent ?? '').includes(wanted),
              ) ?? null,
            name,
          )
        ).asElement() as Handle | null;
        if (link !== null) {
          await person.press(link);
          offered = await offer(null);
        }
      }
      need(offered, 'the page offers no way to approve it');
      need(await isDone(), 'the API still has the old status');
      need(await person.find(concept, name), 'the list does not show it any more');
      need(
        (await person.blocksOf(name, [rest])).some((block) => pattern.test(block)),
        'the page does not show the new status',
      );
      return 'approved on the page, saved and shown';
    }
    case 'figure': {
      const from = screen.from === undefined ? undefined : text('from');
      const sets = screen.rows as Record<string, unknown>[];
      let parent = '';
      if (from !== undefined) {
        const row = await world.make(concept, (screen.parent ?? {}) as Record<string, unknown>);
        await world.make(concept);
        parent = textOf(concept, nameKey(concept), row);
        const block = world.newBlock();
        for (const set of sets) await world.make(from, { ...set, [text('link')]: row.id }, block);
      } else for (const set of sets) await world.make(concept, set);
      const saved = await world.list(concept);
      const names = saved.map((row) => textOf(concept, nameKey(concept), row));
      await person.list(concept);
      let places: string[] | undefined;
      for (const [label, wanted] of screen.expect as [string, number][]) {
        if (label === '@parent') {
          await person.find(concept, parent);
          const blocks = await person.blocksOf(
            parent,
            names.filter((name) => name !== parent),
          );
          need(
            blocks.some((block) =>
              new RegExp(`(?<![\\d.,-])${wanted}(?![\\d-]|[.,]\\d)`, 'u').test(block),
            ),
            `beside "${parent}" there is no ${wanted}: "${blocks[0]!.replace(/\s+/gu, ' ').slice(0, 160)}"`,
          );
          continue;
        }
        const isOne = (value: Json): boolean =>
          typeof value === 'string' && words(value).startsWith(label.toLowerCase());
        const [group] = Object.entries(
          saved.find((row) => Object.values(row).some(isOne)) ?? {},
        ).find(([, value]) => isOne(value)) ?? [undefined];
        need(group !== undefined, `the API keeps nothing for ${label}`);
        // Other checks add records too, so the right number is worked out from what is saved now.
        const summed = Object.keys(sets[0]!).find(
          (key) => world.meaning(concept, key).kind === 'number',
        );
        const total = saved
          .filter((row) => isOne(row[group]!))
          .reduce(
            (sum, row) =>
              sum + (summed === undefined ? 1 : Number(row[world.name(concept, summed)])),
            0,
          );
        need(total >= wanted, `only ${total} is saved for ${label}`);
        const rounded = Math.round(total * 100) / 100;
        const number = `(?<![\\d.,-])${Math.trunc(rounded)}${rounded % 1 === 0 ? '(?:[.,]0+)?' : `[.,]${rounded.toFixed(2).split('.')[1]!.replace(/0$/u, '0?')}`}(?!\\d|[.,]\\d)`;
        const others = [...new Set(saved.map((row) => String(row[group])))].filter(
          (value) => !isOne(value),
        );
        const found = await person.beside(label, number, others, names);
        // The number has to stand on the same side for each group, or it may be a neighbour's.
        places = places === undefined ? found : places.filter((place) => found.includes(place));
        need(places.length > 0, `the page does not show ${rounded} for ${label}`);
      }
      return 'the numbers are the ones in the saved records';
    }
    case 'empty': {
      const body = await world.body(concept);
      need(
        (await world.list(concept)).length === 0,
        'there are records in an app that was only just started',
      );
      const read = async (): Promise<string[]> => {
        await person.list(concept);
        return Person.lines(await person.text('label, legend, nav, th')).map((line) => line.trim());
      };
      const before = await read();
      need((await world.post(concept, body)).status < 300, `adding a ${concept} was refused`);
      const after = new Set(await read());
      // Whatever its words are, a sentence about an empty list is gone once there is a record.
      const said = before.find(
        (line) =>
          !after.has(line) &&
          !isUnderWay(line) &&
          /\p{L}{2}/u.test(line) &&
          (NOTHING.test(line) || line.split(/[^\p{L}'’]+/u).filter(Boolean).length > 2),
      );
      need(said !== undefined, 'an empty list is shown without a word about it');
      person.emptiness = said;
      return `the page says "${said.slice(0, 120)}"`;
    }
    case 'failure': {
      const row = await world.make(concept);
      const name = textOf(concept, nameKey(concept), row);
      const { page } = person;
      // Whatever brings the records is found by what it brings, not by its address.
      const bringing = new Set<string>();
      let inPage = false;
      const pending: Promise<void>[] = [];
      const listen = (response: import('puppeteer-core').HTTPResponse): void => {
        const { pathname } = new URL(response.url());
        const type = response.request().resourceType();
        pending.push(
          response
            .text()
            .then((body) => {
              if (!body.includes(name) && !body.includes(JSON.stringify(name).slice(1, -1))) return;
              if (type === 'document') inPage = true;
              else bringing.add(pathname);
            })
            .catch(() => undefined),
        );
      };
      page.on('response', listen);
      await person.list(concept);
      // What the page says anyway, such as a button to load again, says nothing about a failure.
      const usual = new Set(Person.lines(await person.text('button, a')));
      await person.find(concept, name);
      await Promise.all(pending);
      page.off('response', listen);
      if (inPage && bringing.size === 0)
        return 'the page asks for no records itself, so there is nothing to fail in it';
      const stop = (request: HTTPRequest): void => {
        const type = request.resourceType();
        const hit =
          bringing.size > 0
            ? type !== 'document' && bringing.has(new URL(request.url()).pathname)
            : ['fetch', 'xhr', 'eventsource', 'websocket', 'other'].includes(type);
        if (hit)
          void request.respond({
            status: 503,
            contentType: 'application/json',
            body: '{"error":{"message":"down"}}',
          });
        else void request.continue();
      };
      const errors = person.errors.length;
      person.boxes.length = 0;
      await page.setRequestInterception(true);
      page.on('request', stop);
      try {
        await person.list(concept);
        await sleep(1500);
        await person.settle();
        const announced = await person.announced();
        const said = [
          ...person.boxes.flatMap((box) => box.split('\n')),
          ...Person.lines(await person.text('button, a')).filter((line) => !usual.has(line)),
        ].find(
          (line) =>
            /\p{L}{2}/u.test(line) &&
            !isUnderWay(line) &&
            line.trim() !== person.emptiness &&
            !/\byet\b/iu.test(line) &&
            (TROUBLE.test(line) || (announced.includes(line) && !NOTHING.test(line))),
        );
        need(said !== undefined, 'the records could not be loaded and the page does not say so');
        return `the page says "${said.slice(0, 120)}"`;
      } finally {
        // What a page throws while its server is down is not what "no script errors" is about.
        person.errors.length = errors;
        page.off('request', stop);
        await page.setRequestInterception(false).catch(() => undefined);
      }
    }
    default:
      throw new Broken(`unknown screen type ${screen.type}`);
  }
};

/** Errors of the evaluator's own code. Those of the page reach it as plain errors with a message. */
const isOwn = (error: unknown): boolean =>
  error instanceof Broken ||
  error instanceof TypeError ||
  error instanceof ReferenceError ||
  error instanceof SyntaxError ||
  error instanceof RangeError;

export const runScreens = async (
  person: Person,
  screens: readonly (readonly [string, Rule])[],
  axePath: string,
  report: (result: CheckResult) => void = () => undefined,
): Promise<CheckResult[]> => {
  const { world } = person;
  const results: CheckResult[] = [];
  const attempt = async (
    id: string,
    say: string,
    work: () => Promise<string>,
    tries = 2,
  ): Promise<void> => {
    const end = (status: 'met' | 'not-met', detail: string): void => {
      const result = { id, say, status, detail: detail.slice(0, 400) };
      results.push(result);
      report(result);
    };
    let detail: string;
    try {
      detail = await work();
    } catch (error) {
      if (error instanceof NotMet) return end('not-met', error.message);
      if (isOwn(error)) throw error;
      // The browser can lose its place when a page changes under it. Once is an accident, and in a
      // new window it either works or it is the page that cannot be used.
      await person.renew();
      const alive = await person.page.evaluate(() => 1 + 1).catch(() => 0);
      if (alive !== 2) throw new Broken('the browser does not work any more', { cause: error });
      if (isHung(error) && (await ownAnswerMs()) > 2000)
        throw new Broken('this computer is too slow to judge a page on', { cause: error });
      if (tries > 1 && !isHung(error)) return await attempt(id, say, work, tries - 1);
      return end(
        'not-met',
        `the page could not be used: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    end('met', detail);
  };
  await person.renew();
  // Only a new app can be seen empty, so this one comes before anything is saved.
  const ordered = [...screens].sort(
    ([, a], [, b]) => Number(b.type === 'empty') - Number(a.type === 'empty'),
  );
  for (const [id, screen] of ordered)
    await attempt(id, screen.say, () => runScreen(person, screen));

  const lists = [...new Set(screens.map(([, screen]) => screen.in))];
  /** Only these were asked to have a form. */
  const forms = new Set(
    screens
      .filter(([, screen]) => ['add', 'refuse', 'effect'].includes(screen.type))
      .map(([, screen]) => screen.in),
  );
  await attempt('phone', PAGE_TERMS.phone, async () => {
    const { page } = person;
    await page.setViewport({ width: 390, height: 844 });
    const fits = async (what: string): Promise<void> => {
      const width = await page.evaluate(() =>
        Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
      );
      need(width <= 391, `${what} is ${width} pixels wide`);
    };
    try {
      for (const concept of lists) {
        await world.make(concept);
        await person.list(concept);
        await fits(`the page with the list of "${concept}"`);
        if (!forms.has(concept)) continue;
        await person.form(concept);
        await fits(`the page with the form for a ${concept}`);
      }
    } finally {
      await page.setViewport({ width: 1280, height: 900 }).catch(() => undefined);
    }
    return `${lists.length} pages fit`;
  });
  await attempt('accessible', PAGE_TERMS.accessible, async () => {
    const { page } = person;
    const axe = readFileSync(axePath, 'utf8');
    const faults: string[] = [];
    const inspect = async (): Promise<void> => {
      await page.evaluate(axe);
      const found = await page.evaluate(async () => {
        const run = (
          window as unknown as {
            axe: {
              run: (
                root: Document,
                options: unknown,
              ) => Promise<{ violations: { id: string; impact: string }[] }>;
            };
          }
        ).axe.run;
        const { violations } = await run(document, {
          runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'],
        });
        return violations
          .filter(({ impact }) => impact === 'serious' || impact === 'critical')
          .map(({ id }) => id);
      });
      faults.push(...found);
    };
    for (const concept of lists) {
      await person.list(concept);
      await inspect();
      if (!forms.has(concept)) continue;
      await person.form(concept);
      await inspect();
    }
    need(faults.length === 0, `serious faults: ${[...new Set(faults)].join(', ')}`);
    return `${lists.length} pages and their forms inspected`;
  });
  await attempt('keyboard', PAGE_TERMS.keyboard, async () => {
    const { page } = person;
    const concept = [...forms][0];
    if (concept === undefined) return 'there is no form that was asked for';
    const body = await world.body(concept);
    const labels: Record<string, string> = {};
    let shown = '';
    for (const [key, field] of Object.entries(world.concepts[concept]!.fields)) {
      if (field.kind === 'text' && shown === '') shown = String(body[world.name(concept, key)]);
      if (field.kind !== 'link') continue;
      const parent = await world.row(field.to!, body[world.name(concept, key)]!);
      const name = Object.entries(world.concepts[field.to!]!.fields).find(
        ([, { kind }]) => kind === 'text',
      );
      if (name !== undefined) labels[key] = String(parent[world.name(field.to!, name[0], parent)]);
    }
    await person.list(concept);
    let found = await person.form(concept);
    if (found.opener !== undefined) {
      const { opener } = found;
      await person.list(concept);
      const find = async (): Promise<Handle | null> =>
        (
          await page.evaluateHandle(
            (wanted) =>
              [...document.querySelectorAll('a[href], button, summary, [role=button]')].find(
                (node) =>
                  node.checkVisibility() &&
                  `${node.textContent ?? ''} ${node.getAttribute('aria-label') ?? ''}`.trim() ===
                    wanted,
              ) ?? null,
            opener,
          )
        ).asElement() as Handle | null;
      let button = await find();
      if (button === null) {
        await person.open('/');
        button = await find();
      }
      need(button !== null, `"${opener}" cannot be found again`);
      await person.tabTo(button, `"${opener}"`);
      await person.act(() => page.keyboard.press('Enter'));
      found = await person.form(concept);
      need(found.opener === undefined, `"${opener}" does nothing when Enter is pressed on it`);
    }
    for (const [key, controls] of Object.entries(found.fields)) {
      const field = world.meaning(concept, key);
      for (const control of controls) {
        await person.tabTo(control.handle, `the field for ${key}`);
        if (field.optional !== true)
          await person.enterOne(control, field, body[world.name(concept, key)] ?? '', {
            shown: labels[key],
            half: controls.length === 2,
            keys: true,
          });
      }
    }
    await person.complete(found);
    const before = (await world.list(concept)).length;
    const button = await person.submitter(found.form);
    need(button !== undefined, 'the form has no button that sends it');
    for (const key of ['Enter', 'Space'] as const) {
      if (!(await button.evaluate((node) => node.isConnected))) break;
      await person.tabTo(button, 'the button that saves');
      await person.act(() => page.keyboard.press(key));
      if ((await world.list(concept)).length > before) break;
    }
    const kept = await world.list(concept);
    need(
      kept.length > before,
      'the button that saves does nothing when Enter or the space bar is pressed on it',
    );
    return 'the form was reached with Tab, filled in and sent without a mouse';
  });
  await attempt('errors', PAGE_TERMS.errors, async () => {
    need(
      person.errors.length === 0,
      `script errors: ${[...new Set(person.errors)].join('; ').slice(0, 200)}`,
    );
    return 'none';
  });
  return results;
};
