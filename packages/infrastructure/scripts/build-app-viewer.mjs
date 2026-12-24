import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { bundleAppViewer } from './app-viewer-bundle.mjs';

/**
 * Builds the saved image in which the hosted version looks at running apps, and prints its id
 * for VPP_APP_VIEWER_SNAPSHOT_ID. Run it by hand, once per release that changes the viewer:
 *
 *   node packages/infrastructure/scripts/build-app-viewer.mjs --use-metered-sandbox-time
 *
 * It opens one Vercel Sandbox for a few minutes and keeps a snapshot, and both are billed to
 * the project of the credentials (VERCEL_OIDC_TOKEN from `vercel env pull`, or VERCEL_TOKEN,
 * VERCEL_TEAM_ID and VERCEL_PROJECT_ID). Without the flag it only bundles the program.
 */
const VIEWER_ROOT = '/vercel/sandbox/viewer';
const CHROME = 'https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb';
const say = (message) => process.stdout.write(`${message}\n`);

const folder = await mkdtemp(join(tmpdir(), 'vpp-app-viewer-'));
let sandbox;
try {
  const names = await bundleAppViewer(folder);
  const files = await Promise.all(
    names.map(async (name) => ({
      path: posix.join(VIEWER_ROOT, name),
      content: await readFile(join(folder, name)),
    })),
  );
  say(`The viewer is ${files.reduce((sum, { content }) => sum + content.length, 0)} bytes.`);
  if (!process.argv.includes('--use-metered-sandbox-time')) {
    say('Nothing was sent. Add --use-metered-sandbox-time to build the image; it is billed.');
    process.exitCode = 2;
  } else {
    const { Sandbox } = await import('@vercel/sandbox');
    const {
      VERCEL_TOKEN: token,
      VERCEL_TEAM_ID: teamId,
      VERCEL_PROJECT_ID: projectId,
    } = process.env;
    sandbox = await Sandbox.create({
      ...(token && teamId && projectId ? { token, teamId, projectId } : {}),
      image: 'vercel/sandbox/universal',
      timeout: 15 * 60_000,
      resources: { vcpus: 2 },
      persistent: false,
      tags: { owner: 'vpp', purpose: 'viewer-image' },
    });
    const run = async (cmd, args, options = {}) => {
      const done = await sandbox.runCommand({ cmd, args, timeoutMs: 8 * 60_000, ...options });
      const output = await done.output('both');
      if (done.exitCode !== 0) throw new Error(`${cmd} failed: ${output.slice(-2_000)}`);
      return output.trim();
    };
    await run('curl', ['-fsSL', '--retry', '3', '-o', '/tmp/chrome.deb', CHROME]);
    await run('apt-get', ['update'], { sudo: true });
    await run(
      'apt-get',
      ['install', '-y', '/tmp/chrome.deb', 'fonts-liberation', 'fonts-noto-core'],
      {
        sudo: true,
      },
    );
    await run('rm', ['-f', '/tmp/chrome.deb'], { sudo: true });
    say(await run('google-chrome-stable', ['--version']));
    say(`node ${await run('node', ['--version'])}`);
    await sandbox.writeFiles(files);
    // The image is kept only when a visit works in it as it is: without the internet, and with
    // Chrome's own sandbox on, which the viewer never switches off.
    await sandbox.updateNetworkPolicy('deny-all');
    const page = '<title>Check</title><h1 style="color:#247">It works</h1>';
    const visit = {
      origin: 'http://127.0.0.1:8080',
      path: '/',
      viewport: { width: 1280, height: 800 },
      steps: [],
      screenshot: true,
    };
    await sandbox.writeFiles([
      { path: '/tmp/visit.json', content: JSON.stringify(visit) },
      {
        path: '/tmp/check.mjs',
        content: `
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
const server = createServer((request, response) => response.setHeader('content-type', 'text/html').end(${JSON.stringify(page)}));
server.listen(8080, '127.0.0.1', () => {
  const viewer = spawn('node', ['${VIEWER_ROOT}/viewer.mjs', '/tmp/visit.json', '/tmp/report.json'], { stdio: 'inherit' });
  viewer.once('exit', () => {
    const answer = JSON.parse(readFileSync('/tmp/report.json', 'utf8'));
    const seen = answer.report?.page.outline.includes('It works') && answer.report.image !== undefined;
    console.log(seen ? 'A visit works.' : JSON.stringify(answer).slice(0, 1000));
    process.exit(seen ? 0 : 1);
  });
});`,
      },
    ]);
    say(await run('node', ['/tmp/check.mjs']));
    await run('rm', ['-f', '/tmp/visit.json', '/tmp/check.mjs', '/tmp/report.json']);
    const snapshot = await sandbox.snapshot({ expiration: 0 });
    // Taking a snapshot ends the sandbox.
    sandbox = undefined;
    say(`VPP_APP_VIEWER_SNAPSHOT_ID=${snapshot.snapshotId}`);
  }
} finally {
  await sandbox?.stop().catch(() => undefined);
  await rm(folder, { recursive: true, force: true });
}
