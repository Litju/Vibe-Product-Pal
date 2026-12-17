# Browser interaction verification

The harness ran in a separate checkout with its own dependencies.
- Server: `http://localhost:3169`, Next.js 16.2.11, Node 24.14.0; mock model enabled and provider/database credentials unset.
- Full run: `node interactions.mjs` — **26/26 passed**, 0 failures, 0 defects, 0 errors, 0 not run. Raw runner receipt: [interactions-3169.json](interactions-3169.json). Exact runner snapshot for that run is retained under ignored output at `tools/ui-verify/out/interactions/interactions-3169-runner.mjs`.
- Final Projects tab check: **1/1 passed** on the final runner. The [focused receipt](interactions-3169-tab.json) shows that it visited all 30 visible enabled controls in the Projects workspace exactly once; each focus stop had a visible ring. Next's devtools portal or `body` is accepted only after all in-app controls have been reached.
- Style repaint: an initial full-run sample read 0.0% red and failed once; isolated retry and full-suite rerun both passed with 0.0% → 9.8% red after the saved stylesheet edit.

The initial tab failure was a harness scope issue: with one project, Tab reached Next's `<nextjs-portal>` after all six in-app controls. The final focused rerun verifies every actual Projects button and does not exempt any in-app focus stop.
