/**
 * The packaged desktop application, proven as a person meets it.
 *
 * The desktop host renders no product of its own: it starts the canonical Next
 * application on a loopback port and loads it. So these assertions are about
 * the two things only this host can be asked -- that the window is the real
 * packaged application with its security posture intact, and that the product
 * inside it is the same product the browser runs, resolving against the one
 * canonical authority rather than a second one living in this process.
 */
const PROJECTS_HOME = '.projects-workspace';
const WORKSPACE = '.vpp-web-shell';

const openProjectsHome = async (): Promise<void> => {
  await browser.execute(() => {
    window.sessionStorage.removeItem('vpp-open-project-id');
  });
  await browser.refresh();
  await $(PROJECTS_HOME).waitForDisplayed({ timeout: 60_000 });
};

describe('packaged desktop application', () => {
  before(async () => {
    await browser.reloadSession();
    // The packaged app starts its own application server before the window can
    // render anything, so the first surface is worth a generous wait.
    await $('main').waitForExist({ timeout: 120_000 });
  });

  it('launches one window running the canonical application', async () => {
    expect(await browser.getTitle()).toBe('VibeProductPal Web');
    await openProjectsHome();
    // Read as text content: with no projects yet the heading is kept for
    // assistive technology while the empty composition fills the page.
    expect(await browser.execute(() => document.querySelector('h1')?.textContent?.trim())).toBe(
      'Your projects',
    );
  });

  it('exposes host facts only, with no project surface to reach a second authority', async () => {
    // DESKTOP_CANONICAL_AUTHORITIES = 1, observed in the running window. A
    // project bridge here would be a second authority over the same records.
    expect(await browser.execute(() => Object.keys(window.vpp))).toEqual(['version', 'app']);
    expect(
      await browser.execute(() => ({
        legacyProjectBridge: typeof (window as unknown as { vppProject?: unknown }).vppProject,
        bridgeProject: typeof (window.vpp as unknown as { project?: unknown }).project,
      })),
    ).toEqual({ legacyProjectBridge: 'undefined', bridgeProject: 'undefined' });
  });

  it('keeps the frozen bridge and the packaged security posture', async () => {
    expect(
      await browser.execute(() => Object.isFrozen(window.vpp) && Object.isFrozen(window.vpp.app)),
    ).toBe(true);
    expect(
      await browser.execute(() => ({
        require: typeof (window as unknown as { require?: unknown }).require,
        process: typeof (window as unknown as { process?: unknown }).process,
      })),
    ).toEqual({ require: 'undefined', process: 'undefined' });
    expect(await browser.execute(async () => window.vpp.app.getSecurityPosture())).toMatchObject({
      ok: true,
      data: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    });
    expect(await browser.execute(async () => window.vpp.app.getRuntimeInfo())).toMatchObject({
      ok: true,
      data: { appName: 'VibeProductPal', packaged: true },
    });
    expect(await browser.execute(() => window.open('https://example.com'))).toBe(null);
  });

  it('creates a project and opens the workspace inside the window', async () => {
    await openProjectsHome();
    await $('.projects-empty button').click();
    await $(WORKSPACE).waitForDisplayed({ timeout: 60_000 });

    // The same five steps the browser renders, in the same words.
    const steps = await browser.execute(() =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          'nav[aria-label="Project steps"] .journey-step-name',
        ),
      ).map((node) => node.textContent?.trim() ?? ''),
    );
    expect(steps).toEqual(['Plan', 'Structure', 'Design', 'Preview', 'Export']);
    expect(await $('[aria-label="Plan workspace"]').isDisplayed()).toBe(true);
  });

  it('reopens that project from the projects home, by name rather than by id', async () => {
    await openProjectsHome();
    const rows = await browser.execute(() =>
      Array.from(document.querySelectorAll<HTMLElement>('.projects-row-name')).map(
        (node) => node.textContent?.trim() ?? '',
      ),
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const name of rows) expect(name).not.toMatch(/^project-/u);

    await $('button=Open').click();
    await $(WORKSPACE).waitForDisplayed({ timeout: 60_000 });
  });

  it('reaches Product Pal through the application server, not through this process', async () => {
    expect(await $('[aria-label="Product Pal"]').isExisting()).toBe(true);
    // The runtime answers on the application's own origin: the window talks to
    // the server it was served from, exactly as a browser tab would.
    const health = await browser.execute(
      async () =>
        await fetch('/eve/v1/health', { cache: 'no-store' })
          .then((response) => response.status)
          .catch(() => 0),
    );
    expect(health).toBeGreaterThan(0);
  });
});
