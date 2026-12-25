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

## What the product itself shows

**Run checks** on a full-stack app ends with the step `requirements`. It starts a second copy of the
app with an empty database, observes it over HTTP from outside, restarts it, and, where the
computer has a browser, opens each planned screen, follows a link to it, and fills in and sends each
planned form. A screen must differ from what the app shows for an address nobody planned, once the
repeated address is left out of both. What a form saved is read back over HTTP and not from the
page. Where the accepted design lists that data by a text that was entered, the new row must be on
that screen or on a later page of its list. Where no planned screen would show it, only the saving is
judged and the result says so. A form is failed only for what the app was seen to do. When the rows cannot be read back, the browser gives up, or a form
has several buttons and the one that was used sent nothing, it is not observed. The result is
`AcceptanceEvidence` (`packages/domain/src/verification.ts`), bound to the source fingerprint, the
plan fingerprint and a finished run. Evidence for anything else proves nothing.

The headline counts only this evidence, for example "Checks passed · 23 of 25 requirements
verified". What `tests/run.ts` prints about requirements is kept as the app's own claim and is
never counted. The step fails when an observation or any other step of it failed, and also when
this computer cannot run the copy at all. An app that does not build or start is a failed result. A
sandbox that gave way is a result of its own (exit code 2) that says nothing about the app. A step
that did not fail can still have left something unseen: its output then begins with "Not fully
verified" and says how many requirements nothing is known about.

Run checks does not prove everything the qualifier does. The account screens, session expiry and
invitation expiry are listed as not observed, and so is a form that no planned screen shows whole.
Without a browser on the computer, no screen and no form is observed. Only the qualifier covers
these.

The last result of each check is stored with the project: exit code, duration, time, the
fingerprint of the exact source and the fingerprint of the plan. It is shown after a reload,
and only for that same source and plan.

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
for, or for a requirement with priority `must`, fails the step
`supported-scope`. Other gaps are listed in the verdict as `declaredGaps`.

**The folder.** `.vpp/SHA256SUMS.txt` and `.vpp/manifest.json` must each list the whole
inventory exactly once, with canonical paths, right hashes and right sizes. The manifest,
provenance and accepted Product must agree on the project, the snapshots and the source
fingerprint, and the files must be the accepted source byte for byte. The plan inside the export
must equal `--spec`, and its `specFingerprint` is worked out again from the snapshots, the data model,
the exported design and versioned requirements. The fingerprint does not cover the predicates, traces
and gaps: they follow from the accepted System, which an export does not carry in full. A complete
export without a plan is refused. A clean-source export has no metadata, so it needs
`--source-fingerprint`, and the verdict says `plan not-compared`. Every file must be valid UTF-8
without NUL, so no two trees can share a fingerprint. Credentials are looked for with the product's
own rules.
This shows that the folder is consistent. It is not a signature: someone who rewrites every file
and all metadata together is caught only by `--spec` or a fingerprint from elsewhere.

**Containment.** Before any generated code runs, a probe in a container started like the app's
must report a non-root user, no capabilities, a read-only root, no internet, name lookup, host
or container-engine access, no unexpected environment or mount, and no sight of a planted
secret. The same probe is first run in an open container, to show that it can see an open one.
Install reaches only the npm registry. Scripts run with no network. The served app has its
source mounted read-only and is on a network without a gateway. The repository's `typecheck`
and `test` scripts run in a separate copy, so they cannot change the app that is judged. The
browser goes through a proxy that reaches only the app. Service workers are bypassed, and what the
evaluator reads back it asks for itself, with the browser's cookies but without the page.

**Screens and forms.** The same rules as in Run checks decide whether a screen is there and whether a
saved row is shown. Where the export carries no design, only the saving is judged. Among several
forms with the needed fields, the one that adds a row counts. Pages that poll or stream are looked at
once they have settled, after 10 seconds at most.

**Evidence.** Every step is a receipt with its command, exit code, duration and status. A step
whose prerequisite did not pass is `not-run`. `packages/application/src/acceptance/coverage.mjs` names the receipts
each predicate needs, and the step `requirements` fails unless all of them passed. A predicate
kind the table does not know counts as unproved. The verdict records the source and plan
fingerprints, the runtime image and a hash of the evaluator's own files.

`--postgres` repeats the API and restart checks against a disposable `postgres:18.7-alpine` that
only the app can reach. For every no-overlap rule, six rounds of four different ranges that overlap
each other are sent at once, and each round must give exactly one `201` and three `409`. A few
requests before each round open the app's connections, because rows sent while these open are saved
one after the other and show no race.

Everything a run creates carries its label and is removed at the end, also after an error or an
interruption. The step `cleanup` fails if anything is left.

## What the API checks try

`packages/application/src/acceptance/api-checks.mjs` and `rule-checks.mjs` judge the app from the
data model alone. `samples.mjs` works out the values: it keeps ordered fields in order whatever
their type and place, finds values that no known row has, and starts each row in its first state.

- **Rows:** a row with only what is required and one with every field. Pages are judged by how many
  rows they have, because the plan leaves the order open. A filter is tried with every value of an enum.
- **Changes:** two changes that leave out each other's fields. What is not sent must stay.
- **Validation:** for every field, on create and on update: `null` and blank text where a value is
  needed, the wrong type, an option that does not exist, a day that does not exist, and values past
  a limit. A NUL character must be refused with `422` or kept as it is.
- **Unique values:** adding a taken value, changing a row to one, and rows that differ in one field only.
- **No overlap:** ranges over the start, over the end, inside, around and the same are refused.
  Ranges that touch, or that have another scope, are accepted. A range that is empty or ends before
  it starts is `422`, also without an `ordered` rule. Changes are tried the same way.
- **States:** a new row in every other state, and from every state that can be reached every step the
  plan does not allow, and every one it does.
- **Empty scope fields:** an optional field that is left out, `null`, empty or blank counts as one
  value in `no-overlap`, `limit` and `unique-together`. An app may refuse blank text with `422` instead.
- **Restart:** every row that was created and not deleted has to be there, before the restart and after it.

An entity is judged by the operations it has. Where nobody can add rows, the ones that are there are
used. A probe the plan leaves no way for is named in the receipt. A step for which there is none at
all is `not-run`, so its requirement is not covered: for example a rule about rows nobody can add, or
an order that the limits of the fields already keep.

`packages/application/tests/api-checks.test.ts` tries this on a small reference app
(`reference-app.ts`) that keeps the HTTP contract for any data model. With each named defect the
right requirement must fail. Without one, 34 plans and several habits the contract allows must pass.

## Sign-in, roles and tenants

`packages/application/src/acceptance/auth-checks.mjs` checks an app whose data model has an `access` contract. It reads the
contract from the specification and works out again what each role may do. A probe is sent only for an
operation the entity has, and a row is made by someone who may make it and every row it points at. It
exports:

- `runAuthSteps({ ledger, prefix, base, spec, tag, requires })`: visitors, cookies, uniform sign-in
  errors, session fixation and revocation, forged origins, error answers that show the server's own
  code, invitations, members, the last administrator, the limit on guesses, every role with every
  entity, own rows with every filter and page, every value of every guard, and a second organization
  that tries to reach the first. It signs up 18 organizations, and the app allows 30 from one address
  in an hour.
- `runAuthLimitSteps({ ..., lifetimes: { idle, max, invitation }, proxied })`: expiry, and the limits on
  signing up, on guessing links and on guessing passwords from one address. It uses the limits up, so
  give it a server and database of its own, started with those lifetimes in seconds. With
  `TRUSTED_PROXIES=1` for that server and `proxied: true` it plays several addresses, and adds the
  receipt `account-limit`: many addresses are stopped, and one alone cannot keep the owner out.
- `signUpClient(base, tag)`: a signed-in client for `runApiSteps` and `checkPersistence`, which take it
  as `client`. `client.browser.cookies` holds its cookies for a real browser.

`packages/application/src/acceptance/auth-source.mjs` judges what no request can show, from text and without running anything:

- `authSourceFindings({ spec, files, dump, secrets })` reads `drizzle/*.sql` and `server/**` of the
  export: the cost of the password hash, whether passwords and tokens are hashed before they are
  stored, and whether every foreign key and unique rule includes the organization. `dump` is a
  database after use as text, for example from `pg_dump`, and `secrets` the passwords and tokens used
  against it, which must not be in there. It returns `problems` and `unproved`. Code it cannot follow
  is `unproved` and never a problem.
- `runAuthSourceStep({ ledger, requires, ... })` is the same as one receipt, `auth-source`.

`scripts/qualify/mutations/claimwell-auth.json` lists defects for the Claimwell application
(`scripts/lifecycle/claimwell.json`). One of them, `last-admin-race`, shows only on PostgreSQL.
Claimwell has no `unique-together` rule and no child of a claim. The defects that need one are planted
in another app, in `packages/application/tests/auth-checks.test.ts`.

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
the computer, and a build that rewrites the source. `lendwell-rules.json`, `moveplan-generated.json`
and `claimwell-auth.json` belong to the other applications of `scripts/lifecycle`.
`packages/application/tests/mutation-lists.test.ts` checks that every defect still applies once to
what the generator writes.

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

It exits 3 with the verdict INVALID when only the evaluation itself gave way: the container engine, the
disposable PostgreSQL, the browser, the clean-up, or the npm registry during the install. Such a run is
no pass and says nothing about the app. One real failure in the same run makes it FAILED. What counts
is what the engine says about a container, never what the app printed or which code it chose to end
with. When an install fails, the evaluator asks the registry itself before it blames either side.
Text from the app is printed without control characters and behind a `|`.

## What a pass does not prove

- PGlite is one exclusive connection. A pass proves a single-process app. The
  `--postgres` run is the only evidence for concurrency, and it covers one race
  shape.
- The sign-in checks compare the time of a wrong password with that of an unknown email only roughly.
  They run over http, so `Secure` and `__Host-` cookies are not covered by them.
- `auth-source` follows names through text. It can miss a defect that is written in a way it does not
  know. Only a dump shows what was really stored.
- Nothing here starts `pnpm dev`. `packages/domain/tests/fullstack-dev-server.test.ts` does.
- The browser checks cover one headless Chrome, three widths, and axe-core's
  serious and critical rules. They do not prove visual design or every accessible
  name.
- The generated navigation and form tests run in jsdom against a stand-in for the API. They
  prove that links lead to each screen and that a filled form sends its values. The
  qualifier repeats both in a real browser against the real server.
- A form predicate is proved only when some screen has a form for that entity.
- The page's own scripts run beside the ones that read the page. A page that replaces built-in DOM
  functions could misreport what it shows, but not what the server holds.
- When the engine stops in the middle of the API checks, a step is INVALID only if the engine is still
  gone right after it.
- The qualifier's sample values are simple. An invariant that only fails for
  unusual data can pass.
- What the plan leaves no way to try is not proved. A receipt that passed names the probes it had
  to leave out.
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
