import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { NtExecutable, NtExecutableResource, Resource } from 'resedit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  readExecutableVersion,
  verifyPackagedVersion,
  windowsFileVersion,
} from '../../scripts/package-version.mjs';

const repository = resolve(__dirname, '..', '..', '..', '..');
const manifest = async (path: string) =>
  JSON.parse(await readFile(join(repository, path), 'utf8')) as { readonly version?: string };

describe('the version of the desktop release', () => {
  it('is written in one place', async () => {
    expect((await manifest('apps/desktop/package.json')).version).toMatch(/^\d+\.\d+\.\d+/u);
    // A second copy at the root had drifted to another number.
    expect((await manifest('package.json')).version).toBeUndefined();
  });

  it('has a four-number form for Windows', () => {
    expect(windowsFileVersion('1.2.0-rc.0')).toBe('1.2.0.0');
    expect(windowsFileVersion('1.2.3')).toBe('1.2.3.0');
    expect(() => windowsFileVersion('latest')).toThrow(/not a version/u);
  });
});

/* Only Windows installs Electron as an .exe to stamp, and an install without scripts has none. */
const electron = join(repository, 'node_modules', 'electron', 'dist', 'electron.exe');
describe.runIf(existsSync(electron))('an executable', { timeout: 60_000 }, () => {
  let folder = '';
  let executable = '';
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'vpp-version-'));
    executable = join(folder, 'app.exe');
    await copyFile(electron, executable);
  });
  afterAll(() => rm(folder, { recursive: true, force: true }));
  const stamp = async (numbers: readonly [number, number, number, number], product: string) => {
    const image = NtExecutable.from(await readFile(executable));
    const resources = NtExecutableResource.from(image);
    const info = Resource.VersionInfo.fromEntries(resources.entries)[0]!;
    info.setFileVersion(...numbers);
    info.setStringValues(info.getAllLanguagesForStringValues()[0]!, {
      FileVersion: numbers.join('.'),
      ProductVersion: product,
    });
    info.outputToResourceEntries(resources.entries);
    resources.outputResource(image);
    await writeFile(executable, Buffer.from(image.generate()));
  };

  it('is refused when it says another version than the release', async () => {
    // What 1.1.0 shipped with.
    await stamp([1, 0, 2, 0], '1.0.2');
    await expect(verifyPackagedVersion(executable, '1.1.0')).rejects.toThrow(/1\.0\.2/u);
  });

  it('is accepted when both forms agree, and refused when only one does', async () => {
    await stamp([1, 2, 0, 0], '1.2.0-rc.0');
    await verifyPackagedVersion(executable, '1.2.0-rc.0');
    expect(await readExecutableVersion(executable)).toEqual({
      fixedFileVersion: '1.2.0.0',
      fileVersion: '1.2.0.0',
      productVersion: '1.2.0-rc.0',
    });
    await expect(verifyPackagedVersion(executable, '1.2.0')).rejects.toThrow();
  });
});
