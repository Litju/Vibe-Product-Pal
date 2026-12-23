import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  typecheckDiagnostics,
  WebArenaSessionFacade,
  WebWorkspaceController,
  type WebWorkspaceRecord,
} from '../../src/client/web-sessions';
import type { ProductSessionSnapshot } from '../../src/product/studio/arena-sessions';

afterEach(() => vi.restoreAllMocks());

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};

const sessionFor = (arena: 'Brainstorm' | 'System' | 'Design' | 'Product') => {
  const controller = new WebWorkspaceController('project-test');
  const mutate = vi.spyOn(controller, 'mutate').mockResolvedValue(true);
  const mutateResult = vi.spyOn(controller, 'mutateResult').mockResolvedValue({
    ok: true,
    body: {
      success: true,
      data: {
        promotion: {
          sandboxSessionId: 'sandbox-test',
          baseCanonicalRevision: 1,
          baseWorkingRevision: 1,
          baseWorkspaceFingerprint: 'fingerprint-test',
          diff: {
            sandboxSessionId: 'sandbox-test',
            baseCanonicalRevision: 1,
            baseWorkspaceFingerprint: 'fingerprint-test',
            files: [],
          },
        },
      },
    },
  });
  return {
    session: new WebArenaSessionFacade(arena, controller),
    mutate,
    mutateResult,
  };
};

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe('real web arena command bridge', () => {
  it('persists rejecting and reopening Product Brief fields', async () => {
    const { session, mutate } = sessionFor('Brainstorm');

    expect(session.applyManual('problem', 'Wrong problem', 'Rejected').ok).toBe(true);
    expect(session.applyManual('problem', 'Needs another pass', 'Unresolved').ok).toBe(true);
    await flush();

    expect(mutate).toHaveBeenNthCalledWith(1, 'Brainstorm', '/commands/brainstorm', {
      action: 'update',
      field: 'problem',
      value: 'Wrong problem',
      status: 'Rejected',
    });
    expect(mutate).toHaveBeenNthCalledWith(2, 'Brainstorm', '/commands/brainstorm', {
      action: 'update',
      field: 'problem',
      value: 'Needs another pass',
      status: 'Unresolved',
    });
  });

  it('persists new Structure parts and their canvas position', async () => {
    const { session, mutate } = sessionFor('System');

    expect(
      session.applyManual({
        type: 'create-system-element',
        collection: 'components',
        element: {
          id: 'component-client',
          name: 'Web client',
          kind: 'Client',
          boundary: 'Owns the browser experience.',
          technology: 'React',
          x: 120,
          y: 180,
        },
      }).ok,
    ).toBe(true);
    session.applyManual({
      type: 'update-system-element',
      elementId: 'component-client',
      element: { name: 'Web client', boundary: 'Browser UI', x: 240, y: 260 },
    });
    await flush();

    expect(mutate).toHaveBeenNthCalledWith(1, 'System', '/commands/system', {
      action: 'create',
      element: expect.objectContaining({ id: 'component-client', x: 120, y: 180 }),
    });
    expect(mutate).toHaveBeenNthCalledWith(2, 'System', '/commands/system', {
      action: 'patch',
      targetId: 'component-client',
      changes: expect.objectContaining({ x: 240, y: 260 }),
    });
  });

  it('persists Design screens, semantic kinds, style and interactions', async () => {
    const { session, mutate } = sessionFor('Design');

    expect(
      session.apply({
        type: 'add-screen',
        screen: { id: 'screen-settings', name: 'Settings', route: '/settings' },
      }).ok,
    ).toBe(true);
    expect(
      session.apply({
        type: 'add-node',
        node: {
          kind: 'Button',
          parentId: 'screen-root',
          label: 'Save',
          text: 'Save changes',
          x: 40,
          y: 80,
          width: 180,
          height: 44,
          color: '#f5f5f5',
          backgroundColor: '#171717',
          borderRadius: 8,
        },
      }).ok,
    ).toBe(true);
    session.apply({
      type: 'update-node',
      nodeId: 'button-save',
      patch: {
        backgroundColor: '#202020',
        action: { type: 'navigate', targetScreenId: 'screen-settings' },
      },
    });
    await flush();

    expect(mutate).toHaveBeenNthCalledWith(1, 'Design', '/commands/design', {
      action: 'create-screen',
      name: 'Settings',
      route: '/settings',
    });
    expect(mutate).toHaveBeenNthCalledWith(
      2,
      'Design',
      '/commands/design',
      expect.objectContaining({
        action: 'create',
        kind: 'button',
        style: expect.objectContaining({ backgroundColor: '#171717', borderRadius: 8 }),
      }),
    );
    expect(mutate).toHaveBeenNthCalledWith(3, 'Design', '/commands/design', {
      action: 'patch',
      targetId: 'button-save',
      changes: {
        backgroundColor: '#202020',
        action: { type: 'navigate', targetScreenId: 'screen-settings' },
      },
    });
  });

  it('runs real prototype checks and writes a prepared export to a chosen directory', async () => {
    const controller = new WebWorkspaceController('project-test');
    const writes: string[] = [];
    const directory = {
      getDirectoryHandle: vi.fn(async () => directory),
      getFileHandle: vi.fn(async (_name: string, options?: { create?: boolean }) => {
        if (options?.create !== true) throw new DOMException('Missing', 'NotFoundError');
        return {
          createWritable: async () => ({
            write: async (content: string) => {
              writes.push(content);
            },
            close: async () => undefined,
          }),
        };
      }),
    };
    Object.assign(window, { showDirectoryPicker: vi.fn(async () => directory) });
    vi.spyOn(controller, 'mutateResult').mockImplementation(async (_arena, _path, body) =>
      body.action === 'prepare'
        ? {
            ok: true,
            body: {
              success: true,
              data: {
                artifact: { materializationProfile: 'complete-project' },
                files: [{ path: 'src/App.tsx', content: 'export default App', sha256: 'hash' }],
                manifest: {},
                checksums: 'hash',
              },
            },
          }
        : { ok: true, body: { success: true, data: { exitCode: 0 } } },
    );
    vi.spyOn(controller, 'get').mockImplementation((arena) =>
      arena === 'Product' ? productRecord() : null,
    );
    vi.spyOn(controller, 'loadArena').mockResolvedValue(undefined);
    const product = new WebArenaSessionFacade<ProductSessionSnapshot>('Product', controller);
    const exportSession = new WebArenaSessionFacade('Export', controller);

    expect(product.runChecks().ok).toBe(true);
    expect(exportSession.prepare().ok).toBe(true);
    await flush();
    await vi.waitFor(() => expect(product.getSnapshot().verification).toBe('passed'));
    const checks = vi
      .mocked(controller.mutateResult)
      .mock.calls.filter(([arena]) => arena === 'Product')
      .map(([, , body]) => body);
    expect(checks).toEqual(
      ['lock_dependencies', 'install_dependencies', 'typecheck'].map((task) => ({
        action: 'execute',
        task,
        requireCanonicalSource: true,
        expectedWorkingRevision: 1,
        expectedSourceFingerprint: 'source-1',
      })),
    );
    expect(await exportSession.materialize('Demo export', true)).toBe(true);

    expect(writes).toEqual(['export default App']);
    expect(product.getSnapshot().diagnostics).toEqual([]);
    expect(exportSession.getSnapshot().lastOutcome).toBe('Export saved.');

    // A file an earlier export left is named, so an old migration or test is not run by surprise.
    const entries = async function* (names: readonly [string, unknown][]) {
      yield* names;
    };
    Object.assign(directory, {
      entries: () =>
        entries([
          ['node_modules', { kind: 'directory' }],
          [
            'src',
            {
              kind: 'directory',
              entries: () =>
                entries([
                  ['App.tsx', { kind: 'file' }],
                  ['Old.tsx', { kind: 'file' }],
                ]),
            },
          ],
        ]),
    });
    expect(await exportSession.materialize('Demo export', true)).toBe(true);
    expect(exportSession.getSnapshot().lastOutcome).toContain('not part of this app: src/Old.tsx.');
  });
});

const productRecord = (
  revision = 1,
  files = [
    { path: 'src/App.tsx', content: 'app original' },
    { path: 'src/styles.css', content: 'style original' },
  ],
): WebWorkspaceRecord =>
  ({
    project: { activeArena: 'Product', arenas: { Product: { acceptedSnapshots: [] } } },
    arena: 'Product',
    canonicalRevision: revision,
    workingRevision: revision,
    workspaceFingerprint: `workspace-${revision}`,
    sourceFingerprint: `source-${revision}`,
    artifact: { source: { files } },
  }) as unknown as WebWorkspaceRecord;

const editorSession = () => {
  let record = productRecord();
  const controller = new WebWorkspaceController('project-test');
  vi.spyOn(controller, 'get').mockImplementation(() => record);
  vi.spyOn(controller, 'loadArena').mockResolvedValue(undefined);
  const checkpoint = vi.spyOn(controller, 'checkpoint').mockResolvedValue(true);
  const session = new WebArenaSessionFacade<ProductSessionSnapshot>('Product', controller);
  const commit = (files: { readonly path: string; readonly patch: string }[]) => {
    const original = (
      record.artifact as unknown as { source: { files: { path: string; content: string }[] } }
    ).source.files;
    const next = original.map((file) => ({
      ...file,
      content: files.find(({ path }) => path === file.path)?.patch ?? file.content,
    }));
    record = productRecord(record.workingRevision + 1, next);
    session.refreshFromAuthority();
    return { ok: true, body: { success: true } };
  };
  const mutate = vi
    .spyOn(controller, 'mutateResult')
    .mockImplementation(async (_arena, _path, body) =>
      body.action === 'save'
        ? commit(body.files as Parameters<typeof commit>[0])
        : { ok: true, body: { data: { exitCode: 0 } } },
    );
  return { session, mutate, checkpoint, commit };
};

describe('prototype source and verification', () => {
  it('retains a failed draft, blocks checking and acceptance, and permits an explicit retry', async () => {
    const { session, mutate, checkpoint } = editorSession();
    session.stageSourceEdit('src/App.tsx', 'draft');
    mutate.mockResolvedValueOnce({ ok: false, body: { success: false } });
    expect(await session.flushSourceEdits()).toBe(false);
    expect(session.getSnapshot().sourceDrafts.get('src/App.tsx')).toBe('draft');
    expect(session.getSnapshot().sourceSaveError).toMatch(/retry/u);
    expect(session.runChecks().ok).toBe(false);
    expect(session.acceptSnapshot().ok).toBe(false);
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(checkpoint).not.toHaveBeenCalled();

    expect(await session.flushSourceEdits()).toBe(true);
    expect(session.getSnapshot().sourceDrafts.size).toBe(0);
    expect(session.canCheckpoint()).toBe(true);
    expect(checkpoint).not.toHaveBeenCalled();
    expect(session.acceptSnapshot().ok).toBe(true);
    await vi.waitFor(() =>
      expect(checkpoint).toHaveBeenCalledWith('Product', false, 'accept', undefined, 2),
    );
  });

  it('locks preview approval to the reviewed revision while its server response is pending', async () => {
    const { session, checkpoint, mutate } = editorSession();
    const response = deferred<boolean>();
    checkpoint.mockReturnValueOnce(response.promise);
    expect(session.acceptSnapshot().ok).toBe(true);
    expect(session.getSnapshot()).toMatchObject({ accepting: true, canAccept: false });
    expect(
      await session.applyUserDirectedSourceChange('src/App.tsx', 'later edit', 1),
    ).toMatchObject({
      ok: false,
    });
    expect(mutate).not.toHaveBeenCalled();
    expect(session.acceptSnapshot().ok).toBe(false);
    response.resolve(true);
    await vi.waitFor(() =>
      expect(session.getSnapshot()).toMatchObject({ accepting: false, canAccept: true }),
    );
    expect(checkpoint).toHaveBeenCalledTimes(1);
    expect(checkpoint).toHaveBeenCalledWith('Product', false, 'accept', undefined, 1);
  });

  it('checks only after pending saves succeed and refuses a save that fails during the wait', async () => {
    const { session, mutate, checkpoint } = editorSession();
    const response = deferred<{ ok: boolean; body: Record<string, unknown> }>();
    mutate.mockReturnValueOnce(response.promise);
    session.stageSourceEdit('src/App.tsx', 'draft');
    expect(session.runChecks().ok).toBe(true);
    expect(session.getSnapshot().verification).toBe('running');
    expect(session.acceptSnapshot().ok).toBe(false);
    response.resolve({ ok: false, body: { success: false } });
    await vi.waitFor(() => expect(session.getSnapshot().verification).toBe('failed'));
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(checkpoint).not.toHaveBeenCalled();
  });

  it('keeps newer drafts across delayed responses and batches files against the right revisions', async () => {
    const { session, mutate, commit } = editorSession();
    const response = deferred<void>();
    mutate.mockImplementationOnce(async (_arena, _path, body) => {
      await response.promise;
      return commit(body.files as Parameters<typeof commit>[0]);
    });
    session.stageSourceEdit('src/App.tsx', 'first');
    const save = session.flushSourceEdits();
    session.stageSourceEdit('src/styles.css', 'second file');
    session.stageSourceEdit('src/App.tsx', 'latest');
    response.resolve();
    expect(await save).toBe(true);
    expect(mutate.mock.calls.map(([, , body]) => body)).toEqual([
      {
        action: 'save',
        expectedWorkingRevision: 1,
        files: [{ path: 'src/App.tsx', patch: 'first' }],
      },
      {
        action: 'save',
        expectedWorkingRevision: 2,
        files: [
          { path: 'src/App.tsx', patch: 'latest' },
          { path: 'src/styles.css', patch: 'second file' },
        ],
      },
    ]);
    expect(session.getSnapshot().sourceDrafts.size).toBe(0);
    expect(session.getSnapshot().artifact?.source?.files.map((file) => file.content)).toEqual([
      'latest',
      'second file',
    ]);
  });

  it('does not overwrite a file changed elsewhere or substitute a stale assistant revision', async () => {
    const { session, mutate, commit } = editorSession();
    mutate.mockResolvedValueOnce({ ok: false, body: { success: false } });
    expect(await session.applyUserDirectedSourceChange('src/App.tsx', 'assistant edit', 0)).toEqual(
      { ok: false },
    );
    expect(mutate.mock.calls[0]?.[2]).toMatchObject({ expectedWorkingRevision: 0 });
    session.stageSourceEdit('src/App.tsx', 'editor draft');
    commit([{ path: 'src/App.tsx', patch: 'external update' }]);
    expect(await session.flushSourceEdits()).toBe(false);
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot().sourceDrafts.get('src/App.tsx')).toBe('editor draft');
  });

  it('marks a delayed check stale when an edit arrives and invalidates a later passing result', async () => {
    const { session, mutate } = editorSession();
    expect(session.getSnapshot().verification).toBe('not-checked');
    const response = deferred<{ ok: boolean; body: Record<string, unknown> }>();
    mutate.mockReturnValueOnce(response.promise);
    session.runChecks();
    await vi.waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
    session.stageSourceEdit('src/App.tsx', 'new draft');
    response.resolve({ ok: true, body: { data: { exitCode: 0 } } });
    await vi.waitFor(() => expect(session.getSnapshot().verification).toBe('stale'));
    expect(mutate).toHaveBeenCalledTimes(1);
    session.runChecks();
    await vi.waitFor(() => expect(session.getSnapshot().verification).toBe('passed'));
    session.stageSourceEdit('src/styles.css', 'another change');
    expect(session.getSnapshot().verification).toBe('stale');
    await session.flushSourceEdits();
    expect(session.getSnapshot().verification).toBe('stale');
  });

  it('requires a real task result before displaying a passing check', async () => {
    const { session, mutate } = editorSession();
    mutate.mockResolvedValueOnce({ ok: true, body: { success: true } });
    session.runChecks();
    await vi.waitFor(() => expect(session.getSnapshot().verification).toBe('failed'));
    expect(session.getSnapshot().diagnostics).toMatchObject([{ severity: 'error' }]);
  });
});

describe('typecheck problems', () => {
  it('lists one problem per file and line the typecheck names', () => {
    const output = [
      '> app@1.0.0 typecheck /tmp/vpp-prototype-x',
      '> tsc --noEmit',
      '',
      "src/App.tsx(38,14): error TS2322: Type 'string' is not assignable to type 'number'.",
      "src/styles.ts(2,1): warning TS6133: 'unused' is declared but its value is never read.",
      ' ELIFECYCLE  Command failed with exit code 2.',
    ].join('\n');
    expect(typecheckDiagnostics(output)).toEqual([
      {
        severity: 'error',
        file: 'src/App.tsx',
        message: "Type 'string' is not assignable to type 'number'. (TS2322, line 38:14)",
      },
      {
        severity: 'warning',
        file: 'src/styles.ts',
        message: "'unused' is declared but its value is never read. (TS6133, line 2:1)",
      },
    ]);
  });

  it('keeps output that names no file as one problem on the project', () => {
    expect(typecheckDiagnostics('The app checks did not finish.')).toEqual([
      { severity: 'error', file: 'Project', message: 'The app checks did not finish.' },
    ]);
  });
});
