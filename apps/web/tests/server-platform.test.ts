import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RemoteSandboxFactory } from '@vibeproductpal/infrastructure';
import { LocalFileProjectRepository } from '@vibeproductpal/infrastructure/local-file-project-repository';
import { canonicalProjectFingerprint } from '@vibeproductpal/application';
import { createProject } from '@vibeproductpal/domain';
import {
  configuredServerPlatformId,
  DESKTOP_HOST_TOKEN_HEADER,
} from '../src/server/platform/server-platform';
import {
  createDesktopServerPlatform,
  DESKTOP_PRINCIPAL_SUBJECT,
} from '../src/server/platform/desktop-server-platform';

import { createWebServerPlatform } from '../src/server/platform/web-server-platform';
import { resetServerPlatform, serverPlatform } from '../src/server/platform';
import { prototypeApplicationServiceForRequest } from '../src/server/services';

const create = vi.hoisted(() =>
  vi.fn(async (_input: unknown) => {
    throw new Error('no request is made');
  }),
);
vi.mock('@vercel/sandbox', () => ({ Sandbox: { create } }));

const directories: string[] = [];

const scratchDirectory = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'vpp-platform-'));
  directories.push(directory);
  return directory;
};

afterEach(() => {
  while (directories.length > 0) {
    const directory = directories.pop();
    if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
  }
});

/** A process environment carrying only the host settings under test. */
const environment = (values: Readonly<Record<string, string>>): NodeJS.ProcessEnv => ({
  ...process.env,
  ...values,
});

const recordFor = (projectId: string) => ({
  project: createProject(projectId, '2026-01-01T00:00:00.000Z'),
  artifacts: { brainstorm: null, system: null, design: null, product: null, export: null },
  history: [],
});

describe('server platform selection', () => {
  it('runs the hosted product unless the desktop host says otherwise', () => {
    expect(configuredServerPlatformId(environment({}))).toBe('web');
    expect(configuredServerPlatformId(environment({ VPP_SERVER_PLATFORM: 'desktop' }))).toBe(
      'desktop',
    );
    expect(configuredServerPlatformId(environment({ VPP_SERVER_PLATFORM: 'anything-else' }))).toBe(
      'web',
    );
  });
});

describe('the browser of the hosted web version', () => {
  const remote: RemoteSandboxFactory = {
    create: async () => {
      throw new Error('This test opens no sandbox.');
    },
    running: async () => [],
  };
  const availability = (
    values: Readonly<Record<string, string>>,
    factory: RemoteSandboxFactory | null = remote,
  ) =>
    createWebServerPlatform(environment({ NODE_ENV: 'production', ...values }))
      .appBrowser(factory)
      .availability();

  it('is a viewer sandbox once its image is named, and otherwise says that there is none', async () => {
    const none = { available: false, reason: expect.stringMatching(/servers without a browser/u) };
    expect(await availability({})).toEqual(none);
    expect(await availability({ VPP_APP_VIEWER_SNAPSHOT_ID: ' ' })).toEqual(none);
    expect(await availability({ VPP_APP_VIEWER_SNAPSHOT_ID: 'snap_1' }, null)).toEqual(none);
    expect(await availability({ VPP_APP_VIEWER_SNAPSHOT_ID: 'snap_1' })).toEqual({
      available: true,
      browser: 'remote-viewer',
    });
  });

  it('opens the viewer with the token of the request', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VERCEL_TEAM_ID', 'team');
    vi.stubEnv('VERCEL_PROJECT_ID', 'project');
    resetServerPlatform();
    const appBrowser = vi.spyOn(serverPlatform(), 'appBrowser');
    prototypeApplicationServiceForRequest('request-token');
    const factory = appBrowser.mock.calls[0]![0]!;
    const asked = { name: 'v', timeoutMs: 1, ports: [], vcpus: 1, tags: {} };
    await expect(
      factory.create({ ...asked, networkPolicy: 'deny-all', snapshotId: 'snap_1' }),
    ).rejects.toThrow('no request is made');
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        token: 'request-token',
        source: { type: 'snapshot', snapshotId: 'snap_1' },
        networkPolicy: 'deny-all',
      }),
    );
    vi.unstubAllEnvs();
    resetServerPlatform();
  });
});

describe('desktop server platform authority', () => {
  const environmentFor = (directory: string, token = 'launch-token'): NodeJS.ProcessEnv =>
    environment({
      VPP_SERVER_PLATFORM: 'desktop',
      VPP_DESKTOP_DATA_DIR: directory,
      VPP_DESKTOP_HOST_TOKEN: token,
    });

  it('accepts only the window holding this launch token', async () => {
    const platform = createDesktopServerPlatform(environmentFor(scratchDirectory()));
    const withToken = new Headers({ [DESKTOP_HOST_TOKEN_HEADER]: 'launch-token' });
    const wrongToken = new Headers({ [DESKTOP_HOST_TOKEN_HEADER]: 'another-token' });

    expect(await platform.authenticate(withToken)).toMatchObject({
      subject: DESKTOP_PRINCIPAL_SUBJECT,
    });
    expect(await platform.authenticate(wrongToken)).toBeNull();
    expect(await platform.authenticate(new Headers())).toBeNull();
  });

  it('refuses to authenticate at all when Electron did not mint a token', async () => {
    const platform = createDesktopServerPlatform(
      environment({ VPP_SERVER_PLATFORM: 'desktop', VPP_DESKTOP_DATA_DIR: scratchDirectory() }),
    );
    // A desktop server without a launch token was not started by the app, so it
    // must report an unavailable authority rather than admit an anonymous caller.
    await expect(platform.authenticate(new Headers())).rejects.toThrow(
      'DESKTOP_HOST_TOKEN_MISSING',
    );
  });

  it('opens projects on demand and owns them', async () => {
    const directory = scratchDirectory();
    const platform = createDesktopServerPlatform(environmentFor(directory));
    expect(platform.opensProjectsOnDemand).toBe(true);

    await platform.repository.persist(recordFor('opened-on-demand'));
    platform.ensureProjectOwner?.('opened-on-demand');

    expect(await platform.repository.listProjects(DESKTOP_PRINCIPAL_SUBJECT)).toEqual([
      'opened-on-demand',
    ]);
  });
});

describe('local file project repository', () => {
  it('persists canonical records durably across instances', async () => {
    const directory = scratchDirectory();
    const first = new LocalFileProjectRepository(directory);
    await first.persist(recordFor('durable'));

    const reopened = new LocalFileProjectRepository(directory);
    const read = await reopened.read('durable');
    expect(read.ok && read.value?.project.projectId).toBe('durable');
  });

  it('enforces the same optimistic concurrency contract as the hosted repository', async () => {
    const repository = new LocalFileProjectRepository(scratchDirectory());
    const record = recordFor('guarded');
    await repository.persist(record);

    const stale = await repository.persist(record, {
      expectedRevision: 99,
      expectedFingerprint: canonicalProjectFingerprint(record),
    });
    expect(stale.ok).toBe(false);

    const current = await repository.persist(record, {
      expectedRevision: record.project.revision,
      expectedFingerprint: canonicalProjectFingerprint(record),
    });
    expect(current.ok).toBe(true);
  });

  it('refuses project ids that would escape the data directory', async () => {
    const repository = new LocalFileProjectRepository(scratchDirectory());
    const read = await repository.read('../../etc/passwd');
    expect(read.ok).toBe(false);
  });

  it('records ownership once for a project opened on demand', async () => {
    const repository = new LocalFileProjectRepository(scratchDirectory());
    await repository.persist(recordFor('adopted'));
    repository.ensureOwner('adopted', DESKTOP_PRINCIPAL_SUBJECT);
    repository.ensureOwner('adopted', DESKTOP_PRINCIPAL_SUBJECT);

    expect(await repository.projectRole('adopted', DESKTOP_PRINCIPAL_SUBJECT)).toBe('owner');
    expect(await repository.listProjects(DESKTOP_PRINCIPAL_SUBJECT)).toEqual(['adopted']);
  });

  it('allows only one active Product Pal turn per project', async () => {
    const repository = new LocalFileProjectRepository(scratchDirectory());
    const lease = {
      turnId: 'turn-1',
      projectId: 'leased',
      principalSubject: DESKTOP_PRINCIPAL_SUBJECT,
      arena: 'Brainstorm' as const,
      expectedWorkingRevision: 1,
      eveSessionId: 'session-1',
      status: 'active' as const,
      startedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    expect((await repository.acquireProductPalTurn(lease)).ok).toBe(true);
    const second = await repository.acquireProductPalTurn({
      ...lease,
      turnId: 'turn-2',
      eveSessionId: 'session-2',
    });
    expect(second.ok).toBe(false);
  });
});
