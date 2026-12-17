/** Ad-hoc snapshot: node snap.mjs <scenario> [width height] — writes out/snap-<scenario>.png */
import { join } from 'node:path';
import { createProject, ensureDir, launch, newPage, openHome, openProject, outDir, selectArena, seedRouteLog, settle, withoutToasts, writeBrief } from './lib.mjs';

export const seedGarden = async () => {
  const id = await createProject();
  await writeBrief(id, 'product-direction', 'A calm journal for home gardeners.');
  await writeBrief(id, 'primary-user', 'People who grow vegetables at home, on a balcony or a small plot.');
  await writeBrief(id, 'problem', 'What was planted, where and when lives in memory and old photos.');
  await writeBrief(id, 'constraints-and-boundaries', 'Must sync with a smart irrigation system.', 'Rejected');
  await writeBrief(id, 'open-decisions', 'Whether one garden can be shared by two gardeners.', 'Unresolved');
  return id;
};

const scenario = process.argv[2] ?? 'garden';
const width = Number(process.argv[3] ?? 1440);
const height = Number(process.argv[4] ?? 900);
const arena = process.argv[5];
ensureDir(outDir);
const browser = await launch();
try {
  const page = await newPage(browser, width, height);
  if (scenario === 'home') await openHome(page);
  else {
    const id = scenario === 'routelog' ? await seedRouteLog() : scenario === 'fresh' ? await createProject() : await seedGarden();
    await openProject(page, id);
    if (arena) await selectArena(page, arena);
  }
  await withoutToasts(page);
  await settle(page, 800);
  await page.screenshot({ path: join(outDir, `snap-${scenario}${arena ? '-' + arena : ''}.png`) });
  if (process.env.EVAL) console.log(JSON.stringify(await page.evaluate(process.env.EVAL), null, 1));
  console.log('errors:', page.errors.length ? page.errors.slice(0, 5) : 'none');
} finally {
  await browser.close();
}
