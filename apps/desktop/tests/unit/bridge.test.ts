import { describe, expect, it } from 'vitest';
import { IPC_CHANNEL_LIST } from '../../src/contracts/channels';
import * as channels from '../../src/contracts/channels';
import * as schemas from '../../src/contracts/schemas';
import { parseRuntimeInfoResult } from '../../src/contracts/schemas';
import { providerOptionsFromEnvironment } from '../../src/main/product-pal-provider';
import { describeHostRuntime } from '../../src/main/host-runtime-info';

describe('V1 desktop bridge contract', () => {
  it('exposes host facts and window lifecycle only', () => {
    expect(IPC_CHANNEL_LIST).toEqual([
      'vpp:app:get-runtime-info:v1',
      'vpp:app:get-security-posture:v1',
      'vpp:app:request-close:v1',
      'vpp:host:choose-export-directory:v1',
      'vpp:host:reveal-in-file-manager:v1',
      'vpp:host:notify:v1',
    ]);
    expect(new Set(IPC_CHANNEL_LIST).size).toBe(IPC_CHANNEL_LIST.length);
  });

  it('has no project channel and no project schema left to reach one through', () => {
    // DESKTOP_CANONICAL_AUTHORITIES = 1. A project channel here would be a
    // second authority over the same records the application server owns.
    expect(Object.keys(channels)).toEqual(['IPC_CHANNELS', 'IPC_CHANNEL_LIST']);
    for (const channel of IPC_CHANNEL_LIST)
      expect(channel).not.toMatch(/^vpp:(?:project|product)/u);
    for (const exported of Object.keys(schemas))
      expect(exported).not.toMatch(/project|productPal|export|preview/iu);
  });

  it('validates typed output boundaries and refuses unknown fields', () => {
    expect(
      parseRuntimeInfoResult({
        ok: true,
        data: {
          apiVersion: '1.0',
          appName: 'VibeProductPal',
          appVersion: '1.0.0',
          electronVersion: '43.2.0',
          chromiumVersion: '140.0.0.0',
          nodeVersion: '24.14.0',
          platform: 'win32',
          architecture: 'x64',
          packaged: true,
        },
      }),
    ).toMatchObject({ ok: true, data: { appName: 'VibeProductPal' } });
    expect(() =>
      parseRuntimeInfoResult({
        ok: true,
        data: {
          apiVersion: '1.0',
          appName: 'VibeProductPal',
          appVersion: '1.0.0',
          electronVersion: '43.2.0',
          chromiumVersion: '140.0.0.0',
          nodeVersion: '24.14.0',
          platform: 'win32',
          architecture: 'x64',
          packaged: true,
          token: 'secret',
        },
      }),
    ).toThrow();
  });

  it('selects the OpenCode Go Responses seam only when a credential is present', () => {
    expect(providerOptionsFromEnvironment({}, { VPP_PROVIDER_MODEL: 'deepseek-v4-flash' })).toEqual(
      {
        model: 'deepseek-v4-flash',
        protocol: 'vpp-json',
      },
    );
    expect(providerOptionsFromEnvironment({}, { OPENCODE_API_KEY: 'test-opencode-key' })).toEqual({
      providerId: 'opencode-go',
      endpoint: 'https://opencode.ai/zen/go/v1/responses',
      apiKey: 'test-opencode-key',
      model: 'gpt-5.6-luna',
      modelConfigurationId: 'opencode-go/gpt-5.6-luna',
      protocol: 'openai-responses',
    });
  });
});

describe('host runtime description', () => {
  const facts = {
    appVersion: '1.0.0',
    electronVersion: '43.2.0',
    chromiumVersion: '140.0.0.0',
    nodeVersion: '24.14.0',
    platform: 'win32' as NodeJS.Platform,
    architecture: 'x64',
    packaged: true,
  };

  it('describes the host completely enough for the window to parse it', () => {
    // A description missing any contract field reached the window as
    // "The runtime description was invalid" -- a failure the packaged app
    // reported about itself, from a payload it built itself.
    expect(describeHostRuntime(facts)).toEqual({
      ok: true,
      data: {
        apiVersion: '1.0',
        appName: 'VibeProductPal',
        appVersion: '1.0.0',
        electronVersion: '43.2.0',
        chromiumVersion: '140.0.0.0',
        nodeVersion: '24.14.0',
        platform: 'win32',
        architecture: 'x64',
        packaged: true,
      },
    });
  });

  it('names an unsupported host rather than describing it wrongly', () => {
    expect(describeHostRuntime({ ...facts, platform: 'darwin' as NodeJS.Platform })).toMatchObject({
      ok: false,
      error: { code: 'INTERNAL_ERROR' },
    });
    expect(describeHostRuntime({ ...facts, architecture: 'arm64' })).toMatchObject({ ok: false });
  });

  it('fills in a version the runtime could not report', () => {
    const described = describeHostRuntime({
      ...facts,
      electronVersion: undefined,
      chromiumVersion: undefined,
    });
    expect(described).toMatchObject({
      ok: true,
      data: { electronVersion: 'unknown', chromiumVersion: 'unknown' },
    });
  });
});
