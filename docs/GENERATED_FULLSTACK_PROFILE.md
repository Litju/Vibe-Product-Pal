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
  `total` counts every row that matches the filters, not only those of the page.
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

`fields` maps a field name to one message. Unknown body fields are a `422`. So is required text of
only spaces; other text is stored with the spaces it came with. Text with a NUL character, which
PostgreSQL cannot store, is a `422` without `fields`. An app on another database may keep it instead,
exactly as it was sent.

On a PostgreSQL server, a delete and a change of a row that points at the deleted one can wait for
each other. The database then undoes one of the two, and the server runs it again, three times at
most. After that it answers `409`, and the person can try again.

Invariants are enforced on the server for create **and** update, against the
merged row. `no-overlap` runs inside a transaction that first takes
`LOCK TABLE ... IN SHARE ROW EXCLUSIVE MODE`, so it also holds on a real
multi-connection PostgreSQL server.

## Business rules

A rule of the data model is enforced by the server on every create, update and delete, tested by the
generated suite and checked from outside. These kinds exist:

| Kind              | Holds                                                                             | Refused with |
| ----------------- | --------------------------------------------------------------------------------- | ------------ |
| `unique-together` | No two rows share these fields                                                    | 409          |
| `ordered`         | `left` comes before `right`                                                       | 422          |
| `no-overlap`      | Ranges with the same scope do not overlap                                         | 409          |
| `transitions`     | An enum moves only along these steps                                              | 409          |
| `required-when`   | An optional field is filled in while an enum holds one of these values            | 422          |
| `locked-when`     | While an enum holds one of these values, nothing else changes, and no one deletes | 409          |
| `limit`           | At most `max` rows with the same scope, counted under a table lock                | 409          |

Fields left empty count as one value. Three open loans without a branch are three loans of the same
group, and two rows that both leave the same `unique-together` field empty share it. Blank text says
no more than nothing: the server stores it as `null` in an optional text field that a
`unique-together` rule or the scope of a `limit` or `no-overlap` rule names, so `""`, `" "`, `null` and
a field left out are the same there. An app may refuse blank text there with `422` instead, but may
not count it as another value. The database does its part with `UNIQUE NULLS NOT DISTINCT`,
which needs PostgreSQL 15 or newer. Any other optional text is stored as it was sent.

A new row starts at the `initial` state of a `transitions` rule. Adding one in any other state is a
`409`, like a change the rule does not allow.

A `no-overlap` range has to end after it starts. When no `ordered` rule says so, the rule itself
answers `422` and names the end field.

Seed rows go into the database directly, so a new data model is refused when one of its rows breaks a
rule of the same model. The message names the row and the rule. `locked-when` is the one kind that
seed rows cannot break, and for `transitions` the state only has to be one a row can get to. A model
that was saved before this check still opens (`packages/domain/src/seed-rules.ts`).

A new data model is also refused when no row could keep its rules, such as two `ordered` rules in
opposite directions or limits that leave no number in between.

System rules, constraints and failure modes are prose. Each may name what enforces it in
`enforcedBy`: rules of the data model as `entity.rule_id`, or `access`. A name the model does not
have is refused. Prose that names nothing stays an `ImplementationGap`, so a person sees that it is
not enforced.

A state model needs no such name. It counts as built when an entity has a `transitions` rule with the
same state names, the same start and the same changes. Any difference is reported as a gap. Control
flows are not generated and are always a gap.

## Generator entry points

All live in `packages/domain/src/fullstack/`, are pure and deterministic, and
return `readonly GeneratedFile[]`:

- `generateServerFiles(spec)` — `server/**`, `drizzle/**`, root config, lockfile, docs.
- `generateClientFiles(spec, design)` — `src/**`, `index.html`.
- `generateTestFiles(spec)` — `tests/**`.

The generated tests number their sample values. Some plans need more than that, for example whole
numbers that must be in order, an end declared before its start, a rule over a few combinations, or an
entity without one of the five operations. Those get helpers that look for values that keep every rule
next to the rows already there (`packages/domain/src/fullstack/sample-rows.ts`). A row that the API
cannot add or read is then added to or read from the test database. Which helpers a plan gets is
decided from the plan alone, so other plans keep the same bytes.

## Limits stated plainly

PGlite is one exclusive connection. It proves schema, constraints, migrations and
durability for a single-process app. It does not prove production concurrency;
that is qualified separately by running the same repository with `DATABASE_URL`
against a disposable PostgreSQL server.

## Accounts, roles and organizations

Only an app whose data model has an `access` contract gets these. Without one, the app has no
sign-in: anyone who can open it can read and change everything. What such an app runs with
`pnpm start` is recorded file by file in `packages/domain/tests/fullstack-unchanged.test.ts`. Since
the contract exists, only these were changed on purpose: its tests (`tests/api.test.ts`,
`tests/persistence.test.ts`), its development server (`server/dev.ts`), and `server/errors.ts` with the
route files, which refuse blank required text and text the database cannot store, and run a change
again that the database undid.

### The contract

`SystemDataModel.access` (`packages/domain/src/system-access.ts`):

- `roles`: 2 to 8, with `admin` and `member`.
- `entities`: exactly one rule for each entity. `allow` names the roles for every operation the
  entity declares. `admin` is in every list.
- `ownRows`: roles that may read, change or delete only rows they created.
- `guards`: enum values that only some roles may set. A row that holds one is theirs to change or
  delete, so an approved claim cannot be edited by the person who sent it.
- `brainstormRefs`: the decisions the rules answer.

The parser refuses rules that reach around each other: a role that must choose a row it cannot
see, or a cascading delete of rows the role may not delete.

A child entity can undo a rule of its parent. `newAccessProblem` finds that in a contract that is
being proposed, and says what to add or remove:

- A role that sees only its own claims may not list, read, change or delete every receipt of any
  claim. The child needs `ownRows` too.
- A role that a guard keeps from changing an approved claim may not change or delete the receipts
  that belong to it, which are those deleted with it (`onDelete: cascade`). A row that only names
  the other one stays open. The role may still add one: the contract has no rule for adding to a row that is
  closed, so say so to the person who approves the rules when that matters.

A project that was saved before this check still opens, because reading a model does not ask for it.

### What is generated

| Part                    | Files                                               |
| ----------------------- | --------------------------------------------------- |
| Accounts and sessions   | `server/auth/{routes,sessions,passwords,limits}.ts` |
| The guard and its rules | `server/auth/{guard,policy}.ts`                     |
| Settings and tables     | `server/auth/{config,tables}.ts`                    |
| Screens                 | `src/auth/*`, under the reserved address `/auth/`   |

- `users`, `organizations` and `memberships` are separate tables. A unique constraint on
  `memberships.user_id` keeps an account in one organization.
- `POST /api/auth/register` creates organization, administrator, membership and session in one
  transaction. Everyone else joins with an invitation link that an administrator copies. A link is
  for one email, expires, can be cancelled and is taken by one conditional `UPDATE`. A new link for
  the same email cancels the one before. Removing or demoting an administrator cancels the links they
  made.
- Every entity table has `organization_id NOT NULL` and `created_by`. Foreign keys, unique rules and
  the no-overlap check include the organization. A row of another organization answers `404`.
- `guard.ts` runs before every `/api` route. Only health, OpenAPI, `GET /api/auth/session`,
  register, sign-in and the two invitation-link routes are public. A route without a line in
  `policy.ts` is refused, also for an administrator.
- Changes to members and invitations lock the organization row and read the role again, so two
  administrators cannot remove each other at once.

Passwords use Node's `scrypt` with N=2^15, r=8, p=3, one of the sets OWASP lists, at 32 MiB for each
hash and at most two at a time. `crypto.argon2` exists only since Node 24.7 and is not marked stable,
while the profile promises Node 24. The parameters are stored with each hash.

Attempts are counted in the database before they are made:

| Counted                                           | Limit | Window     |
| ------------------------------------------------- | ----- | ---------- |
| Wrong passwords from one address                  | 100   | 15 minutes |
| Wrong passwords for one account from one address  | 10    | 15 minutes |
| Wrong passwords for one account from anywhere     | 50    | 15 minutes |
| Wrong current passwords when someone changes it   | 10    | 15 minutes |
| Invitation links that do not work, by one address | 60    | 15 minutes |
| Sign-ups of organizations from one address        | 30    | 60 minutes |

The first three are asked in this order, and a refused attempt is counted no further. So one address
is refused after 10 and cannot use up the 50 of an account. Five addresses together can, for up to 15
minutes.

An unexpected error answers `500` with the usual envelope. Its cause is only in the server's log.

### More statuses

| Status | `code`                                             | Cause                                      |
| ------ | -------------------------------------------------- | ------------------------------------------ |
| 401    | `UNAUTHENTICATED`, `INVALID_CREDENTIALS`           | No session, or a wrong email or password   |
| 403    | `FORBIDDEN`, `FORBIDDEN_ORIGIN`, `NO_ORGANIZATION` | Role, another site, or a removed member    |
| 404    | `INVITATION_INVALID`                               | Unknown, used, cancelled and expired links |
| 415    | `UNSUPPORTED_MEDIA_TYPE`                           | A `POST` or `PATCH` that is not JSON       |
| 429    | `RATE_LIMITED`                                     | Too many attempts, with `Retry-After`      |

### Cookies, origins and previews

| Variable               | Default  | Meaning                                              |
| ---------------------- | -------- | ---------------------------------------------------- |
| `APP_ORIGIN`           | unset    | The one origin that may send changes                 |
| `TRUSTED_PROXIES`      | `0`      | Proxies believed about `X-Forwarded-For` and `-Host` |
| `SESSION_COOKIE`       | unset    | `embedded` for an app inside a frame of another site |
| `SESSION_IDLE_SECONDS` | `28800`  | Idle expiry                                          |
| `SESSION_MAX_SECONDS`  | `604800` | Absolute expiry                                      |
| `INVITATION_SECONDS`   | `259200` | Life of an invitation                                |

Every state-changing request must carry an `Origin` that is `APP_ORIGIN` or, when that is unset,
names the host of the request over https, or over http on `localhost` or a `127.` address. Over plain
http from another computer, nobody can sign in until `APP_ORIGIN` says that this is wanted. `Sec-Fetch-Site`, when sent, must be `same-origin`. A missing `Origin`
is refused.

- **https**: `__Host-` cookie, `Secure; HttpOnly; SameSite=Strict; Path=/`. Without `APP_ORIGIN`, the
  `Origin` of the sign-in tells the app that the page is on https. It affects only that person's cookie.
- **http on your own computer**: the same without `Secure` and the prefix.
- **A preview in a frame**: the app runs on its own origin inside a page of another site, so browsers
  withhold a `SameSite=Strict` cookie. `SESSION_COOKIE=embedded` changes it to `SameSite=None; Secure;
Partitioned`. The browser then keeps one cookie for each embedding site, so a third site that frames
  the app gets no session. The origin check stays the same: the app's own page is the only same-origin
  sender. The frame needs `allow-same-origin`; without it the origin is `null` and changes are refused.
  When a browser drops the cookie, the app says so and asks to be opened in its own tab.

The Vercel Sandbox adapter sets `APP_ORIGIN` to the address of the preview and `SESSION_COOKIE=embedded`.
The adapters on a computer set neither: a preview on `127.0.0.1` inside a page on `127.0.0.1` works without
them, because browsers ignore the port when they compare sites. With the page on `localhost` it does not.
Chrome also accepts the embedded cookie from `http://127.0.0.1`.

The app starts on any `HOST` without `APP_ORIGIN` and only warns. In a container it has to listen on
`0.0.0.0` and cannot know the port it is published on, so the previews and checks on a computer, and
the checks in the Vercel Sandbox, start it that way. They open it on `127.0.0.1` or over https, which
is what the rule above allows.

### The development server

`pnpm dev` is for one's own computer. Vite would send any file of the repository to whoever reaches
the port, the PGlite database included. So `server/dev.ts` hands Vite only addresses of `src/`,
`public/`, `node_modules/` and Vite's own modules, never a path inside `DATA_DIR`, and answers `404`
for every other file. `/@fs/` is refused, so packages must be installed inside the folder. Vite's
socket for reloading reads no files either. This holds for apps without accounts too.

### Not supported

Email verification, password recovery by email, OAuth or other outside sign-in, a second factor, one
account in several organizations, and an audit log. An address is never called verified.

An access gap disappears only when the contract traces to the decision and has the kind of rule it
asks for. A decision that asks for something in the list above keeps a gap. Whether the roles are the
ones the decision meant is for the person who approves the rules: the Plan shows them in words.

An existing database does not gain accounts. The generated migration creates everything at once, so an
app that adds `access` later needs a new database.
