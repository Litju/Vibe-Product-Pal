# Desktop verification

- Source snapshot: `071ec83` (`Exercise the visible desktop create action and retry Windows profile cleanup`), with formatting-only changes to `packages/infrastructure/src/vercel-sandbox-adapter.ts` and its test copied into the isolated build. The production build restored `next-env.d.ts` to the production route-types path before packaging.
- Isolation: built and packaged in a temporary clone with clone-local pnpm dependencies; the active web dev server and its `.next` output were left untouched.
- Web production build and Electron Forge packaging: **PASS**. Next compiled, type-checked, generated all seven static pages, staged the canonical standalone runtime, and Forge produced the Windows packaged app. Non-failing build diagnostics: Turbopack reported a broad NFT trace through the local execution sandbox; Rollup left optional `@opentelemetry/api` external.
- Packaged Electron E2E: **PASS**, 6/6. Fixed the test selector to target the visible empty-state create action instead of the visually hidden duplicate in the header.
- Packaged multi-arena journey: **PASS**, 23 steps, 0 failures. Project creation, accepted Plan, Structure, Design, Prototype check, Preview, Export, and reopen persistence all passed. The Windows profile cleanup uses async `node:fs/promises.rm` with bounded retries so Chromium can release profile locks.
- Desktop lifecycle: **PASS**, 9/9. The packaged app created and reopened a project, stayed loopback-bound, stopped its server on quit, and restored the project after relaunch. No live-provider qualification was run; these gates do not establish live-provider behavior.
- Twin parity: **PASS**, 8 semantic, 2 canonical state, 5 visual checks, 0 failures. Canonical journey and revision matched; rendering matched at 1440×900, 1280×800, 1024×768, 768×1024, and 390×844.

## Staging deviation

This host has Docker available, but the desktop staging script requires Eve's just-bash template. Eve exposes `EVE_DOCKER_PATH` as the Docker CLI override and no supported environment switch to pin just-bash. For this build only, `EVE_DOCKER_PATH=__vpp_no_docker__` made Eve choose its just-bash fallback during staging. No runtime isolation or product backend configuration was changed.
