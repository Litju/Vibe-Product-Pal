import { describe, expect, it } from 'vitest';
import { context, createFixture, projectId } from './running-app-fixture';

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
