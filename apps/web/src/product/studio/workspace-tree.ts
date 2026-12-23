/**
 * Pure helpers shared by the Product and Export workspaces: a nested tree built
 * from the real file paths, and a classification of a proposed change set into
 * added, modified, deleted and renamed entries.
 */

export interface WorkspaceFolderNode<T extends { readonly path: string }> {
  readonly kind: 'folder';
  readonly name: string;
  readonly path: string;
  readonly children: readonly WorkspaceTreeNode<T>[];
}

export interface WorkspaceFileNode<T extends { readonly path: string }> {
  readonly kind: 'file';
  readonly name: string;
  readonly path: string;
  readonly file: T;
}

export type WorkspaceTreeNode<T extends { readonly path: string }> =
  | WorkspaceFolderNode<T>
  | WorkspaceFileNode<T>;

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/** Folders first (src leads), then files; both in code-unit order. */
const orderNodes = <T extends { readonly path: string }>(
  nodes: WorkspaceTreeNode<T>[],
): WorkspaceTreeNode<T>[] =>
  nodes.sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === 'folder' ? -1 : 1;
    if (left.kind === 'folder' && right.kind === 'folder') {
      if (left.name === 'src' || right.name === 'src')
        if (left.name !== right.name) return left.name === 'src' ? -1 : 1;
    }
    return compareCodeUnits(left.name, right.name);
  });

/**
 * Builds the folder tree a set of files implies. Each folder appears once, at
 * any depth, and every file sits under the folder its path names.
 */
export const buildWorkspaceTree = <T extends { readonly path: string }>(
  files: readonly T[],
): readonly WorkspaceTreeNode<T>[] => {
  interface Builder {
    readonly folders: Map<string, Builder & { readonly path: string; readonly name: string }>;
    readonly files: WorkspaceFileNode<T>[];
  }
  const root: Builder = { folders: new Map(), files: [] };
  for (const file of files) {
    const parts = file.path.split('/');
    let current = root;
    let folderPath = '';
    for (const [index, part] of parts.entries()) {
      if (index === parts.length - 1) {
        current.files.push({ kind: 'file', name: part, path: file.path, file });
        break;
      }
      folderPath = folderPath === '' ? part : `${folderPath}/${part}`;
      let next = current.folders.get(part);
      if (next === undefined) {
        next = { folders: new Map(), files: [], path: folderPath, name: part } as Builder & {
          readonly path: string;
          readonly name: string;
        };
        current.folders.set(part, next);
      }
      current = next;
    }
  }
  const build = (builder: Builder): WorkspaceTreeNode<T>[] => {
    const folders: WorkspaceTreeNode<T>[] = [...builder.folders.values()].map((folder) => ({
      kind: 'folder' as const,
      name: folder.name,
      path: folder.path,
      children: orderNodes(build(folder)),
    }));
    return orderNodes([...folders, ...builder.files]);
  };
  return build(root);
};

/** Flattens the tree in display order, for counting and for keyboard navigation. */
export const flattenWorkspaceTree = <T extends { readonly path: string }>(
  nodes: readonly WorkspaceTreeNode<T>[],
): readonly WorkspaceTreeNode<T>[] =>
  nodes.flatMap((node) =>
    node.kind === 'folder' ? [node, ...flattenWorkspaceTree(node.children)] : [node],
  );

export interface ProposedFileChange {
  readonly path: string;
  readonly baseSha256: string | null;
  readonly currentSha256: string | null;
  readonly content: string | null;
}

export type WorkspaceChangeKind = 'added' | 'modified' | 'deleted' | 'renamed';

export interface DescribedWorkspaceChange {
  readonly kind: WorkspaceChangeKind;
  /** The new path, or the deleted path when nothing replaces it. */
  readonly path: string;
  /** For a rename, the path it moved from. */
  readonly from?: string;
}

/**
 * Classifies a proposed change set. A deletion and an addition whose bytes hash
 * to the same value are one rename; a rename that also edited the bytes is shown
 * as a deletion and an addition, because the content no longer matches.
 */
export const describeWorkspaceChanges = (
  changes: readonly ProposedFileChange[],
): readonly DescribedWorkspaceChange[] => {
  const deleted = changes
    .filter((change) => change.content === null)
    .sort((left, right) => compareCodeUnits(left.path, right.path));
  const added = changes
    .filter((change) => change.baseSha256 === null && change.content !== null)
    .sort((left, right) => compareCodeUnits(left.path, right.path));
  const modified = changes.filter(
    (change) => change.baseSha256 !== null && change.content !== null,
  );
  const renamed: DescribedWorkspaceChange[] = [];
  const unmatchedDeleted: ProposedFileChange[] = [];
  const unmatchedAdded = [...added];
  for (const removal of deleted) {
    const index = unmatchedAdded.findIndex(
      (candidate) => removal.baseSha256 !== null && candidate.currentSha256 === removal.baseSha256,
    );
    if (index === -1) {
      unmatchedDeleted.push(removal);
      continue;
    }
    const [twin] = unmatchedAdded.splice(index, 1);
    renamed.push({ kind: 'renamed', path: twin!.path, from: removal.path });
  }
  return [
    ...unmatchedAdded.map((change) => ({ kind: 'added' as const, path: change.path })),
    ...modified.map((change) => ({ kind: 'modified' as const, path: change.path })),
    ...unmatchedDeleted.map((change) => ({ kind: 'deleted' as const, path: change.path })),
    ...renamed,
  ].sort((left, right) => compareCodeUnits(left.path, right.path));
};
