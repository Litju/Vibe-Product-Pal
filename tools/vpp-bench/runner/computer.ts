/**
 * Whether the computer itself is still sound. When the product stops answering in the middle of a
 * trial, this decides whose fault that is. It asks things that have nothing to do with the product:
 * a process of its own that answers a request, and a browser of its own that opens a page.
 */
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

/** A sound computer needs well under a second for each. */
const PATIENCE = 20_000;
const SERVER =
  "require('node:http').createServer((q,s)=>s.end('<title>sound</title>')).listen(0,'127.0.0.1',function(){console.log(this.address().port)})";

/** Ends with what `work` gives, or fails when that takes too long. */
export const within = async <T>(ms: number, what: string, work: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_done, fail) => {
        timer = setTimeout(() => fail(new Error(`${what} took more than ${ms / 1000} s`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/** What is wrong with the computer, or null when it does its work. */
export const computerProblem = async (
  chrome: string,
  patience = PATIENCE,
): Promise<string | null> => {
  const child = spawn(process.execPath, ['-e', SERVER], { stdio: ['ignore', 'pipe', 'ignore'] });
  let browser: Awaited<ReturnType<typeof puppeteer.launch>> | undefined;
  try {
    const port = await within(
      patience,
      'starting a process',
      new Promise<string>((done, fail) => {
        child.once('error', fail);
        child.once('exit', () => fail(new Error('a process of its own ended at once')));
        child.stdout.once('data', (data: Buffer) => done(data.toString().trim()));
      }),
    );
    const at = `http://127.0.0.1:${port}/`;
    const reply = await fetch(at, { signal: AbortSignal.timeout(patience) });
    if (!(await reply.text()).includes('sound')) return 'a process of its own answered wrongly';
    const started = puppeteer.launch({
      executablePath: chrome,
      headless: true,
      protocolTimeout: patience,
      args: ['--no-first-run', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])],
    });
    // One that comes up too late is closed all the same.
    void started.then((late) => (browser ??= late)).catch(() => undefined);
    browser = await within(patience, 'starting a browser', started);
    const page = await browser.newPage();
    await page.goto(at, { timeout: patience });
    return (await page.title()) === 'sound' ? null : 'a fresh page did not show what was sent';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    child.kill('SIGKILL');
    await within(5000, 'closing a browser', browser?.close() ?? Promise.resolve()).catch(
      () => void browser?.process()?.kill('SIGKILL'),
    );
  }
};
