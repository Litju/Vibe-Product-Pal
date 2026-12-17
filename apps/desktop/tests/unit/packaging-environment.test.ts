import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { createPackagingEnvironment } from '../../scripts/packaging-environment.mjs';

describe('desktop packaging environment', () => {
  it('forces Eve staging away from host Docker without mutating runtime inputs', () => {
    const input = { EVE_DOCKER_PATH: 'docker', VPP_EVE_API_KEY: 'must-not-be-staged' };
    const desktopRoot = process.cwd();
    const staged = createPackagingEnvironment(input, desktopRoot);

    expect(staged.EVE_DOCKER_PATH).toBe(path.join(desktopRoot, '.packaging-no-docker-cli'));
    expect(staged.VPP_EVE_API_KEY).toBe('must-not-be-staged');
    expect(input.EVE_DOCKER_PATH).toBe('docker');
  });
});
