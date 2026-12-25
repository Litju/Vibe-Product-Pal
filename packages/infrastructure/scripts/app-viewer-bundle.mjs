import { cp, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { build } from 'vite';

const require = createRequire(import.meta.url);

/**
 * Writes the program of the viewer sandbox into a folder: `viewer.mjs`, which holds everything
 * of this product that it uses, and axe-core beside it, whose source is run inside pages and
 * must not be rewritten. Nothing else, and no configuration.
 */
export const bundleAppViewer = async (folder) => {
  await build({
    configFile: false,
    logLevel: 'error',
    build: {
      ssr: resolve(import.meta.dirname, '../src/app-browser/viewer-main.ts'),
      outDir: folder,
      emptyOutDir: false,
      minify: false,
      target: 'node24',
      rollupOptions: { output: { entryFileNames: 'viewer.mjs', inlineDynamicImports: true } },
    },
    ssr: { noExternal: true, external: ['axe-core'] },
  });
  const axe = dirname(require.resolve('axe-core/package.json'));
  const beside = join(folder, 'node_modules', 'axe-core');
  await mkdir(beside, { recursive: true });
  for (const name of ['package.json', 'axe.js', 'LICENSE'])
    await cp(join(axe, name), join(beside, name));
  return [
    'viewer.mjs',
    ...['package.json', 'axe.js', 'LICENSE'].map((name) => `node_modules/axe-core/${name}`),
  ];
};
