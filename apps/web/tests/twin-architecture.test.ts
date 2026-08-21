import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The twin architecture law, enforced.
 *
 * Web and desktop are the same application. These assertions are what stops a
 * second frontend, a second session authority, a second stylesheet generation,
 * or scattered host branching from growing back.
 */

const here = import.meta.dirname;
const read = (relativePath: string): string => readFileSync(resolve(here, relativePath), 'utf8');

const sourceFiles = (
  relativeDirectory: string,
  ...extensions: readonly string[]
): readonly string[] => {
  const suffixes = extensions.length > 0 ? extensions : ['.ts', '.tsx'];
  const root = resolve(here, relativeDirectory);
  const walk = (directory: string): readonly string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const full = resolve(directory, entry.name);
      if (entry.isDirectory()) return walk(full);
      return suffixes.some((suffix) => entry.name.endsWith(suffix)) ? [full] : [];
    });
  return walk(root);
};

describe('single frontend authority', () => {
  it('keeps the desktop renderer deleted', () => {
    expect(existsSync(resolve(here, '../../desktop/src/renderer'))).toBe(false);
  });

  it('never imports product UI across app boundaries', () => {
    for (const file of [...sourceFiles('../src'), ...sourceFiles('../app')]) {
      const source = readFileSync(file, 'utf8');
      expect(source).not.toContain('apps/desktop/src');
      expect(source).not.toContain('../../desktop/src');
    }
  });

  it('does not rely on externalDir to reach the product UI', () => {
    expect(read('../next.config.ts')).not.toContain('externalDir');
  });

  it('has exactly one live style authority', () => {
    // A second stylesheet generation is how 96 rendered surfaces ended up
    // unstyled: the rules existed, but nothing loaded them.
    expect(existsSync(resolve(here, '../src/product/styles'))).toBe(false);
    const globals = read('../app/globals.css');
    expect(globals).not.toMatch(/@import\s+['"][^'"]*styles\/(?:app|authority|composition)\.css/u);
    // No second stylesheet anywhere in the product: one authority, not two
    // plus a patch layer applied afterwards.
    const stylesheets = sourceFiles('../src', '.css').concat(sourceFiles('../app', '.css'));
    expect(stylesheets.map((file) => file.split(sep).pop())).toEqual(['globals.css']);
    for (const surface of [
      '.pal-card-heading',
      '.pal-diff-table',
      '.brainstorm-decision',
      '.graph-canvas',
      '.inspector-grid',
      '.package-tree',
    ])
      expect(globals).toContain(surface);
  });

  it('has one arena session authority, reached without casts', () => {
    const shell = read('../src/client/web-vpp-shell.tsx');
    // `as never` at a session prop is how a second, incompatible session
    // implementation used to be forced into place. There is one contract now.
    expect(shell).not.toMatch(/sessions\.\w+ as never/u);
    expect(existsSync(resolve(here, '../src/product/studio/arena-sessions.ts'))).toBe(true);
    for (const removed of [
      'brainstorm-session.ts',
      'system-session.ts',
      'design-session.ts',
      'product-session.ts',
      'export-session.ts',
    ])
      expect(existsSync(resolve(here, '../src/product/studio', removed))).toBe(false);
  });

  it('never branches product components on the host', () => {
    for (const file of sourceFiles('../src/product')) {
      const source = readFileSync(file, 'utf8');
      if (file.split(sep).join('/').includes('/product/platform/')) continue;
      expect(source).not.toContain('window.electron');
      expect(source).not.toContain('process.platform');
      expect(source).not.toMatch(/isElectron/u);
      expect(source).not.toMatch(/isDesktop/u);
    }
  });

  it('keeps every genuine host difference behind an adapter', () => {
    // PRODUCT_HOST_BRANCHES_OUTSIDE_ADAPTERS = 0. The only places allowed to
    // know which host is running are the two platform adapters.
    const adapters = ['/product/platform/', '/server/platform/'];
    for (const file of [...sourceFiles('../src'), ...sourceFiles('../app')]) {
      const path = file.split(sep).join('/');
      if (adapters.some((adapter) => path.includes(adapter))) continue;
      const source = readFileSync(file, 'utf8');
      expect(source).not.toContain('window.electron');
      expect(source).not.toContain('process.platform');
      expect(source).not.toContain('VPP_SERVER_PLATFORM');
      expect(source).not.toContain('vppHost');
    }
  });

  it('keeps the desktop host free of product and UI dependencies', () => {
    // DESKTOP_REACT_UI_DEPS = 0. UI dependencies belong to the canonical
    // frontend; the host keeps only Electron and native concerns.
    const desktop = JSON.parse(read('../../desktop/package.json')) as {
      readonly dependencies: Readonly<Record<string, string>>;
    };
    for (const ui of [
      // Application, domain and infrastructure packages carry commands, domain
      // objects and canonical storage. A host that depends on them can build a
      // second authority; one that cannot, cannot.
      '@vibeproductpal/application',
      '@vibeproductpal/domain',
      '@vibeproductpal/infrastructure',
      'react',
      'react-dom',
      '@base-ui/react',
      '@assistant-ui/react',
      '@xyflow/react',
      'motion',
      'sonner',
      'lucide-react',
      'react-resizable-panels',
      '@tanstack/react-virtual',
    ])
      expect(Object.keys(desktop.dependencies)).not.toContain(ui);
  });

  it('has no renderer source directory left in the desktop host', () => {
    // DESKTOP_RENDERER_DIRECTORIES = 0.
    const desktopSource = resolve(here, '../../desktop/src');
    const directories = readdirSync(desktopSource, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(directories).toEqual(['contracts', 'main', 'preload']);
  });

  it('leaves exactly one canonical project authority on the desktop host', () => {
    // DESKTOP_CANONICAL_AUTHORITIES = 1. Electron main owns the window, the
    // file system, native dialogs and the two local server processes. A second
    // project store, a second application service, or a project IPC channel
    // here would be a second authority over the same records, and the two would
    // drift apart the moment either wrote.
    const mainSources = sourceFiles('../../desktop/src');
    for (const file of mainSources) {
      const source = readFileSync(file, 'utf8');
      for (const authority of [
        'CanonicalProjectService',
        'SemanticApplicationService',
        'PrototypeApplicationService',
        'ProjectAuthorityService',
        'ProductPalMemoryServiceV1',
        'ProductPalContextAssemblerV1',
        'LocalProjectStore',
        'LocalFileProjectRepository',
        'ProjectRepository',
      ])
        expect(source).not.toContain(authority);
    }
    // The host may depend on the shared contract types, and on nothing else
    // that could carry an application command or a domain object into it.
    for (const file of mainSources) {
      const source = readFileSync(file, 'utf8');
      expect(source).not.toContain('@vibeproductpal/application');
      expect(source).not.toContain('@vibeproductpal/domain');
      expect(source).not.toContain('@vibeproductpal/infrastructure');
    }
    for (const removed of [
      'local-project-store.ts',
      'local-project-repository-adapter.ts',
      'semantic-application-tool-adapter.ts',
      'product-pal-agent-gateway.ts',
      'product-preview-service.ts',
      'export-materializer.ts',
      'desktop-visual-context-adapter.ts',
    ])
      expect(existsSync(resolve(here, '../../desktop/src/main', removed))).toBe(false);
  });

  it('exposes no project surface through the host bridge', () => {
    // The bridge is how a second authority would reach the product. It carries
    // host facts and window lifecycle, and the product reaches everything else
    // through the application server it is already served from.
    const contract = read('../../../packages/contracts/src/host-bridge.ts');
    expect(contract).not.toMatch(/readonly project\?:/u);
    const preload = read('../../desktop/src/preload/index.ts');
    expect(preload).not.toContain('vppProject');
    expect(preload).not.toContain('PROJECT_IPC_CHANNELS');
    for (const file of [...sourceFiles('../src'), ...sourceFiles('../app')]) {
      const source = readFileSync(file, 'utf8');
      expect(source).not.toContain('vppProject');
      expect(source).not.toContain('vpp?.project');
    }
  });

  it('resolves Product Pal through the application server on both hosts', () => {
    // One runtime path. The shell adopts no host-supplied runtime, so a turn
    // means the same thing, against the same records, in either host.
    const shell = read('../src/client/web-vpp-shell.tsx');
    expect(shell).not.toMatch(/Native|Adaptive/u);
    expect(shell).toContain('BrowserEveProductPalSessionAdapter');
    const runtime = read('../src/product/product-pal-runtime.ts');
    expect(runtime).not.toContain('class');
  });

  it('ships the desktop host as a Next standalone server, not a second renderer', () => {
    const forge = read('../../desktop/forge.config.ts');
    expect(forge).not.toContain('src/renderer');
    expect(forge).toContain("preload: { js: './src/preload/index.ts' }");
    expect(read('../next.config.ts')).toContain("output: 'standalone'");
  });
});
