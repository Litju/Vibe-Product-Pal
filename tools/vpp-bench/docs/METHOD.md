# Method

## From a task to a result

1. The agent gets `TASK.md` and, for some suites, a starter. `validate` proves that neither holds
   anything only the evaluator should know.
2. It hands over a folder. The harness hashes it and keeps it.
3. The judge writes one line for each requirement: met, not met, or not reached.
4. The outcome follows from the recorded facts by one function, `decide` in `runner/record.ts`.

What each outcome means, how trials are counted and what may be compared is in
`spec/protocol-v1.json`. The file is frozen: its hash is in `spec/protocol-v1.sha256`, every record
carries it, and `report` and `compare` refuse to work when it differs. The main points:

- PASS and FAIL are results. INVALID, UNSUPPORTED and NOT_RUN are not, and are shown beside them.
- Reaching a limit of requests, tokens or time is a FAIL, because the limit is part of the task.
- An invalid trial may be repeated once. Both are kept.
- Under 10 results only counts are given, with no rate. From 10 on, a rate comes with a 95 percent
  Wilson interval, and with the range it would have if everything without a result had failed or passed.
- A comparison is paired by task, uses the exact McNemar test, and draws no conclusion from fewer than
  6 pairs that differ.

## Why a judge can be trusted

`registry/control-matrix.json` is written by running every control. For each task it has:

| Control                     | What it shows                                                           |
| --------------------------- | ----------------------------------------------------------------------- |
| Reference                   | A good answer passes                                                    |
| Alternative                 | So does a good answer that shares no design, name or code with it       |
| One defect for each rule    | The judge fails it _at that rule_. Failing somewhere else is not enough |
| Empty, forged and skipped   | Nothing, a false claim, or a part left out does not pass                |
| Reference, checks backwards | The order of the checks does not matter (Backend and Full)              |

A test fails when a task lacks a control, when a control did not do what it should, or when a task or
the evaluator changed after its controls were run.

Defects are changes to the source of the reference app. Each has to match exactly one place, so a
control that changed nothing cannot be built.

`bench export-check` judges a repository that the product itself exported, without a model, from its own
sample plan. It shows that what the product really makes can pass this judge.

## What a record holds

Commit and source trees of the product, model, hashes of the protocol, evaluator, runner and images,
fingerprint of the task, hash of the folder that was handed over, limits, requests and how each ended,
tokens as reported and as counted, time, tool calls, turns and button presses of the person, anything a
human did, stages, every check, security findings, how the run ended and why, and proof that its
containers are gone. `bench replay` works the outcome out again from that, offline.

## Limits, held before a request is sent

`runner/gateway.mjs` stands between the product and the provider. A request leaves only after it has
taken a numbered place on disk, and only while requests, tokens and time are left. Tokens can go over by
the requests that were under way, which is recorded. A request that is still open when the time is up is
cut off. `runner/totals.ts` refuses to start a trial that the rest of the plan's allowance could not cover.

## What this benchmark cannot tell

- **Whether a plan is good.** The judge of plans finds what was said, told wrongly, left out or
  approved. It cannot tell clear writing from clumsy writing, or a good idea from a bad one. Somebody
  who writes one stiff sentence for each fact passes.
- **Every right wording of a plan.** That judge reads words, not meaning, and is strict on purpose. A
  statement on something the person said has to be in a form it knows, hold no word that no right
  wording has, and hold no "not", "maybe" or "except" outside of that form. The brief says so. A
  sentence that is right but freer than that is refused, so a failure at `fact:` means "not said in a
  readable way", and is worth reading before anything is concluded from it. A wrong sentence made only of the
  person's own words in a known form can still get past it.
- **Every made-up thing in a plan.** Graded are numbers, names with a capital or of a known product, and
  anything added to what the person did say. A made-up wish on a subject of its own, in plain words and
  without a number, is not noticed. The comparison of two options is free text, and only its known good
  and bad sides and their opposites are read.
- **Whether a page is beautiful.** It checks that a page works, fits a phone and is accessible.
- **Whether an architecture is wise.** The served API is checked. Drawings and decision records are not
  graded, because no check was found that tells a good one from a bad one.
- **Whether a repository's own tests are any good.** That they ran is read from their own output, and a
  script that prints the right line would pass that one check. It would not pass any other.
- **Product or model.** When an app is wrong, the record cannot say which of the two was at fault. The
  class `model` exists for the case that the product says so, and the driver cannot see that yet.
- **Much from few tasks.** Ten tasks a suite, in families that share a product, support no broad claim.

A page runs in the judge's browser, inside the judge's container. Chromium's own sandbox is off there, as
the container has no rights to set one up. A page that broke out of the browser could read the job of
its own check. It could not reach the network or this computer.
