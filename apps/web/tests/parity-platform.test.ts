import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertParityConditions,
  createParityServerPlatform,
  PARITY_PRINCIPAL_SUBJECT,
} from '../src/server/platform/parity-server-platform';
import {
  configuredServerPlatformId,
  DESKTOP_HOST_TOKEN_HEADER,
} from '../src/server/platform/server-platform';

const directories: string[] = [];
const scratchDirectory = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'vpp-parity-test-'));
  directories.push(directory);
  return directory;
};

afterEach(() => {
  while (directories.length > 0) {
    const directory = directories.pop();
    if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
  }
});

const TOKEN = 'a'.repeat(64);

/** Only the settings under test; NODE_ENV is required by the ambient type. */
const env = (values: Readonly<Record<string, string | undefined>>): NodeJS.ProcessEnv =>
  ({ NODE_ENV: 'test', ...values }) as unknown as NodeJS.ProcessEnv;

const validEnvironment = (root: string): NodeJS.ProcessEnv =>
  env({
    VPP_SERVER_PLATFORM: 'parity',
    VPP_PARITY_E2E: '1',
    VPP_PARITY_REPOSITORY_ROOT: root,
    VPP_PARITY_HOST_TOKEN: TOKEN,
    HOSTNAME: '127.0.0.1',
  });

describe('parity platform is test infrastructure only', () => {
  it('cannot be reached without naming it explicitly', () => {
    expect(configuredServerPlatformId(env({}))).toBe('web');
    expect(configuredServerPlatformId(env({ VPP_PARITY_E2E: '1' }))).toBe('web');
    expect(configuredServerPlatformId(env({ VPP_SERVER_PLATFORM: 'parity' }))).toBe('parity');
  });

  it.each([
    ['the harness flag is missing', { VPP_PARITY_E2E: undefined }],
    ['the harness flag is not exactly "1"', { VPP_PARITY_E2E: 'true' }],
    ['the platform is not named parity', { VPP_SERVER_PLATFORM: 'web' }],
    ['it would not bind loopback only', { HOSTNAME: '0.0.0.0' }],
    ['the token is missing', { VPP_PARITY_HOST_TOKEN: undefined }],
    ['the token is short enough to guess', { VPP_PARITY_HOST_TOKEN: 'short-token' }],
    ['no repository root is named', { VPP_PARITY_REPOSITORY_ROOT: undefined }],
  ])('refuses to start when %s', (_reason, override) => {
    const environment = env({ ...validEnvironment(scratchDirectory()), ...override });
    expect(() => assertParityConditions(environment)).toThrow('PARITY_PLATFORM_REFUSED');
  });

  it('refuses a repository root outside the system temporary directory', () => {
    // Not process.cwd(): a checkout that happens to live under the temporary
    // directory would make this pass for the wrong reason, and one that does
    // not would make it pass for a reason the test never stated. The parent of
    // the temporary directory is outside it by construction, wherever the
    // checkout is.
    const environment = env({
      ...validEnvironment(scratchDirectory()),
      VPP_PARITY_REPOSITORY_ROOT: join(resolve(tmpdir(), '..'), 'vpp-not-a-temporary-root'),
    });
    // A parity run must never be able to touch a real project store.
    expect(() => assertParityConditions(environment)).toThrow('PARITY_PLATFORM_REFUSED');
  });

  it('accepts only the harness token, never an identity claimed by the page', async () => {
    const platform = createParityServerPlatform(validEnvironment(scratchDirectory()));

    expect(
      await platform.authenticate(new Headers({ [DESKTOP_HOST_TOKEN_HEADER]: TOKEN })),
    ).toMatchObject({ subject: PARITY_PRINCIPAL_SUBJECT });
    expect(
      await platform.authenticate(new Headers({ [DESKTOP_HOST_TOKEN_HEADER]: 'b'.repeat(64) })),
    ).toBeNull();
    expect(await platform.authenticate(new Headers())).toBeNull();
    // A page-supplied subject is not an identity.
    expect(
      await platform.authenticate(
        new Headers({ 'x-vpp-user-id': 'someone-else', 'x-vpp-dev-identity': 'gate3-local' }),
      ),
    ).toBeNull();
  });

  it('stores canonical projects in its own ephemeral repository', async () => {
    const root = scratchDirectory();
    const platform = createParityServerPlatform(validEnvironment(root));
    expect(platform.id).toBe('parity');
    expect(platform.opensProjectsOnDemand).toBe(true);
    expect(await platform.repository.listProjects(PARITY_PRINCIPAL_SUBJECT)).toEqual([]);
  });
});
