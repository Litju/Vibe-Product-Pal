import { afterEach, describe, expect, it } from 'vitest';
import { WORKSPACE_LIMITS } from '@vibeproductpal/domain';
import { createHash } from 'node:crypto';
import { workspaceFingerprintFor, type CanonicalSourceFile } from '@vibeproductpal/application';
import {
  BoundedLocalExecutionSandboxPort,
  sandboxEnvironment,
} from '@vibeproductpal/infrastructure';

const ports: BoundedLocalExecutionSandboxPort[] = [];
const source = (): readonly CanonicalSourceFile[] => [
  {
    path: 'package.json',
    content: JSON.stringify({
      name: 'sandbox-fixture',
      private: true,
      scripts: {
        check: `node -e "console.log(process.env.OPENCODE_API_KEY || 'isolated')"`,
        typecheck: `node -e "console.log('typecheck-pass')"`,
        cache: `node -e "for(let i=0;i<205;i++)require('node:fs').writeFileSync(require('node:path').join(process.env.HOME,String(i)),'cache')"`,
        test: `node -e "console.log('test-pass')"`,
        build: `node -e "console.log('build-pass')"`,
      },
    }),
  },
  {
    path: 'pnpm-lock.yaml',
    content:
      "lockfileVersion: '9.0'\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\nimporters:\n  .: {}\n",
  },
  { path: 'src/value.txt', content: 'canonical' },
];

afterEach(async () => {
  delete process.env.OPENCODE_API_KEY;
  for (const port of ports.splice(0)) await port.stopPrototypeSession('project-sandbox');
});

// This integration suite spawns real package-manager processes, including a clean install.
describe('ExecutionSandboxPort bounded local development backend', { timeout: 60_000 }, () => {
  it('reuses one warm sandbox per project/session and synchronizes an exact fingerprint', async () => {
    const port = new BoundedLocalExecutionSandboxPort();
    ports.push(port);
    const probe = await port.probe();
    expect(probe).toEqual({
      ok: true,
      backend: 'bounded-local-development',
      detail: 'not-production-isolation',
    });
    const first = await port.ensurePrototypeSession({
      projectId: 'project-sandbox',
      sessionId: 'session-one',
    });
    const second = await port.ensurePrototypeSession({
      projectId: 'project-sandbox',
      sessionId: 'session-one',
    });
    expect(second.id).toBe(first.id);
    const files = source();
    const fingerprint = workspaceFingerprintFor(files);
    await port.syncCanonicalWorkspace({
      sandbox: first,
      projectId: 'project-sandbox',
      canonicalRevision: 7,
      workspaceFingerprint: fingerprint,
      files,
    });
    expect(first.canonicalRevision).toBe(7);
    expect(first.workspaceFingerprint).toBe(fingerprint);
    expect(
      await port.inspectWorkingTree({
        sandbox: first,
        canonicalRevision: 7,
        workspaceFingerprint: fingerprint,
        request: { operation: 'read', path: 'src/value.txt' },
      }),
    ).toEqual([{ path: 'src/value.txt', content: 'canonical' }]);
  });

  it('fails closed on stale execution and excludes provider credentials from child tasks', async () => {
    const port = new BoundedLocalExecutionSandboxPort();
    ports.push(port);
    const sandbox = await port.ensurePrototypeSession({
      projectId: 'project-sandbox',
      sessionId: 'session-one',
    });
    const files = source();
    const fingerprint = workspaceFingerprintFor(files);
    await port.syncCanonicalWorkspace({
      sandbox,
      projectId: 'project-sandbox',
      canonicalRevision: 3,
      workspaceFingerprint: fingerprint,
      files,
    });
    await expect(
      port.executeTask({
        sandbox,
        canonicalRevision: 4,
        workspaceFingerprint: fingerprint,
        task: { task: 'package_script', name: 'check' },
      }),
    ).rejects.toThrow('stale');
    process.env.OPENCODE_API_KEY = 'founder-secret-must-not-enter-child';
    const result = await port.executeTask({
      sandbox,
      canonicalRevision: 3,
      workspaceFingerprint: fingerprint,
      task: { task: 'package_script', name: 'check' },
    });
    expect(result.ok, result.output).toBe(true);
    expect(result.output).toContain('isolated');
    expect(result.output).not.toContain('founder-secret');
  });

  it('keeps runtime cache files out of a source edit and qualifies the canonical export', async () => {
    const port = new BoundedLocalExecutionSandboxPort();
    ports.push(port);
    const sandbox = await port.ensurePrototypeSession({
      projectId: 'project-sandbox',
      sessionId: 'session-one',
    });
    const files = source();
    const fingerprint = workspaceFingerprintFor(files);
    await port.syncCanonicalWorkspace({
      sandbox,
      projectId: 'project-sandbox',
      canonicalRevision: 9,
      workspaceFingerprint: fingerprint,
      files,
    });
    const cached = await port.executeTask({
      sandbox,
      canonicalRevision: 9,
      workspaceFingerprint: fingerprint,
      task: { task: 'package_script', name: 'cache' },
    });
    expect(cached.ok, cached.output).toBe(true);
    await port.editWorkingTree({
      sandbox,
      canonicalRevision: 9,
      workspaceFingerprint: fingerprint,
      edits: [
        {
          path: 'src/value.txt',
          expectedSha256: createHash('sha256').update('canonical', 'utf8').digest('hex'),
          content: 'sandbox-only',
        },
      ],
    });
    const diff = await port.extractWorkingTreeDiff({
      sandbox,
      canonicalRevision: 9,
      workspaceFingerprint: fingerprint,
    });
    expect(diff.files).toMatchObject([
      {
        path: 'src/value.txt',
        content: 'sandbox-only',
      },
    ]);
    expect(files.find(({ path }) => path === 'src/value.txt')?.content).toBe('canonical');
    const qualified = await port.qualifyExport({
      projectId: 'project-sandbox',
      sessionId: 'session-one',
      canonicalRevision: 9,
      workspaceFingerprint: fingerprint,
      files,
    });
    expect(qualified.destroyed).toBe(true);
    expect(qualified.checks.map(({ task }) => task)).toEqual([
      'install_dependencies',
      'typecheck',
      'test',
      'build',
    ]);
    expect(qualified.ok, JSON.stringify(qualified.checks)).toBe(true);
    expect(qualified.manifestSha256).toMatch(/^[a-f0-9]{64}$/u);
  });
  it('uses a generated lock for frozen installs without adding it to the source diff', async () => {
    const port = new BoundedLocalExecutionSandboxPort();
    ports.push(port);
    const projectId = 'project-sandbox';
    const sandbox = await port.ensurePrototypeSession({ projectId, sessionId: 'generated-lock' });
    const files = source().filter(({ path }) => path !== 'pnpm-lock.yaml');
    const revision = {
      sandbox,
      canonicalRevision: 3,
      workspaceFingerprint: workspaceFingerprintFor(files),
    };
    await port.syncCanonicalWorkspace({ ...revision, projectId, files });
    for (const task of ['lock_dependencies', 'install_dependencies', 'typecheck'] as const) {
      const result = await port.executeTask({ ...revision, task: { task } });
      expect(result.ok, result.output).toBe(true);
    }
    await port.editWorkingTree({
      ...revision,
      edits: [
        {
          path: 'src/value.txt',
          expectedSha256: createHash('sha256').update('canonical').digest('hex'),
          content: 'after checks',
        },
      ],
    });
    const diff = await port.extractWorkingTreeDiff(revision);
    expect(diff.files.map(({ path, content }) => ({ path, content }))).toEqual([
      { path: 'src/value.txt', content: 'after checks' },
    ]);
  });

  it('still rejects a working tree with more than the workspace maxFiles source files', async () => {
    const port = new BoundedLocalExecutionSandboxPort();
    ports.push(port);
    const projectId = 'project-sandbox';
    const sandbox = await port.ensurePrototypeSession({ projectId, sessionId: 'large-source' });
    const files = Array.from({ length: WORKSPACE_LIMITS.maxFiles + 1 }, (_, index) => ({
      path: `src/value-${index}.txt`,
      content: 'tracked source',
    }));
    const revision = {
      sandbox,
      canonicalRevision: 1,
      workspaceFingerprint: workspaceFingerprintFor(files),
    };
    await port.syncCanonicalWorkspace({ ...revision, projectId, files });
    await expect(port.extractWorkingTreeDiff(revision)).rejects.toThrow(
      'bounded source-file limit',
    );
  });
});

describe('sandbox environment policy', () => {
  it('never tells an install that the prototype is in production', () => {
    // pnpm skips devDependencies outright when NODE_ENV says production, so an
    // install that inherited it succeeded and still left tsc and vitest out of
    // the sandbox -- which made "run checks" unable to pass on any prototype.
    const installing = sandboxEnvironment('C:/tmp/prototype', true);
    expect(installing.NODE_ENV).not.toBe('production');
    expect(installing.npm_config_registry).toBe('https://registry.npmjs.org/');

    // Running the prototype is a different question, and there it does ship as
    // production -- with no way to reach the registry.
    const running = sandboxEnvironment('C:/tmp/prototype', false);
    expect(running.NODE_ENV).toBe('production');
    expect(running.npm_config_registry).toBe('');
  });

  it('confines a sandboxed process to the prototype root', () => {
    const environment = sandboxEnvironment('C:/tmp/prototype', false);
    for (const key of ['TEMP', 'TMP', 'HOME', 'USERPROFILE'])
      expect(environment[key]).toBe('C:/tmp/prototype');
  });
});
