# Contributing

Thanks for taking an interest. This is a personal open-source project, so
please open an issue to discuss anything substantial before writing code — it
is the cheapest way to find out whether a change fits the product's direction.

Everyone taking part is expected to follow the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Requirements

| Tool    | Version    | Why                                                                                                                                              |
| ------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Node.js | **>= 24**  | Hard floor. The assistant runtime refuses to start below it, and the web app fails at configuration time rather than booting and breaking later. |
| pnpm    | **9.15.4** | Pinned by `packageManager`. The lockfile is authoritative.                                                                                       |

`.npmrc` sets `engine-strict=true`, so installing on Node 22 fails loudly
instead of producing a subtly broken tree. Use `nvm use 24`, `fnm use 24` or
equivalent.

## Getting set up

```bash
pnpm install --frozen-lockfile
cp .env.example .env.local
```

Nothing in `.env.local` is required to open the product and use every arena.
A provider is required only for Product Pal to answer — see
[`.env.example`](.env.example), which documents each variable, whether it is
required, and which host it applies to.

## The checks

Run these before opening a pull request. They are exactly what CI runs, so a
green local run means a green CI run.

```bash
pnpm format:check   # Prettier
pnpm lint           # ESLint, zero warnings tolerated
pnpm typecheck      # tsc across every workspace
pnpm test           # domain, contracts, application, web and desktop units
pnpm audit:licenses # every production dependency stays permissively licensed
```

To fix formatting rather than just check it:

```bash
pnpm exec prettier --write .
```

## Web development

```bash
pnpm dev
```

Serves on <http://localhost:3000>. The first compile takes 60–120 seconds,
because the assistant runtime builds alongside Next.

> If you have previously run a production build, delete `apps/web/.next` before
> running `pnpm dev`. A production build left in that directory breaks dev
> routing for the dynamic API routes.

## Desktop development

```bash
pnpm start     # run the Electron host against the app
pnpm package   # produce a packaged Windows x64 build
```

Packaging writes `apps/desktop/out/VibeProductPal-win32-x64/`. It builds the
Next standalone server and stages it, plus the Product Pal runtime, into the
desktop application.

Desktop packaging currently targets **Windows x64 only**. Nothing in the
codebase is Windows-specific, but no other target is built or tested, and a PR
adding one should say how it was verified.

## Longer gates

These need a packaged desktop app, or real credentials, and are deliberately
not part of ordinary CI. You are not expected to run them for a routine change.

```bash
pnpm test:e2e            # packaged desktop end-to-end (WebdriverIO)
pnpm test:parity         # web vs. packaged desktop, one journey, five breakpoints
pnpm test:responsive     # eight surfaces x five viewports, layout + axe
pnpm test:real-provider  # both hosts against a real configured provider
```

`pnpm test:real-provider` is the only one that needs provider credentials, and
it skips rather than fails when they are absent.

## Architecture rules a PR must not break

These are enforced by tests, not by review alone. Read
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) first.

- **One frontend.** `apps/web` is the entire user interface. It must not import
  across the workspace boundary into `apps/desktop`. A desktop-only UI fix is
  the bug, not the fix.
- **`packages/` never imports from `apps/`.** Platform-shaped things go behind a
  port in `packages/application` and get an adapter in
  `packages/infrastructure`.
- **Product Pal has no write authority.** It calls application tools that
  produce an inert proposal. Canonical state changes only when a person
  presses Apply. Do not add a second write path.
- **Nothing is pre-accepted.** A fresh project has no seeded decisions, and an
  arena opens only when its predecessor has an accepted snapshot.

## Pull requests

- One concern per pull request. A refactor and a behaviour change in the same
  PR is two PRs.
- Say what changed and, more usefully, **how you verified it**. Paste the
  command and its result.
- New behaviour comes with a test. Bug fixes come with the test that failed
  first.
- Keep the existing style: match the surrounding code's naming, comment density
  and idiom rather than importing a different house style.
- If you add an environment variable, document it in `.env.example`.
- If you add or upgrade a production dependency, run `pnpm audit:licenses` and
  commit the regenerated `THIRD_PARTY_NOTICES.md`. Copyleft licences are not
  accepted in the production dependency graph.
- If you adapt source from another project, keep its copyright and licence
  notice, and add a row to `THIRD_PARTY_NOTICES.md`.

By contributing you agree that your contribution is licensed under the
project's [MIT licence](LICENSE).
