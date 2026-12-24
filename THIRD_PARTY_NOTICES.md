# Third-party notices

Vibe Product Pal is built on open-source software. This file records what the
product depends on, under which licence, and — for source that was copied or
adapted rather than installed — where that source came from.

Nothing in this file is authored by the Vibe Product Pal project. Full licence
texts ship inside each package under `node_modules/<package>/LICENSE` after
`pnpm install`.

Audited against the lockfile, transitive packages included, on 2026-12-22.

## Adapted source

These components were adapted into this repository rather than installed. Each
file carries a provenance comment naming its upstream source; that comment must
be preserved when the file is moved or edited.

| Component                                                               | Upstream                                                                   | Upstream licence                                                                                                                                                                                                                                                                  | What VPP changed                                                                                                           |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `apps/web/src/product/components/ai-elements/Conversation.tsx`          | AI Elements — `https://elements.ai-sdk.dev/api/registry/conversation.json` | Apache-2.0, Copyright 2023 Vercel, Inc.                                                                                                                                                                                                                                           | Keeps the `role="log"` auto-follow contract; drops StickToBottom and Tailwind for the existing VPP stylesheet.             |
| `apps/web/src/product/components/ai-elements/Response.tsx`              | AI Elements — `https://elements.ai-sdk.dev/components/message`             | Apache-2.0, Copyright 2023 Vercel, Inc.                                                                                                                                                                                                                                           | Keeps the safe markdown-rendering contract; drops Streamdown and Tailwind.                                                 |
| `apps/web/src/product/components/prompt-kit/PromptInput.tsx`            | prompt-kit — `https://prompt-kit.com/c/prompt-input.json`                  | MIT (github.com/ibelick/prompt-kit)                                                                                                                                                                                                                                               | Replaces shadcn/Tailwind primitives with the VPP shell CSS; binds value/focus/autosize to the assistant-ui external store. |
| `apps/web/src/product/components/beautiful-ui/ProductPalPrimitives.tsx` | Beautiful UI — `https://beautifului.dev/`                                  | No licence file published by the upstream catalog at the time of audit. VPP's file is an independent implementation of the documented interaction patterns (Thinking, Tool Chips, Task Rows, Prompt Bar, Recommendation, Context, Diff, Approval), not a copy of upstream source. | Typed Product Pal state and VPP CSS tokens replace the catalog's demo state and Tailwind.                                  |

## Bundled fonts

The Atelier interface ships three typefaces as self-hosted `woff2` files in
`apps/web/app/fonts/`, loaded through `next/font/local`. They are the fontsource
builds of each family; the full licence text sits beside each file.

| Font           | Files                                           | Licence                                                                      |
| -------------- | ----------------------------------------------- | ---------------------------------------------------------------------------- |
| EB Garamond    | `eb-garamond.woff2`, `eb-garamond-italic.woff2` | SIL Open Font License 1.1, Copyright 2017 The EB Garamond Project Authors    |
| Inter          | `inter.woff2`                                   | SIL Open Font License 1.1, Copyright 2016 The Inter Project Authors          |
| JetBrains Mono | `jetbrains-mono.woff2`                          | SIL Open Font License 1.1, Copyright 2020 The JetBrains Mono Project Authors |

## Installed production dependencies

| Package                       | Version | Licence    |
| ----------------------------- | ------- | ---------- |
| `@ai-sdk/openai`              | 4.0.37  | Apache-2.0 |
| `@ai-sdk/openai-compatible`   | 3.0.29  | Apache-2.0 |
| `@assistant-ui/react`         | 0.15.14 | MIT        |
| `@assistant-ui/tap`           | 0.9.12  | MIT        |
| `@base-ui/react`              | 1.7.0   | MIT        |
| `@better-auth/passkey`        | 1.6.27  | MIT        |
| `@codemirror/lang-javascript` | 6.2.5   | MIT        |
| `@codemirror/language`        | 6.12.4  | MIT        |
| `@codemirror/state`           | 6.7.1   | MIT        |
| `@codemirror/theme-one-dark`  | 6.1.3   | MIT        |
| `@codemirror/view`            | 6.43.8  | MIT        |
| `@dnd-kit/core`               | 6.3.1   | MIT        |
| `@dnd-kit/sortable`           | 10.0.0  | MIT        |
| `@dnd-kit/utilities`          | 3.2.2   | MIT        |
| `@lezer/highlight`            | 1.2.3   | MIT        |
| `@neondatabase/serverless`    | 1.1.0   | MIT        |
| `@tanstack/react-virtual`     | 3.14.9  | MIT        |
| `@vercel/sandbox`             | 3.0.0   | Apache-2.0 |
| `@xyflow/react`               | 12.11.3 | MIT        |
| `ai`                          | 7.0.38  | Apache-2.0 |
| `axe-core`                    | 4.10.2  | MPL-2.0    |
| `better-auth`                 | 1.6.27  | MIT        |
| `eve`                         | 0.31.3  | Apache-2.0 |
| `html2canvas`                 | 1.4.1   | MIT        |
| `just-bash`                   | 3.1.0   | Apache-2.0 |
| `lucide-react`                | 1.31.0  | ISC        |
| `motion`                      | 13.1.0  | MIT        |
| `next`                        | 16.2.11 | MIT        |
| `react`                       | 19.2.7  | MIT        |
| `react-dom`                   | 19.2.7  | MIT        |
| `react-resizable-panels`      | 4.12.2  | MIT        |
| `sonner`                      | 2.0.8   | MIT        |
| `typescript`                  | 6.0.3   | Apache-2.0 |
| `ws`                          | 8.18.3  | MIT        |
| `zod`                         | 4.4.3   | MIT        |

Every direct production dependency is under a permissive licence (MIT, Apache-2.0 or
ISC), except `axe-core`, whose MPL-2.0 covers its own files only; they are unmodified. An earlier version of this file said that no copyleft licence appears anywhere in
the production graph. That was wrong: it had checked direct dependencies only. Of the 481
installed production packages, these are not under a plain permissive
licence:

| Package                         | Licence                          | Arrives through     | How it is used                                                                                                                                                         |
| ------------------------------- | -------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@img/sharp-<platform>`         | Apache-2.0 AND LGPL-3.0-or-later | `next` > `sharp`    | Optional. Prebuilt image library that contains libvips (<https://github.com/libvips/libvips>). Unmodified, loaded at run time as a separate file that can be replaced. |
| `@img/sharp-libvips-<platform>` | LGPL-3.0-or-later                | `next` > `sharp`    | Optional, Linux and macOS installs only. As above.                                                                                                                     |
| `node-liblzma`                  | LGPL-3.0                         | `eve` > `just-bash` | Optional. Unmodified native binding to liblzma (<https://github.com/oorabona/node-liblzma>), loaded at run time as a separate package that can be replaced.            |
| `axe-core`                      | MPL-2.0                          | Direct dependency   | Unmodified accessibility checker (<https://github.com/dequelabs/axe-core>), loaded as a separate file and run inside the page that is checked.                         |
| `caniuse-lite`                  | CC-BY-4.0                        | `next`              | Browser support data from caniuse.com, used while building.                                                                                                            |

The LGPL components are not modified and are not linked into this project's own code. Anyone
who redistributes a build that contains them must keep their licence text beside them and
keep them replaceable.

## Applications the product generates

A generated full-stack app declares its own dependencies and installs them from the npm
registry. This product does not redistribute them. Its production set is Hono,
`@hono/node-server`, `@hono/zod-openapi`, Drizzle ORM, PGlite, `pg`, React and Zod, all MIT
or Apache-2.0. The licence of every package in its lockfile, development tools included, is
recorded in `scripts/generated-app-licenses.json` and checked by the audit.

## Container images

The local sandbox builds its runtime image on the user's own machine from the official
`node:24-slim` image, pinned by digest in `packages/infrastructure/src/container-assets.ts`,
plus pnpm (MIT). The image is pulled from Docker Hub and never redistributed by this
project. It is based on Debian and contains packages under the GPL and other licences; the
texts are inside the image under `/usr/share/doc`. The qualifier's optional PostgreSQL check
pulls the official `postgres:18.7-alpine` image in the same way.

Development-only tooling (Electron Forge, Vitest, ESLint, Prettier, WebdriverIO,
Puppeteer, axe-core) is not redistributed with the product. Most of it is MIT, ISC, BSD or
Apache-2.0; axe-core is MPL-2.0. The audit covers what is installed in production and does
not review development tooling.

## Regenerating this file

```bash
node scripts/audit-licenses.mjs
```
