# Fresh browser verification

**Environment:** local web app at `http://localhost:3167`, `VPP_EVE_MOCK_MODEL=1`, Chrome, disposable in-memory fixtures, and no real provider credentials. The runner used its local development identity. Captures are under the ignored `tools/ui-verify/out/` directory.

## Board fidelity

The final full run reproduced all scenarios and passed **35/35 boards**: zero failures, zero unreproduced scenarios, and zero not-run boards. The [captured per-board receipt](fidelity.log) lists measurements and allowed deviations.

The complete pass set was Projects: 30, 31, 32, 33, 34, 35, 36, 37; Plan: 40–44; Structure: 50–53; Design: 60–62; Preview: 70–72; Export: 80–82; Entry: 20–24; narrow and medium: 90–93.

The initial run exposed four visual findings. These were fixed or narrowed, then all four passed again in the captured final run:

| Board | First run | Targeted recheck | Evidence |
| --- | --- | --- | --- |
| 41-plan-conversation | Fail: 8-tile structure difference in the live status label | Pass | The fixture seeds the garden and leaves the DOM status at 'Ready'; the SVG shows a live status. The existing dynamic header region remains unchanged. `boards.mjs` marks only the measured SVG label remainder, `[672,100,128,12]`, with that reason. |
| 62-design-focus-multiselect | Fail: 'Product Pal' label was 2.1 px low | Pass | Moved the collapsed margin label up 2 px. |
| 92-narrow-pal-sheet | Fail: extra separator line below the context row | Pass | Removed the context-row bottom border for the phone sheet. The recheck generated captures after this CSS change. |
| 93-medium-structure | Fail: same 2.1 px 'Product Pal' label offset | Pass | Rechecked after the margin adjustment. |

The harness now uses Windows-safe file URLs for board SVG navigation and a static relative import for the journey seed.
