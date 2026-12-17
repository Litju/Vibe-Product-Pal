/** node probe.mjs "<js expression evaluated in the home page>" */
import { launch, newPage, openHome } from './lib.mjs';
const browser = await launch();
try {
  const page = await newPage(browser);
  await openHome(page);
  console.log(JSON.stringify(await page.evaluate(process.argv[2]), null, 1));
} finally { await browser.close(); }
