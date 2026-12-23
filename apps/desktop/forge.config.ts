import type { ForgeConfig } from '@electron-forge/shared-types';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';
import { WebpackPlugin } from '@electron-forge/plugin-webpack';
import path from 'node:path';
import { version } from './package.json';
import { verifyPackagedVersion, windowsFileVersion } from './scripts/package-version.mjs';

const config: ForgeConfig = {
  packagerConfig: {
    asar: true,
    name: 'VibeProductPal',
    executableName: 'VibeProductPal',
    // The version is written once, in this folder's package.json, where the packager reads it.
    buildVersion: windowsFileVersion(version),
    extraResource: [
      path.resolve(__dirname, 'preview-runtime'),
      path.resolve(__dirname, 'product-pal-agent-runtime'),
      path.resolve(__dirname, 'next-runtime'),
    ],
  },
  rebuildConfig: {},
  makers: [],
  hooks: {
    // A wrong version once shipped because nothing compared the two. Now packaging stops.
    postPackage: async (_config, { platform, outputPaths }) => {
      if (platform !== 'win32') return;
      for (const output of outputPaths)
        await verifyPackagedVersion(path.join(output, 'VibeProductPal.exe'), version);
    },
  },
  plugins: [
    // Next.js is the renderer build authority. Forge builds only the Electron
    // main process and the preload bridge; the visible application is the
    // packaged Next standalone server loaded into the BrowserWindow.
    new WebpackPlugin({
      mainConfig: './webpack.main.config.cjs',
      renderer: {
        config: './webpack.preload.config.cjs',
        entryPoints: [{ name: 'main_window', preload: { js: './src/preload/index.ts' } }],
      },
    }),
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
      [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
    }),
  ],
};

export default config;
