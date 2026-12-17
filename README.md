# Vibe Product Pal

**Vibe Product Pal is an open-source product engineering platform powered by
Product Pal, an agent that helps take a product from a single idea through
system design, UX/UI design, prototype implementation, testing, and export.**

It runs as a web application and as a packaged Windows desktop application.
Both are the same product: the desktop app loads the same Next.js application
the browser does.

![The Plan stage](docs/images/plan.png)

## Overview

Agents that build products for you have one recurring failure: they change
things. You ask a question, and the state has moved. You come back the next day
and cannot tell what you decided from what was decided for you.

Vibe Product Pal separates the two, structurally:

- **Product Pal has no write authority.** It cannot reach storage. It can only
  call the application's own tools, and those tools produce a _proposal_.
- **A proposal is inert.** The application renders a preview of the change. It
  becomes real only when you press Apply. Reject, and nothing happened.
- **Nothing is pre-accepted.** A fresh project shows `0 of 8 written`, because
  nothing has been written. There are no seeded decisions.

Everything you accept becomes the context the next stage starts from.

## What it does

| Surface                  | What it gives you                                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **Projects workspace**   | Your projects, each one an independent product being formed. Create, open and export from one place.                                        |
| **Product Pal**          | A persistent agent, present in every stage, carrying everything you have accepted forward. A rail on wide screens, a drawer on narrow ones. |
| **Plan / Product Brief** | An eight-part product brief — who it is for, what it does, what it deliberately does not do.                                                |
| **Structure**            | A system architecture canvas. Compose actors, capabilities, components and the relationships between them as a graph.                       |
| **Design**               | A UX/UI workspace. Lay out scenes and layers by direct manipulation, with a contextual inspector.                                           |
| **Prototype**            | A React + TypeScript source workbench with a live runtime. Edit sources, build, run checks, see the result.                                 |
| **Export**               | Preflight the package, review the manifest, and write a standalone app to a folder.                                                         |

Product Pal shows what it is actually doing — thinking state, the tools it
dispatched and how they resolved, the tasks it is working through — because a
proposal you are asked to approve should not arrive without an account of where
it came from.

## Product flow

```
  Idea  ──▶  Plan  ──▶  Structure  ──▶  Design  ──▶  Preview  ──▶  Export
```

Progression is **explicit**. Each stage opens only when the one before it has
something you accepted:

| When               | You get           |
| ------------------ | ----------------- |
| Plan accepted      | → Start Structure |
| Structure accepted | → Start Design    |
| Design accepted    | → Build Prototype |
| Prototype ready    | → Prepare Export  |

Nothing skips ahead on your behalf, and nothing arrives pre-accepted.

> In the interface the prototype stage is labelled **Preview**, and the
> persisted stage identifiers are historical (`Brainstorm`, `System`,
> `Product`). [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) maps them.

The web and Electron studio share the Atelier typography, surfaces, and responsive layout.
The [design gallery](design/redesign/README.md) maps the boards to their components,
and the [verification harness](tools/ui-verify/README.md) exercises the project journey.

## Screenshots

<p align="center">
  <img src="docs/images/projects.png" width="49%" alt="The projects workspace" />
  <img src="docs/images/plan.png" width="49%" alt="The Plan stage" />
</p>
<p align="center">
  <img src="docs/images/structure.png" width="49%" alt="The Structure architecture canvas" />
  <img src="docs/images/design.png" width="49%" alt="The Design workspace" />
</p>
<p align="center">
  <img src="docs/images/preview.png" width="49%" alt="The Prototype workbench" />
  <img src="docs/images/export.png" width="49%" alt="The Export stage" />
</p>
<p align="center">
  <img src="docs/images/product-pal.png" width="42%" alt="Product Pal" />
</p>

## Architecture

```
   browser ──┐
             ├──▶  apps/web  (Next.js — the only frontend, and the only server)
   Electron ─┘            │
                          ▼
        packages/application · domain · contracts   (use cases, rules, schemas)
                          │  ports
                          ▼
        packages/infrastructure   (local files │ Neon Postgres │ sandbox)
```

There is **one** frontend, hosted two ways. The packaged desktop app starts the
same Next standalone server on a loopback port and loads it into an Electron
window; Electron itself holds no product logic. Above the port boundary — every
stage, every command, every pixel — web and desktop are identical. Below it,
the platform adapters differ:

|                     | Web                                       | Desktop                         |
| ------------------- | ----------------------------------------- | ------------------------------- |
| Accounts            | Better Auth sign-in, per-account projects | Single user, no sign-in         |
| Storage             | Neon Postgres                             | Local files in user data        |
| Product Pal runtime | Runs alongside the deployment             | Bundled and started by the host |
| Prototype builds    | Vercel Sandbox                            | Bounded local sandbox           |
| Filesystem access   | None                                      | Host capability, policy-gated   |

A parity harness runs one journey against both hosts and compares canonical
state, rendered structure, accessible controls and layout at five breakpoints,
so "same product" is measured rather than claimed.

Full map: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Technology stack

- **Application** — Next.js 16, React 19, TypeScript 6
- **Desktop** — Electron 43 via Electron Forge
- **Agent runtime** — Eve, AI SDK, an OpenAI-compatible provider
- **Storage** — local files (desktop) · Neon Postgres (web)
- **Auth** — Better Auth with passkey support (web only)
- **Interface** — Base UI, Motion, react-resizable-panels, Lucide, Sonner,
  React Flow, CodeMirror 6, dnd-kit, TanStack Virtual, assistant-ui (+ Tool UI),
  AI Elements, prompt-kit, Beautiful UI
- **Checks** — Vitest, ESLint, Prettier, axe-core, Puppeteer, WebdriverIO

The interface is deliberately monochromatic: one neutral ramp, three ink tokens,
one accent. Colour is reserved for meaning, not decoration.

## Requirements

| Tool    | Version    |
| ------- | ---------- |
| Node.js | **>= 24**  |
| pnpm    | **9.15.4** |

The Node floor is not negotiable — the agent runtime refuses to start below it,
and `next.config.ts` fails at configuration time rather than letting the app
boot and break later. `.npmrc` sets `engine-strict=true`, so an install on an
older Node fails loudly rather than producing a subtly broken tree.

Desktop packaging additionally requires Windows x64.

## Installation

```bash
git clone https://github.com/Litju/Vibe-Product-Pal.git
```

```bash
cd Vibe-Product-Pal && pnpm install --frozen-lockfile
```

## Environment setup

```bash
cp .env.example .env.local
```

[`.env.example`](.env.example) documents every variable: what it is, whether it
is required, and which host it applies to. It carries **names only** — never
values. `.env*` is gitignored, with `.env.example` deliberately un-ignored;
keep it that way.

Nothing is required to open the product and use every stage. A provider is
required only for Product Pal to answer.

## Provider setup

Product Pal runs on [Eve](https://www.npmjs.com/package/eve) against any
**OpenAI-compatible** provider. Four variables in `.env.local` configure it:

| Variable           | What it is                     |
| ------------------ | ------------------------------ |
| `OPENCODE_API_KEY` | Your provider API key          |
| `VPP_EVE_PROVIDER` | Provider id                    |
| `VPP_EVE_MODEL`    | Model id to run Product Pal on |
| `VPP_EVE_BASE_URL` | Provider base URL              |

Without them the product still opens and every stage still works — Product Pal
reports itself as unavailable rather than pretending. To develop against a
deterministic fixture model instead of a real provider, set
`VPP_EVE_MOCK_MODEL=1`; this is what the tests use.

Product Pal's quality depends entirely on the provider and model you configure.

## Web development

```bash
pnpm dev
```

Serves on <http://localhost:3000>. The first compile takes 60–120 seconds,
because the agent runtime builds alongside Next.

> If you have previously run a production build, delete `apps/web/.next` before
> running `pnpm dev`. A production build left in that directory breaks dev
> routing for the dynamic API routes.

## Desktop development

```bash
pnpm start
```

Runs the Electron host against the application.

## Tests

```bash
pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm audit:licenses
```

| Command               | What it checks                                          |
| --------------------- | ------------------------------------------------------- |
| `pnpm format:check`   | Prettier                                                |
| `pnpm lint`           | ESLint, zero warnings tolerated                         |
| `pnpm typecheck`      | `tsc` across every workspace                            |
| `pnpm test`           | domain, contracts, application, web and desktop units   |
| `pnpm audit:licenses` | every production dependency stays permissively licensed |

That set needs no credentials and is exactly what CI runs. Longer,
environment-dependent gates:

| Command                   | What it proves                                          |
| ------------------------- | ------------------------------------------------------- |
| `pnpm test:e2e`           | packaged desktop end-to-end (WebdriverIO)               |
| `pnpm test:parity`        | web vs. packaged desktop, one journey, five breakpoints |
| `pnpm test:responsive`    | eight surfaces × five viewports, layout and axe         |
| `pnpm test:real-provider` | both hosts against a real configured provider           |

These need a packaged desktop app (`pnpm package`) or, for
`test:real-provider`, real provider credentials — which it skips rather than
fails without. They are deliberately not part of ordinary CI.

## Desktop packaging

```bash
pnpm package
```

Builds the Next standalone server, stages it and the Product Pal runtime into
the desktop app, and produces `apps/desktop/out/VibeProductPal-win32-x64/`.

Packaging targets **Windows x64 only**. Nothing in the codebase is
Windows-specific, but no other target is built or tested.

## Security

- Credentials are read from the environment. They are never persisted with a
  project, never sent to the renderer, and never written into an artifact.
- Product Pal reaches the application through a token-guarded callback and can
  only call tools the application exposes. It has no direct storage access.
- The Electron host applies explicit navigation and permission policy, and its
  loopback servers refuse non-loopback connections.
- Prototype source runs only inside a sandbox. If none is available the
  execution port fails closed rather than running it unsandboxed.

Full policy, and how to report a vulnerability: [`SECURITY.md`](SECURITY.md).
Please do not report security problems in a public issue.

## Current limitations

- Desktop packaging targets **Windows x64** only.
- The desktop application is **single-user**. It has no sign-in and no sharing;
  projects live in the app's own user-data directory.
- Prototype builds need a sandbox — Vercel Sandbox when deployed, a bounded
  local sandbox on desktop. Without either, prototype checks fail closed rather
  than running unsandboxed.
- Product Pal quality depends entirely on the configured provider and model.
- There is no migration path between the desktop file store and the hosted
  Postgres store.
- Hosted deployment is wired for Vercel and Neon. Other hosts are not
  configured.

## Contributing

Issues and pull requests are welcome. Please open an issue to discuss anything
substantial first. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for the setup, the
checks CI runs, and the architecture rules a change must not break. Everyone
taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE) © 2026 Litju.

Vibe Product Pal is built on open-source software. Every production dependency
is MIT, Apache-2.0 or ISC; components adapted from other projects carry
provenance comments naming their upstream source. See
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
