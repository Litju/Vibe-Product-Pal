# Atelier integration verification

The public baseline was Litju/Vibe-Product-Pal main at `239e5adc467ad14424c742ebae4d092357f9cff1`. The supplied gzip archive had SHA-256 `5e2b5a8ab406e831bdee43db5fa1d5ecbe3407467cfe574c582eac099b5facb8`. Every tracked baseline file was present. The integration imported the changed implementation and all 47 design boards, including the 35 application states. Archived run logs were excluded.

## Source accounting

With the baseline sandbox implementation, the new cache regression failed in diff extraction with `Local working tree exceeds the bounded source-file limit`. Its package script wrote 205 synthetic cache files to the task's home, then the test edited a canonical source file.

With runtime caches isolated, all six initial bounded-local sandbox tests passed on Windows with Node 24.14.0 and pnpm 9.15.4. The diff contained the edited source alone. The separate 201-source-file case still raised the limit error. The same suite also exercised revision validation, the restricted child environment, and export clean-room qualification.

The full browser interaction suite then uncovered a second cause. A generated prototype starts without a canonical lockfile. Generating its lock in the source tree made promotion reject the user's edit with `Sandbox diff contains an unrelated source change`. Generated locks now live in the session-private runtime directory. A project that supplies its own lock still installs against that lock. The new regression executes lock generation, frozen installation, type checking, editing and diff extraction. All seven local sandbox tests passed.

In the browser, the original full run passed 25 of 26 interactions. The focused rerun on a fresh server passed the formerly failing check, including the canonical readback of the saved source after Run checks. See the [initial and focused per-check results](interactions.json). The final independent browser run passed all 26 interaction checks, including prototype editing after checks, live repaint, Save preview, and writing the edited file and SHA256SUMS through the export flow. See the [final interaction receipt](interactions-3169.json) and [run notes](interactions-3169.md). After tightening the tab-order assertion, its [focused rerun](interactions-3169-tab.json) also passed with visible rings on all 30 reachable Projects buttons, each visited once.

```sh
pnpm -C packages/infrastructure exec vitest run tests/bounded-local-execution-sandbox.test.ts
```

## Verification harness

The runner and gate logic passed 33 tests across eight suites. The [test output](harness-tests.log) records the individual cases. The repository formatting check passed. The production dependency license check enumerated 34 packages and reported no problems.

See the [browser fidelity runs](browser.md), [five-viewport accessibility gate](accessibility.md), [desktop package and parity gates](desktop.md), and [code quality results](quality.md).
