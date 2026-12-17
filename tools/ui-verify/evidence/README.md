# Atelier integration verification

The public baseline was Litju/Vibe-Product-Pal main at `239e5adc467ad14424c742ebae4d092357f9cff1`. The supplied gzip archive had SHA-256 `5e2b5a8ab406e831bdee43db5fa1d5ecbe3407467cfe574c582eac099b5facb8`. Every tracked baseline file was present. The integration imported the changed implementation and all 47 design boards, including the 35 application states. Archived run logs were excluded.

## Source accounting

With the baseline sandbox implementation, the new cache regression failed in diff extraction with `Local working tree exceeds the bounded source-file limit`. Its package script wrote 205 synthetic cache files to the task's home, then the test edited a canonical source file.

With the repaired implementation, all six bounded-local sandbox tests passed on Windows with Node 24.14.0 and pnpm 9.15.4. The diff contained the edited source alone. The separate 201-source-file case still raised the limit error. The same suite also exercised revision validation, the restricted child environment, and export clean-room qualification.

```sh
pnpm -C packages/infrastructure exec vitest run tests/bounded-local-execution-sandbox.test.ts
```

## Verification harness

The runner and gate logic passed 33 tests across eight suites. The [test output](harness-tests.log) records the individual cases. The repository formatting check passed. The production dependency license check enumerated 34 packages and reported no problems.
