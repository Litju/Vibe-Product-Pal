import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  WebArenaSessionFacade,
  WebWorkspaceController,
  type WebWorkspaceRecord,
} from '../../src/client/web-sessions';
import type { ProductSessionSnapshot } from '../../src/product/studio/arena-sessions';

afterEach(() => vi.restoreAllMocks());

const FULLSTACK = 'fullstack-hono-pglite.v1';

const fullStackRecord = (
  options: { lockfile?: boolean; fingerprint?: string } = {},
): WebWorkspaceRecord => {
  const files = [
    { path: 'package.json', content: JSON.stringify({ vpp: { profile: FULLSTACK } }) },
    { path: 'src/App.tsx', content: 'app' },
    ...(options.lockfile === true ? [{ path: 'pnpm-lock.yaml', content: 'lock' }] : []),
  ];
  return {
    project: { activeArena: 'Product', arenas: { Product: { acceptedSnapshots: [] } } },
    arena: 'Product',
    canonicalRevision: 1,
    workingRevision: 1,
    workspaceFingerprint: 'workspace-1',
    sourceFingerprint: options.fingerprint ?? 'source-1',
    artifact: {
      implementation: {
        profile: FULLSTACK,
        upstream: { brainstormSnapshotId: 'b', systemSnapshotId: 's', designSnapshotId: 'd' },
        gaps: [
          { id: 'gap-1', source: 'requirement', sourceId: 'auth', reason: 'Sign-in is not built.' },
        ],
      },
      source: { files },
    },
  } as unknown as WebWorkspaceRecord;
};

const setup = (record: WebWorkspaceRecord = fullStackRecord()) => {
  let current = record;
  const controller = new WebWorkspaceController('project-test');
  vi.spyOn(controller, 'get').mockImplementation(() => current);
  const loadArena = vi.spyOn(controller, 'loadArena').mockResolvedValue(undefined);
  const mutateResult = vi.spyOn(controller, 'mutateResult');
  const queryResult = vi.spyOn(controller, 'queryResult');
  const session = new WebArenaSessionFacade<ProductSessionSnapshot>('Product', controller);
  return {
    session,
    mutateResult,
    loadArena,
    queryResult,
    setRecord: (next: WebWorkspaceRecord) => {
      current = next;
    },
  };
};

const ok = (data: Record<string, unknown>) => ({ ok: true, body: { success: true, data } });
const refused = (message: string) => ({ ok: false, body: { success: false, error: { message } } });

describe('full-stack checks', () => {
  it('runs install, typecheck, test and build in order, skipping the lock when a lockfile exists', async () => {
    const { session, mutateResult } = setup(fullStackRecord({ lockfile: true }));
    mutateResult.mockResolvedValue(ok({ exitCode: 0 }));
    expect(session.runChecks().ok).toBe(true);
    await vi.waitFor(() => expect(session.getSnapshot().verification).toBe('passed'));
    const tasks = mutateResult.mock.calls
      .filter(([, path, body]) => path === '/commands/prototype' && body.action === 'execute')
      .map(([, , body]) => (body as { task: string }).task);
    expect(tasks).toEqual(['install_dependencies', 'typecheck', 'test', 'build', 'requirements']);
    expect(session.getSnapshot().checkProfile).toBe('app');
    expect(session.getSnapshot().checkSteps.map((step) => step.status)).toEqual([
      'passed',
      'passed',
      'passed',
      'passed',
      'passed',
    ]);
    expect(session.getSnapshot().lastOutcome).toBe('App checks passed.');
  });

  it('shows stored results for the very same source after a reload, and nothing for another', () => {
    const receipt = (task: string, ok = true, sourceFingerprint = 'source-1') => ({
      task,
      ok,
      sourceFingerprint,
      ...(task === 'requirements'
        ? { requirements: { total: 3, passed: 2, unproven: ['x'] } }
        : {}),
    });
    const record = fullStackRecord({ lockfile: true });
    const all = [receipt('typecheck'), receipt('test'), receipt('build'), receipt('requirements')];
    const shown = (checkReceipts: readonly ReturnType<typeof receipt>[]) =>
      setup({ ...record, checkReceipts } as WebWorkspaceRecord).session.getSnapshot();
    expect(shown(all)).toMatchObject({
      verification: 'passed',
      checkProfile: 'app',
      requirements: { passed: 2, total: 3 },
    });
    expect(shown(all.slice(0, 2)).verification).toBe('not-checked');
    expect(shown([receipt('typecheck', false)]).verification).toBe('failed');
    // After a reload, too, an observation that could not be made is no failure of the app.
    const unseen = { ...receipt('requirements', false), exitCode: 2 };
    expect(shown([...all.filter(({ task }) => task !== 'requirements'), unseen]).verification).toBe(
      'not-checked',
    );
    expect(shown(all.map((item) => ({ ...item, sourceFingerprint: 'other' }))).verification).toBe(
      'not-checked',
    );
  });

  it('marks the failing step, leaves the rest not run, and never reports success', async () => {
    const { session, mutateResult } = setup();
    mutateResult.mockImplementation(async (_arena, _path, body) =>
      (body as { task: string }).task === 'typecheck'
        ? ok({
            exitCode: 2,
            output:
              "src/App.tsx(3,5): error TS2322: Type 'string' is not assignable to type 'number'.",
          })
        : ok({ exitCode: 0 }),
    );
    session.runChecks();
    await vi.waitFor(() => expect(session.getSnapshot().verification).toBe('failed'));
    expect(session.getSnapshot().checkSteps.map((step) => [step.task, step.status])).toEqual([
      ['lock_dependencies', 'passed'],
      ['install_dependencies', 'passed'],
      ['typecheck', 'failed'],
      ['test', 'not-run'],
      ['build', 'not-run'],
      ['requirements', 'not-run'],
    ]);
    expect(session.getSnapshot().diagnostics).toMatchObject([
      { file: 'src/App.tsx', severity: 'error' },
    ]);
    expect(
      mutateResult.mock.calls.some(([, , body]) => (body as { task?: string }).task === 'build'),
    ).toBe(false);
  });

  it('does not hold it against the app when its requirements could not be observed', async () => {
    const { session, mutateResult } = setup();
    mutateResult.mockImplementation(async (_arena, _path, body) =>
      (body as { task: string }).task === 'requirements'
        ? ok({ ok: false, exitCode: 2, output: 'Observing the app took too long.' })
        : ok({ exitCode: 0 }),
    );
    session.runChecks();
    await vi.waitFor(() =>
      expect(session.getSnapshot().lastOutcome).toContain('says nothing against the app'),
    );
    const seen = session.getSnapshot();
    expect(seen.verification).toBe('not-checked');
    expect(seen.lastOutcome).toContain('Observing the app took too long.');
    expect(seen.checkSteps.at(-1)).toMatchObject({ task: 'requirements', status: 'not-run' });
  });

  it('names the failing test or build output rather than claiming success', async () => {
    const { session, mutateResult } = setup(fullStackRecord({ lockfile: true }));
    mutateResult.mockImplementation(async (_arena, _path, body) =>
      (body as { task: string }).task === 'test'
        ? refused('The app tests did not finish.')
        : ok({ exitCode: 0 }),
    );
    session.runChecks();
    await vi.waitFor(() => expect(session.getSnapshot().verification).toBe('failed'));
    expect(session.getSnapshot().diagnostics).toEqual([
      { severity: 'error', file: 'Project', message: 'The app tests did not finish.' },
    ]);
    expect(session.getSnapshot().checkSteps.find((step) => step.task === 'test')?.status).toBe(
      'failed',
    );
  });

  it('says only that types were checked for a V1 product', async () => {
    const v1 = fullStackRecord();
    const plain = {
      ...v1,
      artifact: { source: { files: [{ path: 'src/App.tsx', content: 'app' }] } },
    } as unknown as WebWorkspaceRecord;
    const { session, mutateResult } = setup(plain);
    mutateResult.mockResolvedValue(ok({ exitCode: 0 }));
    session.runChecks();
    await vi.waitFor(() => expect(session.getSnapshot().verification).toBe('passed'));
    expect(session.getSnapshot().checkProfile).toBe('types');
    expect(session.getSnapshot().checkSteps.map((step) => step.task)).toEqual([
      'lock_dependencies',
      'install_dependencies',
      'typecheck',
    ]);
  });
});

describe('running app preview', () => {
  it('starts the app and shows its loopback address', async () => {
    const { session, mutateResult } = setup();
    mutateResult.mockResolvedValue(
      ok({ status: 'running', url: 'http://127.0.0.1:4321', ready: true }),
    );
    expect(session.startAppPreview('start').ok).toBe(true);
    expect(session.getSnapshot().appPreview.status).toBe('starting');
    await vi.waitFor(() => expect(session.getSnapshot().appPreview.status).toBe('running'));
    expect(session.getSnapshot().appPreview).toMatchObject({
      url: 'http://127.0.0.1:4321/',
      outOfDate: false,
    });
    expect(mutateResult).toHaveBeenCalledWith('Product', '/commands/prototype', {
      action: 'preview',
      previewAction: 'start',
    });
  });

  it('refuses an address that is not loopback or https, and says the app did not answer', async () => {
    const { session, mutateResult } = setup();
    mutateResult.mockResolvedValue(
      ok({ status: 'running', url: 'http://10.0.0.5:4321', ready: true }),
    );
    session.startAppPreview('start');
    await vi.waitFor(() => expect(session.getSnapshot().appPreview.status).toBe('failed'));
    expect(session.getSnapshot().appPreview.url).toBeNull();
    expect(session.getSnapshot().appPreview.error).toMatch(/did not answer/);
  });

  it('shows the server’s own error when the app fails to start', async () => {
    const { session, mutateResult } = setup();
    mutateResult.mockResolvedValue(refused('pnpm install failed: ERR_PNPM_NO_MATCHING_VERSION'));
    session.startAppPreview('start');
    await vi.waitFor(() => expect(session.getSnapshot().appPreview.status).toBe('failed'));
    expect(session.getSnapshot().appPreview.error).toBe(
      'pnpm install failed: ERR_PNPM_NO_MATCHING_VERSION',
    );
  });

  it('starts the app when source was saved behind the page, asking again once', async () => {
    const { session, mutateResult } = setup();
    const stale = {
      ok: false,
      body: { success: false, error: { code: 'STALE_REVISION', message: 'stale' } },
    };
    mutateResult
      .mockResolvedValueOnce(stale)
      .mockResolvedValue(ok({ status: 'running', url: 'http://127.0.0.1:4321', ready: true }));
    session.startAppPreview('start');
    await vi.waitFor(() => expect(session.getSnapshot().appPreview.status).toBe('running'));
    expect(mutateResult).toHaveBeenCalledTimes(2);
    mutateResult.mockClear();
    mutateResult.mockResolvedValue(stale);
    session.startAppPreview('restart');
    await vi.waitFor(() => expect(session.getSnapshot().appPreview.status).toBe('failed'));
    expect(mutateResult).toHaveBeenCalledTimes(2);
  });

  it('sets the computer up only when asked, then starts the app', async () => {
    const { session, mutateResult, queryResult: query } = setup();
    query.mockResolvedValue(ok({ detail: 'ready' }));
    mutateResult.mockResolvedValue(refused('(Detail: runtime-image-missing: …)'));
    session.startAppPreview('start');
    await vi.waitFor(() => expect(session.getSnapshot().appPreview.status).toBe('failed'));
    expect(query).not.toHaveBeenCalled();
    mutateResult.mockResolvedValue(
      ok({ status: 'running', url: 'http://127.0.0.1:4321', ready: true }),
    );
    expect(session.setUpComputer().ok).toBe(true);
    expect(session.getSnapshot().appPreview.status).toBe('preparing');
    await vi.waitFor(() => expect(session.getSnapshot().appPreview.status).toBe('running'));
    expect(query).toHaveBeenCalledWith('Product', '/commands/prototype', {
      action: 'prepare-computer',
    });
  });

  it('marks a running app out of date when the source changes under it', async () => {
    const { session, mutateResult, setRecord } = setup();
    mutateResult.mockResolvedValue(
      ok({ status: 'running', url: 'http://127.0.0.1:4321', ready: true }),
    );
    session.startAppPreview('start');
    await vi.waitFor(() => expect(session.getSnapshot().appPreview.status).toBe('running'));
    expect(session.getSnapshot().appPreview.outOfDate).toBe(false);
    setRecord(fullStackRecord({ fingerprint: 'source-2' }));
    session.refreshFromAuthority();
    expect(session.getSnapshot().appPreview.outOfDate).toBe(true);
  });

  it('lets a stop overtake a start that is still waiting, and ignores that start’s late answer', async () => {
    const { session, mutateResult, queryResult } = setup();
    let finishStart: (value: unknown) => void = () => undefined;
    mutateResult.mockImplementationOnce(
      () => new Promise((resolve) => (finishStart = resolve)) as never,
    );
    // Not queued with the start, or it could only be sent once the start had finished.
    queryResult.mockResolvedValueOnce(ok({ status: 'stopped', stopped: 1 }));
    session.startAppPreview('start');
    expect(session.startAppPreview('start').ok).toBe(false);
    expect(session.startAppPreview('stop').ok).toBe(true);
    await vi.waitFor(() => expect(session.getSnapshot().appPreview.status).toBe('idle'));
    finishStart(ok({ status: 'running', url: 'http://127.0.0.1:4321', ready: true }));
    await Promise.resolve();
    expect(session.getSnapshot().appPreview.status).toBe('idle');
  });

  const runningApp = async () => {
    const all = setup();
    all.mutateResult.mockResolvedValue(
      ok({ status: 'running', url: 'http://127.0.0.1:4321', ready: true }),
    );
    all.session.startAppPreview('start');
    await vi.waitFor(() => expect(all.session.getSnapshot().appPreview.status).toBe('running'));
    return all;
  };

  it('stops calling an app running once the server says it ended, and names the source change', async () => {
    const { session, queryResult, setRecord } = await runningApp();
    setRecord(fullStackRecord({ fingerprint: 'source-2' }));
    queryResult.mockResolvedValue(ok({ status: 'stopped' }));
    await session.checkAppPreview();
    // It asks about the app only. Inspecting the runtime would open a sandbox to answer.
    expect(queryResult).toHaveBeenLastCalledWith('Product', '/commands/prototype', {
      action: 'preview',
      previewAction: 'status',
    });
    expect(session.getSnapshot().appPreview).toMatchObject({ status: 'ended', url: null });
    expect(session.getSnapshot().appPreview.error).toMatch(/source changed/i);
  });

  it('catches up before it names the reason when the page itself was behind', async () => {
    const { session, queryResult, loadArena, setRecord } = await runningApp();
    loadArena.mockImplementationOnce(async () =>
      setRecord(fullStackRecord({ fingerprint: 'source-2' })),
    );
    queryResult.mockResolvedValueOnce(ok({ status: 'stopped' }));
    await session.checkAppPreview();
    expect(session.getSnapshot().appPreview.status).toBe('ended');
    expect(session.getSnapshot().appPreview.error).toMatch(/source changed/i);
  });

  it('tells a crash from a stop', async () => {
    const { session, queryResult } = await runningApp();
    queryResult.mockResolvedValue(ok({ status: 'stopped', crashed: true }));
    await session.checkAppPreview();
    expect(session.getSnapshot().appPreview.error).toMatch(/because of an error/);
  });

  it('keeps an app running when it is up, or when the check itself could not be answered', async () => {
    const { session, queryResult } = await runningApp();
    queryResult.mockResolvedValueOnce(ok({ status: 'running' }));
    await session.checkAppPreview();
    queryResult.mockResolvedValueOnce(refused('busy'));
    await session.checkAppPreview();
    queryResult.mockRejectedValueOnce(new Error('offline'));
    await session.checkAppPreview();
    queryResult.mockResolvedValue(ok({ status: 'unknown', reason: 'It does not answer.' }));
    await session.checkAppPreview();
    await session.findRunningApp();
    expect(session.getSnapshot().appPreview.url).toBe('http://127.0.0.1:4321/');
    expect(session.getSnapshot().appPreview.status).toBe('running');
  });

  it('goes on offering to stop an app that did not stop', async () => {
    const { session, queryResult } = await runningApp();
    queryResult.mockResolvedValueOnce(refused('The app container is still running.'));
    expect(session.startAppPreview('stop').ok).toBe(true);
    await vi.waitFor(() => expect(session.getSnapshot().appPreview.status).toBe('running'));
    expect(session.getSnapshot().appPreview.error).toMatch(/still running/);
    queryResult.mockResolvedValueOnce(ok({ status: 'stopped', stopped: 1 }));
    session.startAppPreview('stop');
    await vi.waitFor(() => expect(session.getSnapshot().appPreview.status).toBe('idle'));
    expect(session.getSnapshot().appPreview).toMatchObject({ url: null, error: null });
  });

  it('finds an app this page did not start, and notices when it is gone', async () => {
    const { session, queryResult } = setup();
    queryResult.mockResolvedValueOnce(
      ok({ status: 'running', url: 'http://127.0.0.1:4321', sourceFingerprint: 'source-0' }),
    );
    await session.findRunningApp();
    expect(session.getSnapshot().appPreview).toMatchObject({
      status: 'running',
      url: 'http://127.0.0.1:4321/',
      outOfDate: true,
    });
    queryResult.mockResolvedValueOnce(ok({ status: 'stopped' }));
    await session.findRunningApp();
    expect(session.getSnapshot().appPreview).toMatchObject({ status: 'ended', url: null });
  });

  it('can stop an app nobody can say anything about', async () => {
    const { session, queryResult } = setup();
    queryResult.mockResolvedValueOnce(ok({ status: 'unknown', reason: 'It does not answer.' }));
    await session.findRunningApp();
    expect(session.getSnapshot().appPreview).toMatchObject({
      status: 'unknown',
      url: null,
      error: 'It does not answer.',
    });
    queryResult.mockResolvedValueOnce(refused('It did not stop.'));
    expect(session.startAppPreview('stop').ok).toBe(true);
    await vi.waitFor(() => expect(session.getSnapshot().appPreview.status).toBe('unknown'));
    queryResult.mockResolvedValueOnce(ok({ status: 'stopped', stopped: 1 }));
    expect(session.startAppPreview('stop').ok).toBe(true);
    await vi.waitFor(() => expect(session.getSnapshot().appPreview.status).toBe('idle'));
  });

  it('shows an app whose start finished although it was stopped meanwhile', async () => {
    const { session, mutateResult, queryResult } = setup();
    let finishStart: (value: unknown) => void = () => undefined;
    mutateResult.mockImplementationOnce(
      () => new Promise((resolve) => (finishStart = resolve)) as never,
    );
    queryResult.mockResolvedValueOnce(ok({ status: 'stopped', stopped: 0 }));
    session.startAppPreview('start');
    session.startAppPreview('stop');
    await vi.waitFor(() => expect(session.getSnapshot().appPreview.status).toBe('idle'));
    queryResult.mockResolvedValueOnce(ok({ status: 'running', url: 'http://127.0.0.1:4321' }));
    finishStart(ok({ status: 'running', url: 'http://127.0.0.1:4321', ready: true }));
    await vi.waitFor(() => expect(session.getSnapshot().appPreview.status).toBe('running'));
  });

  it('shows what a stop cost besides the app', async () => {
    const { session, queryResult } = await runningApp();
    queryResult.mockResolvedValueOnce(ok({ status: 'stopped', stopped: 1, note: 'It is gone.' }));
    session.startAppPreview('stop');
    await vi.waitFor(() => expect(session.getSnapshot().appPreview.status).toBe('idle'));
    expect(session.getSnapshot().appPreview.error).toBe('It is gone.');
  });

  it('refuses to stop an app that is not running', () => {
    const { session } = setup();
    expect(session.startAppPreview('stop').ok).toBe(false);
    expect(session.getSnapshot().lastError).toBe('The app is not running.');
  });
});

describe('rebuild from the approved plan', () => {
  it('rebuilds and reports the hand edits it kept', async () => {
    const { session, mutateResult } = setup();
    mutateResult.mockResolvedValue(
      ok({
        entries: [{ path: 'src/App.tsx', outcome: 'kept-edited' }],
        conflicts: ['src/App.tsx'],
      }),
    );
    expect((await session.regenerateProduct()).ok).toBe(true);
    expect(mutateResult).toHaveBeenCalledWith('Product', '/commands/prototype', {
      action: 'regenerate',
    });
    expect(session.getSnapshot().regeneration).toEqual({ conflicts: ['src/App.tsx'], entries: 1 });
    expect(session.getSnapshot().lastOutcome).toBe('App rebuilt from the approved plan.');
  });

  it('shows the server’s error and changes nothing when the rebuild is refused', async () => {
    const { session, mutateResult } = setup();
    mutateResult.mockResolvedValue(refused('The approved System changed while the rebuild ran.'));
    expect((await session.regenerateProduct()).ok).toBe(false);
    expect(session.getSnapshot().lastError).toBe(
      'The approved System changed while the rebuild ran.',
    );
    expect(session.getSnapshot().regeneration).toBeNull();
  });
});
