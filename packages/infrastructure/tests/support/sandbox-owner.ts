import { workspaceFingerprintFor } from '@vibeproductpal/application';
import {
  ContainerExecutionSandboxPort,
  DockerCliRuntime,
} from '../../src/container-execution-sandbox';

/**
 * A program that runs one app, as the desktop does, in a process of its own: the test then ends
 * that process in the way it is about. Any line on its input makes it close properly.
 */
const port = new ContainerExecutionSandboxPort(new DockerCliRuntime(), {
  previewLifetimeMs: Number(process.argv[2]),
});
const files = [
  {
    path: 'package.json',
    content: JSON.stringify({
      name: 'owner-canary',
      private: true,
      vpp: { profile: 'fullstack-hono-pglite.v1' },
      scripts: { build: 'node -e 0', wait: 'node -e "setTimeout(() => {}, 60000)"' },
    }),
  },
  {
    path: 'pnpm-lock.yaml',
    content:
      "lockfileVersion: '9.0'\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\nimporters:\n  .: {}\n",
  },
  {
    path: 'server/index.ts',
    content: `import { createServer } from 'node:http';
createServer((request, response) => response.setHeader('content-type', 'text/html').end('<html></html>'))
  .listen(Number(process.env.PORT), process.env.HOST);`,
  },
];
const revision = { canonicalRevision: 1, workspaceFingerprint: workspaceFingerprintFor(files) };
const projectId = 'owner-canary';
const sandbox = await port.ensurePrototypeSession({ projectId, sessionId: 'person' });
await port.syncCanonicalWorkspace({ sandbox, projectId, ...revision, files });
const { url } = await port.preview({ sandbox, ...revision, action: 'start' });
process.stdout.write(`${JSON.stringify({ handle: sandbox.id, url })}\n`);
process.stdin.once('data', () => {
  // As when the program is closed while a check runs.
  void port
    .executeTask({ sandbox, ...revision, task: { task: 'package_script', name: 'wait' } })
    .catch(() => undefined);
  setTimeout(() => void port.close().then(() => process.exit(0)), 3_000);
});
