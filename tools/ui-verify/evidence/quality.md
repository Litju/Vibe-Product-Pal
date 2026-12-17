# Automated quality evidence

Workspace: `Vibe-Product-Pal-Atelier`
Node: `v24.14.0`; pnpm: `9.15.4`

- `pnpm run typecheck` — passed (desktop, six workspace packages, web, product-pal-agent).
- `pnpm run lint` — passed. ESLint emitted 13 existing `no-console` warnings in desktop and package scripts; zero errors.
- `pnpm run test:unit` — passed after dependency repair and the sandbox test timeout adjustment: desktop 36, domain 100, auth 8, contracts 79, application 215, testkit 13, infrastructure 16; 467 total tests.
- `pnpm -C apps/web exec vitest run tests --poolOptions.forks.minForks=2 --poolOptions.forks.maxForks=2` — passed: 26 files, 243 tests. Two auth UX failures from an earlier highly concurrent run did not reproduce with two workers; the focused auth UX suite also passed 13/13.

`pnpm install --frozen-lockfile` restored incomplete node_modules links. Its optional `node-liblzma` native rebuild could not detect a Visual Studio C++ toolchain. Electron's package binary was downloaded with `node node_modules/electron/install.js`; with `ELECTRON_RUN_AS_NODE` unset, Electron reports `v43.2.0`.

The local adapter suite subsequently passed seven tests and the hosted adapter suite passed four, including generated and project-supplied lockfiles. The hosted adapter tests use the repository's remote machine test double. The [Linux CI run for the final implementation](https://github.com/Litju/Vibe-Product-Pal/actions/runs/49958368587/job/153987168373) passed formatting, lint, TypeScript, license checks, automated tests and the web production build at `071ec83`.

The isolated UI harness retains the archive's pinned Puppeteer version. During setup, `npm audit` reported four high-severity dependency findings in that harness (`chromium-bidi`, `puppeteer-core`, `ws` and `zod`).
