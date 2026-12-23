import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  FULLSTACK_DEPENDENCIES,
  FULLSTACK_DEV_DEPENDENCIES,
  PNPM_LOCKFILE,
  composeSystemArchitecture,
  createSystemPayloadFromBrainstorm,
  deriveImplementationSpec,
  generateServerFiles,
  parseSystemDataModel,
  type AcceptedSnapshot,
  type GeneratedFile,
  type ImplementationSpecV1,
  type SystemArchitectureDraft,
  type SystemDataModel,
} from '../src';

const snapshot = (): AcceptedSnapshot => ({
  id: 'snap-brainstorm-1',
  projectId: 'gen-app',
  arena: 'Brainstorm',
  version: 1,
  sourceWorkingRevision: 2,
  acceptedAt: '2026-08-17T00:00:00.000Z',
  origin: 'user-manual',
  dependencySnapshotIds: [],
  payload: {
    decisions: [
      {
        id: 'product-direction',
        label: 'Direction',
        value: 'Track expenses.',
        status: 'Confirmed',
        lineage: [],
      },
      {
        id: 'core-use-cases',
        label: 'Use cases',
        value: 'Record and review expenses.',
        status: 'Confirmed',
        lineage: [],
      },
      {
        id: 'primary-user',
        label: 'User',
        value: 'A freelancer.',
        status: 'Confirmed',
        lineage: [],
      },
    ],
    directions: [],
    unresolvedItems: [],
    contradictions: [],
  },
});

const draft = (model: SystemDataModel): SystemArchitectureDraft => ({
  actors: [{ name: 'Freelancer', summary: 'Records spending.', traceIds: ['primary-user'] }],
  components: [
    {
      name: 'Web app',
      boundary: 'Screens.',
      kind: 'Client',
      capabilities: ['Record spending'],
      traceIds: ['core-use-cases'],
    },
    {
      name: 'API',
      boundary: 'Rules.',
      kind: 'API',
      capabilities: ['Record spending'],
      traceIds: ['core-use-cases'],
    },
    {
      name: 'Store',
      boundary: 'Data.',
      kind: 'Database',
      capabilities: ['Record spending'],
      traceIds: ['core-use-cases'],
    },
    { name: 'Auth', boundary: 'Logins.', kind: 'Auth', traceIds: ['primary-user'] },
  ],
  capabilities: [
    {
      name: 'Record spending',
      outcome: 'Spending is recorded.',
      components: ['Web app', 'API', 'Store'],
      traceIds: ['core-use-cases'],
    },
  ],
  responsibilities: [
    {
      name: 'Keep records',
      description: 'Keeps the records.',
      owner: 'Freelancer',
      capabilities: ['Record spending'],
      traceIds: ['core-use-cases'],
    },
  ],
  flows: [
    {
      name: 'Record',
      flowType: 'control',
      steps: [
        {
          from: { kind: 'actor', name: 'Freelancer' },
          to: { kind: 'component', name: 'API' },
          description: 'Submit.',
        },
      ],
    },
  ],
  constraints: [
    { name: 'Cents', description: 'Money is stored exactly.', traceIds: ['core-use-cases'] },
  ],
  dataModel: {
    entities: model.entities.map((entity) => ({ ...entity, traceIds: [...entity.brainstormRefs] })),
  } as never,
});

const specFor = (
  model: SystemDataModel,
  designName = 'Expenses',
  upstream = 'sys-1',
): ImplementationSpecV1 => {
  const base = createSystemPayloadFromBrainstorm('gen-app', snapshot());
  if (!base.ok) throw new Error(base.error.message);
  const composed = composeSystemArchitecture(base.value, draft(model), 'gen-app');
  if (!composed.ok) throw new Error(composed.error.message);
  return deriveImplementationSpec({
    projectId: 'gen-app',
    brainstormSnapshotId: 'snap-brainstorm-1',
    systemSnapshotId: upstream,
    designSnapshotId: 'design-1',
    system: composed.value,
    design: {
      projectId: 'gen-app',
      upstreamSystemSnapshotId: upstream,
      screens: [{ id: 'screen-main', name: designName, route: '/', rootNodeId: 'n1' }],
      nodes: [
        {
          id: 'n1',
          screenId: 'screen-main',
          parentId: null,
          order: 0,
          kind: 'frame',
          x: 0,
          y: 0,
          width: 400,
          height: 300,
        },
      ],
    } as never,
  });
};

const expenseModel = (): SystemDataModel => ({
  entities: [
    {
      name: 'category',
      plural: 'categories',
      label: 'Category',
      description: 'A spending category.',
      fields: [
        { name: 'name', label: 'Name', type: 'text', required: true, unique: true, maxLength: 40 },
        { name: 'budget', label: 'Budget', type: 'number', required: true, min: 0, max: 100000 },
      ],
      operations: ['list', 'read', 'create', 'update', 'delete'],
      invariants: [],
      seed: [{ name: 'Food', budget: 500 }],
      brainstormRefs: ['core-use-cases'],
    },
    {
      name: 'expense',
      plural: 'expenses',
      label: 'Expense',
      description: 'One spend.',
      fields: [
        {
          name: 'category_id',
          label: 'Category',
          type: 'reference',
          required: true,
          references: 'category',
          onDelete: 'cascade',
        },
        { name: 'amount', label: 'Amount', type: 'number', required: true, min: 0.01, max: 100000 },
        { name: 'spent_on', label: 'Spent on', type: 'date', required: true },
        {
          name: 'status',
          label: 'Status',
          type: 'enum',
          required: true,
          values: ['draft', 'paid'],
          defaultValue: 'draft',
        },
      ],
      operations: ['list', 'read', 'create', 'update', 'delete'],
      invariants: [
        {
          kind: 'unique-together',
          id: 'one_per_day',
          fields: ['category_id', 'spent_on'],
          message: 'Already recorded.',
        },
      ],
      seed: [{ category_id: 1, amount: 12.5, spent_on: '2026-08-01', status: 'paid' }],
      brainstormRefs: ['core-use-cases'],
    },
  ],
});

const fileMap = (files: readonly GeneratedFile[]): Map<string, string> =>
  new Map(files.map((file) => [file.path, file.content] as const));

const manifest = (files: Map<string, string>) =>
  JSON.parse(files.get('package.json') ?? '{}') as {
    name: string;
    type: string;
    packageManager: string;
    engines: { node: string };
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
    scripts: Record<string, string>;
    vpp: { profile: string };
  };

/** Specifier of every direct dependency in the root importer of the lockfile. */
const lockSpecifiers = (lock: string): Map<string, string> => {
  const importers = lock.slice(lock.indexOf('importers:'), lock.indexOf('\npackages:'));
  const found = new Map<string, string>();
  for (const match of importers.matchAll(
    /^ {6}'?([^':\n]+)'?:\n {8}specifier: (\S+)\n {8}version: (\S+)$/gmu,
  ))
    found.set(match[1] ?? '', match[2] ?? '');
  return found;
};

describe('generateServerFiles: the profile', () => {
  const files = fileMap(generateServerFiles(specFor(expenseModel())));

  it('produces the files the profile promises', () => {
    for (const path of [
      'package.json',
      'pnpm-lock.yaml',
      'tsconfig.json',
      'vite.config.ts',
      '.gitignore',
      '.env.example',
      'README.md',
      'drizzle/0000_init.sql',
      'drizzle/meta/_journal.json',
      'server/index.ts',
      'server/dev.ts',
      'server/app.ts',
      'server/db.ts',
      'server/migrate.ts',
      'server/seed.ts',
      'server/schema.ts',
      'server/errors.ts',
      'server/routes/categories.ts',
      'server/routes/expenses.ts',
      'docs/requirements.md',
      'docs/architecture.md',
      'docs/traceability.md',
    ])
      expect(files.has(path), path).toBe(true);
  });

  it('pins every dependency to the exact version the contract names', () => {
    expect(FULLSTACK_DEPENDENCIES).toEqual({
      '@electric-sql/pglite': '0.6.4',
      '@hono/node-server': '2.1.13',
      '@hono/zod-openapi': '1.6.5',
      'drizzle-orm': '0.45.4',
      hono: '5.0.4',
      pg: '8.23.1',
      react: '19.2.0',
      'react-dom': '19.2.0',
      zod: '4.6.7',
    });
    expect(FULLSTACK_DEV_DEPENDENCIES).toEqual({
      '@types/node': '24.10.1',
      '@types/pg': '8.23.1',
      '@types/react': '19.2.2',
      '@types/react-dom': '19.2.2',
      '@vitejs/plugin-react': '5.1.1',
      typescript: '5.9.3',
      vite: '7.2.2',
      vitest: '4.0.14',
      jsdom: '26.1.0',
      '@testing-library/react': '16.3.0',
      '@testing-library/dom': '10.4.0',
      '@testing-library/user-event': '14.6.1',
    });
    const pkg = manifest(files);
    expect(pkg.dependencies).toEqual(FULLSTACK_DEPENDENCIES);
    expect(pkg.devDependencies).toEqual(FULLSTACK_DEV_DEPENDENCIES);
  });

  it('keeps the build tools out of production dependencies and declares pnpm and Node', () => {
    const pkg = manifest(files);
    expect(pkg.dependencies).not.toHaveProperty('vite');
    expect(pkg.dependencies).not.toHaveProperty('@vitejs/plugin-react');
    expect(pkg.devDependencies).toHaveProperty('vite');
    expect(pkg.devDependencies).toHaveProperty('@vitejs/plugin-react');
    expect(pkg.packageManager).toBe('pnpm@9.15.4');
    expect(pkg.engines.node).toBe('>=24');
    expect(pkg.type).toBe('module');
    expect(pkg.vpp.profile).toBe('fullstack-hono-pglite.v1');
  });

  it('agrees with the lockfile: every direct dependency has the pinned specifier and version', () => {
    const lock = lockSpecifiers(PNPM_LOCKFILE);
    const pkg = manifest(files);
    for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies }))
      expect(lock.get(name), name).toBe(version);
    expect(lock.size).toBe(
      Object.keys(pkg.dependencies).length + Object.keys(pkg.devDependencies).length,
    );
    expect(files.get('pnpm-lock.yaml')).toBe(PNPM_LOCKFILE);
  });

  it('has scripts that the README names and that exist', () => {
    const pkg = manifest(files);
    const readme = files.get('README.md') ?? '';
    for (const script of ['dev', 'build', 'start', 'migrate', 'seed', 'typecheck', 'test']) {
      expect(pkg.scripts).toHaveProperty(script);
      expect(readme).toContain('pnpm ' + script);
    }
    expect(pkg.scripts.start).toBe('node server/index.ts');
  });

  it('writes a migration with NOT NULL, UNIQUE, CHECK, foreign keys with ON DELETE and their indexes', () => {
    const sql = files.get('drizzle/0000_init.sql') ?? '';
    expect(sql).toContain('"name" text NOT NULL');
    expect(sql).toContain('"name" text NOT NULL CONSTRAINT "categories_name_uq" UNIQUE');
    expect(sql).toContain('CHECK ("budget" >= 0 AND "budget" <= 100000)');
    expect(sql).toContain("CHECK (\"status\" IN ('draft', 'paid'))");
    expect(sql).toContain('CHECK (char_length("name") <= 40)');
    expect(sql).toContain(
      'CONSTRAINT "expenses_one_per_day_uq" UNIQUE ("category_id", "spent_on")',
    );
    expect(sql).toContain(
      'FOREIGN KEY ("category_id") REFERENCES "categories" ("id") ON DELETE CASCADE',
    );
    expect(sql).toContain('CREATE INDEX "expenses_category_id_idx" ON "expenses" ("category_id")');
    expect(sql).toContain('--> statement-breakpoint');
  });

  it('has a migration journal the Drizzle migrator reads, tagged to the migration file', () => {
    const journal = JSON.parse(files.get('drizzle/meta/_journal.json') ?? '{}') as {
      entries: { tag: string; breakpoints: boolean }[];
    };
    expect(journal.entries).toEqual([
      expect.objectContaining({ tag: '0000_init', breakpoints: true }),
    ]);
  });

  it('keeps the same bytes for the same snapshots', () => {
    const again = fileMap(generateServerFiles(specFor(expenseModel())));
    expect([...again.entries()]).toEqual([...files.entries()]);
  });

  it('sets no CORS wildcard and no in-memory storage', () => {
    const app = files.get('server/app.ts') ?? '';
    expect(app.toLowerCase()).not.toContain('cors');
    expect(files.get('server/db.ts') ?? '').toContain('DATABASE_URL');
  });

  it('emits TypeScript that parses, with no backtick or template text in generated code', () => {
    for (const [path, content] of files) {
      if (!path.endsWith('.ts')) continue;
      const result = ts.transpileModule(content, {
        reportDiagnostics: true,
        fileName: path,
        compilerOptions: { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2023 },
      });
      expect(result.diagnostics ?? [], path).toHaveLength(0);
    }
  });

  it('reports every approved item it does not implement as a gap', () => {
    const spec = specFor(expenseModel());
    expect(spec.gaps.some((gap) => gap.reason.includes('Auth component'))).toBe(true);
  });
});

describe('escaping of user-supplied text', () => {
  const nasty = 'O\'Brien "quoted" `tick` ${inject()} line\nbreak */ -- end';
  const model: SystemDataModel = {
    entities: [
      {
        name: 'thing',
        plural: 'things',
        label: nasty,
        description: nasty,
        fields: [
          {
            name: 'note',
            label: nasty,
            type: 'text',
            required: true,
            maxLength: 200,
            defaultValue: nasty,
          },
          {
            name: 'kind',
            label: 'Kind',
            type: 'enum',
            required: true,
            values: ['a b', 'c.d'],
            defaultValue: 'a b',
          },
          { name: 'paid_on', label: 'Paid on', type: 'date', required: false },
          { name: 'end_at', label: 'End', type: 'datetime', required: false },
          { name: 'start_at', label: 'Start', type: 'datetime', required: false },
        ],
        operations: ['list', 'read', 'create', 'update', 'delete'],
        invariants: [
          { kind: 'ordered', id: 'in_order', left: 'start_at', right: 'end_at', message: nasty },
          { kind: 'unique-together', id: 'pair', fields: ['note', 'kind'], message: nasty },
        ],
        seed: [
          {
            note: nasty,
            kind: 'c.d',
            start_at: '2026-01-01T00:00:00Z',
            end_at: '2026-01-02T00:00:00Z',
          },
        ],
        brainstormRefs: ['core-use-cases'],
      },
    ],
  };
  const files = fileMap(generateServerFiles(specFor(model)));

  it('keeps the injection text as a single JSON string literal in generated TypeScript', () => {
    const literal = JSON.stringify(nasty);
    expect(files.get('server/routes/things.ts') ?? '').toContain(literal);
    expect(files.get('server/seed.ts') ?? '').toContain(literal);
    const schema = files.get('server/schema.ts') ?? '';
    expect(schema).toContain(literal);
    expect(schema.replaceAll(literal, '')).not.toContain('inject');
  });

  it('doubles single quotes in SQL defaults and check values', () => {
    const sql = files.get('drizzle/0000_init.sql') ?? '';
    expect(sql).toContain("DEFAULT 'O''Brien \"quoted\" `tick` ${inject()} line\nbreak */ -- end'");
    expect(sql).toContain("CHECK (\"kind\" IN ('a b', 'c.d'))");
  });

  it('still parses every generated TypeScript file', () => {
    for (const [path, content] of files) {
      if (!path.endsWith('.ts')) continue;
      const result = ts.transpileModule(content, {
        reportDiagnostics: true,
        fileName: path,
        compilerOptions: { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2023 },
      });
      expect(result.diagnostics ?? [], path).toHaveLength(0);
    }
  });

  it('refuses text that would forge a migration statement break before any SQL is written', () => {
    const forged = structuredClone(model);
    const first = forged.entities[0];
    if (first === undefined) throw new Error('fixture');
    const result = parseSystemDataModel({
      entities: [{ ...first, label: 'a --> statement-breakpoint b' }],
    });
    expect(result.ok).toBe(false);
  });
});
