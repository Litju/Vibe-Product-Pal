import { afterEach, describe, expect, it } from 'vitest';
import { workspaceFingerprintFor, type CanonicalSourceFile } from '@vibeproductpal/application';
import { BoundedLocalExecutionSandboxPort, FailClosedExecutionSandboxPort } from '../src';

const projectId = 'infrastructure-adapter-test';
const files = (): readonly CanonicalSourceFile[] => [
  {
    path: 'package.json',
    content: JSON.stringify({ scripts: { typecheck: 'node -e "process.exit(0)"' } }),
  },
  { path: 'src/value.txt', content: 'canonical' },
];

const localPorts: BoundedLocalExecutionSandboxPort[] = [];

afterEach(async () => {
  for (const port of localPorts.splice(0)) await port.stopPrototypeSession(projectId);
});

describe('portable execution adapters', () => {
  it('keeps the local adapter explicit, bounded, and opaque', async () => {
    const port = new BoundedLocalExecutionSandboxPort();
    localPorts.push(port);
    const source = files();
    const fingerprint = workspaceFingerprintFor(source);
    const sandbox = await port.ensurePrototypeSession({ projectId, sessionId: 'session-1' });
    await port.syncCanonicalWorkspace({
      sandbox,
      projectId,
      canonicalRevision: 4,
      workspaceFingerprint: fingerprint,
      files: source,
    });
    expect(Object.keys(sandbox).sort()).toEqual([
      'canonicalRevision',
      'id',
      'kind',
      'projectId',
      'sessionId',
      'workspaceFingerprint',
    ]);
    expect(
      await port.inspectWorkingTree({
        sandbox,
        canonicalRevision: 4,
        workspaceFingerprint: fingerprint,
        request: { operation: 'read', path: 'src/value.txt' },
      }),
    ).toEqual([{ path: 'src/value.txt', content: 'canonical' }]);
  });

  it('fails closed when a production remote adapter is unavailable', async () => {
    const port = new FailClosedExecutionSandboxPort();
    await expect(
      port.ensurePrototypeSession({ projectId, sessionId: 'session-1' }),
    ).rejects.toThrow('local execution is disabled');
    expect(await port.probe()).toMatchObject({ ok: false, backend: 'unavailable' });
  });
});
