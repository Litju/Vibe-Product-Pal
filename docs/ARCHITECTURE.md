# Architecture

A short map of how Vibe Product Pal is put together. It is meant to be read
once, in a few minutes, before reading code.

## The shape of it

```
                    ┌──────────────────────────────────────────┐
   browser ─────────▶                                          │
                    │   apps/web — the Next.js application     │
   Electron ────────▶   (the only frontend, and the only       │
   window            │    server the product has)              │
                    └───────────────┬──────────────────────────┘
                                    │
                    ┌───────────────▼──────────────────────────┐
                    │ packages/application — use cases, ports  │
                    │ packages/domain      — rules, state      │
                    │ packages/contracts   — wire schemas      │
                    └───────────────┬──────────────────────────┘
                                    │  ports
                    ┌───────────────▼──────────────────────────┐
                    │ packages/infrastructure — adapters       │
                    │   local files │ Neon Postgres │ sandbox  │
                    └──────────────────────────────────────────┘

                    ┌──────────────────────────────────────────┐
                    │ apps/product-pal-agent — Product Pal on  │
                    │ Eve. Calls back into the application's   │
                    │ own tools; never writes state directly.  │
                    └──────────────────────────────────────────┘
```

## One frontend

`apps/web` is the entire user interface. There is no second renderer.

The packaged desktop app starts the same Next standalone server on a loopback
port and loads it into an Electron window. Same `server.js`, same React tree,
same CSS, same API routes. `apps/web/tests/twin-architecture.test.ts` enforces
that `apps/web` never imports across the workspace boundary into `apps/desktop`,
so a desktop-only UI fix cannot be introduced by accident.

`scripts/twin-parity.mjs` proves the claim rather than asserting it: it runs one
journey against both hosts and compares canonical payloads, rendered structure,
accessible controls and composition at five breakpoints.

## Electron is a thin host

`apps/desktop/src/main` does five things and nothing else:

- starts the packaged Next server on loopback (`next-runtime-host.ts`)
- starts the packaged Product Pal runtime on loopback (`eve-runtime-host.ts`)
- applies window, navigation and permission policy (`navigation-policy.ts`,
  `permission-policy.ts`, `security-posture.ts`)
- exposes host capabilities the browser cannot have (`host-capabilities.ts`)
- lends the server a hidden, isolated window to look at a running app in
  (`app-browser-window.ts`, [ADR 0004](adr/0004-looking-at-the-running-app.md))

It contains no product logic, no arena logic and no rendering.

## One canonical model

`packages/domain` owns the rules. A project is a `ProductProject` with five
arenas, and every arena holds the same two things:

- `workingState` — the revision currently being worked on, or `null`
- `acceptedSnapshots` — what the person has explicitly accepted

`packages/application` turns that into use cases and declares _ports_ for
everything platform-shaped: project storage, execution sandbox, runtime.
`packages/infrastructure` implements those ports and is the only place that
knows about the filesystem, Postgres or Vercel Sandbox. `packages/contracts`
holds the wire schemas both ends validate against.

Nothing in `packages/` imports from `apps/`.

## Arenas

Persisted ids are stable; the interface shows plain-language names.

| Persisted id | Shown as  | What happens there                                      |
| ------------ | --------- | ------------------------------------------------------- |
| `Brainstorm` | Plan      | Write the product brief                                 |
| `System`     | Structure | Compose actors, capabilities, components, relationships |
| `Design`     | Design    | Direct-manipulation scene and layer editing             |
| `Product`    | Preview   | React + TypeScript source workbench, build and checks   |
| `Export`     | Export    | Preflight, package, save files                          |

Progression is explicit and forward-only until unlocked: an arena opens when its
predecessor has an accepted snapshot. Nothing is pre-accepted — a fresh project
genuinely shows `0 of 8 written`, and there are no seeded fake decisions.

```
  Plan accepted        →  Start Structure
  Structure accepted   →  Start Design
  Design accepted      →  Build Prototype
  Prototype ready      →  Prepare Export
```

Each arrow is a control the person presses. An arena with no accepted
predecessor has nothing to offer, and says so rather than opening on empty
state that looks like progress.

### What is behind the Plan

The Brainstorm artifact holds the eight brief lines and an optional `discovery`
part: people, evidence, needs, alternatives, requirements, their acceptance
criteria, assumptions, open questions, decisions and contradictions
(`packages/domain/src/product-discovery.ts`). A plan saved before it existed has
none and behaves as it always did.

- **An id never changes meaning.** Each change adds a version and keeps the
  earlier words. Removing an item records a retirement, so ids are never reused.
- **Every change says who stands behind it:** the person, Product Pal, or nobody
  yet. Product Pal can only claim the person said something when their words are
  in the conversation (`packages/application/src/person-words.ts`).
- **`planReadiness` checks the plan.** Only an unsettled contradiction or an
  empty first version stops approval. The rest is told and carried along.
- **Later steps read the accepted snapshot.** First-version requirements reach
  the System authority and the implementation spec with their versions and
  criteria. When the plan changes, `staleParts` names the System parts that
  trace what changed, and no others.

## Product Pal, and who is allowed to change things

Product Pal is a persistent assistant that carries accepted context across every
arena. It runs on [Eve](https://www.npmjs.com/package/eve) in
`apps/product-pal-agent`, against an OpenAI-compatible provider.

**Product Pal has no write authority.** It cannot reach storage. What it can do
is call the application's own tools over a callback (`/api/eve/tools`, guarded by
`VPP_TOOL_CALLBACK_TOKEN`). Those tools produce a **proposal**.

```
  person types  →  Product Pal answers  →  tool call  →  proposal recorded
                                                             │
                            the application renders a preview of the change
                                                             │
                              ┌──────────────────────────────┴───────────┐
                          Apply                                       Reject
                              │                                          │
                 revisioned canonical change                    nothing changes
```

A proposal is inert until a person applies it. This is the single authority rule
of the product, and it holds identically on web and desktop. There is no second
path that writes canonical state.

## How a project is stored

The repository interface is a port; which adapter is bound depends on the host:

| Host             | Adapter                            | Where projects live                                         |
| ---------------- | ---------------------------------- | ----------------------------------------------------------- |
| Packaged desktop | `local-file-project-repository`    | The app's own user-data directory                           |
| Deployed web     | `neon-postgres-project-repository` | Postgres, scoped to the signed-in account                   |
| Local `next dev` | development repository             | A local directory under the repo                            |
| Parity harness   | parity platform                    | A throwaway directory, refuses to start outside the harness |

Every write is revisioned and fingerprinted; a stale write is rejected rather
than merged.

## Web and desktop differences

These are the only differences, and each one is deliberate:

|                     | Web                                       | Desktop                         |
| ------------------- | ----------------------------------------- | ------------------------------- |
| Accounts            | Better Auth sign-in, per-account projects | Single user, no sign-in         |
| Storage             | Neon Postgres                             | Local files in user data        |
| Product Pal runtime | Runs alongside the deployment             | Bundled and started by the host |
| Prototype builds    | Vercel Sandbox                            | Docker container (ADR 0001)     |
| Seeing the app      | A viewer sandbox, if its image is set up  | Hidden window of the app        |
| Filesystem access   | None                                      | Host capability, policy-gated   |

### A running app on several servers

A hosted request can reach a server instance that did not start the app. What runs is therefore
kept where all of them can read it and the app cannot write it: in the tags of its sandbox (run,
start time, port and source fingerprint, plus the time of the last stop). `runningApps` reads
them and then asks the sandbox whether that run answers. It never resumes or opens a sandbox.

- **A stop writes its mark first**, then ends the processes and makes sure they are gone. A
  start looks for that mark before and after the launch, so it cannot finish behind a stop. The
  time of the stop is also kept with the project (`appStoppedAt`, beside its check results and
  without a new revision), which covers a start whose sandbox does not exist yet.
- **An app cannot hide from a stop.** The public addresses of the sandbox are taken away first, by
  the service and from outside. A process that hides and takes the port over later serves nobody.
  The next start asks for an address again. It can be a new one: an open tab then stops working,
  and people sign in to the app again. Its data stays.
- **What a stop can cost:** when the addresses cannot be taken away, or a port does not close, the
  whole sandbox ends. A prepared change that nobody approved yet goes with it, and the person is
  told. The saved source is untouched.
- **An answer can be `unknown`.** The page then keeps the address it has and still offers Stop.
- **What is left:** the servers compare their own clocks, so a start pressed within that
  difference after a stop can be refused, and has to be pressed again. While Run checks observes
  its own copy of an app, a process that takes that copy's port is not told apart from it, and
  that port keeps its address. This ends with the check, or by itself after five and a half
  minutes. That the service takes addresses away at once is not proven yet.

Everything above the port boundary — every arena, every command, every pixel —
is identical.

## Where to start reading

| Question                         | File                                                    |
| -------------------------------- | ------------------------------------------------------- |
| What is a project?               | `packages/domain/src/model.ts`                          |
| What can be done to one?         | `packages/application/src/canonical-project-service.ts` |
| What does the browser call?      | `apps/web/app/api/projects/**/route.ts`                 |
| What does the shell render?      | `apps/web/src/client/web-vpp-shell.tsx`                 |
| How does Product Pal render?     | `apps/web/src/product/components/ProductPalRail.tsx`    |
| What tools can Product Pal call? | `apps/product-pal-agent/agent/tools/`                   |
| What does Electron actually do?  | `apps/desktop/src/main/index.ts`                        |
