import type { GeneratedFile, ImplementationSpecV1 } from '../implementation-spec';
import type { SystemDataModel } from '../system-data-model';
import {
  ACCESS_ENV_EXAMPLE,
  accessErrors,
  accessIndex,
  accessServerFiles,
  swap,
} from './access-server';
import { ACCESS_LIMITS_README, accessReadme } from './access-docs';
import { PNPM_LOCKFILE } from './lockfile';
import { generateDocs } from './docs';
import { jsString, packageSlug, pascalCase } from './naming';
import { migrationJournal, migrationSql, schemaTs } from './server-sql';
import { seedTs } from './server-seed';
import { routeFileTs } from './server-routes';
import {
  DB_TS,
  DEV_TS,
  ENV_EXAMPLE,
  ERRORS_TS,
  GITIGNORE,
  INDEX_TS,
  MIGRATE_TS,
  STATIC_TS,
  VALUES_TS,
  VITE_CONFIG_TS,
} from './server-runtime';

/** Exact versions the generated package pins. The lockfile is generated for exactly these. */
export const FULLSTACK_DEPENDENCIES: Readonly<Record<string, string>> = Object.freeze({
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

export const FULLSTACK_DEV_DEPENDENCIES: Readonly<Record<string, string>> = Object.freeze({
  '@testing-library/dom': '10.4.0',
  '@testing-library/react': '16.3.0',
  '@testing-library/user-event': '14.6.1',
  '@types/node': '24.10.1',
  '@types/pg': '8.23.1',
  '@types/react': '19.2.2',
  '@types/react-dom': '19.2.2',
  '@vitejs/plugin-react': '5.1.1',
  jsdom: '26.1.0',
  typescript: '5.9.3',
  vite: '7.2.2',
  vitest: '4.0.14',
});

export const PACKAGE_MANAGER = 'pnpm@9.15.4';

const packageJson = (spec: ImplementationSpecV1): string =>
  JSON.stringify(
    {
      name: packageSlug(spec.projectId),
      version: '0.1.0',
      private: true,
      type: 'module',
      packageManager: PACKAGE_MANAGER,
      engines: { node: '>=24' },
      vpp: { profile: 'fullstack-hono-pglite.v1' },
      scripts: {
        dev: 'node server/dev.ts',
        build: 'tsc --noEmit && vite build',
        start: 'node server/index.ts',
        migrate: 'node server/migrate.ts',
        seed: 'node server/seed.ts',
        typecheck: 'tsc --noEmit',
        test: 'node tests/run.ts',
      },
      dependencies: FULLSTACK_DEPENDENCIES,
      devDependencies: FULLSTACK_DEV_DEPENDENCIES,
    },
    null,
    2,
  ) + '\n';

const TSCONFIG = `${JSON.stringify(
  {
    compilerOptions: {
      target: 'ES2023',
      lib: ['ES2023', 'DOM', 'DOM.Iterable'],
      module: 'ESNext',
      moduleResolution: 'Bundler',
      jsx: 'react-jsx',
      strict: true,
      noEmit: true,
      allowImportingTsExtensions: true,
      erasableSyntaxOnly: true,
      verbatimModuleSyntax: true,
      isolatedModules: true,
      skipLibCheck: true,
      types: ['node', 'vite/client'],
    },
    include: ['server', 'src', 'tests', 'vite.config.ts'],
  },
  null,
  2,
)}\n`;

/** The app module: builds the Hono application, mounts every entity's routes and the error handling. */
const openAppTs = (spec: ImplementationSpecV1, model: SystemDataModel): string => {
  const registrations = model.entities.map((entity) => 'register' + pascalCase(entity.plural));
  const imports = model.entities.map(
    (entity) =>
      'import { register' +
      pascalCase(entity.plural) +
      " } from './routes/" +
      entity.plural +
      ".ts';",
  );
  return [
    "import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';",
    "import { bodyLimit } from 'hono/body-limit';",
    "import { sql } from 'drizzle-orm';",
    "import type { Database } from './db.ts';",
    "import { errorBody, handleError, validationResponse } from './errors.ts';",
    ...imports,
    '',
    'export const TITLE = ' + jsString(spec.productName) + ';',
    '',
    'export const createApp = (db: Database) => {',
    '  const app = new OpenAPIHono({',
    '    defaultHook: (result, c) => {',
    '      if (!result.success) return validationResponse(result.error, c);',
    '      return undefined;',
    '    },',
    '  });',
    "  app.use('/api/*', bodyLimit({",
    '    maxSize: 64 * 1024,',
    "    onError: (c) => c.json(errorBody('MALFORMED_REQUEST', 'The request body is larger than 64 KiB.'), 400),",
    '  }));',
    '',
    '  const HealthBody = z.object({ status: z.string(), database: z.string() }).openapi("Health");',
    '  const healthRoute = createRoute({',
    "    method: 'get',",
    "    path: '/api/health',",
    '    responses: {',
    '      200: { description: "The API and the database answer", content: { "application/json": { schema: HealthBody } } },',
    '      503: { description: "The database cannot answer", content: { "application/json": { schema: HealthBody } } },',
    '    },',
    '  });',
    '  app.openapi(healthRoute, async (c) => {',
    '    try {',
    "      await db.execute(sql.raw('select 1'));",
    "      return c.json({ status: 'ok', database: 'ok' }, 200);",
    '    } catch {',
    "      return c.json({ status: 'unavailable', database: 'unavailable' }, 503);",
    '    }',
    '  });',
    '',
    ...registrations.map((name) => '  ' + name + '(app, db);'),
    '',
    "  app.doc31('/api/openapi.json', { openapi: '3.1.0', info: { title: TITLE, version: '1.0.0' } });",
    '  app.onError(handleError);',
    "  app.notFound((c) => c.json(errorBody('NOT_FOUND', 'No such API route.'), 404));",
    '  return app;',
    '};',
    '',
  ].join('\n');
};

/** With accounts, one guard runs before every route, the ones added later included. */
const appTs = (spec: ImplementationSpecV1, model: SystemDataModel): string => {
  const source = openAppTs(spec, model);
  if (model.access === undefined) return source;
  return (
    [
      [
        "import type { Database } from './db.ts';\n",
        "import { readAuthConfig } from './auth/config.ts';\nimport { guard, type AppEnv } from './auth/guard.ts';\nimport { registerAuth } from './auth/routes.ts';\nimport type { Database } from './db.ts';\n",
      ],
      [
        '  const app = new OpenAPIHono({\n',
        '  const config = readAuthConfig();\n  const app = new OpenAPIHono<AppEnv>({\n',
      ],
      [
        "64 KiB.'), 400),\n  }));\n",
        "64 KiB.'), 400),\n  }));\n  app.use('/api/*', guard(db, config));\n",
      ],
      ['    }\n  });\n\n', '    }\n  });\n\n  registerAuth(app, db, config);\n'],
    ] as const
  ).reduce((text, [from, to]) => swap(text, from, to), source);
};

const readme = (spec: ImplementationSpecV1): string => {
  const endpointRows = spec.endpoints.map(
    (endpoint) =>
      '| `' +
      endpoint.method +
      '` | `' +
      endpoint.path +
      '` | ' +
      String(endpoint.successStatus) +
      ' | ' +
      endpoint.errorStatuses.join(', ') +
      ' |',
  );
  return [
    '# ' + spec.productName,
    '',
    'A generated full-stack product: one Node 24 process serves the API and the built UI on one port.',
    'Data lives in an embedded PGlite database, or in PostgreSQL when `DATABASE_URL` is set.',
    '',
    '## Requirements',
    '',
    '- Node.js 24 or later',
    '- pnpm 9.15.4 (the `packageManager` field pins it)',
    '',
    '## Setup',
    '',
    '```sh',
    'pnpm install --frozen-lockfile',
    '```',
    '',
    '## Commands',
    '',
    '| Command | What it does |',
    '| --- | --- |',
    '| `pnpm dev` | API and UI with Vite on one port |',
    '| `pnpm build` | Typecheck, then build the UI into `dist/` |',
    '| `pnpm start` | Run the production server (run `pnpm build` first) |',
    '| `pnpm migrate` | Apply pending database migrations and exit |',
    '| `pnpm seed` | Migrate, then insert synthetic rows into empty tables |',
    '| `pnpm typecheck` | TypeScript check of server and client |',
    '| `pnpm test` | Run the test suite with Vitest |',
    '',
    '## Configuration',
    '',
    'Copy `.env.example` to `.env` and set the variables you need. Node does not read `.env` by itself:',
    'export the variables in your shell or pass them on the command line.',
    '',
    '| Variable | Default | Meaning |',
    '| --- | --- | --- |',
    '| `PORT` | `3000` | The single HTTP port |',
    '| `HOST` | `127.0.0.1` | Bind address |',
    '| `DATA_DIR` | `./data` | PGlite database directory, created if missing |',
    '| `DATABASE_URL` | unset | When set, use this PostgreSQL server instead of PGlite |',
    '',
    'Example: `PORT=8080 pnpm start`, or `DATABASE_URL=postgres://... pnpm start`.',
    '',
    '## API',
    '',
    'The OpenAPI 3.1 document is served at `GET /api/openapi.json`. Errors always use the envelope',
    '`{"error":{"code","message","fields"?}}`, where `fields` maps a field name to one message.',
    '',
    '| Method | Path | Success | Error statuses |',
    '| --- | --- | --- | --- |',
    ...endpointRows,
    '',
    'Also `GET /api/health`, which answers `200` when the database responds and `503` when it does not.',
    '',
    ...(spec.dataModel.access === undefined ? [] : accessReadme(spec, spec.dataModel.access)),
    '## Data',
    '',
    ...model(spec).map((line) => line),
    '',
    '## Limits',
    '',
    'PGlite is one exclusive connection in one process. It proves schema, constraints, migrations and',
    'durability for a single-process app; it does not prove production concurrency. Run the same routes with',
    '`DATABASE_URL` against a PostgreSQL server to check concurrency.',
    '',
    ...(spec.dataModel.access === undefined
      ? [
          'There is no sign-in, no roles and no separation between users: anyone who can reach the port can read',
          'and change all data. It listens on `127.0.0.1` unless `HOST` is changed. Do not put it on a shared',
          'network, or store personal data in it, without adding access control first.',
        ]
      : ACCESS_LIMITS_README),
    '',
    String(spec.gaps.length) +
      ' approved items are not implemented, or not shown to be implemented, by this',
    'generation; see `docs/requirements.md` and `docs/traceability.md`.',
    '',
  ].join('\n');
};

const model = (spec: ImplementationSpecV1): string[] =>
  spec.dataModel.entities.length === 0
    ? ['This product stores no data.']
    : spec.dataModel.entities.map(
        (entity) => '- `' + entity.plural + '`: ' + entity.label + '. ' + entity.description,
      );

/**
 * The server half of the full-stack profile: a deterministic set of files that, with the
 * client files, forms one runnable product. Every user string reaches the output through
 * a JSON or SQL literal from naming.ts.
 */
export const generateServerFiles = (spec: ImplementationSpecV1): readonly GeneratedFile[] => {
  const model = spec.dataModel;
  const access = model.access;
  const files: GeneratedFile[] = [
    { path: 'package.json', content: packageJson(spec) },
    { path: 'pnpm-lock.yaml', content: PNPM_LOCKFILE },
    { path: 'tsconfig.json', content: TSCONFIG },
    { path: 'vite.config.ts', content: VITE_CONFIG_TS },
    { path: '.gitignore', content: GITIGNORE },
    {
      path: '.env.example',
      content: access === undefined ? ENV_EXAMPLE : ENV_EXAMPLE + ACCESS_ENV_EXAMPLE,
    },
    { path: 'README.md', content: readme(spec) },
    { path: 'drizzle/0000_init.sql', content: migrationSql(model) },
    { path: 'drizzle/meta/_journal.json', content: migrationJournal() },
    { path: 'server/index.ts', content: access === undefined ? INDEX_TS : accessIndex(INDEX_TS) },
    { path: 'server/dev.ts', content: DEV_TS },
    { path: 'server/app.ts', content: appTs(spec, model) },
    { path: 'server/db.ts', content: DB_TS },
    { path: 'server/migrate.ts', content: MIGRATE_TS },
    { path: 'server/seed.ts', content: seedTs(model) },
    { path: 'server/schema.ts', content: schemaTs(model) },
    {
      path: 'server/errors.ts',
      content: access === undefined ? ERRORS_TS : accessErrors(ERRORS_TS),
    },
    { path: 'server/values.ts', content: VALUES_TS },
    { path: 'server/static.ts', content: STATIC_TS },
    ...model.entities.map((entity) => ({
      path: 'server/routes/' + entity.plural + '.ts',
      content: routeFileTs(entity, model),
    })),
    ...(access === undefined ? [] : accessServerFiles(model, access, spec.projectId)),
    ...generateDocs(spec),
  ];
  return files.sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
};
