/**
 * The person at the product's page: ordinary sentences in the composer and the buttons they see.
 * It waits for what the product shows and never repairs anything.
 */
import type { Browser, Page } from 'puppeteer-core';
import { within } from './computer.ts';
import { writeTree } from './files.ts';

export const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** The app stops the wait when a limit is reached. */
export type Guard = () => void;
export interface Said {
  readonly who: 'person' | 'product' | 'button';
  readonly text: string;
}

export class Seat {
  readonly page: Page;
  readonly talk: Said[] = [];
  turns = 0;
  presses = 0;
  private readonly guard: Guard;
  private readonly hungMs: number;

  private constructor(page: Page, guard: Guard, hungMs: number) {
    this.page = page;
    this.guard = guard;
    this.hungMs = hungMs;
  }

  /** Opens a project the way the page itself does after a reload. */
  static async take(
    browser: Browser,
    at: { origin: string; token: string; projectId: string; exported: string },
    guard: Guard,
    onPage?: (page: Page) => Promise<void>,
    hungMs = 120_000,
  ): Promise<Seat> {
    const page = await browser.newPage();
    await onPage?.(page);
    await page.evaluateOnNewDocument(
      (hostToken, id) => {
        if (window.top !== window) return;
        Object.defineProperty(window, 'vppHost', {
          value: Object.freeze({ hostToken }),
          configurable: false,
          writable: false,
        });
        sessionStorage.setItem('vpp-open-project-id', id);
      },
      at.token,
      at.projectId,
    );
    await page.exposeFunction('__writeExport', (path: string, content: string) =>
      writeTree(at.exported, [[path, content]]),
    );
    await page.evaluateOnNewDocument(fakeFolder);
    const seat = new Seat(page, guard, hungMs);
    await page.goto(at.origin, { waitUntil: 'networkidle2', timeout: 120_000 });
    await page.waitForSelector('.vpp-web-shell', { timeout: 60_000 });
    return seat;
  }

  /** Presses a button that is there and can be pressed. Says whether there was one. */
  async press(pattern: RegExp, scope = 'body'): Promise<boolean> {
    const label = await this.page.evaluate(
      (source, within) => {
        const wanted = new RegExp(source, 'iu');
        const button = [...document.querySelectorAll<HTMLButtonElement>(`${within} button`)].find(
          (item) =>
            wanted.test((item.textContent ?? '').trim()) &&
            !item.disabled &&
            item.offsetParent !== null,
        );
        button?.click();
        return button?.textContent?.trim() ?? null;
      },
      pattern.source,
      scope,
    );
    if (label === null) return false;
    this.presses += 1;
    this.talk.push({ who: 'button', text: label });
    await sleep(2500);
    return true;
  }

  /** A page that is busy with itself for minutes would keep every wait open until the limit. */
  private replies(): Promise<[number, number]> {
    return within(
      this.hungMs,
      'a look at the page',
      this.page.evaluate(
        () =>
          [
            document.querySelectorAll('.message-assistant.message-complete').length,
            document.querySelectorAll(
              '.message-assistant.message-failed, .message-assistant.message-stopped',
            ).length,
          ] as [number, number],
      ),
    );
  }

  /** The words of the last answer, without the name, the time and the list of work above them. */
  private lastAnswer(): Promise<string> {
    return this.page.evaluate(() => {
      const message = [...document.querySelectorAll('.message-assistant.message-complete')].at(-1);
      const lines: string[] = [];
      const inline = (node: Element): string =>
        (node.textContent ?? '').replace(/\s+/gu, ' ').trim();
      // Written back as the plain Markdown it was shown from.
      const walk = (node: Element): void => {
        const heading = /^H([1-6])$/u.exec(node.tagName);
        if (heading !== null)
          lines.push('', `${'#'.repeat(Number(heading[1]))} ${inline(node)}`, '');
        else if (node.tagName === 'PRE') lines.push('', node.textContent ?? '', '');
        else if (node.tagName === 'TR')
          lines.push(`| ${[...node.children].map(inline).join(' | ')} |`);
        else if (node.tagName === 'LI') {
          const inner = [...node.children].filter(({ tagName }) => /^[OU]L$/u.test(tagName));
          const own = node.cloneNode(true) as Element;
          for (const list of own.querySelectorAll('ul, ol')) list.remove();
          lines.push(`- ${inline(own)}`);
          inner.forEach(walk);
        } else if (node.tagName === 'P') lines.push('', inline(node), '');
        else if (node.children.length === 0) lines.push(inline(node));
        else for (const child of node.children) walk(child);
      };
      for (const part of message?.querySelectorAll('.pal-streaming-content') ?? []) walk(part);
      return lines
        .join('\n')
        .replace(/\n{3,}/gu, '\n\n')
        .trim();
    });
  }

  /** Says something and waits for the answer. Null when the product shows that it failed. */
  async tell(text: string): Promise<string | null> {
    this.guard();
    this.turns += 1;
    this.talk.push({ who: 'person', text });
    if ((await this.page.$('[aria-label="Message Product Pal"]')) === null)
      await (await this.page.$('.product-pal-collapsed button'))?.click();
    const composer = await this.page.waitForSelector('[aria-label="Message Product Pal"]', {
      timeout: 60_000,
    });
    const before = await this.replies();
    await composer!.focus();
    // A line break typed as Enter would send the message, so the text goes in as one insertion.
    await this.page.keyboard.sendCharacter(text.trim().replace(/\s*\n\s*/gu, ' '));
    await this.page.keyboard.press('Enter');
    for (;;) {
      const now = await this.replies();
      if (now[0] > before[0] || now[1] > before[1]) {
        await sleep(2000);
        const reply = now[0] > before[0] ? await this.lastAnswer() : null;
        this.talk.push({ who: 'product', text: reply ?? '(no answer)' });
        return reply;
      }
      this.guard();
      await sleep(1000);
    }
  }

  /** The way through the page for the export, as a person goes it. */
  async exportApp(patienceMs = 60_000): Promise<void> {
    await this.page.reload({ waitUntil: 'networkidle2', timeout: 120_000 });
    await this.page.waitForSelector('.export-workspace', { timeout: patienceMs });
    const pressWhenReady = async (label: string): Promise<void> => {
      await this.page.waitForFunction(
        (wanted) =>
          [...document.querySelectorAll<HTMLButtonElement>('.export-workspace button')].some(
            (item) => item.textContent?.trim().toLowerCase() === wanted && !item.disabled,
          ),
        { timeout: patienceMs, polling: 500 },
        label,
      );
      await this.press(new RegExp(`^${label}$`, 'u'), '.export-workspace');
    };
    await pressWhenReady('check files');
    await pressWhenReady('confirm files');
    await this.page.waitForFunction(
      () =>
        document.querySelector<HTMLButtonElement>('button[form="export-form"]')?.disabled === false,
      { timeout: patienceMs, polling: 500 },
    );
    this.presses += 1;
    this.talk.push({ who: 'button', text: 'Export' });
    await this.page.click('button[form="export-form"]');
    await this.page.waitForFunction(() => /Export saved\./u.test(document.body.innerText), {
      timeout: patienceMs * 3,
      polling: 500,
    });
  }
}

/** The folder a person picks for the export. What the product writes there goes to the record. */
const fakeFolder = (): void => {
  const written = new Set<string>();
  const make = (prefix: string): object => ({
    kind: 'directory',
    name: prefix || 'export',
    getDirectoryHandle: async (name: string) => make(prefix ? `${prefix}/${name}` : name),
    removeEntry: async (name: string) => void written.delete(prefix ? `${prefix}/${name}` : name),
    getFileHandle: async (name: string, settings?: { create?: boolean }) => {
      const path = prefix ? `${prefix}/${name}` : name;
      if (settings?.create !== true && !written.has(path))
        throw new DOMException(`${path} was not found`, 'NotFoundError');
      return {
        kind: 'file',
        name,
        createWritable: async () => {
          const parts: string[] = [];
          return {
            write: async (data: BlobPart) =>
              void parts.push(typeof data === 'string' ? data : await new Blob([data]).text()),
            close: async () => {
              await (
                window as unknown as { __writeExport(path: string, text: string): Promise<void> }
              ).__writeExport(path, parts.join(''));
              written.add(path);
            },
          };
        },
      };
    },
  });
  (window as unknown as { showDirectoryPicker: () => Promise<object> }).showDirectoryPicker =
    async () => make('');
};
