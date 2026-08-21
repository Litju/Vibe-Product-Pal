import type { ForgeConfig } from '@electron-forge/shared-types';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';
import { WebpackPlugin } from '@electron-forge/plugin-webpack';
import path from 'node:path';

const config: ForgeConfig = {
  packagerConfig: {
    asar: true,
    name: 'VibeProductPal',
    executableName: 'VibeProductPal',
    extraResource: [
      path.resolve(__dirname, 'preview-runtime'),
      path.resolve(__dirname, 'product-pal-agent-runtime'),
      path.resolve(__dirname, 'next-runtime'),
    ],
  },
  rebuildConfig: {},
  makers: [],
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
