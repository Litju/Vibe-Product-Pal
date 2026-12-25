/**
 * Fixed runtime files of the generated full-stack profile. These do not depend on the
 * model; the model-shaped files (schema, migration, routes, seed, app) live in
 * server-sql.ts, server-routes.ts and server.ts.
 *
 * Generated code never contains a backtick or a template interpolation: every value that
 * reaches it is a JSON or SQL literal produced by naming.ts.
 */

export const ERRORS_TS = `import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from '@hono/zod-openapi';
import type { ZodError } from 'zod';
import { constraintFields, constraintMessages } from './schema.ts';

export type FieldErrors = Record<string, string>;
export type ErrorStatus = 400 | 404 | 409 | 422 | 500 | 503;

export class ApiError extends Error {
  readonly status: ErrorStatus;
  readonly code: string;
  readonly fields: FieldErrors | undefined;

  constructor(status: ErrorStatus, code: string, message: string, fields?: FieldErrors) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export const ErrorEnvelope = z
  .object({
    error: z.object({
      code: z.string(),
      message: z.string(),
      fields: z.record(z.string(), z.string()).optional(),
    }),
  })
  .openapi('ErrorEnvelope');

export const errorBody = (code: string, message: string, fields?: FieldErrors) =>
  fields === undefined || Object.keys(fields).length === 0
    ? { error: { code, message } }
    : { error: { code, message, fields } };

export const notFound = (entity: string): ApiError =>
  new ApiError(404, 'NOT_FOUND', entity + ' was not found.');

/** A path id that is not a positive 32-bit integer can never name a row, so it is a 404. */
export const parseId = (raw: string, entity: string): number => {
  if (!/^[1-9][0-9]{0,9}$/u.test(raw)) throw notFound(entity);
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id > 2147483647) throw notFound(entity);
  return id;
};

interface DatabaseFault {
  readonly code: string;
  readonly constraint: string;
}

const constraintOf = (candidate: { readonly constraint?: unknown; readonly message?: unknown }): string => {
  if (typeof candidate.constraint === 'string') return candidate.constraint;
  const match = typeof candidate.message === 'string' ? /constraint "([^"]+)"/u.exec(candidate.message) : null;
  return match?.[1] ?? '';
};

/** Drizzle wraps driver errors, so the SQLSTATE lives on error.cause; walk the chain. */
const databaseFault = (error: unknown): DatabaseFault | null => {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    const candidate = current as { code?: unknown; constraint?: unknown; message?: unknown; cause?: unknown };
    if (typeof candidate.code === 'string' && /^[0-9A-Z]{5}$/u.test(candidate.code))
      return { code: candidate.code, constraint: constraintOf(candidate) };
    current = candidate.cause;
  }
  return null;
};

/** The database ends one of two requests that wait for each other and undoes it, so it can run again. */
export const retried = async <T>(work: () => PromiseLike<T>): Promise<T> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      if (attempt === 3 || !['40P01', '40001'].includes(databaseFault(error)?.code ?? '')) throw error;
    }
  }
};

const fieldMessages = (constraint: string, message: string): FieldErrors => {
  const fields: FieldErrors = {};
  for (const name of constraintFields[constraint] ?? []) fields[name] = message;
  return fields;
};

/** Maps a database constraint failure to the API error the contract promises. */
export const databaseError = (error: unknown, method: string): ApiError | null => {
  const fault = databaseFault(error);
  if (fault === null) return null;
  const rule = constraintMessages[fault.constraint];
  switch (fault.code) {
    case '23505':
      return new ApiError(409, 'CONFLICT', rule ?? 'A row with the same value already exists.', fieldMessages(fault.constraint, rule ?? 'must be unique'));
    case '23001': // restrict_violation: ON DELETE RESTRICT reports this code, not 23503.
    case '23503':
      return method === 'DELETE'
        ? new ApiError(409, 'CONFLICT', 'The row is still referenced by another row.')
        : new ApiError(422, 'VALIDATION_FAILED', 'A referenced row does not exist.', fieldMessages(fault.constraint, 'must reference an existing row'));
    case '23514':
      return new ApiError(422, 'VALIDATION_FAILED', rule ?? 'A value breaks a business rule.', fieldMessages(fault.constraint, rule ?? 'breaks a business rule'));
    case '23502':
      return new ApiError(422, 'VALIDATION_FAILED', 'A required value is missing.', fieldMessages(fault.constraint, 'is required'));
    case '40P01':
    case '40001':
      return new ApiError(409, 'CONFLICT', 'Someone else changed this at the same time. Try again.');
    case '22021':
      return new ApiError(422, 'VALIDATION_FAILED', 'Text contains a character that cannot be stored.');
    case '22001':
    case '22003':
    case '22007':
    case '22008':
    case '22P02':
      return new ApiError(422, 'VALIDATION_FAILED', 'A value has the wrong type or size.');
    default:
      return null;
  }
};

export const validationFields = (error: ZodError): FieldErrors => {
  const fields: FieldErrors = {};
  for (const issue of error.issues) {
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) fields[key] = 'is not a field of this resource';
      continue;
    }
    const key = issue.path.length > 0 ? String(issue.path[issue.path.length - 1]) : 'body';
    if (fields[key] === undefined) fields[key] = issue.message;
  }
  return fields;
};

export const validationResponse = (error: ZodError, c: Context) =>
  c.json(errorBody('VALIDATION_FAILED', 'Some fields are invalid.', validationFields(error)), 422);

export const handleError = (error: Error, c: Context) => {
  if (error instanceof ApiError)
    return c.json(errorBody(error.code, error.message, error.fields), error.status);
  if (error instanceof HTTPException && error.status === 400)
    return c.json(errorBody('MALFORMED_REQUEST', 'The request body is not valid JSON.'), 400);
  const mapped = databaseError(error, c.req.method);
  if (mapped !== null) return c.json(errorBody(mapped.code, mapped.message, mapped.fields), mapped.status);
  console.error(error);
  return c.json(errorBody('INTERNAL_ERROR', 'Unexpected server error.'), 500);
};
`;

export const VALUES_TS = `/** Value helpers shared by the routes. Dates are YYYY-MM-DD, datetimes are ISO 8601 with a zone. */

export const isCalendarDate = (value: string): boolean => {
  if (!/^\\d{4}-\\d{2}-\\d{2}$/u.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};

const orderKey = (value: unknown): number | string => (value instanceof Date ? value.getTime() : (value as number | string));

/** True when left sorts strictly before right. Used for dates, datetimes and numbers of one type. */
export const before = (left: unknown, right: unknown): boolean =>
  (orderKey(left) as number) < (orderKey(right) as number);
`;

export const DB_TS = `import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import { drizzle as drizzlePostgres } from 'drizzle-orm/node-postgres';
import { migrate as migratePostgres } from 'drizzle-orm/node-postgres/migrator';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import pg from 'pg';
import * as schema from './schema.ts';

export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface OpenedDatabase {
  readonly kind: 'pglite' | 'postgres';
  readonly db: Database;
  readonly migrate: () => Promise<void>;
  readonly close: () => Promise<void>;
}

const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));

/** DATABASE_URL selects a PostgreSQL server; otherwise an embedded PGlite database in DATA_DIR. */
export const openDatabase = async (): Promise<OpenedDatabase> => {
  const url = process.env.DATABASE_URL;
  if (url !== undefined && url.trim() !== '') {
    const pool = new pg.Pool({ connectionString: url, max: 10 });
    const db = drizzlePostgres(pool, { schema });
    return {
      kind: 'postgres',
      db,
      migrate: () => migratePostgres(db, { migrationsFolder }),
      close: () => pool.end(),
    };
  }
  const dataDir = resolve(process.env.DATA_DIR ?? './data');
  mkdirSync(dataDir, { recursive: true });
  const client = new PGlite(dataDir);
  await client.waitReady;
  const db = drizzlePglite(client, { schema });
  return {
    kind: 'pglite',
    db,
    migrate: () => migratePglite(db, { migrationsFolder }),
    close: () => client.close(),
  };
};
`;

export const MIGRATE_TS = `import { fileURLToPath } from 'node:url';
import { openDatabase, type OpenedDatabase } from './db.ts';

/** Applies pending migrations. Drizzle records each one, so a restart applies nothing twice. */
export const runMigrations = async (opened: OpenedDatabase): Promise<void> => {
  await opened.migrate();
};

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const opened = await openDatabase();
  try {
    await runMigrations(opened);
    console.log('Migrations are up to date (' + opened.kind + ').');
  } finally {
    await opened.close();
  }
}
`;

export const STATIC_TS = `import { readFileSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const plain = (message: string, status: number): Response =>
  new Response(message, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });

/** Every file of the built UI by its URL path. Links and special files are left out. */
const readBuild = (directory: string, prefix = ''): Map<string, Uint8Array<ArrayBuffer>> => {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    const path = prefix + '/' + entry.name;
    if (entry.isDirectory())
      for (const [name, body] of readBuild(join(directory, entry.name), path)) files.set(name, body);
    else if (entry.isFile()) files.set(path, new Uint8Array(readFileSync(join(directory, entry.name))));
  }
  return files;
};

/**
 * Serves the UI as it was built when the server started. A later build empties and refills
 * dist, so reading it per request would hand out a page whose scripts are gone; restart the
 * server to serve a new build. An extensionless path gets index.html so client routes work
 * on reload. A missing path with an extension is a 404, and callers route every /api path to
 * the API before this runs.
 */
export const createWebHandler = (distDir: string) => {
  const files = readBuild(distDir);
  if (!files.has('/index.html')) console.warn('No built UI was found. Run the build, then start the server again.');
  return async (request: Request): Promise<Response | null> => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return null;
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(request.url).pathname);
    } catch {
      return plain('Bad request', 400);
    }
    if (!files.has('/index.html')) return plain('The UI has not been built. Run the build, then start the server again.', 503);
    const target = files.has(pathname) ? pathname : extname(pathname) === '' ? '/index.html' : null;
    const body = target === null ? undefined : files.get(target);
    if (target === null || body === undefined) return plain('Not found', 404);
    return new Response(request.method === 'HEAD' ? null : body, {
      headers: {
        'content-type': CONTENT_TYPES[extname(target)] ?? 'application/octet-stream',
        'x-content-type-options': 'nosniff',
        ...(target === '/index.html' ? { 'cache-control': 'no-cache' } : {}),
      },
    });
  };
};
`;

export const INDEX_TS = `import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { openDatabase } from './db.ts';
import { runMigrations } from './migrate.ts';
import { createWebHandler } from './static.ts';

const parsePort = (raw: string | undefined): number => {
  const port = raw === undefined || raw.trim() === '' ? 3000 : Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer from 1 to 65535.');
  return port;
};

const host = process.env.HOST ?? '127.0.0.1';
const port = parsePort(process.env.PORT);
const opened = await openDatabase();
await runMigrations(opened);
const app = createApp(opened.db);
const web = createWebHandler(fileURLToPath(new URL('../dist', import.meta.url)));

const handler = async (request: Request): Promise<Response> => {
  const pathname = new URL(request.url).pathname;
  if (pathname === '/api' || pathname.startsWith('/api/')) return app.fetch(request);
  return (await web(request)) ?? app.fetch(request);
};

const server = serve({ fetch: handler, port, hostname: host }, (info) => {
  console.log('Listening on http://' + host + ':' + String(info.port) + ' (' + opened.kind + ' database)');
});

let closing = false;
const shutdown = (signal: string): void => {
  if (closing) return;
  closing = true;
  console.log(signal + ' received; closing the server and the database.');
  server.close(() => {
    void opened.close().finally(() => process.exit(0));
  });
  (server as { closeAllConnections?: () => void }).closeAllConnections?.();
};
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
`;

export const DEV_TS = `import { realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { getRequestListener } from '@hono/node-server';
import { createServer as createViteServer } from 'vite';
import { createApp } from './app.ts';
import { openDatabase } from './db.ts';
import { runMigrations } from './migrate.ts';

const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 3000);
const root = process.cwd();
const opened = await openDatabase();
await runMigrations(opened);
const apiListener = getRequestListener(createApp(opened.db).fetch);

/** The folders the page is made of. Vite would send every other file of this folder as well. */
const PAGE_FOLDERS = ['src', 'public', 'node_modules'].map((name) => join(root, name));
const real = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};
const dataDir = real(resolve(process.env.DATA_DIR ?? './data'));
const isInside = (folder: string, path: string): boolean => path === folder || path.startsWith(folder + sep);
const isFile = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

/**
 * The address Vite may answer, or null. The database, the server and everything else in this
 * folder stay out of reach, whatever the address asks for in its query or however it is encoded.
 */
const pageAddress = (url: string): string | null => {
  let path: string;
  try {
    path = decodeURIComponent(url.split('?')[0] ?? '');
  } catch {
    return null;
  }
  // Spellings that Vite could read as another file than the one checked here.
  if (!path.startsWith('/') || path.split('/').some((part) => part === '.' || part === '..')) return null;
  if (path.includes('//') || /[%#\\\\\\0]/u.test(path)) return null;
  if (path.startsWith('/@vite/') || path === '/@react-refresh' || path.startsWith('/@id/__x00__')) return url;
  const file = join(root, path);
  if (PAGE_FOLDERS.some((folder) => isInside(folder, file)))
    return isInside(dataDir, real(file)) ? null : url;
  if (path === '/index.html') return url;
  // A file of public/ has its address at the top. Any other path without an extension is a screen.
  if (isFile(join(root, 'public', path))) return isInside(dataDir, real(join(root, 'public', path))) ? null : url;
  return extname(path) !== '' || path.startsWith('/@') || isFile(file) ? null : '/index.html';
};

const httpServer = createServer((request, response) => {
  const path = request.url ?? '/';
  if (path === '/api' || path.startsWith('/api/') || path.startsWith('/api?')) {
    void apiListener(request, response);
    return;
  }
  const address = pageAddress(path);
  const notFound = (): void => {
    response.statusCode = 404;
    response.end('Not found');
  };
  if (address === null) return notFound();
  request.url = address;
  vite.middlewares(request, response, notFound);
});
const vite = await createViteServer({
  root,
  appType: 'spa',
  server: {
    middlewareMode: true,
    hmr: { server: httpServer },
    fs: { strict: true, allow: [...PAGE_FOLDERS, join(root, 'index.html')] },
  },
  plugins: [
    {
      name: 'no-files-over-the-socket',
      // Reloading needs only messages to the page. Vite also answers requests for any file there.
      configureServer: (server) => {
        server.environments.client.fetchModule = () => Promise.reject(new Error('Not available.'));
      },
    },
  ],
});

httpServer.listen(port, host, () => {
  console.log('Development server on http://' + host + ':' + String(port) + ' (API and UI on one port).');
});
const shutdown = (): void => {
  httpServer.close(() => {
    void vite.close().then(() => opened.close()).finally(() => process.exit(0));
  });
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
`;

export const VITE_CONFIG_TS = `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
});
`;

export const GITIGNORE = `node_modules
dist
data
.env
*.log
`;

export const ENV_EXAMPLE = `# Single HTTP port and bind address for the API and the UI.
PORT=3000
HOST=127.0.0.1

# Directory for the embedded PGlite database. Created when missing.
DATA_DIR=./data

# Uncomment to use a PostgreSQL server instead of PGlite. Replace the placeholders.
# DATABASE_URL=postgres://localhost:5432/app
`;
