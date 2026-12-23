# Verification of generated fullstack repositories

This describes how a generated `fullstack-hono-pglite.v1` repository is checked,
and what a passing result does and does not prove. The contract the generator
must meet is [GENERATED_FULLSTACK_PROFILE.md](GENERATED_FULLSTACK_PROFILE.md).

## Two independent checks

1. **Generated tests** (`packages/domain/src/fullstack/tests*.ts`). The generator
   emits `tests/api.test.ts`, `tests/persistence.test.ts` and `tests/ui.test.tsx`,
   with one test per acceptance predicate. Every test title starts with the
   predicate id in brackets, for example `[p-booking-no-overlap] ...`, so a report
   can trace each predicate to the test that exercised it. The tests run through
   `createApp(db).request(...)` against a fresh PGlite directory per test.
2. **External qualifier** (`scripts/qualify-generated-repository.mjs`). It takes an
   exported folder and treats it as a black box. It copies the folder to a fresh
   temp directory, runs with a scrubbed environment (no `VPP_*`, `DATABASE_URL`,
   `OPENCODE_*` or token variables), installs with `pnpm install --frozen-lockfile
--ignore-scripts`, runs the repository's own checks, then drives the served app
   over HTTP and in headless Chrome. It shares no assertion code with the generated
   tests. Its sample values, status expectations and browser steps are written
   separately.

The qualifier discovers the API from the served `/api/openapi.json` and the spec's
data model. Browser steps find form controls by their visible labels and links by
their text.

## Report model

`packages/domain/src/verification.ts` defines `VerificationReport` with one
`VerificationCheck` per kind: `install`, `typecheck`, `build`, `unit`, `api`,
`persistence`, `ui`, `clean-room`. Each check has a status of `passed`, `failed`,
`not-run`, `unsupported` or `invalid`, plus its command, exit code, duration, the
source and spec fingerprints it was produced against, and a redacted output tail.

- `summarizePredicates(spec, vitestJson)` maps each predicate to `passed`,
  `failed` or `not-covered`. A predicate with no test is never passed. If the test
  file that should carry it failed to load, the predicate is `invalid`. Skipped,
  pending or todo tests do not count.
- `isStale(report, sourceFingerprint, specFingerprint)` is true when either
  fingerprint, at report or check level, no longer matches.
- `verdict(report)` returns `verified` only when every applicable check passed,
  there is at least one check, and every predicate passed. A passing scaffold does
  not make a product verified.

## What the product itself shows

`tests/run.ts` ends by printing which requirement ids a passing test proved. The product
compares that with the plan. **All checks passed** means the scripts succeeded and every
requirement was proved. Otherwise it says how many were, for example "Checks passed · 12 of
14 requirements tested". A run without that line, for example because the test script was
replaced, proves none of them.

The last result of each check is stored with the project: exit code, duration, time, the
fingerprint of the exact source and the fingerprint of the plan. It is shown after a reload,
and only for that same source.

Product Pal can run every check in one call. A check that already passed for byte-identical
source, for example just before that source was saved, is answered with that result and says
it was not run again. **Run checks** pressed by a person always runs them.

## Running the qualifier

```sh
node scripts/qualify-generated-repository.mjs <folder> \
  --spec <spec.json> [--postgres] [--json out.json] [--pnpm <path to pnpm.cjs>]
```

- The folder must not contain `node_modules`, `.git`, `data/` or `.env`, and must
  not contain symlinks. A `.vpp/SHA256SUMS.txt` manifest is verified when present.
- `--spec` accepts a full `ImplementationSpecV1` or a bare `SystemDataModel`.
  Without a spec, only the health, OpenAPI, unknown-path, restart and browser load
  checks run; entity checks are recorded as `not-run`.
- `CHROME_PATH` selects the browser. Otherwise a standard Chrome or Edge install is
  used.
- `--postgres` repeats the API checks against a disposable `postgres:18.7-alpine`
  container named `vpp-qualify-<random>`, on a random loopback port with a
  throwaway password. It also runs a parallel-overlap race: four concurrent
  overlapping bookings must produce exactly one `201` and three `409`. The
  container is removed in a `finally`, and removal is verified.

When the specification still has an access gap, the step `supported-scope` fails.

## Sign-in, roles and tenants

`scripts/qualify/auth.mjs` checks an app whose data model has an `access` contract. It reads the
contract from the specification and works out again what each role may do. It exports:

- `runAuthSteps({ ledger, prefix, base, spec, tag, requires })`: visitors, cookies, uniform sign-in
  errors, session fixation and revocation, forged origins, invitations, members, the last
  administrator, the limit on guesses, every role with every entity, own rows, guards, and a second
  organization that tries to reach the first. It signs up about 20 organizations, and the app allows
  30 from one address in an hour.
- `runAuthLimitSteps({ ..., lifetimes: { idle, max, invitation } })`: expiry, and the limits on signing
  up and on guessing links. It uses the limits up, so give it a server and database of its own, started
  with those lifetimes in seconds.
- `signUpClient(base, tag)`: a signed-in client for `runApiSteps` and `checkPersistence`, which take it
  as `client`. `client.browser.cookies` holds its cookies for a real browser.

`scripts/qualify-generated-repository.mjs` does not call these yet.

`scripts/qualify/mutations/claimwell-auth.json` lists defects for the Claimwell application
(`scripts/lifecycle/claimwell.json`). One of them, `last-admin-race`, shows only on PostgreSQL.

Every step is a receipt with its command, exit code, duration and status. A step
whose prerequisite did not pass is `not-run`, never `failed`. The process exits 0
only when every receipt passed.

## Mutation controls

`scripts/qualify/mutation-controls.mjs` applies named defects to a clean export of a
known-good repository. Each mutation must match its anchor exactly once in the
source, and the mutant must typecheck. Otherwise the mutant is `invalid` and never
counted as killed. Each valid mutant is judged twice: by the generated suite, and by
the qualifier. The qualifier counts as having killed a mutant only when a failing
receipt is a black-box step (API, persistence, browser, restart), not one of the
repository's own static checks.

```sh
node scripts/qualify/mutation-controls.mjs --repo <clean export> --spec <spec.json> \
  --deps <dir containing node_modules> --pnpm <path to pnpm.cjs> [--only <name>] [--json out.json] \
  [--mutations <defects.json>]
```

The known-good repository is also judged, as a baseline. It must not be killed.
A generated app has its own code, so its defects are anchored in its own files and
passed with `--mutations`. `scripts/qualify/mutations/roomly-generated.json` is the
list for the Roomly application.

## Test layout and time

The API predicates share one file, `tests/api.test.ts`. Migrations run once per test file
into a template database, which is copied for each test, so every test has its own fresh
database. An app with sign-in has about twice as many tests, so each of its files opens one
database and empties every table before each test. Splitting the file over four was measured and removed: with one worker it only
starts the database more often (114 s against 91 s for the same 23 tests on Windows).

`pnpm test` runs `tests/run.ts`, which uses one worker. A file's database takes about
one gigabyte while it starts, and inside the sandbox (one CPU, 2 GB) a second worker was
both slower and fatal: the kernel stopped both workers, and Vitest exited 0 without
running a test. The sandbox now gives a check two CPUs, which halves the build and takes about
a quarter off the tests. Three separate checks refuse a run that did not finish:

- `tests/run.ts` needs a finished report that names every test file.
- The container sandbox fails any script during which a process was killed for memory.
- The qualifier needs at least as many passed tests as the spec has testable predicates.

Measured in the sandbox on the two-entity Roomly application (24 tests): 46 s with one
worker, 52 to 57 s with two workers and enough memory.

## Exit codes

The qualifier exits 0 only when every receipt passed, 1 when a step failed or was not
run, and 2 when it crashed. It exits promptly after its verdict: any server it started
is stopped and every child process it spawned is awaited before the process ends.

## What a pass does not prove

- PGlite is one exclusive connection. A pass proves a single-process app. The
  `--postgres` run is the only evidence for concurrency, and it covers one race
  shape.
- The sign-in checks compare the time of a wrong password with that of an unknown email only roughly.
  They run over http, so `Secure` and `__Host-` cookies are not covered by them.
- The browser checks cover one headless Chrome, three widths, and axe-core's
  serious and critical rules. They do not prove visual design or every accessible
  name.
- The generated navigation and form tests run in jsdom against a stand-in for the API. They
  prove that links lead to each screen and that a filled form sends its values. The
  qualifier repeats both in a real browser against the real server.
- A requirement the design gives no form or screen for has no test. It is counted as not
  tested, in the app and in the qualifier.
- The qualifier's sample values are simple. An invariant that only fails for
  unusual data can pass.
- The process check confirms the server's port is released and its pid is gone. It
  does not enumerate every descendant process.

## Contract points the profile leaves open

These were found by running the generated output. Each needs a decision in the
profile.

- `runMigrations` and `openDatabase`: the profile does not fix the signature of
  `runMigrations`. Generated server code takes the opened handle, and
  `createApp` takes the database. The generated test helper now passes the handle.
- `limit` above 200: "at most 200" does not say whether the server clamps or
  refuses. The qualifier accepts either, and generated output currently refuses
  with `422`.
- Screen routes: the profile does not say what route an entity's screen uses or what
  it must render, so the generated UI test assumes `/<plural>` and that the screen
  requests `/api/<plural>`.
- The PostgreSQL driver for `DATABASE_URL` is not pinned in the profile list.
- Generated `tsconfig.json` uses `NodeNext`, which requires explicit extensions on
  relative imports. The generated client does not follow that rule.
