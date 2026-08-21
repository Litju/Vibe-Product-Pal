import type { SecurityPosture } from '@vibeproductpal/contracts';

export const browserWindowSecurityConfig = Object.freeze({
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
} as const);

export const securityPosture = (): SecurityPosture => ({
  apiVersion: '1.0',
  contextIsolation: browserWindowSecurityConfig.contextIsolation,
  sandbox: browserWindowSecurityConfig.sandbox,
  nodeIntegration: browserWindowSecurityConfig.nodeIntegration,
  webSecurity: browserWindowSecurityConfig.webSecurity,
  allowRunningInsecureContent: browserWindowSecurityConfig.allowRunningInsecureContent,
  webviewTag: browserWindowSecurityConfig.webviewTag,
  navigationPolicy: 'deny-by-default',
  newWindowPolicy: 'deny',
  permissionPolicy: 'deny',
  protocol: 'vpp-app',
});
