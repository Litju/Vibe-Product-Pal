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
    rejectedWith('NODE_M~1/a.ts', 'INVALID_PATH');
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
    const found = { ok: false, error: { code: 'SECRET_CONTENT' } };
    // A local address inside the password is not the host.
    expect(secret('"postgres://u:p@127.0.0.1:5432@db.example.com/app"')).toMatchObject(found);
    expect(secret(`"github_pat_${'c'.repeat(40)}"`)).toMatchObject(found);
    expect(secret(`"xoxb-${'1'.repeat(24)}"`)).toMatchObject(found);
    expect(secret('-----begin private key-----')).toMatchObject(found);
  });

  it('looks for credentials in time that grows with the content, not faster', () => {
    const size = WORKSPACE_LIMITS.maxFileBytes - 100;
    const started = performance.now();
    for (const piece of ['postgres://a', 'postgres://a:b', '-----BEGIN A ', 'sk-a', 'xoxb-1'])
      applyWorkspaceOperations(files, [
        {
          type: 'create',
          path: 'src/long.ts',
          content: piece.repeat(Math.floor(size / piece.length)),
        },
      ]);
    expect(performance.now() - started).toBeLessThan(5_000);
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

  it('lets source saved over the count limit be reduced one file at a time, never enlarged', () => {
    const old = Array.from({ length: WORKSPACE_LIMITS.maxFiles + 2 }, (_, index) => ({
      path: `src/f${String(index).padStart(4, '0')}.ts`,
      content: 'x',
    }));
    const one = applyWorkspaceOperations(old, [
      { type: 'delete', path: 'src/f0000.ts', baseSha256: sha256Text('x') },
    ]);
    expect(one.ok && one.value.files.length).toBe(WORKSPACE_LIMITS.maxFiles + 1);
    expect(
      applyWorkspaceOperations(old, [
        { type: 'modify', path: 'src/f0001.ts', baseSha256: sha256Text('x'), content: 'y' },
      ]).ok,
    ).toBe(true);
    const more = applyWorkspaceOperations(old, [
      { type: 'create', path: 'src/new.ts', content: 'x' },
    ]);
    expect(!more.ok && more.error.code).toBe('LIMIT_EXCEEDED');
  });

  it('lets source saved over the byte limits be cut down in steps, never enlarged', () => {
    const big = 'x'.repeat(WORKSPACE_LIMITS.maxFileBytes);
    const count = WORKSPACE_LIMITS.maxTotalBytes / WORKSPACE_LIMITS.maxFileBytes + 2;
    const old = Array.from({ length: count }, (_, index) => ({
      path: `src/big${index}.ts`,
      content: big,
    }));
    const modify = (path: string, base: string, content: string) =>
      applyWorkspaceOperations(path === 'src/huge.ts' ? [{ path, content: base }] : old, [
        { type: 'modify', path, baseSha256: sha256Text(base), content },
      ]);
    expect(modify('src/big0.ts', big, 'small').ok).toBe(true);
    const enlarged = applyWorkspaceOperations(old, [
      { type: 'create', path: 'src/more.ts', content: 'x' },
    ]);
    expect(!enlarged.ok && enlarged.error.code).toBe('LIMIT_EXCEEDED');
    // One file over the per-file limit.
    const huge = `${big}${'y'.repeat(1000)}`;
    expect(modify('src/huge.ts', huge, huge.slice(0, -500)).ok).toBe(true);
    const grown = modify('src/huge.ts', huge, `${huge}z`);
    expect(!grown.ok && grown.error.code).toBe('LIMIT_EXCEEDED');
    const secret = modify('src/huge.ts', huge, `AKIAABCDEFGHIJKLMNOP ${huge.slice(0, -500)}`);
    expect(!secret.ok && secret.error.code).toBe('SECRET_CONTENT');
  });

  it('refuses a file under, over or beside an older file no disk could hold it with', () => {
    const refuses = (oldPath: string, path: string) => {
      const result = applyWorkspaceOperations(
        [...files, { path: oldPath, content: 'x' }],
        [{ type: 'create', path, content: 'y' }],
      );
      expect(!result.ok && result.error.code, `${path} with ${oldPath}`).toBe('PATH_COLLISION');
    };
    refuses('notes.jsx', 'notes.jsx/b.ts');
    refuses('notes.jsx', 'NOTES.JSX/b.ts');
    refuses('lib/a.jsx/c.jsx', 'lib/a.jsx/c.jsx/d.ts');
    // The older file is the deeper one: its folder may not become a file.
    refuses('docs.md/a.jsx', 'docs.md');
  });

  it('repairs an older collision without letting it block or excuse other changes', () => {
    const old = [
      ...files,
      { path: 'src/View.ts', content: 'a' },
      { path: 'src/view.ts', content: 'b' },
    ];
    expect(
      applyWorkspaceOperations(old, [{ type: 'create', path: 'src/ok.ts', content: 'x' }]).ok,
    ).toBe(true);
    const third = applyWorkspaceOperations(old, [
      { type: 'create', path: 'src/VIEW.ts', content: 'x' },
    ]);
    expect(third.ok).toBe(false);
    const repaired = applyWorkspaceOperations(old, [
      { type: 'rename', path: 'src/view.ts', to: 'src/view-model.ts', baseSha256: sha256Text('b') },
    ]);
    expect(repaired.ok && validateWorkspaceTree(repaired.value.files).ok).toBe(true);
    expect(repaired.ok && repaired.value.changed.map(({ path }) => path)).toEqual([
      'src/view-model.ts',
      'src/view.ts',
    ]);
  });

  it('renames a file or its folder by case only', () => {
    const base = [...files, { path: 'src/Foo.ts', content: 'foo' }];
    const rename = (to: string, tree = base) =>
      applyWorkspaceOperations(tree, [
        { type: 'rename', path: 'src/Foo.ts', to, baseSha256: sha256Text('foo') },
      ]);
    for (const to of ['src/foo.ts', 'src/FOO.ts', 'SRC/Foo.ts']) {
      const result = rename(to);
      if (!result.ok) throw new Error(result.error.message);
      expect(result.value.files).toHaveLength(base.length);
      expect(result.value.changed).toHaveLength(2);
      expect(result.value.changed).toEqual(
        expect.arrayContaining([
          { path: 'src/Foo.ts', before: 'foo', after: null },
          { path: to, before: null, after: 'foo' },
        ]),
      );
    }
    // Another file that differs only by case is still in the way.
    const twice = rename('src/FOO.ts', [...base, { path: 'src/foo.ts', content: 'other' }]);
    expect(!twice.ok && twice.error.code).toBe('PATH_COLLISION');
  });

  it('refuses names that become another name on disk', () => {
    for (const path of [
      'src/COM1 .ts',
      'src/aux  .ts',
      'NUL ./x.ts',
      'src/a\ud800.ts',
      'src/\udc00a.ts',
    ])
      rejectedWith(path, 'INVALID_PATH');
    expect(validateWorkspacePath('src/\u{1f600}.ts').ok).toBe(true);
    expect(validateWorkspacePath('src/COM1 notes.ts').ok).toBe(true);
  });

  it('treats reserved names the same in any case, as Windows does', () => {
    for (const path of ['Data/x.ts', 'DIST/x.ts', '.VPP/x.json', '.Git/x.ts', 'src/Dist/x.ts'])
      rejectedWith(path, 'RESERVED_PATH');
    for (const path of ['.ENV', '.Env.local', 'config/.ENV.production'])
      rejectedWith(path, 'RESERVED_PATH');
    for (const path of ['com¹.ts', 'src/LPT³.md', 'CONOUT$.ts', 'conin$.txt'])
      rejectedWith(path, 'INVALID_PATH');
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
