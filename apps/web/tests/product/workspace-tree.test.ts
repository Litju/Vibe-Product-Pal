import { describe, expect, it } from 'vitest';
import {
  buildWorkspaceTree,
  describeWorkspaceChanges,
  flattenWorkspaceTree,
} from '../../src/product/studio/workspace-tree';

describe('buildWorkspaceTree', () => {
  it('nests folders at any depth from the real paths, src first, folders before files', () => {
    const tree = buildWorkspaceTree([
      { path: 'README.md' },
      { path: 'src/features/cart/Cart.tsx' },
      { path: 'src/App.tsx' },
      { path: 'db/schema.sql' },
      { path: 'src/features/cart/cart.css' },
    ]);
    expect(tree.map((node) => `${node.kind}:${node.path}`)).toEqual([
      'folder:src',
      'folder:db',
      'file:README.md',
    ]);
    const src = tree[0];
    expect(src?.kind === 'folder' && src.children.map((node) => node.path)).toEqual([
      'src/features',
      'src/App.tsx',
    ]);
    const features = src?.kind === 'folder' ? src.children[0] : undefined;
    expect(features?.kind === 'folder' && features.children[0]?.path).toBe('src/features/cart');
    const flat = flattenWorkspaceTree(tree).map((node) => node.path);
    expect(flat).toContain('src/features/cart/Cart.tsx');
    expect(flat.filter((path) => path === 'src/features/cart')).toHaveLength(1);
  });

  it('keeps every file exactly once for an arbitrary count', () => {
    const files = Array.from({ length: 400 }, (_, index) => ({
      path: `src/group${index % 7}/deep/file${index}.ts`,
    }));
    const flat = flattenWorkspaceTree(buildWorkspaceTree(files));
    expect(flat.filter((node) => node.kind === 'file')).toHaveLength(400);
  });
});

describe('describeWorkspaceChanges', () => {
  const hashA = 'a'.repeat(64);
  const hashB = 'b'.repeat(64);

  it('classifies added, modified, deleted and renamed changes', () => {
    const described = describeWorkspaceChanges([
      { path: 'src/new.ts', baseSha256: null, currentSha256: hashB, content: 'x' },
      { path: 'src/App.tsx', baseSha256: hashA, currentSha256: hashB, content: 'y' },
      { path: 'tests/old.test.ts', baseSha256: hashA, currentSha256: null, content: null },
      { path: 'src/moved/util.ts', baseSha256: null, currentSha256: hashA, content: 'z' },
      { path: 'src/util.ts', baseSha256: hashA, currentSha256: null, content: null },
    ]);
    expect(described).toEqual([
      { kind: 'modified', path: 'src/App.tsx' },
      { kind: 'renamed', path: 'src/moved/util.ts', from: 'src/util.ts' },
      { kind: 'added', path: 'src/new.ts' },
      { kind: 'deleted', path: 'tests/old.test.ts' },
    ]);
  });

  it('shows a rename whose bytes changed as a deletion and an addition', () => {
    const described = describeWorkspaceChanges([
      { path: 'src/a.ts', baseSha256: hashA, currentSha256: null, content: null },
      { path: 'src/b.ts', baseSha256: null, currentSha256: hashB, content: 'changed' },
    ]);
    expect(described.map((change) => change.kind)).toEqual(['deleted', 'added']);
  });
});
