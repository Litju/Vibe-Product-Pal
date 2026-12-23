import { describe, expect, it } from 'vitest';
import {
  applyWorkspaceOperations,
  parseWorkspaceOperations,
  sha256Text,
  validateWorkspacePath,
  validateWorkspaceTree,
  workspaceLanguageFor,
  WORKSPACE_LIMITS,
  type WorkspaceFile,
  type WorkspaceOperation,
} from '../src';

const files: readonly WorkspaceFile[] = [
  { path: 'src/App.tsx', content: 'export const App = 1;\n' },
  { path: 'src/lib/util.ts', content: 'export const util = 1;\n' },
  { path: 'package.json', content: '{}\n' },
];
const hashOf = (path: string): string => {
  const file = files.find((candidate) => candidate.path === path);
  if (file === undefined) throw new Error(`fixture ${path} missing`);
  return sha256Text(file.content);
};

const rejectedWith = (path: string, code: string): void => {
  const result = validateWorkspacePath(path);
  expect(result.ok, `${path} should be rejected`).toBe(false);
  if (!result.ok) expect(result.error.code, path).toBe(code);
};

const applyFails = (operations: readonly WorkspaceOperation[], code: string) => {
  const result = applyWorkspaceOperations(files, operations);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.code).toBe(code);
};

describe('workspace path rules', () => {
  it('accepts ordinary nested source paths and the extensionless allowlist', () => {
    for (const path of [
      'src/App.tsx',
      'src/features/checkout/Cart.tsx',
      'styles/site.css',
      'db/0001.sql',
      'config/app.yaml',
      'config/app.yml',
      'notes.txt',
      'public/logo.svg',
      'Cargo.toml',
      '.gitignore',
      '.env.example',
      'LICENSE',
      'Dockerfile',
    ])
      expect(validateWorkspacePath(path), path).toEqual({ ok: true, value: path });
  });

  it('rejects absolute, drive, UNC and backslash paths', () => {
    rejectedWith('/etc/passwd.ts', 'INVALID_PATH');
    rejectedWith('C:/x/a.ts', 'INVALID_PATH');
    rejectedWith('C:a.ts', 'INVALID_PATH');
    rejectedWith('//server/share/a.ts', 'INVALID_PATH');
    rejectedWith('src\\App.tsx', 'INVALID_PATH');
  });

  it('rejects traversal, empty segments, control characters and bad endings', () => {
    rejectedWith('../a.ts', 'INVALID_PATH');
    rejectedWith('src/../a.ts', 'INVALID_PATH');
    rejectedWith('src/./a.ts', 'INVALID_PATH');
    rejectedWith('src//a.ts', 'INVALID_PATH');
    rejectedWith('src/a.ts/', 'INVALID_PATH');
    rejectedWith('', 'INVALID_PATH');
    rejectedWith('src/a\u0000.ts', 'INVALID_PATH');
    rejectedWith('src/a\u0007.ts', 'INVALID_PATH');
    rejectedWith('src/a.ts.', 'INVALID_PATH');
    rejectedWith('src/a.ts ', 'INVALID_PATH');
    rejectedWith('src/dir./a.ts', 'INVALID_PATH');
    rejectedWith(`${'a'.repeat(WORKSPACE_LIMITS.maxPathLength)}.ts`, 'INVALID_PATH');
  });

  it('rejects Windows-forbidden characters and device names with or without an extension', () => {
    rejectedWith('src/a:b.ts', 'INVALID_PATH');
    rejectedWith('src/a*.ts', 'INVALID_PATH');
    rejectedWith('src/a?.ts', 'INVALID_PATH');
    rejectedWith('src/a"b.ts', 'INVALID_PATH');
    rejectedWith('src/a<b.ts', 'INVALID_PATH');
    rejectedWith('src/a>b.ts', 'INVALID_PATH');
    rejectedWith('src/a|b.ts', 'INVALID_PATH');
    rejectedWith('src/CON.ts', 'INVALID_PATH');
    rejectedWith('src/nul.ts', 'INVALID_PATH');
    rejectedWith('src/com1.ts', 'INVALID_PATH');
    rejectedWith('src/LPT9', 'INVALID_PATH');
  });

  it('rejects reserved roots and environment files except .env.example', () => {
    rejectedWith('.git/config', 'RESERVED_PATH');
    rejectedWith('node_modules/x/index.ts', 'RESERVED_PATH');
    rejectedWith('dist/app.js', 'RESERVED_PATH');
    rejectedWith('data/app.sql', 'RESERVED_PATH');
    rejectedWith('.vpp/product.json', 'RESERVED_PATH');
    rejectedWith('.env', 'RESERVED_PATH');
    rejectedWith('.env.local', 'RESERVED_PATH');
    rejectedWith('config/.env.production', 'RESERVED_PATH');
  });

  it('rejects folders tools skip at any depth, so no saved file can vanish from a sandbox', () => {
    for (const path of ['src/dist/a.ts', 'a/node_modules/b/c.js', 'x/.git/y.txt', 'src/Dist/a.ts'])
      rejectedWith(path, 'RESERVED_PATH');
    expect(validateWorkspacePath('src/distance/dist.ts').ok).toBe(true);
  });

  it('rejects unsupported extensions and extensionless names that are not allowlisted', () => {
    rejectedWith('src/image.png', 'UNSUPPORTED_FILE_TYPE');
    rejectedWith('src/.npmrc', 'UNSUPPORTED_FILE_TYPE');
    rejectedWith('src/Makefile', 'UNSUPPORTED_FILE_TYPE');
    rejectedWith('src/run.sh', 'UNSUPPORTED_FILE_TYPE');
  });

  it('maps each allowed extension to a source language', () => {
    expect(workspaceLanguageFor('src/App.tsx')).toEqual({ ok: true, value: 'tsx' });
    expect(workspaceLanguageFor('src/a.ts')).toEqual({ ok: true, value: 'typescript' });
    expect(workspaceLanguageFor('db/x.sql')).toEqual({ ok: true, value: 'sql' });
    expect(workspaceLanguageFor('ci.yml')).toEqual({ ok: true, value: 'yaml' });
    expect(workspaceLanguageFor('notes.txt')).toEqual({ ok: true, value: 'text' });
    expect(workspaceLanguageFor('.gitignore')).toEqual({ ok: true, value: 'text' });
  });
});

describe('workspace tree validation', () => {
  it('rejects paths that collide after case folding and NFC normalization', () => {
    const result = validateWorkspaceTree([
      { path: 'src/App.tsx', content: '' },
      { path: 'src/app.tsx', content: '' },
    ]);
    expect(result).toMatchObject({ ok: false, error: { code: 'PATH_COLLISION' } });
    const composed = validateWorkspaceTree([
      { path: 'src/caf\u00e9.ts', content: '' },
      { path: 'src/cafe\u0301.ts', content: '' },
    ]);
    expect(composed).toMatchObject({ ok: false, error: { code: 'PATH_COLLISION' } });
  });

  it('rejects a file that is also a directory prefix of another file', () => {
    expect(
      validateWorkspaceTree([
        { path: 'src/lib.ts', content: '' },
        { path: 'src/lib.ts/util.ts', content: '' },
      ]),
    ).toMatchObject({ ok: false, error: { code: 'PATH_COLLISION' } });
  });

  it('returns files sorted by code-unit order, not locale order', () => {
    const result = validateWorkspaceTree([
      { path: 'beta.ts', content: '' },
      { path: 'Zeta.ts', content: '' },
      { path: 'alpha.ts', content: '' },
    ]);
    expect(result.ok && result.value.map((file) => file.path)).toEqual([
      'Zeta.ts',
      'alpha.ts',
      'beta.ts',
    ]);
  });

  it('enforces file count, per-file bytes and total bytes in UTF-8', () => {
    const many = Array.from({ length: WORKSPACE_LIMITS.maxFiles + 1 }, (_, index) => ({
      path: `src/f${index}.ts`,
      content: '',
    }));
    expect(validateWorkspaceTree(many)).toMatchObject({
      ok: false,
      error: { code: 'LIMIT_EXCEEDED' },
    });
    const large = 'é'.repeat(Math.floor(WORKSPACE_LIMITS.maxFileBytes / 2) + 1);
    expect(validateWorkspaceTree([{ path: 'src/big.ts', content: large }])).toMatchObject({
      ok: false,
      error: { code: 'LIMIT_EXCEEDED' },
    });
    const chunk = 'x'.repeat(WORKSPACE_LIMITS.maxFileBytes);
    const total = Array.from({ length: 9 }, (_, index) => ({
      path: `src/t${index}.ts`,
      content: chunk,
    }));
    expect(validateWorkspaceTree(total)).toMatchObject({
      ok: false,
      error: { code: 'LIMIT_EXCEEDED' },
    });
  });

  it('detects obvious credentials as SECRET_CONTENT and allows a localhost database URL', () => {
    const secret = (content: string) =>
      applyWorkspaceOperations(files, [{ type: 'create', path: 'src/key.ts', content }]);
    expect(
      secret('-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----'),
    ).toMatchObject({
      ok: false,
      error: { code: 'SECRET_CONTENT' },
    });
    expect(secret(`const k = "sk-${'a'.repeat(30)}";`)).toMatchObject({
      ok: false,
      error: { code: 'SECRET_CONTENT' },
    });
    expect(secret(`const t = "ghp_${'b'.repeat(36)}";`)).toMatchObject({
      ok: false,
      error: { code: 'SECRET_CONTENT' },
    });
    expect(secret('const id = "AKIAABCDEFGHIJKLMNOP";')).toMatchObject({
      ok: false,
      error: { code: 'SECRET_CONTENT' },
    });
    expect(secret('const u = "postgres://app:hunter2@db.example.com:5432/app";')).toMatchObject({
      ok: false,
      error: { code: 'SECRET_CONTENT' },
    });
    expect(secret('const u = "postgres://app:hunter2@localhost:5432/app";').ok).toBe(true);
    expect(secret('const task = "task-management-system-setup";').ok).toBe(true);
  });
});

describe('applyWorkspaceOperations', () => {
  it('creates, modifies, deletes and renames across directories in one batch', () => {
    const result = applyWorkspaceOperations(files, [
      { type: 'create', path: 'src/features/cart/Cart.tsx', content: 'export const Cart = 1;\n' },
      {
        type: 'modify',
        path: 'src/App.tsx',
        baseSha256: hashOf('src/App.tsx'),
        content: 'export const App = 2;\n',
      },
      { type: 'delete', path: 'package.json', baseSha256: hashOf('package.json') },
      {
        type: 'rename',
        path: 'src/lib/util.ts',
        to: 'src/shared/helpers/util.ts',
        baseSha256: hashOf('src/lib/util.ts'),
      },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.files.map((file) => file.path)).toEqual([
      'src/App.tsx',
      'src/features/cart/Cart.tsx',
      'src/shared/helpers/util.ts',
    ]);
    expect(result.value.changed).toEqual([
      { path: 'package.json', before: '{}\n', after: null },
      { path: 'src/App.tsx', before: 'export const App = 1;\n', after: 'export const App = 2;\n' },
      { path: 'src/features/cart/Cart.tsx', before: null, after: 'export const Cart = 1;\n' },
      { path: 'src/lib/util.ts', before: 'export const util = 1;\n', after: null },
      { path: 'src/shared/helpers/util.ts', before: null, after: 'export const util = 1;\n' },
    ]);
  });

  it('keeps a rename whose bytes move unchanged as two changes', () => {
    const result = applyWorkspaceOperations(files, [
      {
        type: 'rename',
        path: 'src/App.tsx',
        to: 'src/Root.tsx',
        baseSha256: hashOf('src/App.tsx'),
      },
    ]);
    expect(result).toMatchObject({ ok: true, value: { changed: expect.any(Array) } });
    if (result.ok) expect(result.value.changed).toHaveLength(2);
  });

  it('rejects a stale base hash without changing anything', () => {
    applyFails(
      [
        {
          type: 'modify',
          path: 'src/App.tsx',
          baseSha256: sha256Text('older content'),
          content: 'x',
        },
      ],
      'STALE_BASE',
    );
  });

  it('rejects creating over an existing file and modifying a missing one', () => {
    applyFails([{ type: 'create', path: 'src/App.tsx', content: 'x' }], 'TARGET_EXISTS');
    applyFails(
      [{ type: 'modify', path: 'src/missing.ts', baseSha256: 'a'.repeat(64), content: 'x' }],
      'TARGET_NOT_FOUND',
    );
  });

  it('rejects two operations that touch the same path in one batch', () => {
    applyFails(
      [
        { type: 'create', path: 'src/new.ts', content: 'a' },
        { type: 'create', path: 'src/new.ts', content: 'b' },
      ],
      'CONFLICTING_OPERATIONS',
    );
    applyFails(
      [
        { type: 'rename', path: 'src/App.tsx', to: 'src/x.ts', baseSha256: hashOf('src/App.tsx') },
        { type: 'create', path: 'src/x.ts', content: 'b' },
      ],
      'CONFLICTING_OPERATIONS',
    );
  });

  it('is atomic: a failing operation leaves the input tree untouched', () => {
    const before = JSON.stringify(files);
    const result = applyWorkspaceOperations(files, [
      { type: 'create', path: 'src/ok.ts', content: 'export {};\n' },
      { type: 'create', path: 'src/bad.png', content: 'x' },
    ]);
    expect(result).toMatchObject({ ok: false, error: { code: 'UNSUPPORTED_FILE_TYPE' } });
    expect(JSON.stringify(files)).toBe(before);
  });

  it('rejects a create that collides with an existing path after case folding', () => {
    applyFails([{ type: 'create', path: 'src/app.tsx', content: 'x' }], 'PATH_COLLISION');
  });

  it('rejects an operation that exceeds the operation budget', () => {
    const many: WorkspaceOperation[] = Array.from(
      { length: WORKSPACE_LIMITS.maxOperations + 1 },
      (_, index) => ({ type: 'create', path: `src/gen${index}.ts`, content: '' }),
    );
    applyFails(many, 'LIMIT_EXCEEDED');
  });

  it('rejects malformed operation shapes as MALFORMED_OPERATION', () => {
    expect(parseWorkspaceOperations([{ type: 'move', path: 'a.ts' }])).toMatchObject({
      ok: false,
      error: { code: 'MALFORMED_OPERATION' },
    });
    expect(
      parseWorkspaceOperations([
        { type: 'modify', path: 'a.ts', baseSha256: 'nothex', content: '' },
      ]),
    ).toMatchObject({ ok: false, error: { code: 'MALFORMED_OPERATION' } });
    expect(parseWorkspaceOperations([])).toMatchObject({
      ok: false,
      error: { code: 'MALFORMED_OPERATION' },
    });
  });

  it('lets older source that breaks a newer rule be removed, and does not block other edits', () => {
    const old = [...files, { path: 'src/dist/a.ts', content: 'export {};' }];
    const removed = applyWorkspaceOperations(old, [
      { type: 'delete', path: 'src/dist/a.ts', baseSha256: sha256Text('export {};') },
    ]);
    expect(removed.ok && removed.value.files.map(({ path }) => path)).toEqual(
      [...files].map(({ path }) => path).sort(),
    );
    expect(
      applyWorkspaceOperations(old, [{ type: 'create', path: 'src/b.ts', content: 'export {};' }])
        .ok,
    ).toBe(true);
    expect(
      applyWorkspaceOperations(old, [
        { type: 'create', path: 'src/dist/b.ts', content: 'export {};' },
      ]).ok,
    ).toBe(false);
  });

  it('still holds older source to the count, size and collision rules', () => {
    const old = [...files, { path: 'notes.jsx', content: 'x' }];
    const create = (made: readonly { path: string; content: string }[]) =>
      applyWorkspaceOperations(
        old,
        made.map((file) => ({ type: 'create' as const, ...file })),
      ).ok;
    expect(create([{ path: 'src/ok.ts', content: 'x' }])).toBe(true);
    expect(
      create([
        { path: 'src/a.ts', content: 'x' },
        { path: 'src/a.ts/b.ts', content: 'x' },
      ]),
    ).toBe(false);
    const big = 'x'.repeat(WORKSPACE_LIMITS.maxFileBytes);
    const count = Math.ceil(WORKSPACE_LIMITS.maxTotalBytes / WORKSPACE_LIMITS.maxFileBytes) + 1;
    expect(
      create(Array.from({ length: count }, (_, i) => ({ path: `src/big${i}.ts`, content: big }))),
    ).toBe(false);
  });

  it('is deterministic: the same input gives the same output and changes', () => {
    const operations: WorkspaceOperation[] = [
      { type: 'create', path: 'src/b.ts', content: 'b' },
      { type: 'create', path: 'src/a.ts', content: 'a' },
    ];
    const first = applyWorkspaceOperations(files, operations);
    const second = applyWorkspaceOperations(files, [...operations].reverse());
    expect(first).toEqual(second);
  });
});
