import { describe, expect, it } from 'vitest';
import { IPC_CHANNEL_LIST, IPC_CHANNELS } from '../../src/contracts/channels';
import {
  closeRequestResultSchema,
  emptyRequestSchema,
  parseRuntimeInfoResult,
  runtimeInfoResultSchema,
  securityPostureSchema,
} from '../../src/contracts/schemas';
import { browserWindowSecurityConfig, securityPosture } from '../../src/main/security-posture';
import { isAuthorizedSender } from '../../src/main/sender-policy';
import { resolveStartup } from '../../src/main/startup-state';

const runtime = {
  apiVersion: '1.0' as const,
  appName: 'VibeProductPal' as const,
  appVersion: '0.1.0',
  electronVersion: '43.2.0',
  chromiumVersion: '134',
  nodeVersion: '22.14.0',
  platform: 'win32' as const,
  architecture: 'x64' as const,
  packaged: false,
};
const posture = securityPosture();

describe('ML-32 contract and security floor', () => {
  it('exposes the foundation channels plus the native capability seams', () =>
    expect(IPC_CHANNEL_LIST).toEqual([
      'vpp:app:get-runtime-info:v1',
      'vpp:app:get-security-posture:v1',
      'vpp:app:request-close:v1',
      'vpp:host:choose-export-directory:v1',
      'vpp:host:reveal-in-file-manager:v1',
      'vpp:host:notify:v1',
    ]));
  it('does not duplicate channels', () =>
    expect(new Set(IPC_CHANNEL_LIST).size).toBe(IPC_CHANNEL_LIST.length));
  it('accepts only a strict empty request', () =>
    expect(emptyRequestSchema.safeParse({}).success).toBe(true));
  it('rejects unknown request properties', () =>
    expect(emptyRequestSchema.safeParse({ extra: true }).success).toBe(false));
  it('parses a BridgeResult success', () =>
    expect(runtimeInfoResultSchema.safeParse({ ok: true, data: runtime }).success).toBe(true));
  it('parses a BridgeResult failure', () =>
    expect(
      runtimeInfoResultSchema.safeParse({
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: 'safe' },
      }).success,
    ).toBe(true));
  it('rejects malformed bridge responses', () =>
    expect(() =>
      parseRuntimeInfoResult({ ok: true, data: { ...runtime, platform: 'linux' } }),
    ).toThrow());
  it('rejects forbidden RuntimeInfo fields', () =>
    expect(
      runtimeInfoResultSchema.safeParse({ ok: true, data: { ...runtime, username: 'secret' } })
        .success,
    ).toBe(false));
  it('validates every secure posture invariant', () =>
    expect(securityPostureSchema.safeParse(posture).success).toBe(true));
  it('rejects insecure posture', () =>
    expect(securityPostureSchema.safeParse({ ...posture, sandbox: false }).success).toBe(false));
  it('derives posture from the BrowserWindow configuration', () =>
    expect({
      contextIsolation: posture.contextIsolation,
      sandbox: posture.sandbox,
      nodeIntegration: posture.nodeIntegration,
      webSecurity: posture.webSecurity,
      allowRunningInsecureContent: posture.allowRunningInsecureContent,
      webviewTag: posture.webviewTag,
    }).toEqual({
      contextIsolation: browserWindowSecurityConfig.contextIsolation,
      sandbox: browserWindowSecurityConfig.sandbox,
      nodeIntegration: browserWindowSecurityConfig.nodeIntegration,
      webSecurity: browserWindowSecurityConfig.webSecurity,
      allowRunningInsecureContent: browserWindowSecurityConfig.allowRunningInsecureContent,
      webviewTag: browserWindowSecurityConfig.webviewTag,
    }));
  it('accepts the production main frame', () =>
    expect(
      isAuthorizedSender({ senderFrame: { url: 'vpp-app://shell/' } }, 'vpp-app://shell'),
    ).toBe(true));
  it('accepts the exact development origin', () =>
    expect(
      isAuthorizedSender(
        { senderFrame: { url: 'http://localhost:3000/' } },
        'http://localhost:3000',
      ),
    ).toBe(true));
  it('rejects a remote origin', () =>
    expect(
      isAuthorizedSender({ senderFrame: { url: 'https://example.com/' } }, 'vpp-app://shell'),
    ).toBe(false));
  it('rejects file URLs', () =>
    expect(
      isAuthorizedSender({ senderFrame: { url: 'file:///tmp/index.html' } }, 'vpp-app://shell'),
    ).toBe(false));
  it('rejects data URLs', () =>
    expect(
      isAuthorizedSender({ senderFrame: { url: 'data:text/html,hello' } }, 'vpp-app://shell'),
    ).toBe(false));
  it('rejects javascript URLs', () =>
    expect(
      isAuthorizedSender({ senderFrame: { url: 'javascript:alert(1)' } }, 'vpp-app://shell'),
    ).toBe(false));
  it('rejects malformed URLs and subframes', () => {
    expect(isAuthorizedSender({ senderFrame: { url: 'not a url' } }, 'vpp-app://shell')).toBe(
      false,
    );
    expect(
      isAuthorizedSender(
        { senderFrame: { url: 'vpp-app://shell/', parent: { url: 'vpp-app://shell/' } } },
        'vpp-app://shell',
      ),
    ).toBe(false);
  });
  it('validates the close result exactly', () =>
    expect(closeRequestResultSchema.safeParse({ accepted: true }).success).toBe(true));
  it('transitions only valid startup responses to ready', () =>
    expect(resolveStartup(runtime, posture).kind).toBe('ready'));
  it('transitions malformed startup responses to fatal', () =>
    expect(resolveStartup({ ...runtime, nodeVersion: '' }, posture).kind).toBe('fatal'));
});
