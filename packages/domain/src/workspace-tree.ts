import { sha256Text } from './artifacts';

/**
 * WorkspaceTree V2: the one operation protocol for changing generated source.
 *
 * Agent, API, application, sandbox and UI share these limits and these
 * operations. An operation names the exact bytes it expects to replace, so a
 * stale proposal fails instead of overwriting newer work.
 */
export const WORKSPACE_LIMITS = Object.freeze({
  maxFiles: 400,
  maxFileBytes: 512 * 1024,
  maxTotalBytes: 4 * 1024 * 1024,
  maxOperations: 60,
  maxPathLength: 180,
});

export interface WorkspaceFile {
  readonly path: string;
  readonly content: string;
}

export type WorkspaceOperation =
  | { readonly type: 'create'; readonly path: string; readonly content: string }
  | {
      readonly type: 'modify';
      readonly path: string;
      readonly baseSha256: string;
      readonly content: string;
    }
  | { readonly type: 'delete'; readonly path: string; readonly baseSha256: string }
  | {
      readonly type: 'rename';
      readonly path: string;
      readonly to: string;
      readonly baseSha256: string;
      /** Omitted when the bytes move unchanged. */
      readonly content?: string;
    };

export type WorkspaceErrorCode =
  | 'INVALID_PATH'
  | 'RESERVED_PATH'
  | 'UNSUPPORTED_FILE_TYPE'
  | 'PATH_COLLISION'
  | 'TARGET_EXISTS'
  | 'TARGET_NOT_FOUND'
  | 'STALE_BASE'
  | 'CONFLICTING_OPERATIONS'
  | 'LIMIT_EXCEEDED'
  | 'SECRET_CONTENT'
  | 'MALFORMED_OPERATION';

export interface WorkspaceError {
  readonly code: WorkspaceErrorCode;
  readonly path: string;
  readonly message: string;
}
export type WorkspaceResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: WorkspaceError };

/** The source languages a canonical Prototype file may declare. */
export type WorkspaceLanguage =
  | 'typescript'
  | 'tsx'
  | 'css'
  | 'html'
  | 'json'
  | 'markdown'
  | 'sql'
  | 'yaml'
  | 'text';

/** One file whose bytes changed, with the exact before and after content (null when absent). */
export interface WorkspaceChange {
  readonly path: string;
  readonly before: string | null;
  readonly after: string | null;
}

const ok = <T>(value: T): WorkspaceResult<T> => ({ ok: true, value });
const fail = <T>(code: WorkspaceErrorCode, path: string, message: string): WorkspaceResult<T> => ({
  ok: false,
  error: { code, path, message },
});

const utf8Length = (value: string): number => new TextEncoder().encode(value).length;
const keyOf = (path: string): string => path.toLowerCase().normalize('NFC');
const byPath = <T extends { readonly path: string }>(left: T, right: T): number =>
  left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const RESERVED_ROOTS: ReadonlySet<string> = new Set([
  '.git',
  'node_modules',
  'dist',
  'data',
  '.vpp',
]);
/** Tools skip these folders wherever they are, so source inside one would be lost. */
const RESERVED_ANYWHERE: ReadonlySet<string> = new Set(['.git', 'node_modules', 'dist']);
const DEVICE_NAME = /^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])$/u;
const EXTENSION_LANGUAGE: ReadonlyMap<string, WorkspaceLanguage> = new Map([
  ['ts', 'typescript'],
  ['tsx', 'tsx'],
  ['js', 'typescript'],
  ['mjs', 'typescript'],
  ['css', 'css'],
  ['html', 'html'],
  ['json', 'json'],
  ['md', 'markdown'],
  ['sql', 'sql'],
  ['yaml', 'yaml'],
  ['yml', 'yaml'],
  ['txt', 'text'],
  ['svg', 'text'],
  ['toml', 'text'],
]);
const EXTENSIONLESS_LANGUAGE: ReadonlyMap<string, WorkspaceLanguage> = new Map([
  ['.gitignore', 'text'],
  ['.env.example', 'text'],
  ['LICENSE', 'text'],
  ['Dockerfile', 'text'],
]);

const classify = (path: string): WorkspaceResult<WorkspaceLanguage> => {
  if (typeof path !== 'string' || path.length === 0)
    return fail('INVALID_PATH', String(path), 'Workspace path must be a non-empty string.');
  if (utf8Length(path) > WORKSPACE_LIMITS.maxPathLength)
    return fail('INVALID_PATH', path, 'Workspace path is longer than the allowed limit.');
  if (/[\u0000-\u001f\u007f]/u.test(path))
    return fail('INVALID_PATH', path, 'Workspace path contains control characters.');
  // Half of a surrogate pair is no character: written to disk it becomes another name.
  if (/\p{Surrogate}/u.test(path))
    return fail('INVALID_PATH', path, 'Workspace path contains a broken character.');
  if (path.includes('\\'))
    return fail('INVALID_PATH', path, 'Workspace paths use forward slashes only.');
  if (path.startsWith('/'))
    return fail(
      'INVALID_PATH',
      path,
      'Workspace paths must be relative (no leading slash or UNC).',
    );
  if (/^[A-Za-z]:/u.test(path))
    return fail('INVALID_PATH', path, 'Workspace paths must not carry a drive letter.');
  if (/[:*?"<>|]/u.test(path))
    return fail('INVALID_PATH', path, 'Workspace path contains a character Windows forbids.');
  const segments = path.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..')
      return fail(
        'INVALID_PATH',
        path,
        'Workspace paths must not contain empty, "." or ".." segments.',
      );
    // `NODE_M~1` is how Windows can spell `node_modules`.
    if (/~\d/u.test(segment))
      return fail(
        'INVALID_PATH',
        path,
        'Workspace path segments must not contain "~" and a digit.',
      );
    if (/[. ]$/u.test(segment))
      return fail(
        'INVALID_PATH',
        path,
        'Workspace path segments must not end with a dot or space.',
      );
    // Windows drops spaces before the extension, so `COM1 .ts` is the device too.
    const stem = segment.split('.')[0]!.trimEnd().toUpperCase();
    if (DEVICE_NAME.test(stem))
      return fail('INVALID_PATH', path, 'Workspace path uses a reserved Windows device name.');
  }
  // Windows treats `Data` and `data` as one folder, so reserved names ignore case everywhere.
  if (RESERVED_ROOTS.has(keyOf(segments[0]!)))
    return fail('RESERVED_PATH', path, 'That top-level folder is reserved for generated metadata.');
  if (segments.slice(0, -1).some((segment) => RESERVED_ANYWHERE.has(keyOf(segment))))
    return fail(
      'RESERVED_PATH',
      path,
      'Folders named .git, node_modules or dist are never part of generated source.',
    );
  for (const segment of segments) {
    const name = keyOf(segment);
    if (name === '.env' || (name.startsWith('.env.') && segment !== '.env.example'))
      return fail('RESERVED_PATH', path, 'Environment files are never part of generated source.');
  }
  const name = segments[segments.length - 1]!;
  const extensionless = EXTENSIONLESS_LANGUAGE.get(name);
  if (extensionless !== undefined) return ok(extensionless);
  const dot = name.lastIndexOf('.');
  const language = dot > 0 ? EXTENSION_LANGUAGE.get(name.slice(dot + 1).toLowerCase()) : undefined;
  if (language === undefined)
    return fail(
      'UNSUPPORTED_FILE_TYPE',
      path,
      'This file type is not allowed in generated source.',
    );
  return ok(language);
};

/** Validates one workspace path and returns it unchanged when it is allowed. */
export const validateWorkspacePath = (path: string): WorkspaceResult<string> => {
  const language = classify(path);
  return language.ok ? ok(path) : language;
};

/** The source language a valid workspace path is stored under. */
export const workspaceLanguageFor = (path: string): WorkspaceResult<WorkspaceLanguage> =>
  classify(path);

// Every repetition is bounded: this runs on content nobody has checked, up to the size limit.
const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN (?:[A-Z]{1,20} ){0,4}PRIVATE KEY-----/iu,
  /\bsk-[A-Za-z0-9_-]{20,200}/u,
  /\bgh[opusr]_[A-Za-z0-9]{20,200}/u,
  /\bgithub_pat_[A-Za-z0-9_]{20,200}/u,
  /\bxox[abprs]-[A-Za-z0-9-]{10,200}/u,
  /\bAKIA[0-9A-Z]{16}\b/u,
];
/** The host follows the last `@`, so an address inside the password cannot pass for it. */
const POSTGRES_WITH_PASSWORD =
  /postgres(?:ql)?:\/\/[^:\s/@'"`]{1,200}:[^\s/'"`]{1,200}@(\[[^\]]{1,60}\]|[^/\s'"`:?@]{1,255})/giu;
const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

const hasSecret = (content: string): boolean => {
  if (SECRET_PATTERNS.some((pattern) => pattern.test(content))) return true;
  for (const match of content.matchAll(POSTGRES_WITH_PASSWORD))
    if (!LOCAL_HOSTS.has((match[1] ?? '').toLowerCase())) return true;
  return false;
};

const checkContent = (
  path: string,
  content: unknown,
  scanSecrets = true,
): WorkspaceResult<string> => {
  if (typeof content !== 'string')
    return fail('MALFORMED_OPERATION', path, 'File content must be a string.');
  if (utf8Length(content) > WORKSPACE_LIMITS.maxFileBytes)
    return fail('LIMIT_EXCEEDED', path, 'File content is larger than the per-file limit.');
  if (scanSecrets && hasSecret(content))
    return fail('SECRET_CONTENT', path, 'File content appears to contain a credential.');
  return ok(content);
};

/**
 * Structural validation of a whole tree: paths, collisions, directory/file
 * conflicts, and the file, byte and total limits. Returns the files sorted by
 * code-unit order of path.
 */
export const validateWorkspaceTree = (
  files: readonly WorkspaceFile[],
): WorkspaceResult<readonly WorkspaceFile[]> => checkTree(files, true);

interface PathCollision {
  readonly path: string;
  readonly other: string;
  readonly message: string;
}

/** Every pair of files that no disk can hold together, whatever else is wrong with them. */
const collisionsIn = (files: readonly WorkspaceFile[]): readonly PathCollision[] => {
  const keys = new Map<string, string>();
  const collisions: PathCollision[] = [];
  for (const { path } of files) {
    const existing = keys.get(keyOf(path));
    if (existing === undefined) keys.set(keyOf(path), path);
    else
      collisions.push({
        path,
        other: existing,
        message: `Path collides with ${existing} after case and Unicode normalization.`,
      });
  }
  for (const [key, path] of keys) {
    const parts = key.split('/');
    for (let index = 1; index < parts.length; index += 1) {
      const file = keys.get(parts.slice(0, index).join('/'));
      if (file !== undefined)
        collisions.push({
          path,
          other: file,
          message: `${file} is a file, so ${path} cannot live under it.`,
        });
    }
  }
  return collisions;
};

const checkTree = (
  files: readonly WorkspaceFile[],
  scanContent: boolean,
): WorkspaceResult<readonly WorkspaceFile[]> => {
  if (!Array.isArray(files))
    return fail('MALFORMED_OPERATION', '', 'The tree must be a list of files.');
  if (files.length > WORKSPACE_LIMITS.maxFiles)
    return fail('LIMIT_EXCEEDED', '', 'The workspace has more files than the allowed limit.');
  let total = 0;
  for (const file of files) {
    if (!isRecord(file)) return fail('MALFORMED_OPERATION', '', 'Each file must be an object.');
    const path = validateWorkspacePath(file.path as string);
    if (!path.ok) return path;
    const content = checkContent(path.value, file.content, scanContent);
    if (!content.ok) return content;
    total += utf8Length(content.value);
    if (total > WORKSPACE_LIMITS.maxTotalBytes)
      return fail('LIMIT_EXCEEDED', '', 'The workspace is larger than the total byte limit.');
  }
  const [collision] = collisionsIn(files);
  if (collision !== undefined) return fail('PATH_COLLISION', collision.path, collision.message);
  return ok(files.map((file) => ({ path: file.path, content: file.content })).sort(byPath));
};

/**
 * The rules for one new or changed file. A file that was saved over the size limit may be
 * cut down in steps, so a smaller version is accepted even while it is still too large.
 */
export const checkChangedFile = (
  path: string,
  before: string | null,
  after: string,
): WorkspaceResult<true> => {
  const valid = validateWorkspacePath(path);
  if (!valid.ok) return valid;
  const checked = checkContent(path, after);
  if (checked.ok) return ok(true);
  const shrinks =
    checked.error.code === 'LIMIT_EXCEEDED' &&
    before !== null &&
    utf8Length(after) < utf8Length(before);
  if (!shrinks) return checked;
  return hasSecret(after)
    ? fail('SECRET_CONTENT', path, 'File content appears to contain a credential.')
    : ok(true);
};

/**
 * Whole-tree rules for source that already breaks a rule, for example one newer than the source.
 * What nobody touches is overlooked. A change must itself be sound, may not add a collision, and
 * may not take the source further over a limit; bringing it closer to the limit is always allowed.
 */
export const checkChangedOlderTree = (
  before: readonly WorkspaceFile[],
  after: readonly WorkspaceFile[],
): WorkspaceResult<true> => {
  const old = new Map(before.map(({ path, content }) => [path, content]));
  for (const { path, content } of after) {
    const previous = old.get(path);
    if (previous === content) continue;
    const checked = checkChangedFile(path, previous ?? null, content);
    if (!checked.ok) return checked;
  }
  const pair = ({ path, other }: PathCollision): string => JSON.stringify([path, other].sort());
  const known = new Set(collisionsIn(before).map(pair));
  const added = collisionsIn(after).find((collision) => !known.has(pair(collision)));
  if (added !== undefined) return fail('PATH_COLLISION', added.path, added.message);
  const bytes = after.reduce((total, { content }) => total + utf8Length(content), 0);
  if (after.length > Math.max(WORKSPACE_LIMITS.maxFiles, before.length))
    return fail('LIMIT_EXCEEDED', '', 'The workspace has more files than the allowed limit.');
  if (
    bytes > WORKSPACE_LIMITS.maxTotalBytes &&
    bytes > before.reduce((total, { content }) => total + utf8Length(content), 0)
  )
    return fail('LIMIT_EXCEEDED', '', 'The workspace is larger than the total byte limit.');
  return ok(true);
};

const HEX_SHA256 = /^[a-f0-9]{64}$/u;

/**
 * Parses an untrusted operation list into typed operations. Shape and count
 * only; path and content rules are applied by applyWorkspaceOperations.
 */
export const parseWorkspaceOperations = (
  value: unknown,
): WorkspaceResult<readonly WorkspaceOperation[]> => {
  if (!Array.isArray(value) || value.length === 0)
    return fail('MALFORMED_OPERATION', '', 'At least one workspace operation is required.');
  if (value.length > WORKSPACE_LIMITS.maxOperations)
    return fail('LIMIT_EXCEEDED', '', 'The operation batch is larger than the allowed limit.');
  const operations: WorkspaceOperation[] = [];
  for (const candidate of value) {
    if (!isRecord(candidate))
      return fail('MALFORMED_OPERATION', '', 'Each operation must be an object.');
    const path = typeof candidate.path === 'string' ? candidate.path : '';
    const malformed = (message: string) => fail<never>('MALFORMED_OPERATION', path, message);
    if (typeof candidate.path !== 'string') return malformed('Operation path must be a string.');
    if (candidate.type === 'create') {
      if (typeof candidate.content !== 'string') return malformed('Create needs string content.');
      operations.push({ type: 'create', path, content: candidate.content });
    } else if (candidate.type === 'modify') {
      if (
        typeof candidate.content !== 'string' ||
        typeof candidate.baseSha256 !== 'string' ||
        !HEX_SHA256.test(candidate.baseSha256)
      )
        return malformed('Modify needs string content and a sha256 baseSha256.');
      operations.push({
        type: 'modify',
        path,
        baseSha256: candidate.baseSha256,
        content: candidate.content,
      });
    } else if (candidate.type === 'delete') {
      if (typeof candidate.baseSha256 !== 'string' || !HEX_SHA256.test(candidate.baseSha256))
        return malformed('Delete needs a sha256 baseSha256.');
      operations.push({ type: 'delete', path, baseSha256: candidate.baseSha256 });
    } else if (candidate.type === 'rename') {
      if (
        typeof candidate.to !== 'string' ||
        typeof candidate.baseSha256 !== 'string' ||
        !HEX_SHA256.test(candidate.baseSha256) ||
        (candidate.content !== undefined && typeof candidate.content !== 'string')
      )
        return malformed('Rename needs a target, a sha256 baseSha256 and optional string content.');
      operations.push({
        type: 'rename',
        path,
        to: candidate.to,
        baseSha256: candidate.baseSha256,
        ...(typeof candidate.content === 'string' ? { content: candidate.content } : {}),
      });
    } else return malformed('Operation type is not supported.');
  }
  return ok(operations);
};

/**
 * Applies a batch atomically: every operation is checked against the same base
 * tree, and nothing is returned unless the whole batch and the resulting tree
 * are valid. `changed` lists each path whose bytes differ, with before and
 * after content; a rename yields one entry for the old path and one for the new.
 */
export const applyWorkspaceOperations = (
  files: readonly WorkspaceFile[],
  operations: readonly WorkspaceOperation[],
): WorkspaceResult<{
  readonly files: readonly WorkspaceFile[];
  readonly changed: readonly WorkspaceChange[];
}> => {
  const parsed = parseWorkspaceOperations(operations);
  if (!parsed.ok) return parsed;
  // Source saved before a rule existed may break it. That must not stop the change that
  // removes the file, or any other change, so only the operations are held to today's rules.
  const baseIsValid = checkTree(files, false).ok;
  const original = new Map<string, WorkspaceFile>(
    files.map(({ path, content }) => [path, { path, content }]),
  );
  if (original.size !== files.length)
    return fail('PATH_COLLISION', '', 'Two files share one path.');
  // Files are held by exact path, so older source in which two paths differ only by case can
  // still be repaired. A new path is compared with all of them without regard to case.
  const state = new Map<string, WorkspaceFile>(original);
  const occupantOf = (path: string): WorkspaceFile | undefined =>
    state.get(path) ?? [...state.values()].find((file) => keyOf(file.path) === keyOf(path));
  const touched = new Set<string>();
  const touchedPaths = new Set<string>();

  for (const operation of parsed.value) {
    const keys = [keyOf(operation.path)];
    if (operation.type === 'rename') {
      const path = validateWorkspacePath(operation.to);
      if (!path.ok) return path;
      keys.push(keyOf(operation.to));
    }
    const local = new Set(keys);
    for (const key of local) {
      if (touched.has(key))
        return fail(
          'CONFLICTING_OPERATIONS',
          operation.path,
          'Two operations touch the same path.',
        );
    }
    for (const key of local) touched.add(key);

    touchedPaths.add(operation.path);
    if (operation.type === 'rename') touchedPaths.add(operation.to);
    const current = state.get(operation.path);
    // Taking a file away is allowed even when its path would not be allowed today.
    if (operation.type === 'create' || operation.type === 'modify' || current === undefined) {
      const path = validateWorkspacePath(operation.path);
      if (!path.ok) return path;
    }

    if (operation.type === 'create') {
      const occupant = occupantOf(operation.path);
      if (occupant !== undefined)
        return fail(
          occupant.path === operation.path ? 'TARGET_EXISTS' : 'PATH_COLLISION',
          operation.path,
          'Create target already exists.',
        );
      const content = checkContent(operation.path, operation.content);
      if (!content.ok) return content;
      state.set(operation.path, { path: operation.path, content: operation.content });
      continue;
    }

    if (current === undefined)
      return fail('TARGET_NOT_FOUND', operation.path, 'The file to change does not exist.');
    if (sha256Text(current.content) !== operation.baseSha256)
      return fail(
        'STALE_BASE',
        operation.path,
        'The file changed since the operation was prepared.',
      );

    if (operation.type === 'modify') {
      const content = checkChangedFile(operation.path, current.content, operation.content);
      if (!content.ok) return content;
      state.set(operation.path, { path: operation.path, content: operation.content });
    } else if (operation.type === 'delete') {
      state.delete(operation.path);
    } else {
      if (operation.to === operation.path)
        return fail(
          'MALFORMED_OPERATION',
          operation.path,
          'Rename target must differ from its source.',
        );
      // A change of case only is no collision: the file it meets is the one that moves.
      state.delete(operation.path);
      const occupant = occupantOf(operation.to);
      if (occupant !== undefined)
        return fail(
          occupant.path === operation.to ? 'TARGET_EXISTS' : 'PATH_COLLISION',
          operation.to,
          'Rename target already exists.',
        );
      const content = operation.content ?? current.content;
      const checked = checkContent(operation.to, content);
      if (!checked.ok) return checked;
      state.set(operation.to, { path: operation.to, content });
    }
  }

  const finalFiles = checkTree([...state.values()], false);
  if (!finalFiles.ok) {
    if (baseIsValid) return finalFiles;
    const rest = checkChangedOlderTree(files, [...state.values()]);
    if (!rest.ok) return rest;
  }

  const changed: WorkspaceChange[] = [];
  for (const path of touchedPaths) {
    const before = original.get(path)?.content ?? null;
    const after = state.get(path)?.content ?? null;
    if (before !== after) changed.push({ path, before, after });
  }
  changed.sort(byPath);
  return ok({
    files: finalFiles.ok ? finalFiles.value : [...state.values()].sort(byPath),
    changed,
  });
};

/** Converts a change list into the diff entries the sandbox promotion seam expects. */
export const workspaceChangesToDiff = (
  changes: readonly WorkspaceChange[],
): readonly {
  readonly path: string;
  readonly baseSha256: string | null;
  readonly currentSha256: string | null;
  readonly content: string | null;
}[] =>
  changes.map((change) => ({
    path: change.path,
    baseSha256: change.before === null ? null : sha256Text(change.before),
    currentSha256: change.after === null ? null : sha256Text(change.after),
    content: change.after,
  }));
