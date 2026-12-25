# Audit of VPPBench 0.1, and what version 1 does about it

Subject: the unpublished harness at commit `eba2c57`, read and run on 2026-12-23. "Tried" means that the
answer described was given to the old judge and the result is what it said. Protected tasks are spoken of
only by number.

**Verdict: of the 60 pilot tasks and 4 upstream ones, none had a judge that could be relied on.** The old
self-test passed 169 of 169 because its good answers were copies of a few files made to fit the judge.
Version 1 keeps the suites, the ten product families, the task counts, the request gateway and the idea
of reading an app by meaning, and replaces the judges, the tasks' rules and the controls.

## Critical

| #   | Finding                                                                                                                                                                                                    | Evidence                                                                                                                                                                                                         | Now                                                                                                                                                    |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| C1  | A useless page passed Frontend. For 9 of 10 tasks the judge only asked whether pressing the first button changed anything.                                                                                 | Tried: a page with one button that prints the time passed `VPP-FE-001`, `-003` and `-006`, 6 of 6 checks each.                                                                                                   | Each task has its own actions, read back from the API. A picture-only control has to fail.                                                             |
| C2  | The same answer was "gold" for unrelated products. One `/items` server, byte for byte, was the good answer of all 12 Backend and all 10 Full tasks. One page was the good answer of all 10 Frontend tasks. | File hashes. Tried: an expense repository passed the clinic's Delivery task. An expense server passed every behaviour check of the clinic and of the review desk, and failed only on a label such as `REQ-BE-3`. | Each family has its own things and rules. Each rule has a defect that has to fail at that rule.                                                        |
| C3  | Submissions ran on the computer itself, with its network, its files and the evaluator's folders in reach.                                                                                                  | `spawn(process.execPath, …)` in the Backend, QA and Delivery judges.                                                                                                                                             | Only in a container without network, mounts or rights. Without Docker the harness stops. `qualify` looks from inside the box.                          |
| C4  | The judge believed what a submission said about itself: `stakeholderApproved`, `reloadSurvived`, `midstreamChangeHandled`, and `trace-links.json`.                                                         | Tried: a list of loose words with `"stakeholderApproved": true` passed `VPP-IDEA-002`, 7 of 7 checks.                                                                                                            | Approval, state and turns come from the runner. Files that claim success are ignored, and a control does claim it.                                     |
| C5  | A correct product could not pass 5 of 6 suites, because file names, fields and revision words were asked for that no brief mentioned.                                                                      | The old `DIAGNOSTIC_QUALIFICATION_V0_3.md`, confirmed in the code: `src/index.js`, `approved-1`, `architecture.json`, `/items`, headers for roles.                                                               | A brief is made of the sentences that are checked. `validate` fails when one is missing. An app the product itself exports is judged on the same path. |

## High

| #   | Finding                                                                                                                                              | Evidence                                                                                                                         | Now                                                                                                                      |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| H1  | QA asked for a fix and never looked at it.                                                                                                           | Tried: `VPP-QA-001` passed with no fix handed over.                                                                              | The fix has to pass hidden tests. Two controls have none, or a wrong one.                                                |
| H2  | QA refused good tests for their style: no `assert.`, any mention of `process.env`, `fetch` or `.skip`.                                               | Tried: a right test that throws an error was failed as "gaming".                                                                 | Tests are judged by what they tell apart. The box has no network, so words need no policing.                             |
| H3  | QA had one right version of each module, so a test tied to how it was written passed. Several tasks had one wrong version.                           | The oracle files.                                                                                                                | Two right versions that differ in form, three or four wrong ones, and a control that is too strict.                      |
| H4  | Idea found a fact when any one of about ten common words was there, such as "months", "requires" or "metrics". Denying a fact counted as stating it. | The keyword lists; C4.                                                                                                           | All parts of a fact in one sentence of its own, told rightly and not denied. Controls leave out, falsify and deny facts. |
| H5  | Backend tasks named special rules and did not test them: clinic overlap was "the same slot twice", stock was never lowered, reviews had no status.   | The judge had one script for all tasks.                                                                                          | Overlap in six forms, touching times, moving, racing, stock that runs out, status chains, stale edits, other clients.    |
| H6  | Protected tasks, with answers, sat in the same folder and branch as the public ones, and their families were named in the documents.                 | The old registry and docs.                                                                                                       | Outside the repository, behind a hash. See [HOLDOUT.md](HOLDOUT.md).                                                     |
| H7  | The protected tasks were judged by the weakest controls: one good and one bad answer each.                                                           | The old control lists.                                                                                                           | The same controls as the public ones.                                                                                    |
| H8  | Full was five separate tasks laid side by side, plus three claims (C4). It never looked at one app from end to end.                                  | `full-oracle.ts` sent five folders to five judges.                                                                               | One repository is judged for everything the person asked for, with the later change.                                     |
| H9  | An error inside the judge could become a result of the product.                                                                                      | The same pattern turned up in this version's own browser check while it was being built, and the alternative control exposed it. | Only an explicit unmet requirement counts against the app. Any other error makes the trial INVALID.                      |

## Medium

| #   | Finding                                                                                                                           | Now                                                                                                                    |
| --- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| M1  | PRODUCT_LIMITATION, POLICY_VIOLATION and INVALID were mixed with failures, or left out of the rate by the words in an error text. | Five outcomes and eight failure classes, worked out by one function from the ledger and the checks.                    |
| M2  | Limits on tokens and time were noted after the fact.                                                                              | Both are held in the gateway, before a request is sent.                                                                |
| M3  | Architecture was graded by whether eight headings existed.                                                                        | Not graded. No sound check was found, and the documents say so.                                                        |
| M4  | Delivery needed `package-lock.json` and 15 seconds. The product exports a pnpm lockfile.                                          | npm or pnpm, or no packages at all. Generous time limits.                                                              |
| M5  | A lockfile could name any address, and `npm ci` ran on the computer.                                                              | Only the public registry. Packages are fetched by name in a separate container that has none of the submission's code. |
| M6  | The scoring rules were spread over documents and code.                                                                            | One frozen file with a hash that `report` and `compare` insist on.                                                     |
| M7  | Rates and intervals were shown for one or two results.                                                                            | None under 10.                                                                                                         |
| M8  | Controls did not cover each rule, and nothing failed when one was missing.                                                        | A test fails when a task or a rule lacks its control.                                                                  |

## Low

- `VPP-FE-002` had broken characters in its brief (`?Last week?`, `1440?900`).
- Old briefs spoke of tools and headers in words a person would not use.
- Several documents described controls that were never run on the path a product takes.

## By suite

"Sound" is about the old version.

| Suite                   | Tasks                        | Old judge                                                      | Sound                                                                           | A right answer could pass          | A bad or empty answer could pass                   |
| ----------------------- | ---------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------- |
| Idea                    | 001–008 and 2 protected      | Word lists                                                     | No                                                                              | Only with undocumented field names | Yes (C4, H4)                                       |
| Idea                    | 005, look only               | State before and after                                         | Partly: the state check was right, the answer needed 40 characters and one word | Yes                                | Yes, any short text                                |
| Backend                 | 001–008 and 2 protected      | One script on `/items`                                         | No                                                                              | No (C5)                            | Yes, another product's server but for a label (C2) |
| Frontend                | 001, 003–008 and 2 protected | "Something changed"                                            | No                                                                              | Yes                                | Yes (C1)                                           |
| Frontend                | 002                          | Real actions on fixed ids `#period`, `#revenue`, `#chart rect` | Partly                                                                          | Only with those ids                | No                                                 |
| QA                      | 001–008 and 2 protected      | Runs tests on wrong versions                                   | Partly: the best of the old judges                                              | Not in every style (H2)            | Yes, without a fix (H1)                            |
| Delivery                | 001–008 and 2 protected      | Files, checksums, `npm ci`, own tests                          | No                                                                              | No (C5)                            | Yes, another product (C2)                          |
| Full                    | 001–008 and 2 protected      | Five of the above and three claims                             | No                                                                              | No                                 | Its parts could                                    |
| Upstream                | 4                            | As their suites                                                | No                                                                              | As their suites                    | As their suites                                    |
| Live idea to repository | 2 ideas                      | Reads the API by meaning                                       | Yes, for what it checks                                                         | Yes                                | No                                                 |

The last row is the judge behind the recorded idea-to-repository runs. It was sound in method and ran on
the computer itself. Its way of finding things by meaning is what version 1 is built on.

**Order.** The old Backend script used the records of one check in the next. Every check now makes its own,
and a control runs them backwards.

**Answers in reach of the agent.** The old live path kept its tasks and answers apart from the product, but
QA and Backend submissions could read the evaluator's folder while they were judged (C3). Now `give`
writes only the brief and the starter, and `validate` searches both for anything the judge knows.

## Files of the old harness

| Kind                  | What                                                           | Where it went                                                   |
| --------------------- | -------------------------------------------------------------- | --------------------------------------------------------------- |
| Public core           | Request gateway, source registry, the method of the live judge | Here, changed                                                   |
| Public core, replaced | Old judges, runner, simulator, reports                         | Not taken over; still in the old branch                         |
| Public tasks          | Families of the 48 development and validation tasks            | Here, rewritten                                                 |
| Protected             | 165 files of the 12 protected tasks, and their new form        | The pack outside the repository                                 |
| History               | 14 first runs and 15 idea-to-repository runs                   | `registry/historical-ledger.json`: dispositions and hashes only |

Nothing was deleted from the old branch, its folders or the evidence. The branch must not be merged or
published, because its history holds the protected tasks.

## Found by the new controls while they were being built

These were faults of version 1 itself, each caught by a control and corrected before the final run:

- the alternative app showed that the link to the first page could be taken for the link to a list;
- it showed that a page loaded anew after a form broke the judge's browser, and was counted as a failure (H9);
- the reference app showed that a team's correct total could be taken for another team's record;
- a protected plan showed that a short but complete sentence was refused as "loose words".
