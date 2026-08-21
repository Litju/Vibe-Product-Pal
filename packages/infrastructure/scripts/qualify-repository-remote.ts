import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { Sandbox } from '@vercel/sandbox';

const main = async (): Promise<void> => {
  const execFileAsync = promisify(execFile);
  const linked = JSON.parse(await readFile('.vercel/project.json', 'utf8')) as {
    readonly projectId: string;
    readonly orgId: string;
  };
  const token = process.env.VERCEL_OIDC_TOKEN;
  if (token === undefined) throw new Error('VERCEL_OIDC_TOKEN is unavailable.');
  const credentials = { token, teamId: linked.orgId, projectId: linked.projectId };
  const e2eOnly = process.env.VPP_REMOTE_E2E_ONLY === '1';
  const skipE2e = process.env.VPP_REMOTE_SKIP_E2E === '1';
  const quickSource = process.env.VPP_REMOTE_QUICK_SOURCE === '1';
  const secretPath = /(^|\/)(?:\.env(?:\..*)?|\.vercel)(?:\/|$)/u;
  const generatedPath =
    /(^|\/)(?:node_modules|out|\.webpack|\.output|\.eve|product-pal-agent-runtime|coverage)(?:\/|$)/u;
  const { stdout } = await execFileAsync('git', [
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
  ]);
  const paths = stdout
    .split(/\r?\n/u)
    .map((path) => path.replaceAll('\\', '/'))
    .filter((path) => path.length > 0 && !secretPath.test(path) && !generatedPath.test(path));
  const candidates = await Promise.all(
    paths.map(async (path) => {
      try {
        return {
          path: `/vercel/sandbox/workspace/${path}`,
          content: await readFile(path, 'utf8'),
        };
      } catch (caught) {
        if ((caught as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw caught;
      }
    }),
  );
  const files = candidates.filter(
    (candidate): candidate is { readonly path: string; readonly content: string } =>
      candidate !== null,
  );
  const sandbox = await Sandbox.create({
    ...credentials,
    name: `vpp-repository-qualification-${randomUUID().slice(0, 8)}`,
    image: 'vercel/sandbox/universal:latest',
    timeout: 45 * 60_000,
    resources: { vcpus: 2 },
    networkPolicy: 'deny-all',
    env: {
      CI: '1',
      NO_COLOR: '1',
      VPP_EVE_MOCK_MODEL: '1',
      VPP_EVE_MOCK_TOOLS: '1',
    },
    persistent: false,
    tags: { owner: 'vpp', purpose: 'repository-qualification' },
  });
  const root = '/vercel/sandbox/workspace';
  const evidence: Record<string, string> = {};
  const sanitized = (value: string): string =>
    value
      .replace(
        /\beyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/gu,
        '[redacted-jwt]',
      )
      .replace(/((?:api[_-]?key|token|secret|password|credential)\s*[:=]\s*)\S+/giu, '$1[redacted]')
      .slice(-20_000);
  const run = async (
    name: string,
    cmd: string,
    args: readonly string[],
    timeoutMs = 10 * 60_000,
    env?: Readonly<Record<string, string>>,
  ): Promise<void> => {
    const command = await sandbox.runCommand({
      cmd,
      args: [...args],
      cwd: root,
      timeoutMs,
      ...(env === undefined ? {} : { env: { ...env } }),
    });
    const output = sanitized(await command.output('both'));
    if (command.exitCode !== 0)
      throw new Error(`${name} failed (exit=${command.exitCode}): ${output}`);
    evidence[name] = 'PASS';
    process.stdout.write(`${name}=PASS\n`);
  };

  try {
    await sandbox.fs.mkdir(root, { recursive: true });
    for (let index = 0; index < files.length; index += 50)
      await sandbox.writeFiles(files.slice(index, index + 50));
    evidence.REMOTE_REPOSITORY_SYNC = 'PASS';
    await sandbox.updateNetworkPolicy({
      allow: [
        'registry.npmjs.org',
        '*.npmjs.org',
        '*.npmjs.com',
        'github.com',
        'codeload.github.com',
        '*.githubusercontent.com',
        'release-assets.githubusercontent.com',
        'artifacts.electronjs.org',
        'electronjs.org',
        'archive.ubuntu.com',
        'security.ubuntu.com',
        '*.ubuntu.com',
        'cli.github.com',
      ],
    });
    if (!quickSource) {
      await run(
        'REMOTE_APT_HTTPS',
        'sudo',
        [
          'sed',
          '-i',
          's|http://archive.ubuntu.com|https://archive.ubuntu.com|g; s|http://security.ubuntu.com|https://security.ubuntu.com|g',
          '/etc/apt/sources.list.d/ubuntu.sources',
        ],
        30_000,
      );
      await run('REMOTE_APT_INDEX', 'sudo', ['apt-get', 'update'], 10 * 60_000);
      await run(
        'REMOTE_ELECTRON_OS_RUNTIME',
        'sudo',
        [
          'apt-get',
          'install',
          '-y',
          'libglib2.0-0t64',
          'libgtk-3-0t64',
          'libnss3',
          'libasound2t64',
          'libgbm1',
          'libatk-bridge2.0-0t64',
          'libatk1.0-0t64',
          'libcups2t64',
          'xvfb',
        ],
        10 * 60_000,
      );
    }
    await run('REMOTE_REPOSITORY_INSTALL', 'pnpm', ['install', '--frozen-lockfile'], 15 * 60_000);
    await run(
      'REMOTE_ELECTRON_RUNTIME',
      'node',
      ['node_modules/electron/install.js'],
      10 * 60_000,
      { ELECTRON_SKIP_BINARY_DOWNLOAD: '' },
    );
    await sandbox.updateNetworkPolicy('deny-all');
    if (!e2eOnly) {
      await run('TYPECHECK', 'pnpm', ['run', 'typecheck']);
      await run('LINT', 'pnpm', ['run', 'lint']);
      await run('FORMAT', 'pnpm', ['run', 'format:check']);
      await run('UNIT_TESTS', 'pnpm', ['run', 'test:unit']);
      if (quickSource) {
        process.stdout.write(`${JSON.stringify(evidence)}\n`);
        return;
      }
      await run('RENDERER_TESTS', 'pnpm', ['run', 'test:renderer']);
      await run('EVE_BUILD', 'pnpm', ['--dir', 'apps/product-pal-agent', 'run', 'build']);
      await run('EVE_TESTS', 'pnpm', ['--dir', 'apps/product-pal-agent', 'run', 'eval']);
    }
    await sandbox.updateNetworkPolicy({
      allow: [
        'github.com',
        '*.githubusercontent.com',
        'release-assets.githubusercontent.com',
        'artifacts.electronjs.org',
      ],
    });
    await run('PACKAGE', 'pnpm', ['run', 'package'], 15 * 60_000);
    await sandbox.updateNetworkPolicy('deny-all');
    if (!skipE2e) {
      const xvfb = await sandbox.runCommand({
        cmd: 'which',
        args: ['xvfb-run'],
        cwd: root,
        timeoutMs: 10_000,
      });
      if (xvfb.exitCode !== 0)
        throw new Error('Remote Xvfb runtime is unavailable for packaged E2E.');
      await sandbox.updateNetworkPolicy({
        allow: [
          'googlechromelabs.github.io',
          'storage.googleapis.com',
          'chromedriver.storage.googleapis.com',
        ],
      });
      await run(
        'E2E',
        'xvfb-run',
        ['-a', 'node', 'node_modules/@wdio/cli/bin/wdio.js', 'run', 'apps/desktop/wdio.conf.ts'],
        15 * 60_000,
      );
      await sandbox.updateNetworkPolicy('deny-all');
    }
    process.stdout.write(`${JSON.stringify(evidence)}\n`);
  } catch (error) {
    const message = sanitized(String(error instanceof Error ? error.message : error)).replaceAll(
      token,
      '[redacted]',
    );
    process.stderr.write(`REMOTE_REPOSITORY_QUALIFICATION_ERROR=${message}\n`);
    process.exitCode = 1;
  } finally {
    await sandbox.stop().catch(() => undefined);
  }
};

void main();
