# Atelier — the VibeProductPal redesign

A full redesign of every screen, component and state of VibeProductPal, delivered
as standalone SVG boards. The [shared web and Electron studio](../../apps/web/src/product) implements these boards.
The [UI verification harness](../../tools/ui-verify/README.md) compares running states against them.

- **Browse:** open [`index.html`](index.html) — a gallery of every board.
- **Any board on its own:** open a file in [`svg/`](svg/). Each SVG embeds the
  exact font subset it uses, so it renders identically offline and on any
  machine. Opened directly in a browser, boards respond to hover and animate
  (orbit, caret, skeleton); everything respects `prefers-reduced-motion`.

## The language

| Principle               | In practice                                                                                                                                                                   |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Light is hierarchy**  | Chiaroscuro depth. Planes rise toward a lamp (above, slightly left) and grow lighter with long soft shadows; _shallows_ — canvases, code, inputs — sink below the ground.     |
| **One hue**             | A warm umber (about 35°) at near-zero chroma, fourteen lightness steps. No hue anywhere: meaning is shape (sealed, dashed, slashed, hatched), weight and position.            |
| **Proportion**          | Plan uses the golden split (brief 550 : conversation 890). Every later step gives the artifact the room and puts Product Pal in a 360–384px margin. 8-point grid throughout. |
| **Propose, then apply** | Anything Product Pal prepares is drawn _proposed_ — hatched and dashed, “Not applied yet” — until a person applies it.                                                      |
| **One step at a time**  | Five Roman-numeral steps in the header, joined by a rule that is drawn solid as each step is accepted. One stage bar under every artifact names the next move.               |

Type: **EB Garamond** (a revival of Claude Garamond’s 16th-century roman) for
titles, the brief, numerals and Product Pal’s marginal voice; **Inter** for the
interface; **JetBrains Mono** for code, paths and identifiers. Motion is
_sfumato_: `cubic-bezier(.2,.8,.2,1)`, 90 / 160 / 240 / 360ms.

Contrast is measured, not claimed: every text-bearing pairing is computed on
board 01, and `ink-3` was lifted to `#9D958A` so muted text clears WCAG AA on
every surface up to `plane-5`.

## Boards

| Group         | Boards                                                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Atelier       | `00` cover                                                                                                                                             |
| Foundations   | `01` colour · `02` type · `03` depth & light · `04` proportion & breakpoints · `05` icons, marks & motion · `06` interaction & iteration               |
| Components    | `10` controls · `11` navigation & chrome · `12` feedback, progress & empty states · `13` Product Pal · `14` canvases, rows & editor                     |
| Entry         | `20` sign in · `21` create account (error) · `22` account security · `23` opening a workspace · `24` workspace could not open                          |
| Projects      | `30` studio · `31` card menu · `32` rename · `33` delete · `34` archived + undo · `35` first run · `36` loading · `37` could not load                    |
| I · Plan      | `40` fresh · `41` Pal writing the brief · `42` editing a line · `43` review spread · `44` saved, Structure unlocked                                     |
| II · Structure | `50` not started · `51` reviewing Pal’s proposal · `52` canvas with inspector · `53` Pal unavailable                                                   |
| III · Design  | `60` not started · `61` editor with inspector · `62` focus mode, multi-select & align                                                                  |
| IV · Preview  | `70` not built · `71` live prototype · `72` source workbench, problems & a proposed fix                                                                |
| V · Export    | `80` prepare & check · `81` ready, manifest visible · `82` saved                                                                                       |
| Responsive    | `90` narrow projects · `91` narrow plan · `92` Product Pal sheet · `93` medium 1024 with Pal folded                                                     |

### Where each board lands in the code

| Board(s)     | Current source                                                                                                   |
| ------------ | ---------------------------------------------------------------------------------------------------------------- |
| 01–06, 10–14 | `apps/web/app/globals.css` (tokens and every class)                                                              |
| 11 header    | `product/components/StudioHeader.tsx`, `JourneyRail.tsx` (`ArenaIconRail`), `ArenaWorkspace.tsx` (`StageFooter`) |
| 13, all Pal  | `product/components/ProductPalRail.tsx`, `beautiful-ui/ProductPalPrimitives.tsx`, `prompt-kit/PromptInput.tsx`   |
| 20–22        | `client/auth-ux.tsx`, `client/auth-gate.tsx`, `client/development-gate.tsx`                                      |
| 23–24        | `client/product-entry.tsx`, `client/web-vpp-shell.tsx` (loading / failure)                                      |
| 30–37        | `product/components/ProjectsWorkspace.tsx`                                                                       |
| 40–44        | `product/studio/BrainstormWorkspace.tsx`, `components/ConfirmationReview.tsx`                                    |
| 50–53        | `product/studio/SystemGraphWorkspace.tsx`, `client/SystemArchitectureProposalPanel.tsx`                          |
| 60–62        | `product/studio/DesignWorkspace.tsx`                                                                             |
| 70–72        | `product/studio/ProductWorkspace.tsx`, `studio/CodeMirrorSourceEditor.tsx`                                       |
| 80–82        | `product/studio/ExportWorkspace.tsx`                                                                             |
| 90–93        | `web-vpp-shell.tsx` narrow layout, `use-wide-layout.ts`                                                          |

## What is new versus today’s product

The boards redesign what exists, using the product’s real vocabulary, states,
copy and data. Where a board goes further, it is listed here so each change can
be accepted or rejected deliberately.

**Layout and composition**

1. The journey moves from the left rail into the header as a Roman-numeral stepper (semantics unchanged: `nav[aria-label="Project steps"]`, locked steps disabled).
2. Plan gives the conversation the major golden share; the brief becomes a folio on the left.
3. One stage bar replaces the two stacked footers (arena footer + `StageFooter`).
4. Plan review becomes a two-page spread (“What we know” / “Open questions”) with Pal in the margin.
5. Projects become a card grid with journey ticks and an Active / Archived switch.
6. Product Pal can fold into a 56px margin tab on wide screens (today it is always open, resizable). Narrow keeps a bottom sheet.
7. The Design inspector moves lock and visibility into its header and groups fields into collapsible sections.
8. The Preview source tree shows every file (today it filters to `src/`).

**Product Pal**

9. Tool chips and task progress merge into one work log; the context card becomes a single context line.
10. Starter prompts in the empty conversation (new).
11. Brief lines show who wrote them (“by you” / “by Product Pal”) — read from the existing lineage.

**Small affordances**

12. “Undo” on the archive toast; “Back to projects” on the workspace-failure screen.
13. Export shows each file’s size and short SHA-256 (both derivable from `ExportFile`), and run instructions after saving (`pnpm install && pnpm dev`, from the generated `package.json`).
14. Toasts appear top-centre of the active work area rather than the window.

**Needs data or behaviour the product does not have yet**

15. Structure proposals ghosted directly on the canvas (today the proposal is a list; positions for prospective parts would need deciding).
16. A per-arena “changed after it was saved” notice — the data exists (`downstreamStatus`), only Export surfaces it today.
17. The inline squiggle and hover tooltip on a code line in board 72 need line/column on `SourceDiagnostic`, which today carries only `severity`, `file` and `message`. The Problems panel itself uses only what exists.

## Content

Example content is the repository’s own seeded journey
(`scripts/seed-journey-project.mjs`) — the climbing route log — plus a second
example project written in the same spirit. Generated file paths, tool names
(`brainstorm_update`, `system.compose-architecture`, …), brief fields and copy
are the product’s real ones. Revision numbers, timestamps, file sizes and hashes
are illustrative.

## Rebuilding

The boards are generated from one token set and one component library, so every
screen is assembled from the same parts.

```
generator/
  lib/tokens.mjs      palette, type, space, motion, contrast maths
  lib/svg.mjs         primitives, metric-accurate text, wrapping, clipping
  lib/defs.mjs        depth filters, lamplight gradients, patterns, interaction CSS
  lib/base.mjs        surfaces, buttons, fields, chips, marks, orbit
  lib/nav.mjs         brand, header, stepper, stage bar, menus, dialogs, toasts
  lib/pal.mjs         Product Pal: header, messages, work log, proposals, composer
  lib/artifacts.mjs   brief, structure canvas, design editor, code workbench, cards
  screens/*.mjs       one module per board group
  fonttool.py         font metrics + per-board subsetting (fontTools + brotli)
```

```bash
# Node 24, and a Python with fontTools and brotli
PYTHON=/path/to/python node design/redesign/generator/build.mjs          # everything
PYTHON=/path/to/python node design/redesign/generator/build.mjs plan     # boards matching "plan"
/path/to/python design/redesign/generator/fonttool.py metrics                  # only if fonts change
```

Icons are read straight from the installed `lucide-react`, so the generator
expects `pnpm install` to have run.

## Licences

Fonts in `generator/fonts/` are the fontsource builds of Inter, EB Garamond and
JetBrains Mono, each under the SIL Open Font License 1.1 (licence files
alongside). Icons are Lucide, ISC.
