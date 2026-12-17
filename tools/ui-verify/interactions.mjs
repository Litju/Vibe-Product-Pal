/**
 * Interaction and keyboard checks against the running app, in Chromium.
 *
 *   CHROME_PATH=… node interactions.mjs [filter]
 *
 * Each check drives the real UI with real key presses and clicks and asserts
 * what a person would notice: where focus is, what opened or closed, what was
 * saved. Results go to stdout and out/interactions/report.json.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  api,
  createProject,
  ensureDir,
  launch,
  mustClick,
  newPage,
  openHome,
  openProject,
  outDir,
  preflight,
  seedRouteLog,
  selectArena,
  settle,
  sleep,
  workspace,
  writeBrief,
} from './lib.mjs';
import { CheckFailure, expect, runChecks } from './runner.mjs';
import { seedFullBrief, seedUntil, start } from './seeds.mjs';

const out = ensureDir(join(outDir, 'interactions'));
const filter = process.argv[2] ?? '';

const seedGarden = async () => {
  const id = await createProject();
  await writeBrief(id, 'product-direction', 'A calm journal for home gardeners.');
  await writeBrief(id, 'primary-user', 'People who grow vegetables at home, on a balcony or a small plot.');
  await writeBrief(id, 'problem', 'What was planted, where and when lives in memory and old photos.');
  return id;
};

/** Name and role of the focused element, the way a screen reader would start. */
const focused = (page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    if (element === null || element === document.body)
      return {
        name: '(body)',
        tag: 'body',
        role: null,
        ring: 'none',
        visible: false,
        inProjectsWorkspace: false,
        workspaceControlIndex: -1,
      };
    const name = (element.getAttribute('aria-label') ?? element.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 60);
    const style = getComputedStyle(element);
    const ring = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0 ? 'outline' : style.boxShadow !== 'none' ? 'shadow' : 'none';
    const workspaceControls = [...document.querySelectorAll('.projects-workspace button:not(:disabled)')].filter(
      (button) => button.getClientRects().length > 0,
    );
    return {
      name,
      tag: element.tagName.toLowerCase(),
      role: element.getAttribute('role'),
      ring,
      visible: element.matches(':focus-visible'),
      inProjectsWorkspace: element.closest('.projects-workspace') !== null,
      workspaceControlIndex: workspaceControls.indexOf(element),
    };
  });

const press = async (page, key, times = 1) => {
  for (let i = 0; i < times; i += 1) await page.keyboard.press(key);
  await sleep(180);
};

const clickByLabel = async (page, label, selector = 'button') => {
  const handle = await page.evaluateHandle(
    (name, css) => [...document.querySelectorAll(css)].find((node) => (node.getAttribute('aria-label') ?? node.textContent ?? '').trim() === name) ?? null,
    label,
    selector,
  );
  const element = handle.asElement();
  if (element === null) throw new CheckFailure(`No ${selector} named "${label}"`);
  await element.click();
  await sleep(300);
};

const focusByLabel = async (page, label, selector = 'button') => {
  const ok = await page.evaluate(
    (name, css) => {
      const node = [...document.querySelectorAll(css)].find((candidate) => (candidate.getAttribute('aria-label') ?? candidate.textContent ?? '').trim() === name);
      node?.focus();
      return node !== undefined;
    },
    label,
    selector,
  );
  if (!ok) throw new CheckFailure(`No ${selector} named "${label}" to focus`);
};



/* ------------------------------------------------------ source editing */
/** A prototype in progress: the design is saved, Preview is built and editable. */
const seedPrototype = async () => {
  const id = await seedUntil('Product');
  const started = await start(id, 'Product');
  if (started.status !== 200) throw new Error(`Preview could not be built (${started.status})`);
  return id;
};

const sourceFile = async (id, path) =>
  (await workspace(id, 'Product')).artifact?.source?.files?.find((file) => file.path === path);

const waitFor = async (probe, timeout, label) => {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new CheckFailure(`Timed out waiting for ${label}`);
    await sleep(400);
  }
};

const openCode = async (page, id) => {
  await openProject(page, id);
  await selectArena(page, 'Preview');
  await mustClick(page, 'Code');
  await page.waitForSelector('.cm-content', { timeout: 30_000 });
  await sleep(400);
};

const openSourceFile = async (page, name) => {
  const opened = await page.evaluate((file) => {
    const row = [...document.querySelectorAll('.source-file')].find((node) => node.textContent.trim() === file);
    row?.click();
    return row !== undefined;
  }, name);
  if (!opened) throw new CheckFailure(`${name} is not in the file tree`);
  await page.waitForFunction((file) => document.querySelector('.source-breadcrumb .is-current')?.textContent === file, { timeout: 10_000 }, name);
  await sleep(300);
};

/**
 * Places the caret at the end of the document the way a person would: scroll
 * the editor to the bottom, click after the last line, press End. (The editor
 * renders only the lines in view, so Ctrl+End alone stops at the last line
 * currently drawn.)
 */
const caretToEnd = async (page) => {
  await page.evaluate(() => {
    const scroller = document.querySelector('.cm-scroller');
    scroller.scrollTop = scroller.scrollHeight;
  });
  await sleep(300);
  const point = await page.evaluate(() => {
    const lines = [...document.querySelectorAll('.cm-content .cm-line')];
    const rect = lines.at(-1).getBoundingClientRect();
    const view = document.querySelector('.cm-scroller').getBoundingClientRect();
    return { x: Math.min(rect.left + 24, view.right - 8), y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(point.x, point.y);
  await page.keyboard.press('End');
  await sleep(100);
};

const patchRequests = (page) => {
  const times = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/commands/prototype') && (request.postData() ?? '').includes('"action":"save"'))
      times.push(Date.now());
  });
  return times;
};

const runProductChecks = async (page) => {
  await page.evaluate(() => [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Run checks')?.click());
  await sleep(500);
  return await waitFor(
    async () => {
      const state = await page.$eval('.source-save-state', (node) => node.textContent ?? '');
      return /Running/u.test(state) ? null : state;
    },
    240_000,
    'checks to finish',
  );
};

/* ------------------------------------------------------------------ checks */
const CHECKS = {
  'projects · tab order reaches every card with a visible ring': async (page) => {
    const id = await createProject();
    void id;
    await openHome(page);
    const seen = [];
    const expectedControls = await page.$$eval(
      '.projects-workspace button:not(:disabled)',
      (buttons) => buttons.filter((button) => button.getClientRects().length > 0).length,
    );
    const visited = new Set();
    for (let i = 0; i <= expectedControls; i += 1) {
      await press(page, 'Tab');
      const item = await focused(page);
      // Next's devtools portal becomes a focus stop after the app surface. It
      // is outside the product and has no product focus treatment to verify.
      if (!item.inProjectsWorkspace) {
        expect(
          visited.size === expectedControls,
          `Focus left Projects at ${visited.size} of ${expectedControls} controls (${item.tag} "${item.name}")`,
        );
        expect(
          item.tag === 'nextjs-portal' || item.tag === 'body',
          `Focus left Projects unexpectedly: ${item.tag} "${item.name}"`,
        );
        break;
      }
      expect(
        item.workspaceControlIndex >= 0,
        `Focused a Projects element outside the expected button order: ${item.tag} "${item.name}"`,
      );
      expect(
        !visited.has(item.workspaceControlIndex),
        `Projects control ${item.workspaceControlIndex} received focus more than once`,
      );
      visited.add(item.workspaceControlIndex);
      seen.push(item);
    }
    expect(
      visited.size === expectedControls,
      `Visited ${visited.size} of ${expectedControls} focusable Projects controls before leaving the surface`,
    );
    const names = seen.map((item) => item.name);
    expect(names.some((name) => /New project/u.test(name)), `New project not reached: ${names.join(' | ')}`);
    expect(names.some((name) => /^Open /u.test(name) || /Untitled project/u.test(name)), `No card reached: ${names.join(' | ')}`);
    expect(names.some((name) => /More actions for/u.test(name)), `Card menu not reached: ${names.join(' | ')}`);
    const unringed = seen.filter((item) => item.name !== '(body)' && item.ring === 'none');
    expect(unringed.length === 0, `Focused without a visible ring: ${unringed.map((item) => item.name).join(', ')}`);
    return names.join(' → ');
  },
  'projects · card menu opens from the keyboard, arrows move, Escape returns focus': async (page) => {
    await createProject();
    await openHome(page);
    const trigger = await page.$('.projects-row-menu-trigger');
    await trigger.focus();
    await press(page, 'Enter');
    await sleep(250);
    const first = await focused(page);
    expect(first.role === 'menuitem', `Menu did not take focus (focus on ${first.name})`);
    await press(page, 'ArrowDown');
    const second = await focused(page);
    expect(second.role === 'menuitem' && second.name !== first.name, `ArrowDown did not move (${first.name} → ${second.name})`);
    await press(page, 'Escape');
    await sleep(250);
    const back = await focused(page);
    expect(/More actions for/u.test(back.name), `Focus did not return to the trigger (on ${back.name})`);
    expect((await page.$('.menu-popup')) === null, 'Menu still open after Escape');
    return `${first.name} → ${second.name} → back to trigger`;
  },
  'projects · rename dialog focuses the name, Escape cancels without saving': async (page) => {
    const id = await createProject();
    await openHome(page);
    await page.focus('.projects-row-menu-trigger');
    await press(page, 'Enter');
    await sleep(250);
    await press(page, 'Enter');
    await sleep(400);
    const field = await focused(page);
    expect(field.tag === 'input', `Rename did not focus the input (on ${field.name})`);
    await page.keyboard.type(' changed');
    await press(page, 'Escape');
    await sleep(400);
    expect((await page.$('#projects-rename-input')) === null, 'Dialog still open after Escape');
    const listed = await api('/api/projects');
    const project = listed.body.entries.find((entry) => entry.projectId === id);
    expect(!/changed/u.test(JSON.stringify(project)), 'Escape saved the name');
    return 'input focused; Escape closed without saving';
  },
  'projects · rename saves with Enter': async (page) => {
    const id = await createProject();
    await openHome(page);
    await page.focus('.projects-row-menu-trigger');
    await press(page, 'Enter');
    await sleep(250);
    await press(page, 'Enter');
    await sleep(400);
    await page.evaluate(() => {
      const input = document.querySelector('#projects-rename-input');
      input.select();
    });
    await page.keyboard.type('Renamed by keyboard');
    await press(page, 'Enter');
    await sleep(900);
    const listed = await api('/api/projects');
    const project = listed.body.entries.find((entry) => entry.projectId === id);
    expect(JSON.stringify(project).includes('Renamed by keyboard'), `Not renamed: ${JSON.stringify(project).slice(0, 200)}`);
    return 'renamed through the canonical API';
  },
  'projects · Active / Archived switch is a pressed toggle': async (page) => {
    await createProject();
    await openHome(page);
    const before = await page.evaluate(() => [...document.querySelectorAll('.projects-controls .segmented button')].map((b) => b.getAttribute('aria-pressed')));
    await page.evaluate(() => document.querySelectorAll('.projects-controls .segmented button')[1].click());
    await sleep(300);
    const after = await page.evaluate(() => [...document.querySelectorAll('.projects-controls .segmented button')].map((b) => b.getAttribute('aria-pressed')));
    expect(before[0] === 'true' && after[1] === 'true' && after[0] !== 'true', `aria-pressed did not follow: ${before} → ${after}`);
    return `${before} → ${after}`;
  },
  'studio · stepper arrows, Home and End move focus across reachable steps': async (page) => {
    const id = await seedRouteLog();
    await openProject(page, id);
    await page.focus('nav[aria-label="Project steps"] button[aria-current="page"]');
    const start = await focused(page);
    await press(page, 'Home');
    const home = await focused(page);
    await press(page, 'ArrowRight');
    const right = await focused(page);
    await press(page, 'End');
    const end = await focused(page);
    await press(page, 'ArrowLeft');
    const left = await focused(page);
    expect(/Plan/u.test(home.name), `Home went to ${home.name}`);
    expect(/Structure/u.test(right.name), `ArrowRight went to ${right.name}`);
    expect(/Export/u.test(end.name), `End went to ${end.name}`);
    expect(/Preview/u.test(left.name), `ArrowLeft went to ${left.name}`);
    expect(home.ring !== 'none', 'Step focus has no visible ring');
    await press(page, 'Enter');
    await settle(page);
    const arena = await page.evaluate(() => document.querySelector('.vpp-web-shell')?.getAttribute('data-arena'));
    expect(arena === 'Product', `Enter on Preview opened ${arena}`);
    return `${start.name} → Home ${home.name} → ${right.name} → End ${end.name} → ${left.name} → Enter opens Preview`;
  },
  'studio · header project menu and account dialog close with Escape and return focus': async (page) => {
    const id = await seedGarden();
    await openProject(page, id);
    await page.focus('.active-project-trigger');
    await press(page, 'Enter');
    await sleep(250);
    const item = await focused(page);
    expect(item.role === 'menuitem', `Project menu did not take focus (on ${item.name})`);
    await press(page, 'Escape');
    await sleep(250);
    const back = await focused(page);
    expect(/Project menu/u.test(back.name), `Focus did not return to the project menu (on ${back.name})`);
    await page.focus('.account-avatar');
    await press(page, 'Enter');
    await sleep(400);
    const inDialog = await page.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null);
    expect(inDialog, 'Account dialog did not take focus');
    await press(page, 'Escape');
    await sleep(400);
    const avatar = await focused(page);
    expect(avatar.name === 'Account', `Focus did not return to the avatar (on ${avatar.name})`);
    return 'menu → Escape → trigger; account → Escape → avatar';
  },
  'plan · write a line with the keyboard and save it': async (page) => {
    const id = await seedGarden();
    await openProject(page, id);
    await page.evaluate(() => document.querySelectorAll('.ledger-entry')[3].querySelector('button[aria-label="Write"]').focus());
    const button = await focused(page);
    expect(button.ring !== 'none', 'Write button has no visible focus ring');
    await press(page, 'Enter');
    await sleep(250);
    const editor = await focused(page);
    expect(editor.tag === 'textarea', `Editor did not take focus (on ${editor.name})`);
    await page.keyboard.type('One place that remembers the garden.');
    await press(page, 'Tab');
    const save = await focused(page);
    expect(/Save and confirm/u.test(save.name), `Tab from the editor went to ${save.name}`);
    await press(page, 'Enter');
    await sleep(1500);
    const brief = await workspace(id, 'Brainstorm');
    const written = JSON.stringify(brief).includes('One place that remembers the garden.');
    expect(written, 'The line was not saved canonically');
    return 'Write → textarea → Tab → Save and confirm → saved';
  },
  'plan · review the plan, save it, and Structure opens': async (page) => {
    const id = await seedFullBrief();
    await openProject(page, id);
    await clickByLabel(page, 'Review plan');
    await settle(page);
    const heading = await page.evaluate(() => document.querySelector('.review-spread h1, .review-spread h2')?.textContent);
    expect(/What we know/u.test(heading ?? ''), `Review did not open (${heading})`);
    const primaryHidden = await page.evaluate(() => ![...document.querySelectorAll('.stage-bar button')].some((b) => /Start Structure/u.test(b.textContent)));
    expect(primaryHidden, 'Start Structure still offered while reviewing');
    await clickByLabel(page, 'Save plan');
    await sleep(1500);
    await settle(page);
    const brief = await workspace(id, 'Brainstorm');
    expect(brief.project?.arenas?.Brainstorm?.currentAcceptedSnapshotId !== undefined, 'Plan was not saved canonically');
    const after = await page.evaluate(() => ({
      arena: document.querySelector('.vpp-web-shell')?.getAttribute('data-arena'),
      structureEnabled: !document.querySelector('nav[aria-label="Project steps"] button[data-arena="System"]')?.disabled,
    }));
    expect(after.structureEnabled, 'Structure step still locked after saving');
    await page.evaluate(() => document.querySelector('nav[aria-label="Project steps"] button[data-arena="System"]').click());
    await sleep(1500);
    await settle(page);
    const opened = await page.evaluate(() => document.querySelector('.vpp-web-shell')?.getAttribute('data-arena'));
    expect(opened === 'System', `The frontier step opened ${opened}`);
    return `saved on ${after.arena}; Structure became the frontier and opened from the journey`;
  },
  'projects · delete asks first and removes only on confirm': async (page) => {
    const id = await createProject();
    await openHome(page);
    await page.focus('.projects-row-menu-trigger');
    await press(page, 'Enter');
    await sleep(250);
    await press(page, 'End');
    const item = await focused(page);
    expect(/Delete/u.test(item.name), `End did not reach Delete (${item.name})`);
    await press(page, 'Enter');
    await sleep(400);
    const dialog = await page.evaluate(() => document.querySelector('[role="dialog"], [role="alertdialog"]')?.textContent ?? '');
    expect(/Delete/u.test(dialog), 'No confirmation dialog');
    await press(page, 'Escape');
    await sleep(400);
    let listed = await api('/api/projects');
    expect(listed.body.entries.some((entry) => entry.projectId === id), 'Escape deleted the project');
    await page.focus('.projects-row-menu-trigger');
    await press(page, 'Enter');
    await sleep(250);
    await press(page, 'End');
    await press(page, 'Enter');
    await sleep(400);
    await page.evaluate(() => [...document.querySelectorAll('[role="dialog"] button, [role="alertdialog"] button')].find((b) => /^Delete/u.test(b.textContent.trim()))?.click());
    await sleep(1200);
    listed = await api('/api/projects');
    expect(!listed.body.entries.some((entry) => entry.projectId === id), 'Confirmed delete did not remove the project');
    return 'Escape kept it; Delete removed it';
  },
  'plan · composer: Shift+Enter adds a line, Enter sends': async (page) => {
    const id = await seedGarden();
    await openProject(page, id);
    await page.focus('#product-pal-composer');
    await page.keyboard.type('First line');
    await page.keyboard.down('Shift');
    await page.keyboard.press('Enter');
    await page.keyboard.up('Shift');
    await page.keyboard.type('second line');
    const value = await page.$eval('#product-pal-composer', (node) => node.value);
    expect(value === 'First line\nsecond line', `Shift+Enter gave ${JSON.stringify(value)}`);
    await press(page, 'Enter');
    await sleep(1200);
    const after = await page.$eval('#product-pal-composer', (node) => node.value);
    const sent = await page.evaluate(() => document.querySelector('[aria-label="Product Pal conversation"]')?.textContent.includes('second line'));
    expect(after === '' && sent, `Enter did not send (value ${JSON.stringify(after)}, in conversation ${sent})`);
    return 'newline kept; Enter sent and cleared';
  },
  'studio · fold Product Pal to the margin and back': async (page) => {
    const id = await seedRouteLog();
    await openProject(page, id);
    await selectArena(page, 'Structure');
    await clickByLabel(page, 'Fold Product Pal into the margin');
    await settle(page);
    const folded = await page.evaluate(() => document.querySelector('.vpp-web-shell').getAttribute('data-pal'));
    expect(folded === 'folded', `After fold data-pal=${folded}`);
    expect((await page.$('.pal-margin-tab')) !== null, 'No margin tab when folded');
    await page.evaluate(() => document.querySelector('.pal-margin-tab button[aria-label="Open Product Pal"]').click());
    await settle(page);
    const open = await page.evaluate(() => document.querySelector('.vpp-web-shell').getAttribute('data-pal'));
    expect(open === 'open', `After unfold data-pal=${open}`);
    return 'open → folded (margin tab) → open';
  },
  'structure · search narrows the canvas; selecting a part opens the inspector': async (page) => {
    const id = await seedRouteLog();
    await openProject(page, id);
    await selectArena(page, 'Structure');
    await page.focus('.graph-search input');
    await page.keyboard.type('store');
    await sleep(400);
    const dimmed = await page.evaluate(() => [...document.querySelectorAll('.system-component-node')].map((n) => [n.textContent.slice(0, 40), n.classList.contains('is-dimmed')]));
    const storeLit = dimmed.some(([text, dim]) => /Route store/u.test(text) && !dim);
    const othersDim = dimmed.filter(([text]) => !/Route store/u.test(text)).every(([, dim]) => dim);
    expect(storeLit && othersDim, `Search did not narrow: ${JSON.stringify(dimmed)}`);
    await page.evaluate(() => {
      const input = document.querySelector('.graph-search input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.evaluate(() => [...document.querySelectorAll('.react-flow__node')].find((n) => n.textContent.includes('Route log API'))?.click());
    await sleep(400);
    const inspector = await page.evaluate(() => document.querySelector('.system-inspector')?.textContent.includes('Route log API'));
    expect(inspector, 'Inspector did not show the selected part');
    return 'search lit only Route store; inspector shows Route log API';
  },
  'design · Enter selects and opens the inspector; arrows nudge, Shift moves by the grid': async (page) => {
    // A design in progress (a saved design is not editable until it is reopened).
    const id = await seedUntil('Design');
    await start(id, 'Design');
    await openProject(page, id);
    await selectArena(page, 'Design');
    await settle(page, 800);
    const target = await page.evaluate(() => {
      const nodes = [...document.querySelectorAll('.design-object')];
      const node = nodes.find((n) => /button|action/iu.test(n.getAttribute('aria-label') ?? '')) ?? nodes.at(-1);
      node.focus();
      return node.getAttribute('aria-label');
    });
    await press(page, 'Enter');
    const readX = () => page.evaluate(() => {
      const field = [...document.querySelectorAll('.design-inspector input')].find((input) => /^x$/iu.test(input.getAttribute('aria-label') ?? input.closest('label')?.textContent?.trim() ?? ''));
      return field === undefined ? null : Number(field.value);
    });
    const x0 = await readX();
    const startX = (await workspace(id, 'Design')).artifact?.nodes?.find((item) => item.label === target)?.x;
    await page.evaluate((name) => [...document.querySelectorAll('.design-object')].find((n) => n.getAttribute('aria-label') === name)?.focus(), target);
    await press(page, 'ArrowRight');
    await sleep(1500);
    const x1 = await readX();
    await page.evaluate((name) => [...document.querySelectorAll('.design-object')].find((n) => n.getAttribute('aria-label') === name)?.focus(), target);
    await page.keyboard.down('Shift');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.up('Shift');
    await sleep(1500);
    const x2 = await readX();
    const failed = await page.evaluate(() => document.body.textContent.includes('could not be saved'));
    expect(!failed, 'A nudge was not saved');
    expect(x0 !== null, 'No X field in the inspector');
    expect(x1 === x0 + 1, `ArrowRight: ${x0} → ${x1}`);
    expect(x2 > x1 + 1, `Shift+ArrowRight: ${x1} → ${x2}`);
    // Saved, not just drawn: the canonical design holds the new position.
    const saved = await waitFor(async () => {
      const node = (await workspace(id, 'Design')).artifact?.nodes?.find((item) => item.label === target);
      // The inspector shows artboard coordinates; the node stores its offset in its parent.
      return node?.x === startX + (x2 - x0) ? node : null;
    }, 10_000, `x to move by ${x2 - x0}`);
    // Typing into the inspector saves too.
    await page.evaluate(() => {
      const field = [...document.querySelectorAll('.design-inspector label.num-field')].find((label) => label.querySelector('span')?.textContent === 'W')?.querySelector('input');
      field.focus();
      field.select();
    });
    await page.keyboard.type('200');
    await page.keyboard.press('Tab');
    const widened = await waitFor(async () => {
      const node = (await workspace(id, 'Design')).artifact?.nodes?.find((item) => item.label === target);
      return node?.width === 200 ? node : null;
    }, 10_000, 'width=200 to be saved').catch(async (error) => {
      const node = (await workspace(id, 'Design')).artifact?.nodes?.find((item) => item.label === target);
      const shown = await page.evaluate(() => [...document.querySelectorAll('.design-inspector label.num-field')].find((label) => label.querySelector('span')?.textContent === 'W')?.querySelector('input')?.value);
      throw new CheckFailure(`${error.message} (saved width ${node?.width}, field shows ${shown})`);
    });
    // Escape abandons an edit: the field shows the saved value again, nothing is sent.
    await page.evaluate(() => {
      const field = [...document.querySelectorAll('.design-inspector label.num-field')].find((label) => label.querySelector('span')?.textContent === 'W')?.querySelector('input');
      field.focus();
      field.select();
    });
    await page.keyboard.type('999');
    await page.keyboard.press('Escape');
    await sleep(800);
    const shown = await page.evaluate(() => [...document.querySelectorAll('.design-inspector label.num-field')].find((label) => label.querySelector('span')?.textContent === 'W')?.querySelector('input')?.value);
    const kept = (await workspace(id, 'Design')).artifact?.nodes?.find((item) => item.label === target)?.width;
    expect(shown === '200' && kept === 200, `Escape left the field at ${shown} and saved ${kept}`);
    return `${target}: x ${x0} → ${x1} → ${x2} on the artboard (saved offset ${startX} → ${saved.x}); width typed 200 (saved ${widened.width}); Escape reverted 999`;
  },
  'preview · Preview/Code switch and file tabs': async (page) => {
    const id = await seedRouteLog();
    await openProject(page, id);
    await selectArena(page, 'Preview');
    await page.evaluate(() => [...document.querySelectorAll('.prototype-screen-switch button')].find((n) => n.textContent.includes('Code'))?.click());
    await sleep(600);
    const editor = await page.$('.cm-editor');
    expect(editor !== null, 'Code view has no editor');
    const files = await page.$$eval('.source-file', (nodes) => nodes.map((n) => n.textContent.trim()).filter(Boolean));
    const target = files.find((name) => /styles\.css/u.test(name)) ?? files.at(-1);
    await page.evaluate((name) => [...document.querySelectorAll('.source-file')].find((n) => n.textContent.trim() === name)?.click(), target);
    await sleep(500);
    const tabs = await page.$$eval('.source-tab', (nodes) => nodes.map((n) => n.textContent.trim()));
    expect(tabs.some((tab) => tab.includes(target.replace(/\s.*/u, ''))), `Opening ${target} gave tabs ${tabs.join(', ')}`);
    await page.evaluate(() => [...document.querySelectorAll('.prototype-screen-switch button')].find((n) => n.textContent.includes('Preview'))?.click());
    await sleep(400);
    expect((await page.$('.product-source-preview-frame, .product-preview-viewport')) !== null, 'Preview did not come back');
    return `opened ${target}; tabs ${tabs.join(', ')}`;
  },
  'source · typing autosaves, Ctrl+S saves at once, and the tab marks the change': async (page) => {
    const id = await seedPrototype();
    await openCode(page, id);
    const patches = patchRequests(page);
    const before = await sourceFile(id, 'src/App.tsx');
    expect(before?.origin === 'materialized', `App.tsx starts as ${before?.origin}`);
    const changedBefore = await page.evaluate(() => document.querySelector('.source-tab.is-active .source-tab-changed') !== null);
    expect(!changedBefore, 'The tab shows a change before anything was typed');

    // 1. Type and stop: the editor saves on its own after a pause.
    await caretToEnd(page);
    const stampOne = `// harness autosave ${Date.now()}`;
    const typedAt = Date.now();
    await page.keyboard.type(`\n${stampOne}`);
    const typedEnd = Date.now();
    const saved = await waitFor(async () => {
      const file = await sourceFile(id, 'src/App.tsx');
      return file?.content.trimEnd().endsWith(stampOne) ? file : null;
    }, 20_000, 'the autosave');
    const firstPatch = patches.find((time) => time >= typedAt);
    expect(firstPatch !== undefined && firstPatch - typedEnd >= 400, `Autosave fired ${firstPatch === undefined ? 'never' : `${firstPatch - typedEnd}ms`} after the last key (expected ≥ 450ms of quiet)`);
    expect(saved.origin !== 'materialized', 'The saved file is still marked as generated');
    expect(saved.content.startsWith(before.content.trimEnd()), 'The edit did not land at the end of the file');
    await waitFor(() => page.$eval('.source-save-state', (node) => /App file saved/u.test(node.textContent)), 10_000, '"App file saved"');
    const changedAfter = await page.evaluate(() => document.querySelector('.source-tab.is-active .source-tab-changed, .source-file.is-active .source-file-changed') !== null);
    expect(changedAfter, 'The open tab does not mark the changed file');

    // 2. Type and press Ctrl+S straight away: saved without waiting for the pause.
    const stampTwo = `// harness ctrl-s ${Date.now()}`;
    await page.keyboard.type(`\n${stampTwo}`);
    const pressedAt = Date.now();
    await page.keyboard.down('Control');
    await page.keyboard.press('s');
    await page.keyboard.up('Control');
    await waitFor(async () => (await sourceFile(id, 'src/App.tsx'))?.content.includes(stampTwo), 20_000, 'the Ctrl+S save');
    const savePatch = patches.find((time) => time >= pressedAt);
    expect(savePatch !== undefined && savePatch - pressedAt < 440, `Ctrl+S sent its save ${savePatch === undefined ? 'never' : `${savePatch - pressedAt}ms`} after the key (an autosave would wait 450ms)`);
    return `autosave ${firstPatch - typedEnd}ms after typing; Ctrl+S ${savePatch - pressedAt}ms after the key; tab marked`;
  },
  'source · rapid edits across files survive tab and arena navigation': async (page) => {
    const id = await seedPrototype();
    await openCode(page, id);
    await caretToEnd(page);
    await page.keyboard.sendCharacter('\n// rapid App draft');
    await page.evaluate(() => [...document.querySelectorAll('button.source-file')]
      .find((node) => node.textContent.trim() === 'styles.css').click());
    const styleEditor = '.cm-content[aria-label="Edit src/styles.css"]';
    await page.waitForSelector(styleEditor);
    await page.focus(styleEditor);
    await page.keyboard.sendCharacter('/* rapid style draft */\n');
    await page.evaluate(() => [...document.querySelectorAll('nav[aria-label="Project steps"] button')]
      .find((node) => node.querySelector('.journey-step-name')?.textContent.trim() === 'Design').click());
    await page.waitForSelector('.vpp-web-shell[data-arena="Design"]');
    await waitFor(async () => {
      const [app, style] = await Promise.all([sourceFile(id, 'src/App.tsx'), sourceFile(id, 'src/styles.css')]);
      return app?.content.includes('rapid App draft') && style?.content.includes('rapid style draft');
    }, 30_000, 'both rapid edits in canonical source after navigation');
    return 'both source files saved after leaving Preview';
  },
  'source · a rejected save preserves the draft and blocks checks and approval': async (page) => {
    const id = await seedPrototype();
    await page.evaluateOnNewDocument(() => {
      const realFetch = window.fetch.bind(window);
      window.fetch = (url, init) => {
        if (typeof url === 'string' && url.endsWith('/commands/prototype') &&
            init?.method === 'POST' && JSON.parse(init.body).action === 'save' && !window.__retrySave) {
          return Promise.resolve(new Response(JSON.stringify({ success: false }), {
            status: 503, headers: { 'content-type': 'application/json' },
          }));
        }
        return realFetch(url, init);
      };
    });
    await openCode(page, id);
    const commands = [];
    page.on('request', (request) => {
      if (request.method() !== 'POST') return;
      if (request.url().endsWith('/commands/prototype') || request.url().endsWith('/checkpoints'))
        commands.push(request.postData());
    });
    await caretToEnd(page);
    await page.keyboard.sendCharacter('\n// retained after rejection');
    await waitFor(() => page.$eval('.source-save-state', (node) => /retry/u.test(node.textContent)), 15_000, 'unsaved draft error');
    expect(await page.$eval('.cm-content', (node) => node.textContent.includes('retained after rejection')), 'editor discarded the rejected draft');
    expect(await page.evaluate(() => [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Save preview').disabled), 'Save preview was available after a rejected save');
    await page.evaluate(() => [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Run checks').click());
    expect(commands.length === 0, 'checks or a checkpoint were sent with a rejected draft');
    expect(!(await sourceFile(id, 'src/App.tsx')).content.includes('retained after rejection'), 'rejected draft was present in canonical source');
    await clickByLabel(page, 'Back to your projects');
    await waitFor(() => page.$eval('.source-save-state', (node) => /retry/u.test(node.textContent)), 15_000, 'navigation blocked after rejected flush');
    expect(await page.$eval('.cm-content', (node) => node.textContent.includes('retained after rejection')), 'project navigation discarded the rejected draft');
    await page.evaluate(() => { window.__retrySave = true; });
    await clickByLabel(page, 'Back to your projects');
    await page.waitForSelector('.projects-workspace');
    expect((await sourceFile(id, 'src/App.tsx')).content.includes('retained after rejection'), 'leaving the project did not flush the draft');
    return 'project navigation stayed blocked until the rejected draft was saved';
  },
  'source · a style edit shows in the live preview': async (page) => {
    const id = await seedPrototype();
    await openCode(page, id);
    const redShare = async () => {
      await page.evaluate(() => [...document.querySelectorAll('.prototype-screen-switch button')].find((n) => n.textContent.includes('Preview'))?.click());
      await sleep(1500);
      const frame = await page.$('.product-source-preview-frame');
      const box = await frame.boundingBox();
      // A full capture, cropped to the preview (a clipped capture resizes the
      // page, which makes the preview redraw mid-capture).
      const shot = await page.screenshot({ encoding: 'base64' });
      const blank = await page.browser().newPage();
      const share = await blank.evaluate(async (data, area) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(area.width);
        canvas.height = Math.round(area.height);
        const context = canvas.getContext('2d');
        context.drawImage(image, -area.x, -area.y);
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let count = 0;
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 200 && pixels[i + 1] < 60 && pixels[i + 2] < 60) count += 1;
        return count / (pixels.length / 4);
      }, shot, box);
      await blank.close();
      await page.evaluate(() => [...document.querySelectorAll('.prototype-screen-switch button')].find((n) => n.textContent.includes('Code'))?.click());
      await page.waitForSelector('.cm-content', { timeout: 20_000 });
      await sleep(300);
      return share;
    };
    const before = await redShare();
    expect(before < 0.005, `The preview is already red before the edit (${(before * 100).toFixed(1)}%)`);
    await openSourceFile(page, 'styles.css');
    await caretToEnd(page);
    await page.keyboard.type('\n.app-shell { background: rgb(255, 0, 0) !important; }');
    await page.keyboard.down('Control');
    await page.keyboard.press('s');
    await page.keyboard.up('Control');
    await waitFor(async () => (await sourceFile(id, 'src/styles.css'))?.content.includes('rgb(255, 0, 0)'), 20_000, 'styles.css to save');
    const red = await redShare();
    expect(red > 0.03, `The preview did not take the saved style (${(red * 100).toFixed(1)}% red)`);
    return `preview repainted from the saved stylesheet: ${(before * 100).toFixed(1)}% → ${(red * 100).toFixed(1)}% of the preview in the new colour`;
  },
  'source · Run checks passes on the prototype as built': async (page) => {
    const id = await seedPrototype();
    await openCode(page, id);
    expect(await page.$eval('.product-build-state', (node) => node.dataset.verification) === 'not-checked', 'a new prototype claimed verification');
    const passed = await runProductChecks(page);
    const remaining = await page.$$eval('.diagnostic-row', (rows) => rows.length);
    expect(/passed/u.test(passed) && remaining === 0, `Checks on an untouched prototype: "${passed}", ${remaining} problem(s)`);
    const chip = await page.$eval('.product-build-state', (node) => node.textContent.trim());
    return `"${passed}"; header says "${chip}"`;
  },
  'source · Run checks reports a type error on its file, and the problem opens it': async (page) => {
    const id = await seedPrototype();
    await openCode(page, id);
    await caretToEnd(page);
    await page.keyboard.type("\nexport const harnessBroken: number = 'not a number';");
    await page.keyboard.down('Control');
    await page.keyboard.press('s');
    await page.keyboard.up('Control');
    await waitFor(async () => (await sourceFile(id, 'src/App.tsx'))?.content.includes('harnessBroken'), 20_000, 'the broken line to save');
    await waitFor(() => page.$eval('.source-save-state', (node) => /App file saved/u.test(node.textContent)), 10_000, '"App file saved"');
    await openSourceFile(page, 'styles.css');
    const failed = await runProductChecks(page);
    const problems = await page.$$eval('.diagnostic-row', (rows) => rows.map((row) => row.textContent.replace(/\s+/gu, ' ').trim()));
    expect(problems.length === 1, `Expected one problem, found ${problems.length}: ${problems.join(' | ').slice(0, 300)} (status "${failed}")`);
    expect(/src\/App\.tsx/u.test(problems[0]) && /TS2322/u.test(problems[0]) && /line \d+:\d+/u.test(problems[0]), `The problem does not name the file, code and line: ${problems[0]}`);
    const stage = await page.$eval('.stage-bar-status', (node) => node.textContent.trim());
    expect(/1 problem/u.test(stage), `The stage bar does not report the problem ("${stage}")`);
    const header = await page.$eval('.product-build-state', (node) => node.textContent.trim());
    expect(/1 problem/u.test(header), `The header chip does not report it ("${header}")`);
    await page.evaluate(() => [...document.querySelectorAll('.diagnostic-row button')].find((button) => button.textContent.trim() === 'src/App.tsx')?.click());
    await sleep(400);
    const current = await page.$eval('.source-breadcrumb .is-current', (node) => node.textContent);
    expect(current === 'App.tsx', `The problem opened ${current}`);
    return `${problems[0].slice(0, 110)}…; stage "${stage}"; opened App.tsx from the problem`;
  },
  'source · a file edited after Run checks still saves': {
    run: async (page, t) => {
      const id = await seedPrototype();
      t.step('seeded');
      await openCode(page, id);
      t.step('code open');
      const passed = await runProductChecks(page);
      expect(/passed/u.test(passed), `Checks did not pass first ("${passed}")`);
      t.step('checks passed');
      // Every answer the server gives to a source command from here on.
      const answers = [];
      page.on('response', async (response) => {
        const request = response.request();
        if (request.method() !== 'POST' || !/\/commands\/prototype$/u.test(response.url())) return;
        answers.push(`${response.status()} ${(await response.text().catch(() => '')).slice(0, 400)}`);
      });
      const stamp = `// after checks ${Date.now()}`;
      await caretToEnd(page);
      await page.keyboard.type(`\n${stamp}`);
      await page.keyboard.down('Control');
      await page.keyboard.press('s');
      await page.keyboard.up('Control');
      await waitFor(() => answers.length > 0, 30_000, 'the save to be sent and answered');
      t.step('save sent');
      const state = await waitFor(async () => {
        const text = await page.$eval('.source-save-state', (node) => node.textContent);
        return /Saving/u.test(text) ? null : text;
      }, 30_000, 'the save to finish');
      const file = await sourceFile(id, 'src/App.tsx');
      expect(file?.content.includes(stamp), `The edit was not saved after the checks ran (${state}): ${answers.join(' | ')}`);
      expect(await page.$eval('.product-build-state', (node) => node.dataset.verification) === 'stale', 'the previous passing check stayed current');
      t.step('edit saved');
      return `saved after checks ("${state}")`;
    },
  },
  'source · Save preview, then Export writes the edited file': async (page) => {
    const id = await seedPrototype();
    const written = {};
    await page.exposeFunction('__harnessWrite', (path, content) => {
      written[path] = content;
    });
    await page.evaluateOnNewDocument(() => {
      const file = (path) => ({
        createWritable: async () => {
          const chunks = [];
          return {
            write: async (chunk) => {
              chunks.push(typeof chunk === 'string' ? chunk : await new Blob([chunk]).text());
            },
            close: async () => window.__harnessWrite(path, chunks.join('')),
          };
        },
      });
      const missing = () => Promise.reject(new DOMException('Not found', 'NotFoundError'));
      const directory = (prefix) => ({
        getDirectoryHandle: async (name) => directory(prefix === null ? '' : `${prefix}${name}/`),
        getFileHandle: (name, options) => (options?.create ? Promise.resolve(file(`${prefix ?? ''}${name}`)) : missing()),
      });
      window.showDirectoryPicker = async () => directory(null);
    });
    await openCode(page, id);
    const stamp = `// exported by the harness ${Date.now()}`;
    await caretToEnd(page);
    await page.keyboard.type(`\n${stamp}`);
    await page.keyboard.down('Control');
    await page.keyboard.press('s');
    await page.keyboard.up('Control');
    await waitFor(async () => (await sourceFile(id, 'src/App.tsx'))?.content.includes(stamp), 20_000, 'the edit to save');
    await waitFor(() => page.$eval('.source-save-state', (node) => /App file saved/u.test(node.textContent)), 10_000, 'the save readback');
    await clickByLabel(page, 'Save preview');
    await waitFor(async () => (await workspace(id, 'Product')).project?.arenas?.Product?.currentAcceptedSnapshotId, 20_000, 'Preview to be saved');
    await waitFor(() => page.$eval('.stage-bar-status', (node) => /saved/iu.test(node.textContent)), 15_000, 'the stage bar to say the preview is saved');
    await clickByLabel(page, 'Prepare Export');
    const arena = await waitFor(
      () => page.evaluate(() => (document.querySelector('.vpp-web-shell')?.getAttribute('data-arena') === 'Export' ? 'Export' : null)),
      20_000,
      'Prepare Export to open Export',
    );
    await settle(page, 800);
    await clickByLabel(page, 'Check files');
    await waitFor(() => page.evaluate(() => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Confirm files' && !b.disabled)), 60_000, 'Confirm files');
    await clickByLabel(page, 'Confirm files');
    await waitFor(() => page.evaluate(() => !document.querySelector('button[form="export-form"]')?.disabled), 30_000, 'Export files to enable');
    await page.evaluate(() => document.querySelector('button[form="export-form"]').click());
    await waitFor(() => page.evaluate(() => document.querySelector('.export-saved h2')?.textContent === 'Export saved.'), 60_000, 'the saved state');
    const manifestCount = Number((await page.evaluate(() => document.querySelector('.export-saved > p')?.textContent ?? '')).match(/(\d+) files/u)?.[1] ?? 0);
    // The page reports each write through an exposed binding; let them drain.
    await waitFor(async () => Object.keys(written).length >= manifestCount, 10_000, `${manifestCount} writes to arrive`);
    const paths = Object.keys(written);
    const app = Object.entries(written).find(([path]) => path.endsWith('src/App.tsx'));
    expect(manifestCount >= 10 && paths.length === manifestCount, `${paths.length} files were written for a manifest of ${manifestCount}: ${paths.join(', ')}`);
    expect(app !== undefined && app[1].includes(stamp), 'The exported App.tsx does not carry the saved edit');
    expect(paths.some((path) => path.endsWith('SHA256SUMS.txt')), 'No SHA256SUMS.txt was written');
    return `${paths.length} files written to the chosen folder; App.tsx carries the edit; SHA256SUMS present`;
  },
  'design · Save design records the design': async (page) => {
    const id = await seedUntil('Design');
    await start(id, 'Design');
    await openProject(page, id);
    await selectArena(page, 'Design');
    const before = (await workspace(id, 'Design')).project?.arenas?.Design?.currentAcceptedSnapshotId;
    expect(before === undefined, 'Design was already saved');
    await clickByLabel(page, 'Save design');
    const after = await waitFor(async () => (await workspace(id, 'Design')).project?.arenas?.Design?.currentAcceptedSnapshotId, 20_000, 'Design to be saved');
    const stage = await page.$eval('.stage-bar-status', (node) => node.textContent.trim());
    return `accepted snapshot ${after}; stage "${stage}"`;
  },
  'export · format cards are one choice, readiness runs': async (page) => {
    const id = await seedRouteLog();
    await openProject(page, id);
    await selectArena(page, 'Export');
    const options = await page.$$eval('.export-format-options button', (nodes) => nodes.map((n) => [n.textContent.trim().slice(0, 20), n.getAttribute('aria-pressed') ?? n.getAttribute('aria-checked')]));
    await page.evaluate(() => document.querySelectorAll('.export-format-options button')[1].click());
    await sleep(300);
    const after = await page.$$eval('.export-format-options button', (nodes) => nodes.map((n) => n.getAttribute('aria-pressed') ?? n.getAttribute('aria-checked')));
    expect(after[1] === 'true' && after[0] !== 'true', `Choosing the second format gave ${after}`);
    await page.evaluate(() => document.querySelectorAll('.export-format-options button')[0].click());
    await clickByLabel(page, 'Check files');
    await sleep(5000);
    const manifest = await page.$eval('#export-manifest-title', (n) => n.textContent);
    expect(/files/u.test(manifest), `Manifest after check: ${manifest}`);
    return `${JSON.stringify(options)} → ${after}; manifest "${manifest}"`;
  },
  'medium · margin tab opens the side drawer, Escape closes it': async (page) => {
    await page.setViewport({ width: 1024, height: 768 });
    const id = await seedGarden();
    await openProject(page, id);
    await page.evaluate(() => document.querySelector('.pal-margin-tab button[aria-label="Open Product Pal"]').click());
    await sleep(600);
    const inside = await page.evaluate(() => document.activeElement?.closest('.product-pal-drawer, [role="dialog"]') !== null);
    expect(inside, 'Drawer did not take focus');
    await press(page, 'Escape');
    await sleep(500);
    const after = await focused(page);
    expect((await page.$('.product-pal-drawer')) === null || !(await page.evaluate(() => document.activeElement?.closest('.product-pal-drawer'))), 'Drawer still holds focus');
    return `focus returned to ${after.name}`;
  },
  'narrow · the ask bar never covers the plan: every line, its actions and the editor stay usable': async (page) => {
    await page.setViewport({ width: 390, height: 844 });
    const id = await seedGarden();
    await openProject(page, id);
    // What a point on screen actually shows: the element, or the ask bar over it.
    const coveredBy = (selector) =>
      page.evaluate((css) => {
        const node = document.querySelector(css) ?? document.activeElement;
        const rect = node.getBoundingClientRect();
        const points = [
          [rect.left + rect.width / 2, rect.top + rect.height / 2],
          [rect.left + 4, rect.bottom - 3],
          [rect.right - 4, rect.bottom - 3],
        ];
        for (const [x, y] of points) {
          const hit = document.elementFromPoint(x, y);
          if (hit !== null && !node.contains(hit) && !hit.contains(node)) return hit.closest('[class]')?.className.toString().split(' ')[0] ?? hit.tagName;
        }
        return null;
      }, selector);
    // Tab through every line's actions: none may be under the ask bar.
    const covered = [];
    let reached = 0;
    for (let i = 0; i < 40; i += 1) {
      await page.keyboard.press('Tab');
      const inBrief = await page.evaluate(() => document.activeElement?.closest('.product-brief') !== null);
      if (!inBrief) continue;
      reached += 1;
      await sleep(60);
      const by = await coveredBy(':focus');
      if (by !== null) covered.push(`${await page.evaluate(() => document.activeElement.getAttribute('aria-label'))} under ${by}`);
    }
    expect(reached >= 8, `Only ${reached} brief controls were reached with Tab`);
    expect(covered.length === 0, `Focused controls hidden under the ask bar: ${covered.join(', ')}`);
    // Write the last line: the editor and its buttons must be fully usable.
    await page.evaluate(() => [...document.querySelectorAll('.ledger-entry')].at(-2).querySelector('button[aria-label="Write"], button[aria-label="Edit"]').click());
    await sleep(400);
    for (const selector of ['.decision-editor-input', '.decision-editor .button-accent', '.decision-editor .button-quiet']) {
      await page.evaluate((css) => document.querySelector(css)?.scrollIntoView({ block: 'nearest' }), selector);
      await sleep(150);
      const by = await coveredBy(selector);
      expect(by === null, `${selector} is under ${by}`);
    }
    // The list ends above the bar: its last line can be read in full.
    const gap = await page.evaluate(() => {
      const brief = document.querySelector('.product-brief');
      brief.scrollTop = brief.scrollHeight;
      const bar = document.querySelector('.pal-askbar-button').getBoundingClientRect();
      return bar.top - brief.getBoundingClientRect().bottom;
    });
    expect(gap >= 8, `The brief runs under the ask bar (gap ${gap}px)`);
    return `${reached} controls tabbed, none covered; the editor on the seventh line is clear; the brief ends ${gap}px above the bar`;
  },
  'narrow · ask bar opens the sheet, Tab stays inside, Escape returns focus': async (page) => {
    await page.setViewport({ width: 390, height: 844 });
    const id = await seedGarden();
    await openProject(page, id);
    await page.focus('.pal-askbar-button');
    await press(page, 'Enter');
    await sleep(600);
    const trapped = [];
    for (let i = 0; i < 12; i += 1) {
      await press(page, 'Tab');
      trapped.push(await page.evaluate(() => document.activeElement?.closest('.product-pal-drawer, [role="dialog"]') !== null));
    }
    expect(trapped.every(Boolean), `Focus left the sheet: ${trapped}`);
    await press(page, 'Escape');
    await sleep(500);
    const back = await focused(page);
    expect(/Open Product Pal/u.test(back.name), `Focus did not return to the ask bar (on ${back.name})`);
    return '12 Tabs stayed in the sheet; Escape → ask bar';
  },
};

/* ------------------------------------------------------------------ run */
await preflight();
const browser = await launch();
let outcome;
try {
  outcome = await runChecks({
    checks: CHECKS,
    filter,
    open: () => newPage(browser),
    close: (page) => page.close(),
    onFailure: (page, name) => page.screenshot({ path: join(out, `${name.replace(/[^a-z0-9]+/giu, '-')}.png`) }),
  });
} finally {
  await browser.close();
}
writeFileSync(join(out, 'report.json'), JSON.stringify(outcome, null, 2));
process.exitCode = outcome.exitCode;
