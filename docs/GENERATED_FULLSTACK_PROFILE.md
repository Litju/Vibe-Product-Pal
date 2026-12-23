# Generated full-stack profile: `fullstack-hono-pglite.v1`

This is the contract every generator, sandbox adapter and acceptance check in
this repository relies on. The types live in `packages/domain/src/implementation-spec.ts`
and `packages/domain/src/system-data-model.ts`.

## When it applies

The Product arena uses this profile when the accepted System architecture carries
a `dataModel` with at least one entity. Otherwise it keeps the existing
frontend-only profile, so projects made before this profile are unaffected.

## Runtime

One Node 24 process serves the API and the built UI on one port. TypeScript runs
directly under Node's type stripping: server files use only erasable syntax and
import each other with explicit `.ts` extensions.

| Variable       | Default     | Meaning                                                |
| -------------- | ----------- | ------------------------------------------------------ |
| `PORT`         | `3000`      | The single HTTP port                                   |
| `HOST`         | `127.0.0.1` | Bind address                                           |
| `DATA_DIR`     | `./data`    | PGlite database directory, created if missing          |
| `DATABASE_URL` | unset       | When set, use this PostgreSQL server instead of PGlite |

## Layout

```
package.json  pnpm-lock.yaml  tsconfig.json  vite.config.ts  index.html
.gitignore  .env.example  README.md
drizzle/0000_init.sql  drizzle/meta/_journal.json
server/index.ts      process entry: migrate, listen, graceful shutdown
server/dev.ts        same API plus Vite middleware, one port
server/app.ts        export const createApp = (db: Database) => OpenAPIHono
server/db.ts         export openDatabase(): Promise<{ db, close }>
server/migrate.ts    CLI and export const runMigrations
server/seed.ts       CLI; idempotent synthetic rows
server/schema.ts     Drizzle tables
server/errors.ts     error envelope and database error mapping
server/routes/<plural>.ts
src/main.tsx  src/App.tsx  src/styles.css
src/api.ts           typed fetch client, the only place that calls fetch
src/screens/<Screen>.tsx
tests/api.test.ts    HTTP contract tests through createApp
tests/persistence.test.ts
docs/requirements.md docs/architecture.md docs/traceability.md
```

`package.json` carries `"vpp": { "profile": "fullstack-hono-pglite.v1" }`.
Scripts: `dev`, `build` (`tsc --noEmit && vite build`), `start`
(`node server/index.ts`), `migrate`, `seed`, `typecheck`, `test` (`node tests/run.ts`,
which runs Vitest and fails unless every test file finished and reported).

## HTTP contract

- `GET /api/health` → `200 {"status":"ok","database":"ok"}`; `503` when the database cannot answer.
- `GET /api/openapi.json` → OpenAPI 3.1 document covering every endpoint.
- `GET /api/<plural>?limit=&offset=&<field>=` → `200 {"items":[...],"total":n}`.
  `limit` defaults to 50, at most 200. Enum, reference and boolean fields filter by equality.
- `GET /api/<plural>/{id}` → `200` row.
- `POST /api/<plural>` → `201` row.
- `PATCH /api/<plural>/{id}` → `200` row; accepts any subset of fields.
- `DELETE /api/<plural>/{id}` → `204`.

Rows carry `id` (integer), every declared field by its snake_case name, and
`created_at` / `updated_at` (ISO strings). `date` is `YYYY-MM-DD`; `datetime` is ISO 8601.

Errors always look like `{"error":{"code","message","fields"?}}`:

| Status | `code`              | Cause                                                          |
| ------ | ------------------- | -------------------------------------------------------------- |
| 400    | `MALFORMED_REQUEST` | Body is not JSON                                               |
| 404    | `NOT_FOUND`         | No such row, or unknown `/api` path                            |
| 409    | `CONFLICT`          | Unique, delete-restrict, `no-overlap` or `transitions` failure |
| 422    | `VALIDATION_FAILED` | Field validation, `ordered`, or a reference to a missing row   |

`fields` maps a field name to one message. Unknown body fields are a `422`.

Invariants are enforced on the server for create **and** update, against the
merged row. `no-overlap` runs inside a transaction that first takes
`LOCK TABLE ... IN SHARE ROW EXCLUSIVE MODE`, so it also holds on a real
multi-connection PostgreSQL server.

## Generator entry points

All live in `packages/domain/src/fullstack/`, are pure and deterministic, and
return `readonly GeneratedFile[]`:

- `generateServerFiles(spec)` — `server/**`, `drizzle/**`, root config, lockfile, docs.
- `generateClientFiles(spec, design)` — `src/**`, `index.html`.
- `generateTestFiles(spec)` — `tests/**`.

## Limits stated plainly

PGlite is one exclusive connection. It proves schema, constraints, migrations and
durability for a single-process app. It does not prove production concurrency;
that is qualified separately by running the same repository with `DATABASE_URL`
against a disposable PostgreSQL server.

## Not supported: sign-in, roles and tenants

This profile generates no authentication, no role checks and no separation between
users or tenants. It is **not qualified** for any application that needs them, and no
qualification run may count such an application as a pass.

- An accepted decision that asks for sign-in, roles or private data is reported as an
  `ImplementationGap` that says anyone who can open the app can read and change
  everything (`asksForAccessControl`). An `Auth` component is reported as well.
- The generated README says the same, and the server binds `127.0.0.1` by default.
- Neither reference application asks for access control.
- In the diagnostic benchmark, VPP-BE-001 and VPP-BE-002 check role enforcement and tenant
  isolation as a hard gate, and VPP-FULL-001 and VPP-FULL-002 include that backend stage.
  This profile cannot pass them. VPP-IDEA-001 and VPP-FULL-001 also describe a finance lead
  who approves expenses, without checking that only the lead can.
