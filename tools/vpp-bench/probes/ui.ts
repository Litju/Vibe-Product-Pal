/**
 * Checks of the page, made the way a person would: follow a link, fill in labelled fields, press
 * the button, read what is there. What really happened is then read from the API, never from the
 * page alone. Links, labels and choices are found by meaning, so no design is asked for.
 */
import { readFileSync } from 'node:fs';
import type { ElementHandle, Page } from 'puppeteer-core';
import { PAGE_TERMS } from './terms.ts';
import {
  type CheckResult,
  type Json,
  need,
  NotMet,
  type Row,
  type Rule,
  words,
  type World,
} from './api.ts';

interface Control {
  readonly handle: ElementHandle<Element>;
  readonly tag: string;
  readonly type: string;
  readonly label: string;
  readonly form: number;
  readonly options: readonly { readonly value: string; readonly text: string }[];
}
const slow = (error: unknown): never => {
  throw new NotMet(
    `the page did not load (${error instanceof Error ? error.message.slice(0, 80) : 'error'})`,
  );
};
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

export class Person {
  readonly page: Page;
  readonly world: World;
  readonly errors: string[] = [];
  private inFlight = 0;

  constructor(page: Page, world: World) {
    this.page = page;
    this.world = world;
    page.on('pageerror', (error) =>
      this.errors.push(error instanceof Error ? error.message : String(error)),
    );
    page.on('request', () => (this.inFlight += 1));
    page.on('requestfinished', () => (this.inFlight -= 1));
    page.on('requestfailed', () => (this.inFlight -= 1));
  }

  /** Text a person can see, without what is folded away inside a list of choices. */
  async text(): Promise<string> {
    const raw = await this.page.evaluate(() => {
      const out: string[] = [];
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const parent = walk.currentNode.parentElement;
        const text = walk.currentNode.textContent?.trim() ?? '';
        if (
          parent === null ||
          text === '' ||
          parent.closest('select, script, style, template, noscript') !== null
        )
          continue;
        if (parent.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
          out.push(text);
      }
      return out.join('\n');
    });
    return Person.plain(raw);
  }
  private static plain(text: string): string {
    return text.replace(/(\d)[,  ](?=\d{3}(?!\d))/gu, '$1');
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
        .catch(() => before + ' ');
      calm = now === before && this.inFlight <= 0 ? calm + 1 : 0;
      before = now;
    }
  }
  async open(path = '/'): Promise<void> {
    this.inFlight = 0;
    await this.page
      .goto(new URL(path, this.world.base).href, { waitUntil: 'load', timeout: 60_000 })
      .catch(slow);
    await this.settle();
  }
  async reload(): Promise<void> {
    this.inFlight = 0;
    await this.page.reload({ waitUntil: 'load', timeout: 60_000 }).catch(slow);
    await this.settle();
  }
  private async act(work: () => Promise<unknown>): Promise<void> {
    await work();
    await sleep(60);
    await this.settle();
  }

  /** From the first page to the list of one kind of record, by the app's own link. */
  async list(concept: string): Promise<void> {
    await this.open('/');
    const pattern = this.world.concepts[concept]!.path;
    const links = await this.page.$$('a[href]');
    const scored: { handle: ElementHandle<Element>; score: number }[] = [];
    for (const handle of links) {
      const seen = await handle.evaluate((node) => ({
        text: node.textContent ?? '',
        href: node.getAttribute('href') ?? '',
        visible: node.checkVisibility(),
        home: ['/', '#'].includes((node as HTMLAnchorElement).pathname),
      }));
      const [text, href] = [words(seen.text), words(seen.href)];
      // The app's name often says what it keeps, and it links back to the first page.
      if (
        !seen.visible ||
        seen.home ||
        !(new RegExp(pattern, 'u').test(text) || new RegExp(pattern, 'u').test(href))
      )
        continue;
      // Not a link that adds something, and rather the plainest of those that are left.
      scored.push({
        handle,
        score:
          (/\b(new|add|create)\b/u.test(`${text} ${href}`) ? 1000 : 0) + text.length + href.length,
      });
    }
    const best = scored.sort((a, b) => a.score - b.score)[0];
    if (best !== undefined)
      await this.act(() => best.handle.evaluate((node) => (node as HTMLElement).click()));
  }

  async controls(): Promise<Control[]> {
    const out: Control[] = [];
    for (const handle of await this.page.$$('input, select, textarea')) {
      const seen = await handle.evaluate((node) => {
        const input = node as HTMLInputElement;
        const named = (input.getAttribute('aria-labelledby') ?? '')
          .split(/\s+/u)
          .map((id) => document.getElementById(id)?.textContent ?? '');
        const labels = [...(input.labels ?? [])].map((label) =>
          [...label.childNodes]
            .filter((child) => !(child instanceof HTMLSelectElement))
            .map((child) => child.textContent ?? '')
            .join(' '),
        );
        return {
          tag: node.tagName.toLowerCase(),
          type: input.type,
          visible: node.checkVisibility() && !input.disabled,
          label: [...labels, input.getAttribute('aria-label') ?? '', ...named].join(' ').trim(),
          form: [...document.forms].indexOf(input.form as HTMLFormElement),
          options:
            node instanceof HTMLSelectElement
              ? [...node.options].map((option) => ({ value: option.value, text: option.text }))
              : [],
        };
      });
      if (seen.visible && seen.type !== 'hidden')
        out.push({ handle, ...seen, label: words(seen.label) });
    }
    return out;
  }

  /** The labelled fields one adds a record with, opening the form first when it is not on the page. */
  async form(concept: string): Promise<{ fields: Record<string, Control>; form: number }> {
    const meaning = this.world.concepts[concept]!;
    const required = Object.entries(meaning.fields)
      .filter(([, field]) => field.optional !== true)
      .map(([key]) => key);
    let missing: string[] = [];
    const look = async (): Promise<
      { fields: Record<string, Control>; form: number } | undefined
    > => {
      const all = await this.controls();
      let best = -1;
      for (const form of new Set(all.map((control) => control.form))) {
        const fields: Record<string, Control> = {};
        for (const [key, field] of Object.entries(meaning.fields)) {
          const hit = all.find(
            (control) =>
              control.form === form &&
              !Object.values(fields).includes(control) &&
              new RegExp(field.match, 'u').test(control.label) &&
              !(field.not !== undefined && new RegExp(field.not, 'u').test(control.label)),
          );
          if (hit !== undefined) fields[key] = hit;
        }
        const count = required.filter((key) => fields[key] !== undefined).length;
        if (count === required.length) return { fields, form };
        if (count > best) {
          best = count;
          missing = required.filter((key) => fields[key] === undefined);
        }
      }
      return undefined;
    };
    const here = await look();
    if (here !== undefined) return here;
    for (const handle of await this.page.$$('a[href], button, summary, [role=button]')) {
      const text = await handle.evaluate((node) =>
        node.checkVisibility()
          ? `${node.textContent ?? ''} ${node.getAttribute('aria-label') ?? ''}`
          : '',
      );
      if (!/\b(add|new|create|record|book|withdraw|plus)\b|\+/iu.test(text)) continue;
      await this.act(() => handle.evaluate((node) => (node as HTMLElement).click()));
      const opened = await look();
      if (opened !== undefined) return opened;
      break;
    }
    throw new NotMet(`no form to add a ${concept}: no labelled field for ${missing.join(', ')}`);
  }

  async enter(control: Control, value: Json, shown?: string): Promise<void> {
    if (control.tag === 'select') {
      const option =
        control.options.find((item) => item.value === String(value)) ??
        control.options.find((item) => shown !== undefined && item.text.includes(shown));
      need(
        option !== undefined,
        `the field "${control.label}" has no choice for ${shown ?? String(value)}`,
      );
      await control.handle.select(option.value);
      return;
    }
    const text =
      control.type === 'date'
        ? String(value).slice(0, 10)
        : control.type === 'datetime-local'
          ? String(value).slice(0, 16)
          : String(value ?? '');
    if (control.type === 'date' || control.type === 'datetime-local') {
      // Through the browser's own setter, so a page that watches its fields notices the change.
      await control.handle.evaluate((node, next) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, next);
        node.dispatchEvent(new Event('input', { bubbles: true }));
        node.dispatchEvent(new Event('change', { bubbles: true }));
      }, text);
      return;
    }
    await control.handle.evaluate((node) => {
      (node as HTMLInputElement).focus();
      (node as HTMLInputElement).select();
    });
    await this.page.keyboard.press('Backspace');
    if (text !== '') await control.handle.type(text);
  }

  /** The button that sends a form. Without a form element, the nearest button that says so. */
  async submitter(form: number): Promise<ElementHandle<Element> | undefined> {
    for (const handle of await this.page.$$('button, input[type=submit]')) {
      const fits = await handle.evaluate((node, index) => {
        const button = node as HTMLButtonElement;
        if (!button.checkVisibility() || button.disabled) return false;
        if (index >= 0)
          return (
            [...document.forms].indexOf(button.form as HTMLFormElement) === index &&
            button.type === 'submit'
          );
        return /save|add|create|book|submit|record|send/iu.test(button.textContent ?? '');
      }, form);
      if (fits) return handle;
    }
    return undefined;
  }

  async fill(
    concept: string,
    body: Row,
    labels: Record<string, string> = {},
  ): Promise<{ form: number; fields: Record<string, Control> }> {
    const found = await this.form(concept);
    for (const [key, control] of Object.entries(found.fields)) {
      const field = this.world.meaning(concept, key);
      if (field.optional === true) continue;
      await this.enter(control, body[this.world.name(concept, key)] ?? '', labels[key]);
    }
    return found;
  }
  async send(form: number): Promise<void> {
    const button = await this.submitter(form);
    need(button !== undefined, 'the form has no button that sends it');
    await this.act(() => button.click());
  }

  /** The part of the page that belongs to one record: as far up as no other record is in it. */
  async blockOf(name: string, others: readonly string[]): Promise<string> {
    const text = await this.page.evaluate(
      (wanted, rest) => {
        const hit = [...document.querySelectorAll('body *')]
          .filter(
            (node) =>
              node.closest('select, script, style, nav') === null &&
              node.checkVisibility() &&
              (node.textContent ?? '').includes(wanted),
          )
          .at(-1);
        if (hit === undefined) return null;
        let block: Element = hit;
        while (
          block.parentElement !== null &&
          block.parentElement !== document.body &&
          !rest.some((other) => (block.parentElement?.textContent ?? '').includes(other))
        )
          block = block.parentElement;
        return (block as HTMLElement).innerText;
      },
      name,
      others,
    );
    need(text !== null, `"${name}" is not on the page`);
    return Person.plain(text);
  }

  /** Picks one of several offered choices, whatever kind of control offers them. */
  async pick(label: RegExp, option: RegExp, value?: string): Promise<void> {
    const adding = new Set<number>();
    const all = await this.controls();
    for (const control of all)
      if (control.type === 'date' || control.type === 'datetime-local') adding.add(control.form);
    const lists = all.filter(
      (control) =>
        control.tag === 'select' &&
        control.options.some((item) => item.value === value || option.test(words(item.text))),
    );
    // A list that also offers "all of them" is the one that narrows, not the one in the form that adds.
    const wide = lists.filter((control) =>
      control.options.some(
        (item) => item.value === '' || /\b(all|any|every\w*)\b/u.test(words(item.text)),
      ),
    );
    const chosen =
      [...wide, ...lists.filter((control) => !adding.has(control.form))].find((control) =>
        label.test(control.label),
      ) ?? wide[0];
    if (chosen !== undefined) {
      const item =
        chosen.options.find((entry) => entry.value === value) ??
        chosen.options.find((entry) => option.test(words(entry.text)))!;
      const before = await this.page.evaluate(
        () => location.href + document.body.innerHTML.length + document.body.innerText,
      );
      await this.act(() => chosen.handle.select(item.value));
      const after = await this.page.evaluate(
        () => location.href + document.body.innerHTML.length + document.body.innerText,
      );
      if (before === after && chosen.form >= 0) {
        const button = await this.submitter(chosen.form);
        if (button !== undefined) await this.act(() => button.click());
      }
      return;
    }
    for (const handle of await this.page.$$('button, a[href], [role=tab], [role=radio], label')) {
      const text = await handle.evaluate((node) =>
        node.checkVisibility() && node.closest('table, li') === null
          ? (node.textContent ?? '').trim()
          : '',
      );
      if (text === '' || !option.test(words(text)) || text.length > 60) continue;
      await this.act(() => handle.evaluate((node) => (node as HTMLElement).click()));
      return;
    }
    throw new NotMet(`the page offers no choice for ${option.source}`);
  }
}

const today = (): number => {
  const now = new Date();
  return (
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) -
    ((now.getUTCDay() + 6) % 7) * 86_400_000
  );
};
const iso = (time: number): string => new Date(time).toISOString().slice(0, 10);

const runScreen = async (person: Person, screen: Rule): Promise<string> => {
  const { world, page } = person;
  const concept = screen.in;
  const text = (key: string): string => String(screen[key]);
  const shows = async (wanted: string): Promise<boolean> => (await person.text()).includes(wanted);
  const nameKey = (of: string): string =>
    Object.entries(world.concepts[of]!.fields).find(([, field]) => field.kind === 'text')![0];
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
      await person.list(concept);
      need(await shows(shown), 'the list does not show it');
      await person.reload();
      need(await shows(shown), 'it is gone from the page after a reload');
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
      await person.list(concept);
      const before = (await world.list(concept)).length;
      const { form, fields } = await person.fill(concept, body, labels);
      const lines = new Set((await person.text()).split('\n'));
      await person.send(form);
      need((await world.list(concept)).length === before, 'it was saved');
      const said = (await person.text())
        .split('\n')
        .filter((line) => !lines.has(line) && /\p{L}{3}/u.test(line));
      // When the page was loaded anew the old fields are gone, and only the text can tell.
      const marks = Object.values(fields).map(({ handle }) =>
        handle
          .evaluate(
            (node) =>
              node.isConnected &&
              (node.matches(':invalid') || node.getAttribute('aria-invalid') === 'true'),
          )
          .catch(() => false),
      );
      const flagged = (await Promise.all(marks)).some(Boolean);
      need(said.length > 0 || flagged, 'nothing was saved, but the page says nothing about it');
      return said.length > 0
        ? `the page says "${said.join(' ').slice(0, 120)}"`
        : 'the field is marked as wrong';
    }
    case 'choose': {
      const key = text('field');
      const link = world.meaning(concept, key).kind === 'link';
      const via = (screen.via ?? {}) as Record<string, string[]>;
      const make = async (value: string): Promise<Row> => {
        if (link) return await world.make(concept);
        const chain = via[value];
        const optional = world.meaning(concept, key).optional === true;
        const row = await world.make(concept, optional ? {} : { [key]: value });
        if (chain !== undefined) await world.walk(concept, key, row.id!, chain.slice(1));
        return await world.row(concept, row.id!);
      };
      const [keep, drop] = [await make(text('keep')), await make(text('drop'))];
      const show = world.name(concept, text('show'));
      await person.list(concept);
      need(
        (await shows(String(keep[show]))) && (await shows(String(drop[show]))),
        'the list does not show all records at first',
      );
      const own = world.name(concept, key, keep);
      const option = link
        ? new RegExp(
            escape(
              words(
                textOf(
                  world.meaning(concept, key).to!,
                  nameKey(world.meaning(concept, key).to!),
                  await world.row(world.meaning(concept, key).to!, keep[own]!),
                ),
              ),
            ),
            'u',
          )
        : new RegExp(world.meaning(concept, key).values![text('keep')]!, 'u');
      await person.pick(
        new RegExp(world.meaning(concept, key).match, 'u'),
        option,
        String(keep[own]),
      );
      need(await shows(String(keep[show])), 'after the choice a matching record is not shown');
      need(!(await shows(String(drop[show]))), 'after the choice other records are still shown');
      return 'only the matching record is left';
    }
    case 'find': {
      const [one, two] = [await world.make(concept), await world.make(concept)];
      const show = world.name(concept, text('show'));
      await person.list(concept);
      need(
        (await shows(String(one[show]))) && (await shows(String(two[show]))),
        'the list does not show all records at first',
      );
      const box = (await person.controls()).find(
        (control) =>
          control.tag === 'input' &&
          (control.type === 'search' || /search|find|look/u.test(control.label)),
      );
      need(box !== undefined, 'the page has no search box');
      await person.enter(box, String(one[show]));
      await person.settle();
      if (await shows(String(two[show]))) {
        await page.keyboard.press('Enter');
        await sleep(200);
        await person.settle();
      }
      need(await shows(String(one[show])), 'the record that was searched for is not shown');
      need(!(await shows(String(two[show]))), 'searching does not leave out other records');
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
        body[field] = iso(monday - weeks * 7 * 86_400_000) + (full ? 'T00:00:00.000Z' : '');
        body[show] = rows[when];
        need(
          (await world.post(concept, body)).status < 300,
          'figures for a recent week were refused',
        );
      }
      const seen = async (): Promise<string> => {
        const now = await person.text();
        return Object.entries(rows)
          .filter(([, value]) => new RegExp(`\\b${value}\\b`, 'u').test(now))
          .map(([when]) => when)
          .join(' ');
      };
      await person.list(concept);
      await person.pick(/period|week|show/u, /all weeks/u);
      need((await seen()) === 'this last older', `with All weeks the page shows: ${await seen()}`);
      await person.pick(/period|week|show/u, /last week/u);
      need(
        (await seen()) === 'last',
        `with Last week the page shows: ${(await seen()) || 'nothing'}`,
      );
      if (screen.reload === true) {
        await person.reload();
        need(
          (await seen()) === 'last',
          `after a reload the page shows: ${(await seen()) || 'nothing'}`,
        );
        return 'still on Last week after a reload';
      }
      await person.pick(/period|week|show/u, /this week/u);
      need(
        (await seen()) === 'this',
        `with This week the page shows: ${(await seen()) || 'nothing'}`,
      );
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
      const every = async (wanted: readonly string[]): Promise<boolean> =>
        (await Promise.all(wanted.map(shows))).every(Boolean);
      const name = textOf(concept, nameKey(concept), parents[0]!);
      await person.list(concept);
      let clicked = false;
      for (const handle of await page.$$('a[href], button, [role=button], summary, tr, li')) {
        const label = await handle.evaluate((node) =>
          node.checkVisibility() ? (node.textContent ?? '') : '',
        );
        if (!label.includes(name)) continue;
        await person.settle();
        await handle.evaluate((node) => (node as HTMLElement).click());
        await sleep(80);
        await person.settle();
        clicked = true;
        if (await every(mine)) break;
      }
      need(clicked, 'the list does not show it, or it cannot be chosen');
      need(await every(mine), `choosing it does not show what belongs to it (${mine.join(', ')})`);
      need(
        !(await Promise.all(others.map(shows))).some(Boolean),
        'choosing it also shows what belongs to another one',
      );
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
      await person.list(from);
      const block = await person.blockOf(name, [other]);
      need(
        new RegExp(`\\b${String(screen.expect)}\\b`, 'u').test(block),
        `the list does not show ${String(screen.expect)}: "${block.slice(0, 120)}"`,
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
      const plain = await make(screen.plain as Record<string, unknown>[]);
      await person.list(concept);
      const has = async (name: string): Promise<boolean> =>
        new RegExp(`\\b${text('word')}\\b`, 'iu').test(
          await person.blockOf(
            name,
            [...marked, ...plain].filter((other) => other !== name),
          ),
        );
      for (const name of marked) need(await has(name), 'one at or below its level is not marked');
      for (const name of plain) need(!(await has(name)), 'one above its level is marked');
      return `${marked.length} marked, ${plain.length} not`;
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
      await person.list(concept);
      const block = await page.evaluateHandle(
        (wanted, second) => {
          const hit = [...document.querySelectorAll('body *')]
            .filter(
              (node) =>
                node.closest('select, script, style, nav') === null &&
                node.checkVisibility() &&
                (node.textContent ?? '').includes(wanted),
            )
            .at(-1);
          let at = hit ?? document.body;
          while (
            at.parentElement !== null &&
            at.parentElement !== document.body &&
            !(at.parentElement.textContent ?? '').includes(second)
          )
            at = at.parentElement;
          return at;
        },
        name,
        rest,
      );
      let done = false;
      for (const handle of await (block as ElementHandle<Element>).$$(
        'button, a[href], input[type=submit], select',
      )) {
        const seen = await handle.evaluate((node) => ({
          select: node instanceof HTMLSelectElement,
          text:
            node instanceof HTMLSelectElement
              ? ''
              : `${node.textContent ?? ''} ${node.getAttribute('aria-label') ?? ''}`,
          options:
            node instanceof HTMLSelectElement
              ? [...node.options].map((option) => [option.value, option.text])
              : [],
        }));
        const option = seen.options.find(([, label]) => pattern.test(label!));
        if (seen.select ? option === undefined : !pattern.test(seen.text)) continue;
        if (seen.select) await handle.select(option![0]!);
        else await handle.evaluate((node) => (node as HTMLElement).click());
        await sleep(80);
        await person.settle();
        done = true;
        break;
      }
      need(done, 'the page offers no way to approve it');
      const now = await world.row(concept, row.id!);
      need(
        world.isChoice(concept, key, now[world.name(concept, key, now)]!, text('to')),
        'the API still has the old status',
      );
      await person.list(concept);
      need(
        pattern.test(await person.blockOf(name, [rest])),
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
      await person.list(concept);
      const page = await person.text();
      for (const [label, wanted] of screen.expect as [string, number][]) {
        if (label === '@parent') {
          const others = (await world.list(concept))
            .map((row) => textOf(concept, nameKey(concept), row))
            .filter((name) => name !== parent);
          const block = await person.blockOf(parent, others);
          need(
            new RegExp(`(?<![\\d.,-])${wanted}(?![\\d-]|[.,]\\d)`, 'u').test(block),
            `beside "${parent}" there is no ${wanted}: "${block.replace(/\s+/gu, ' ').slice(0, 160)}"`,
          );
          continue;
        }
        // Other checks add records too, so the right number is worked out from what is saved now.
        const summed = Object.keys(sets[0]!).find(
          (key) => world.meaning(concept, key).kind === 'number',
        );
        const total = (await world.list(concept))
          .filter((row) =>
            Object.values(row).some(
              (value) => typeof value === 'string' && words(value).startsWith(label.toLowerCase()),
            ),
          )
          .reduce(
            (sum, row) =>
              sum + (summed === undefined ? 1 : Number(row[world.name(concept, summed)])),
            0,
          );
        need(total >= wanted, `only ${total} is saved for ${label}`);
        const rounded = Math.round(total * 100) / 100;
        const number = `${Math.trunc(rounded)}${rounded % 1 === 0 ? '(?:[.,]0+)?' : `[.,]${rounded.toFixed(2).split('.')[1]!.replace(/0$/u, '0?')}`}`;
        const near = new RegExp(
          `${label}\\w*[^\\d]{0,25}(?<![\\d.,])${number}(?![\\d]|[.,]\\d)`,
          'iu',
        );
        need(
          near.test(page.replace(/\s+/gu, ' ')),
          `the page does not show ${rounded} for ${label}`,
        );
      }
      return 'the numbers are the ones in the saved records';
    }
    case 'empty': {
      need(
        (await world.list(concept)).length === 0,
        'there are records in an app that was only just started',
      );
      await person.list(concept);
      need(
        /\b(no|none|nothing|empty|yet)\b/iu.test(await person.text()),
        'an empty list is shown without a word about it',
      );
      return 'the page says there is nothing yet';
    }
    case 'failure': {
      await person.list(concept);
      const path = world.path(concept);
      let stopped = 0;
      const stop = (request: import('puppeteer-core').HTTPRequest): void => {
        if (
          ['fetch', 'xhr'].includes(request.resourceType()) &&
          new URL(request.url()).pathname.startsWith(path)
        ) {
          stopped += 1;
          void request.respond({
            status: 503,
            contentType: 'application/json',
            body: '{"error":{"message":"down"}}',
          });
        } else void request.continue();
      };
      await page.setRequestInterception(true);
      page.on('request', stop);
      try {
        await person.reload();
        if (stopped === 0)
          return 'the page asks for no records itself, so there is nothing to fail in it';
        await sleep(1500);
        await person.settle();
        need(
          /could ?n.t|could not|can ?not|can.t|unable|error|fail|went wrong|unavailable|try again|problem/iu.test(
            await person.text(),
          ),
          'the records could not be loaded and the page does not say so',
        );
        return 'the page says it could not load them';
      } finally {
        page.off('request', stop);
        await page.setRequestInterception(false);
      }
    }
    default:
      throw new Error(`unknown screen type ${screen.type}`);
  }
};

export const runScreens = async (
  person: Person,
  screens: readonly (readonly [string, Rule])[],
  axePath: string,
): Promise<CheckResult[]> => {
  const { page, world } = person;
  const results: CheckResult[] = [];
  const attempt = async (
    id: string,
    say: string,
    work: () => Promise<string>,
    tries = 2,
  ): Promise<void> => {
    try {
      results.push({ id, say, status: 'met', detail: await work() });
    } catch (error) {
      if (error instanceof NotMet) {
        results.push({ id, say, status: 'not-met', detail: error.message.slice(0, 400) });
        return;
      }
      // The browser can lose its place when a page changes under it. Once is an accident.
      if (tries === 1) throw error;
      await attempt(id, say, work, tries - 1);
    }
  };
  // Only a new app can be seen empty, so this one comes before anything is saved.
  const ordered = [...screens].sort(
    ([, a], [, b]) => Number(b.type === 'empty') - Number(a.type === 'empty'),
  );
  for (const [id, screen] of ordered)
    await attempt(id, screen.say, () => runScreen(person, screen));

  const lists = [...new Set(screens.map(([, screen]) => screen.in))];
  await attempt('phone', PAGE_TERMS.phone, async () => {
    await page.setViewport({ width: 390, height: 844 });
    try {
      for (const concept of lists) {
        await world.make(concept);
        await person.list(concept);
        const width = await page.evaluate(() =>
          Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
        );
        need(width <= 391, `the page with the list of "${concept}" is ${width} pixels wide`);
      }
    } finally {
      await page.setViewport({ width: 1280, height: 900 });
    }
    return `${lists.length} pages fit`;
  });
  await attempt('accessible', PAGE_TERMS.accessible, async () => {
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
      await person.form(concept);
      await inspect();
    }
    need(faults.length === 0, `serious faults: ${[...new Set(faults)].join(', ')}`);
    return `${lists.length} pages and their forms inspected`;
  });
  await attempt('keyboard', PAGE_TERMS.keyboard, async () => {
    const concept = lists[0]!;
    await person.list(concept);
    const { form, fields } = await person.form(concept);
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
      document.body.dataset.reached = '';
      document.addEventListener('focusin', (event) => {
        const controls = [...document.querySelectorAll('input, select, textarea, button')];
        document.body.dataset.reached += `${controls.indexOf(event.target as Element)},`;
      });
    });
    for (let press = 0; press < 120; press += 1) await page.keyboard.press('Tab');
    const reached = new Set(
      (await page.evaluate(() => document.body.dataset.reached ?? '')).split(','),
    );
    const indexOf = async (handle: ElementHandle<Element>): Promise<string> =>
      await handle.evaluate((node) =>
        String([...document.querySelectorAll('input, select, textarea, button')].indexOf(node)),
      );
    for (const [key, control] of Object.entries(fields))
      need(
        reached.has(await indexOf(control.handle)),
        `the field for ${key} is not reached with Tab`,
      );
    const button = await person.submitter(form);
    need(
      button !== undefined && reached.has(await indexOf(button)),
      'the button that saves is not reached with Tab',
    );
    return 'every field and the button are reached with Tab';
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
