import { readFile, writeFile } from 'node:fs/promises';
import type { AppBrowserVisit } from '@vibeproductpal/application';
import { AppBrowser } from './browser';
import { InstalledChromeHost } from './chrome-host';
import { line } from './printable';
import { VIEWER_PROTOCOL, type ViewerAnswer } from './viewer-report';

/**
 * The one program of the viewer sandbox: makes the visit it is given with the same driver, the
 * same browser host and the same origin gate as a person's own computer, and writes the report.
 */
const [, , visitPath = '', reportPath = ''] = process.argv;
const visit = JSON.parse(await readFile(visitPath, 'utf8')) as AppBrowserVisit;
const host = new InstalledChromeHost();
const answer = await new AppBrowser(host).visit(visit).then(
  (report): ViewerAnswer => ({ protocol: VIEWER_PROTOCOL, origin: visit.origin, report }),
  (caught: unknown): ViewerAnswer => ({
    protocol: VIEWER_PROTOCOL,
    origin: visit.origin,
    error: line(caught instanceof Error ? caught.message : 'The visit failed.'),
  }),
);
await writeFile(reportPath, JSON.stringify(answer));
await host.idle();
