import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, rm, rmdir, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

/**
 * Where a message's screenshot is kept on a desktop.
 *
 * Eve puts attachments under its own application root, which in the packaged app is the
 * installation folder, and it never removes them. The desktop host names a folder in the
 * person's own data directory instead, and what is kept there is bounded here.
 */
export const ATTACHMENT_LIMITS = {
  maxFiles: 200,
  maxBytes: 200 * 1024 * 1024,
  maxAgeMs: 14 * 24 * 60 * 60_000,
} as const;
export type AttachmentLimits = { readonly [Key in keyof typeof ATTACHMENT_LIMITS]: number };

/** An unused conversation folder is left alone this long: another window may just have made it. */
const EMPTY_FOLDER_GRACE_MS = 60 * 60_000;
const CONVERSATION = /^[a-f0-9]{32}$/u;

export const attachmentRootFrom = (environment: NodeJS.ProcessEnv): string | null => {
  const configured = environment.VPP_ATTACHMENT_ROOT?.trim() ?? '';
  return configured !== '' && isAbsolute(configured) ? configured : null;
};

/** The session key comes from the runtime, so it is hashed and never used as a path. */
export const conversationFolder = (root: string, sessionKey: string): string =>
  join(root, createHash('sha256').update(sessionKey).digest('hex').slice(0, 32));

interface StoredFile {
  readonly path: string;
  readonly bytes: number;
  readonly modifiedAt: number;
}

/** Regular files only. A link is never followed, so nothing outside the folder is reached. */
const filesUnder = async (directory: string): Promise<StoredFile[]> => {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const found: StoredFile[] = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await filesUnder(path)));
    else if (entry.isFile()) {
      const stats = await lstat(path).catch(() => null);
      if (stats !== null) found.push({ path, bytes: stats.size, modifiedAt: stats.mtimeMs });
    }
  }
  return found;
};

/**
 * Removes what is too old, then the oldest until the rest fits. Only folders this store made
 * are looked at. A conversation whose old screenshot is gone goes on without it.
 */
export const pruneAttachments = async (
  root: string,
  options: { readonly now?: number; readonly limits?: AttachmentLimits } = {},
): Promise<{ readonly removed: number; readonly kept: number; readonly bytes: number }> => {
  const now = options.now ?? Date.now();
  const limits = options.limits ?? ATTACHMENT_LIMITS;
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const folders = entries
    .filter((entry) => entry.isDirectory() && CONVERSATION.test(entry.name))
    .map(({ name }) => join(root, name));
  const attachments = (
    await Promise.all(
      folders.map((folder) => filesUnder(join(folder, 'fs', 'workspace', 'attachments'))),
    )
  )
    .flat()
    .sort((left, right) => right.modifiedAt - left.modifiedAt);
  let removed = 0;
  let kept = 0;
  let bytes = 0;
  for (const file of attachments) {
    const fits =
      now - file.modifiedAt <= limits.maxAgeMs &&
      kept < limits.maxFiles &&
      bytes + file.bytes <= limits.maxBytes;
    // A file another window holds open stays, and is counted.
    const gone =
      !fits &&
      (await unlink(file.path).then(
        () => true,
        () => false,
      ));
    if (gone) {
      removed += 1;
      // Each attachment has its own folder; this fails, as it should, when it is not empty.
      await rmdir(join(file.path, '..')).catch(() => undefined);
    } else {
      kept += 1;
      bytes += file.bytes;
    }
  }
  for (const folder of folders) {
    const stats = await lstat(folder).catch(() => null);
    if (stats === null || now - stats.mtimeMs < EMPTY_FOLDER_GRACE_MS) continue;
    if ((await filesUnder(join(folder, 'fs', 'workspace'))).length === 0)
      await rm(folder, { recursive: true, force: true }).catch(() => undefined);
  }
  return { removed, kept, bytes };
};

interface CreateInput {
  readonly sessionKey: string;
  readonly templateKey: string | null;
  readonly existingMetadata?: Record<string, unknown>;
}

/** Points a file-backed Eve sandbox at the store, and keeps the store within its limits. */
export const withAttachmentStore =
  <Input extends CreateInput, Handle>(create: (input: Input) => Promise<Handle>, root: string) =>
  async (input: Input): Promise<Handle> => {
    await mkdir(root, { recursive: true });
    await pruneAttachments(root);
    return create({
      ...input,
      // Also moves a conversation begun by a version that kept it in the installation folder.
      existingMetadata: { rootPath: conversationFolder(root, input.sessionKey) },
    });
  };
