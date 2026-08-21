import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (relative: string) => readFileSync(resolve(here, relative), 'utf8');

const sourceFiles = (relative: string, extensions = ['.ts', '.tsx']): string[] => {
  const walk = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) return walk(path);
      return extensions.some((extension) => entry.name.endsWith(extension)) ? [path] : [];
    });
  return walk(resolve(here, relative));
};

/**
 * The production surface: everything the shipped app renders, excluding tests.
 * "In package.json", "researched" and "referenced in a comment" are not use.
 * A library earns a row here only when the app actually imports it and a VPP
 * component renders it against real product state.
 */
const productionSources = (): ReadonlyArray<readonly [string, string]> =>
  [...sourceFiles('../src'), ...sourceFiles('../app')].map(
    (file) => [file.split(sep).join('/'), readFileSync(file, 'utf8')] as const,
  );

type LibraryRow = {
  /** The ecosystem, as named in the selected stack. */
  readonly library: string;
  /** npm package, or null for a copy-source pattern library. */
  readonly npmPackage: string | null;
  /** A production import specifier that must appear outside tests. */
  readonly importMatch: RegExp;
  /** The VPP component that owns this library's surface. */
  readonly vppComponent: string;
  /**
   * A symbol that must be present in that component: a rendered element for a
   * package library, or the recorded upstream provenance for a copy-source one.
   */
  readonly renderedMarker: string;
};

const ROWS: readonly LibraryRow[] = [
  {
    library: 'Base UI',
    npmPackage: '@base-ui/react',
    importMatch: /from '@base-ui\/react\//u,
    vppComponent: '../src/product/components/ProductPalRail.tsx',
    renderedMarker: 'Dialog.Popup',
  },
  {
    library: 'Motion',
    npmPackage: 'motion',
    importMatch: /from 'motion\/react'/u,
    vppComponent: '../src/client/web-vpp-shell.tsx',
    renderedMarker: 'motion.section',
  },
  {
    library: 'Resizable Panels',
    npmPackage: 'react-resizable-panels',
    importMatch: /from 'react-resizable-panels'/u,
    vppComponent: '../src/client/web-vpp-shell.tsx',
    renderedMarker: '<Separator',
  },
  {
    library: 'Lucide',
    npmPackage: 'lucide-react',
    importMatch: /from 'lucide-react'/u,
    vppComponent: '../src/product/components/beautiful-ui/ProductPalPrimitives.tsx',
    renderedMarker: 'lucide-react',
  },
  {
    library: 'Sonner',
    npmPackage: 'sonner',
    importMatch: /from 'sonner'/u,
    vppComponent: '../src/client/web-vpp-shell.tsx',
    renderedMarker: '<Toaster',
  },
  {
    library: 'React Flow',
    npmPackage: '@xyflow/react',
    importMatch: /from '@xyflow\/react'/u,
    vppComponent: '../src/product/studio/SystemGraphWorkspace.tsx',
    renderedMarker: '<ReactFlow',
  },
  {
    library: 'CodeMirror',
    npmPackage: '@codemirror/view',
    importMatch: /from '@codemirror\/view'/u,
    vppComponent: '../src/product/studio/CodeMirrorSourceEditor.tsx',
    renderedMarker: 'new EditorView(',
  },
  {
    library: 'dnd-kit',
    npmPackage: '@dnd-kit/core',
    importMatch: /from '@dnd-kit\/core'/u,
    vppComponent: '../src/product/studio/ProductWorkspace.tsx',
    renderedMarker: '<DndContext',
  },
  {
    library: 'TanStack Virtual',
    npmPackage: '@tanstack/react-virtual',
    importMatch: /from '@tanstack\/react-virtual'/u,
    vppComponent: '../src/product/components/ProductPalRail.tsx',
    renderedMarker: 'useVirtualizer(',
  },
  {
    library: 'assistant-ui',
    npmPackage: '@assistant-ui/react',
    importMatch: /from '@assistant-ui\/react'/u,
    vppComponent: '../src/product/components/ProductPalRail.tsx',
    renderedMarker: 'ThreadPrimitive.Viewport',
  },
  {
    library: 'assistant-ui Tool UI',
    npmPackage: '@assistant-ui/react',
    importMatch: /from '@assistant-ui\/react'/u,
    vppComponent: '../src/product/components/beautiful-ui/ProductPalPrimitives.tsx',
    renderedMarker: 'ProductPalToolChips',
  },
  {
    library: 'AI Elements',
    npmPackage: null,
    importMatch: /from '\.\.?\/(?:components\/)?ai-elements\/(?:Conversation|Response)'/u,
    vppComponent: '../src/product/components/ai-elements/Response.tsx',
    renderedMarker: 'data-ai-elements="response"',
  },
  {
    library: 'prompt-kit',
    npmPackage: null,
    importMatch: /from '\.\.?\/(?:components\/)?prompt-kit\/PromptInput'/u,
    vppComponent: '../src/product/components/prompt-kit/PromptInput.tsx',
    renderedMarker: 'prompt-kit.com',
  },
  {
    library: 'Beautiful UI',
    npmPackage: null,
    importMatch: /from '\.\.?\/(?:components\/)?beautiful-ui\/ProductPalPrimitives'/u,
    vppComponent: '../src/product/components/beautiful-ui/ProductPalPrimitives.tsx',
    renderedMarker: 'beautifului.dev',
  },
];

describe('UI library active-use matrix', () => {
  const sources = productionSources();
  const manifest = JSON.parse(read('../package.json')) as {
    readonly dependencies: Readonly<Record<string, string>>;
  };

  for (const row of ROWS) {
    describe(row.library, () => {
      it('is depended on where a package backs it', () => {
        if (row.npmPackage === null) return;
        expect(Object.keys(manifest.dependencies)).toContain(row.npmPackage);
      });

      it('is imported by production code, not only by tests', () => {
        const importers = sources.filter(([, source]) => row.importMatch.test(source));
        expect(importers.length).toBeGreaterThan(0);
      });

      it('has a VPP component that renders it', () => {
        expect(read(row.vppComponent)).toContain(row.renderedMarker);
      });
    });
  }

  it('never installs the unrelated npm package called beautiful-ui', () => {
    // beautifului.dev is a pattern source. The npm package of a similar name is
    // an unrelated project last published in 2022.
    expect(Object.keys(manifest.dependencies)).not.toContain('beautiful-ui');
  });

  it('keeps every ecosystem in the matrix', () => {
    expect(ROWS).toHaveLength(14);
  });
});
