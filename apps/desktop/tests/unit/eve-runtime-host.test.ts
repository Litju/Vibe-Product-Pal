import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { eveRuntimeEnvironment } from '../../src/main/eve-runtime-host';

describe('the Product Pal runtime environment', () => {
  it('keeps everything it writes in the person’s data folder, screenshots included', () => {
    const stateRoot = join('C:', 'data', 'product-pal-eve');
    const runtimeRoot = join('C:', 'app', 'resources', 'product-pal-agent-runtime');
    const environment = eveRuntimeEnvironment(
      {
        runtimeRoot,
        stateRoot,
        toolCallbackUrl: 'http://127.0.0.1:1/api/eve/tools',
        toolCallbackToken: 'token',
        hostToken: 'host',
      },
      4274,
    );
    for (const key of [
      'VPP_ATTACHMENT_ROOT',
      'VPP_RUNTIME_DIRECTORY',
      'WORKFLOW_LOCAL_DATA_DIR',
      'VPP_EVE_DIAGNOSTICS_FILE',
    ])
      expect(environment[key]?.startsWith(stateRoot)).toBe(true);
    expect(Object.values(environment).some((value) => value?.startsWith(runtimeRoot))).toBe(false);
  });
});
