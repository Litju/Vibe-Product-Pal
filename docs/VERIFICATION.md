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
   exported folder and treats it as a black box. The folder's code runs only in containers;
   the evaluator drives the served app over HTTP and in headless Chrome from outside. It
   shares no assertion code with the generated tests. Its sample values, status
   expectations and browser steps are written separately.

The first check is the app's claim about itself. Only the second one proves a requirement.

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
node scripts/qualify-generated-repository.mjs <folder>   --spec <spec.json> [--postgres] [--json out.json] [--source-fingerprint sha256:...]
```

It needs Docker with Linux containers and Chrome or Edge (`CHROME_PATH` selects another
browser). Without a container engine it runs nothing and exits 2. There is no option to run
the code on the computer itself.

**The plan.** `--spec` must be a whole `ImplementationSpecV1`. It is refused when a part is
missing or malformed, when the data model calls for a predicate that is not listed, or when a
requirement has neither a predicate nor a declared gap. A gap for access control that was asked
for, for a requirement with priority `must`, or marked `critical` fails the step
`supported-scope`. Other gaps are listed in the verdict as `declaredGaps`.

**The folder.** `.vpp/SHA256SUMS.txt` and `.vpp/manifest.json` must each list the whole
inventory exactly once, with canonical paths, right hashes and right sizes. The manifest,
provenance and accepted Product must agree on the project, the snapshots and the source
fingerprint, and the files must be the accepted source byte for byte. The plan inside the export
must equal `--spec`. A clean-source export has no metadata, so it needs `--source-fingerprint`.
This shows that the folder is consistent. It is not a signature: someone who rewrites every file
and all metadata together is caught only by `--spec` or a fingerprint from elsewhere.

**Containment.** Before any generated code runs, a probe in a container started like the app's
must report a non-root user, no capabilities, a read-only root, no internet, name lookup, host
or container-engine access, no unexpected environment or mount, and no sight of a planted
secret. The same probe is first run in an open container, to show that it can see an open one.
Install reaches only the npm registry. Scripts run with no network. The served app has its
source mounted read-only and is on a network without a gateway. The repository's `typecheck`
and `test` scripts run in a separate copy, so they cannot change the app that is judged. The
browser goes through a proxy that reaches only the app.

**Evidence.** Every step is a receipt with its command, exit code, duration and status. A step
whose prerequisite did not pass is `not-run`. `packages/application/src/acceptance/coverage.mjs` names the receipts
each predicate needs, and the step `requirements` fails unless all of them passed. A predicate
kind the table does not know counts as unproved. The verdict records the source and plan
fingerprints, the runtime image and a hash of the evaluator's own files.

`--postgres` repeats the API and restart checks against a disposable `postgres:18.7-alpine` that
only the app can reach, including four concurrent overlapping bookings that must give exactly
one `201` and three `409`.

Everything a run creates carries its label and is removed at the end, also after an error or an
interruption. The step `cleanup` fails if anything is left.

## Sign-in, roles and tenants

`packages/application/src/acceptance/auth-checks.mjs` checks an app whose data model has an `access` contract. It reads the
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

`scripts/qualify/mutations/claimwell-auth.json` lists defects for the Claimwell application
(`scripts/lifecycle/claimwell.json`). One of them, `last-admin-race`, shows only on PostgreSQL.

The qualifier and the product's Run checks both call these. In Run checks the limits and expiry are not
tried, because they need a server of their own, so those two predicates stay unproved there.

## Mutation controls

`scripts/qualify/mutation-controls.mjs` plants named defects in a clean export of a known-good
repository and judges each with the qualifier, so mutants also run only in containers. A defect
must apply exactly once and still compile; otherwise it is `invalid` and never counted as
killed. Each one names the predicate or receipt it breaks, and counts as killed only when that
one fails. The known-good repository is judged first and must qualify.

```sh
VPP_WRITE_GENERATED_APP=<folder> pnpm -C packages/application exec vitest run tests/fullstack-product.test.ts
node scripts/qualify/mutation-controls.mjs --repo <folder> --spec <spec.json>   --mutations scripts/qualify/mutations/roomly-generated.json [--only <name>] [--json out.json]
```

The specification is the `implementation` part of the export's `.vpp/product.json`. The list
includes an app that prints perfect test results for behaviour it does not have, a screen that
shows another screen's content, a link that leads elsewhere, a page that calls another port on
the computer, and a build that rewrites the source.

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
- The qualifier needs the suite to report at least as many passed tests as the plan has predicates.

Measured in the sandbox on the two-entity Roomly application (24 tests): 46 s with one
worker, 52 to 57 s with two workers and enough memory.

## Exit codes

The qualifier exits 0 only when every receipt passed, 1 when a step failed or was not
run, and 2 when it could not judge, for example without a container engine.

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
- A form predicate is proved only when some screen has a form for that entity.
- The qualifier's sample values are simple. An invariant that only fails for
  unusual data can pass.
- Containers share the kernel of the engine's Linux machine. A kernel flaw is not covered.
- Volumes have no size limit, so an app can still fill the engine's disk during a run.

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
