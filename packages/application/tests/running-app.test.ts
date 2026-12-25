import { describe, expect, it } from 'vitest';
import { CanonicalProjectService, PrototypeApplicationService } from '../src';
import { context, createFixture, FakeSandbox, projectId } from './running-app-fixture';

describe('stopping a running app', () => {
  it('stops it after the project moved on to Export, without opening or syncing a sandbox', async () => {
    const { service, sandbox, moveTo } = await createFixture();
    expect(await service.previewPrototype({ ...context('start'), action: 'start' })).toMatchObject({
      success: true,
      data: { status: 'running' },
    });
    moveTo('Export');
    sandbox.calls.length = 0;

    const stopped = await service.stopRunningApps(projectId);

    expect(stopped).toEqual({ success: true, data: { status: 'stopped', stopped: 1 } });
    expect(sandbox.apps).toEqual([]);
    expect(sandbox.calls).toEqual(['stop-apps']);
  });

  it('answers the same when nothing runs, and when the page is behind', async () => {
    const { service } = await createFixture();
    const nothing = { success: true, data: { status: 'stopped', stopped: 0 } };
    expect(await service.stopRunningApps(projectId)).toEqual(nothing);
    expect(await service.stopRunningApps(projectId)).toEqual(nothing);
    // The older command keeps its shape and takes the same path, at any revision.
    expect(
      await service.previewPrototype({ ...context('late', 99), action: 'stop' }),
    ).toMatchObject({ success: true, data: { status: 'stopped' } });
  });

  it('stops every app of the project, whoever started it', async () => {
    const { service, sandbox } = await createFixture();
    await service.previewPrototype({ ...context('person'), action: 'start' });
    await service.previewPrototype({ ...context('agent', 1, 'session-2'), action: 'start' });
    expect(sandbox.apps).toHaveLength(2);
    expect(await service.stopRunningApps(projectId)).toMatchObject({ data: { stopped: 2 } });
  });

  it('wins over a start that has not finished', async () => {
    const { service, sandbox } = await createFixture();
    let open!: () => void;
    sandbox.startGate = new Promise<void>((resolve) => (open = resolve));
    const starting = service.previewPrototype({ ...context('slow'), action: 'start' });
    const stopping = service.stopRunningApps(projectId);
    open();
    await Promise.all([starting, stopping]);
    expect(sandbox.apps).toEqual([]);
  });

  it('gives up a start that waits behind other work, without waiting for that work', async () => {
    const { service, sandbox } = await createFixture();
    let finishChecks!: () => void;
    const checking = new Promise<void>((resolve) => (finishChecks = resolve));
    const executeTask = sandbox.executeTask.bind(sandbox);
    sandbox.executeTask = async (input) => {
      await checking;
      return executeTask(input);
    };
    const checks = service.executePrototype({ ...context('check'), task: { task: 'typecheck' } });
    const starting = service.previewPrototype({ ...context('queued'), action: 'start' });
    expect(await service.stopRunningApps(projectId)).toMatchObject({ success: true });
    finishChecks();
    await checks;
    expect(await starting).toMatchObject({ success: false, error: { code: 'CONFLICT' } });
    expect(sandbox.calls).not.toContain('preview:start');
    expect(await service.previewPrototype({ ...context('again'), action: 'start' })).toMatchObject({
      success: true,
    });
  });

  it('tells the person when a prepared change went with the app', async () => {
    const { service, sandbox } = await createFixture();
    let discarded = true;
    Object.assign(sandbox, {
      discardedChanges: async () => {
        const answer = discarded;
        discarded = false;
        return answer;
      },
    });
    const stopped = await service.stopRunningApps(projectId);
    expect(stopped).toMatchObject({
      success: true,
      data: { status: 'stopped', note: expect.stringMatching(/not approved yet is gone/u) },
    });
    expect(await service.stopRunningApps(projectId)).toEqual({
      success: true,
      data: { status: 'stopped', stopped: 0 },
    });
  });

  it('answers unknown, not stopped, when the sandbox does not say', async () => {
    const { service, sandbox } = await createFixture();
    sandbox.runningApps = async () => {
      throw new Error('The sandbox service did not answer.');
    };
    expect(await service.runningApp(projectId)).toEqual({
      success: true,
      data: { status: 'unknown', reason: 'The sandbox service did not answer.' },
    });
  });

  it('tells a start on another server, which had no sandbox yet, about a stop', async () => {
    const { service, sandbox, repository } = await createFixture();
    Object.assign(sandbox, { shared: true });
    const answers: boolean[] = [];
    const preview = sandbox.preview.bind(sandbox);
    sandbox.preview = async (input) => {
      answers.push(await input.stillWanted!());
      // Another server is asked: it finds nothing to stop, and keeps only the time.
      const there = new PrototypeApplicationService(
        new CanonicalProjectService(repository, {
          now: () => '',
          createProductPal: () => {
            throw new Error('not used');
          },
        }),
        Object.assign(new FakeSandbox(), { shared: true }),
        { now: () => '' },
      );
      expect(await there.stopRunningApps(projectId)).toMatchObject({ data: { stopped: 0 } });
      answers.push(await input.stillWanted!());
      return preview(input);
    };
    const revision = repository.record!.project.revision;
    await service.previewPrototype({ ...context('start'), action: 'start' });
    expect(answers).toEqual([true, false]);
    // It is not a change to the project, so nobody's page falls behind.
    expect(repository.record!.project.revision).toBe(revision);
    sandbox.preview = async (input) => {
      answers.push(await input.stillWanted!());
      return preview(input);
    };
    await new Promise((resolve) => setTimeout(resolve, 5));
    await service.previewPrototype({ ...context('again'), action: 'start' });
    expect(answers.at(-1)).toBe(true);
    const wanted = answers.length;
    sandbox.preview = async (input) => {
      repository.record = null;
      answers.push(await input.stillWanted!());
      return preview(input);
    };
    await service.previewPrototype({ ...context('deleted'), action: 'start' });
    expect(answers.slice(wanted)).toEqual([false]);
  });

  it('does not call an app stopped when another server could not be told', async () => {
    const { service, sandbox, repository } = await createFixture();
    Object.assign(sandbox, { shared: true });
    repository.persist = async () => ({
      ok: false,
      error: { code: 'STORAGE_FAILURE', message: 'away' },
    });
    expect(await service.stopRunningApps(projectId)).toMatchObject({
      success: false,
      error: { code: 'PERSISTENCE_FAILED' },
    });
    expect(sandbox.calls).toContain('stop-apps');
  });

  it('ends the sandboxes of a project only once its app has stopped', async () => {
    const { service, sandbox } = await createFixture();
    const ended: string[] = [];
    sandbox.stopPrototypeSession = async () => void ended.push('session');
    const stopApps = sandbox.stopApps.bind(sandbox);
    sandbox.stopApps = async () => {
      throw new Error('The app is still running.');
    };
    expect(await service.removeSandboxes(projectId)).toMatchObject({ success: false });
    expect(ended).toEqual([]);
    sandbox.stopApps = stopApps;
    expect(await service.removeSandboxes(projectId)).toEqual({ success: true });
    expect(ended).toEqual(['session']);
  });

  it('reports an app that would not stop instead of calling it stopped', async () => {
    const { service, sandbox } = await createFixture();
    sandbox.stopApps = async () => {
      throw new Error('The app container is still running.');
    };
    expect(await service.stopRunningApps(projectId)).toMatchObject({
      success: false,
      error: { code: 'SANDBOX_UNAVAILABLE', message: expect.stringContaining('still running') },
    });
  });

  it('says what runs, and whether it is the saved source, without opening a sandbox', async () => {
    const { service, sandbox, moveTo } = await createFixture();
    await service.previewPrototype({ ...context('start'), action: 'start' });
    moveTo('Export');
    sandbox.calls.length = 0;
    const status = await service.runningApp(projectId);
    expect(status).toMatchObject({
      success: true,
      data: { status: 'running', url: sandbox.apps[0]!.url, source: 'saved' },
    });
    expect(sandbox.calls).toEqual(['running']);
    await service.stopRunningApps(projectId);
    expect(await service.runningApp(projectId)).toEqual({
      success: true,
      data: { status: 'stopped' },
    });
  });
});

describe('reading many files', () => {
  it('answers for each path, and keeps malformed ones away from the sandbox', async () => {
    const { service, sandbox } = await createFixture();
    const malformed = [
      '../secrets.env',
      '/etc/passwd',
      'C:/Windows/win.ini',
      '',
      'a\0b',
      'x'.repeat(300),
    ];
    const read = await service.inspectPrototype({
      ...context('read'),
      request: {
        operation: 'read_many',
        paths: ['package.json', ...malformed, 'src/none.ts', 'src/App.tsx'],
      },
    });
    if (!read.success) throw new Error(read.error.message);
    expect(read.data).toMatchObject([
      { path: 'package.json', content: expect.stringContaining('scripts') },
      ...malformed.map((path) => ({ path, error: expect.stringMatching(/not a path/u) })),
      { path: 'src/none.ts', error: 'There is no such file.' },
      { path: 'src/App.tsx', content: expect.any(String) },
    ]);
    expect(sandbox.requestedPaths).toEqual(['package.json', 'src/none.ts', 'src/App.tsx']);
  });

  it('does not ask the sandbox at all when no path is usable', async () => {
    const { service, sandbox } = await createFixture();
    const read = await service.inspectPrototype({
      ...context('read'),
      request: { operation: 'read_many', paths: ['../a', '../b'] },
    });
    expect(read).toMatchObject({ success: true, data: [{ path: '../a' }, { path: '../b' }] });
    expect(sandbox.calls).not.toContain('read_many');
  });
});
