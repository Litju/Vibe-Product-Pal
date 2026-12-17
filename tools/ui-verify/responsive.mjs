/**
 * Responsive sweep: every surface at every width, with an overflow audit.
 *
 *   CHROME_PATH=… node responsive.mjs [widths] [surfaces]
 *     widths   comma list, default 1440,1280,1024,768,390
 *     surfaces comma list of home,Plan,Structure,Design,Preview,Export
 *
 * Writes out/responsive/<width>-<surface>.png and out/responsive/report.json.
 * An element "escapes" when its box crosses the viewport's right edge and no
 * ancestor clips it (overflow other than visible). Escapes and document-level
 * horizontal scroll are failures.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureDir, launch, newPage, openHome, openProject, origin, outDir, preflight, seedRouteLog, selectArena, settle, withoutToasts } from './lib.mjs';

const out = ensureDir(join(outDir, 'responsive'));
const widths = (process.argv[2] ?? '1440,1280,1024,768,390').split(',').map(Number);
const surfaces = (process.argv[3] ?? 'home,Plan,Structure,Design,Preview,Export').split(',');
const heightFor = (width) => (width <= 430 ? 844 : width <= 1024 ? 768 : 900);

const audit = () => {
  const vw = document.documentElement.clientWidth;
  const escapes = [];
  for (const element of document.body.querySelectorAll('*')) {
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0 || rect.right <= vw + 1) continue;
    const style = getComputedStyle(element);
    if (style.visibility === 'hidden' || style.position === 'fixed') continue;
    let clipped = false;
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const ps = getComputedStyle(parent);
      if (ps.overflowX !== 'visible' || ps.overflow === 'hidden' || ps.overflow === 'clip') {
        if (parent.getBoundingClientRect().right <= vw + 1) {
          clipped = true;
          break;
        }
      }
    }
    if (clipped) continue;
    escapes.push({ tag: element.tagName.toLowerCase(), cls: String(element.className?.baseVal ?? element.className).slice(0, 60), right: Math.round(rect.right), text: (element.textContent ?? '').trim().slice(0, 40) });
  }
  return {
    docScroll: document.documentElement.scrollWidth > vw + 1 || document.body.scrollWidth > vw + 1,
    escapes: escapes.slice(0, 12),
    escapeCount: escapes.length,
  };
};

await preflight();
const browser = await launch();
const report = {};
let findings = 0;
try {
  const id = surfaces.some((s) => s !== 'home') ? await seedRouteLog() : null;
  for (const width of widths) {
    const page = await newPage(browser, width, heightFor(width));
    try {
      for (const surface of surfaces) {
        if (surface === 'home') await openHome(page);
        else {
          if (!page.url().startsWith(origin) || !(await page.$('.vpp-web-shell'))) await openProject(page, id);
          await selectArena(page, surface);
        }
        await withoutToasts(page);
        await settle(page, 500);
        await page.screenshot({ path: join(out, `${width}-${surface}.png`) });
        const result = await page.evaluate(audit);
        report[`${width}-${surface}`] = { ...result, errors: page.errors.splice(0) };
        if (result.docScroll || result.escapeCount > 0) findings += 1;
        console.log(`${width} ${surface}: ${result.docScroll ? 'DOC SCROLLS · ' : ''}${result.escapeCount} escaping${result.escapeCount ? ' ' + JSON.stringify(result.escapes.slice(0, 3)) : ''}`);
      }
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}
writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2));
console.log(`\n${Object.keys(report).length - findings} of ${Object.keys(report).length} surfaces without overflow`);
process.exitCode = findings === 0 ? 0 : 1;
