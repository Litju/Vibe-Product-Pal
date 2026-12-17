# UI verification harness

A small, local harness that checks the running web app against the Atelier
boards in `design/redesign/svg/` and exercises it the way a person would —
pointer, keyboard and narrow screens — in a real Chromium. It is not part of
the pnpm workspace and ships nothing into the product.

## Setup

```sh
# 1. The app, from the repository root (in-memory projects, mock model):
VPP_EVE_MOCK_MODEL=1 pnpm dev            # http://localhost:3000

# 2. The harness's one dependency (puppeteer-core, no bundled browser):
cd tools/ui-verify && npm install

# 3. Any Chrome or Chromium binary:
export CHROME_PATH=/path/to/chromium
```

`VPP_ORIGIN` overrides `http://localhost:3000`. Every script seeds its own
projects through the canonical API with the development identity, so the dev
server's in-memory store is all it needs. Use a dedicated development server
for each run. The Projects scenarios clear the project list while building
their fixtures.

## Outcomes and exit codes

Every script says what it verified and what it did not. Nothing that was not
executed can come out as a pass.

| Outcome   | Meaning | Exit |
| --------- | ------- | ---- |
| `PASS`    | The check ran to the end; every expectation held. | 0 only if everything passed |
| `FAIL`    | A product verdict: an expectation about the product did not hold (a visual finding, a focus that went elsewhere, a save that did not land). | 1 |
| `DEFECT`  | `interactions.mjs` only. A check listed with a known defect stopped at that defect's own assertion, **after** the operation under test ran (`requires` names the steps that must have been reached), and the evidence — the server's own answer — matches the defect's `signature`. Any other failure of that check is `FAIL` or `ERROR`. A reproduced defect is not a pass. | 1 |
| `ERROR`   | The run could not verify: a seed was refused or could not be sent, the server did not answer, a scenario never reached the state it claims to show, a harness bug threw. Fatal — the run stops and the rest is reported `NOT RUN`. | 2 |

Before anything runs, a **preflight** proves the app answers and serves every
API route the harness writes through (Next's dev server occasionally fails to
discover nested routes and answers 404; that is reported as an environment
error, not as dozens of failures).

The runner's rules are unit-tested without a browser, including the negative
cases (a "fetch failed" during seeding of a known-defect check is an `ERROR`,
an unrelated expectation is a `FAIL`, different evidence is a `FAIL`):

```sh
node --test tools/ui-verify/runner.test.mjs
```

## Scripts

| Script             | What it does |
| ------------------ | ------------ |
| `compare.mjs`      | For each board: reproduces the board's state in the app at the board's size, renders the SVG, runs the fidelity engine (`fidelity.mjs`) and prints `PASS`/`FAIL` per board with every finding and every allowed deviation with its reason. Each scenario proves it reached its state (every click waits for its control to be enabled, every step waits for its result — no fixed sleeps gate a state) before anything is captured; one that cannot is an `ERROR`. Writes `out/compare/<board>.png` (app \| design), `-overlay.png` and `-heat.png`. `node compare.mjs '^(52\|61)'` filters boards by regex. `VIEWPORT=390x844 node compare.mjs` reproduces every state at another size and judges what is wrong at any size (text cut without an ellipsis, collisions, escapes, page errors). |
| `interactions.mjs` | Interaction checks in a real browser: tab order and focus rings, menus, dialogs, the journey stepper, writing/saving a plan line, review and save, the composer, folding Product Pal, canvas search and selection, design nudging and typed inspector values (Enter commits, Escape reverts), **source editing** (autosave after a quiet pause, Ctrl/Cmd+S saves at once, changed-tab mark, a style edit repaints the preview), Run checks on a built prototype, a type error reported per file with code and line, Save preview → Prepare Export → Export writing the edited file plus `SHA256SUMS` (through a stubbed File System Access picker), the medium drawer, the narrow sheet's focus trap and the narrow ask bar never covering content. The post-check editing regression requires the persisted file to contain the new text. `node interactions.mjs 'source'` filters checks by name. |
| `selftest.mjs`     | Checks the checks. Each case breaks something on purpose — injected CSS, an injected server fault (`FAULT`), a simulated network failure (`SIMULATE_FETCH_FAILURE`), a dead server — and asserts the exit code, the finding printed, and what must not be printed (e.g. `DEFECT` for an unrelated failure). |
| `runner.mjs`       | The outcome rules above, shared by the interaction checks. |
| `responsive.mjs`   | Every surface at 1440 / 1280 / 1024 / 768 / 390 with an overflow audit, screenshots in `out/responsive/`. Exploratory only — the strict gate is the repository's script below. |
| `snap.mjs`         | One ad-hoc screenshot: `node snap.mjs routelog 1024 768 Design`. Set `EVAL='<js>'` to print an expression evaluated in the page. |
| `probe.mjs`        | Evaluates one expression on the projects home. |
| `seeds.mjs`        | Seeded project states shared by the scripts. Every API call is checked (`must`) and a failed command stops the run with the step that failed; stories build the exact content the boards show. |
| `boards.mjs`       | Per-board data for the fidelity engine: `DATA` (regions whose content is data, with the reason; text patterns; anchors; allowed deviations, each with a reason) and `EXPECT` (components and states each board must show). |
| `fidelity.mjs`     | The comparison engine, below. |

### Switches

| Variable | Effect |
| -------- | ------ |
| `VPP_ORIGIN` | The app's origin (default `http://localhost:3000`). |
| `VIEWPORT=WxH` | `compare.mjs` at another size (no board; anomalies only). |
| `CPU_THROTTLE=4` | Runs every page as if on a machine four times slower (Chromium CPU throttling), to flush out scenarios that only work on a fast machine. |
| `INJECT_CSS='<css>'` | Injects a stylesheet into every page (self-test). |
| `FAULT='{"match":"<regex>","status":503,"body":{…},"times":1}'` | Answers matching page requests (`METHOD url body`) with that response (self-test). |
| `SIMULATE_FETCH_FAILURE='<regex>'` | Harness requests whose `METHOD url body` matches fail exactly as an unreachable server does (self-test). |
| `EVAL='<js>'` | `compare.mjs` / `snap.mjs`: print an expression evaluated in the page. |

### What the fidelity engine reads

Each board is compared on several independent readings, and each finding is
itemised, so "the screenshots look about the same" is never the verdict:

- **Texts** — every visible text in the DOM (clipped to what is actually shown,
  sized through transforms, input values and password bullets included) against
  every text in the SVG: matched, moved, composed differently, missing, extra,
  styled differently (size, weight, colour), or cut off. Texts the board draws
  underneath a later opaque layer (a sheet, a dialog) are not expected.
- **Clipping** — any text cut by a container that hides its overflow, without
  an ellipsis and without a way to scroll to it, or pushed out of a nowrap strip.
  Read for every text, data regions included; only pannable canvases and scaled
  thumbnails clip by design.
- **Spills** — a drawn box (visible border or background) whose in-flow content
  runs past its edge, so the edge is drawn through the content.
- **Collisions** — two texts drawn over each other where both show: at the centre
  of their overlap, the one on top must not have an opaque surface (a panel, a
  tooltip, a sheet) between it and the other.
- **Controls** — buttons, fields, switches and tabs in the board against the
  accessible controls in the page: missing, wrong kind, wrong state
  (disabled, pressed, selected, checked).
- **Panels and surfaces** — the board's panels against the page's surfaces:
  missing, misplaced, resized.
- **Structure** — edge maps (Sobel) of both images compared tile by tile after a
  small dilation; structure present in the design but absent in the app (or the
  reverse) is reported as a region, with a heat map.
- **Component appearance** — for canvas items whose position is data
  (parts, artboard items), each component is compared anchored on itself.
- **Expectations** — `EXPECT` in `boards.mjs` (e.g. "inspector shows a
  Delete item button", "the selected layer is marked").

Allowed deviations are explicit rules in `boards.mjs` and are printed with
their reason on every run.

`selftest.mjs` proves each reading can fail, with the switches above.

The repository's own responsive and accessibility gate
(`scripts/run-responsive-accessibility.mjs`, axe-core plus layout probes at five
viewports) also runs against the dev server; it imports `puppeteer-core`, which
the root workspace does not install, so point it at this harness's copy for the
run:

```sh
ln -s "$PWD/tools/ui-verify/node_modules/puppeteer-core" node_modules/puppeteer-core
CHROME_PATH=/path/to/chromium node scripts/run-responsive-accessibility.mjs
rm node_modules/puppeteer-core
```

The gate refuses to pass on a surface it did not reach: it proves the shell,
the main region, the journey step and the heading all name the requested arena,
requires every arena × viewport surface to be measured (`SURFACES=n/N`),
checks that nothing is hidden under an overlay, and that no text is cut by its
container without an ellipsis (`TEXT_CLIPPED`). Its own logic is unit-tested:

```sh
node --test scripts/verification-gates.test.mjs
```

`scripts/seed-journey-project.mjs` (used by the gate and the capture script)
checks every command it sends and validates the finished fixture
(`assertJourneyFixture`); a failed Design command stops it with
`SEED_FAILED:<step>:<status>:<message>`.

### Sandbox note

Run checks installs the prototype's dependencies inside the product's bounded
local sandbox, which deliberately passes a minimal environment. Behind a
TLS-inspecting proxy the install then cannot verify the registry. On such a
machine, make the `pnpm` on `PATH` export
`NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt`; this is a machine
setting, not a product change.

Output lands in `out/` (git-ignored).
