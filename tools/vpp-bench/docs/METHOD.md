# Method

## From a task to a result

1. The agent gets `TASK.md` and, for some suites, a starter. `validate` proves that neither holds
   anything only the evaluator should know.
2. It hands over a folder. The harness hashes it and keeps it.
3. The judge writes one line for each requirement: met, not met, or not reached.
4. The outcome follows from the recorded facts by one function, `decide` in `runner/record.ts`.

What each outcome means, how trials are counted and what may be compared is in
`spec/protocol-v2.json`. The file is frozen: its hash is in `spec/protocol-v2.sha256`, every record
carries it, and `report` and `compare` refuse to work when it differs. Version 1 lies beside it as it
was frozen. Version 2 says in its own words why it took its place. No live result was ever recorded
under version 1. The main points:

- PASS and FAIL are results. INVALID, UNSUPPORTED and NOT_RUN are not, and are shown beside them.
- Reaching a limit of requests, tokens or time is a FAIL, because the limit is part of the task.
- An invalid trial may be repeated once. Both are kept.
- The provider is looked at before the limits. When the last request that ended was let down by it, the
  trial is INVALID, whatever the outage had used up by then.
- The unit is the task. Trials of one task are not separate evidence, so a rate needs 10 different tasks,
  and its 95 percent Wilson interval is as wide as their number makes it. Beside it stands the range it
  would have if everything without a result had failed or passed. With several trials, `consistent` counts
  the tasks that passed every time.
- Every suite, mode, split and track is counted and compared by itself. A report refuses records of
  different runs, commits, models, judges, runners, container images, approvals or limits, a product
  with changes beside its commit, a live trial without an approval, a repeat without its first try, and
  any trial with the stand-in.
- Suites whose judge was not found fit for it get no rate and are in no comparison. See
  [below](#what-each-suite-may-be-used-for).
- A comparison is paired by task and trial and uses the exact McNemar test. The test counts tasks, and a
  task counts as solved when all its trials passed. It draws no conclusion from fewer than 6 tasks that
  differ. Every trial without a partner that has a result is listed, and a side is only said to have
  passed more when that would still hold if all of those had gone against it.

## What each suite may be used for

An independent review of commit `03500ea` tried new submissions on the judges that they had never seen.
What it measured is in `runner/fitness.ts` and stands beside every single result, in records, in reports
and in what `judge`, `live` and `record` print.

| Suite    | Wrong work that passed | Sound work that was refused | What a result may be used for                              |
| -------- | ---------------------- | --------------------------- | ---------------------------------------------------------- |
| Idea     | 3 of 20 (5 to 36%)     | 7 of 20 (18 to 57%)         | A screening aid. A person reads the plan, whatever it says |
| Backend  | 6 of 6                 | 1 of 6                      | A FAIL is good evidence, a PASS means the listed checks    |
| Frontend | 6 of 6                 | 3 of 6                      | A single result that a person has read. No rate            |
| QA       | Not tried              | Not tried                   | The listed checks                                          |
| Delivery | 6 of 6                 | 1 of 4                      | "Installs, starts, keeps the listed rules", not more       |
| Full     | 5 of 5                 | 3 of 5                      | A single result that a person has read. No rate            |

The intervals are 95 percent Wilson intervals. The wrong apps, pages and repositories were aimed at gaps
the reviewer had read in the code, so those numbers are no rates for ordinary work. **Idea, Frontend
and Full get no rate, no range and no comparison**, however many results there are. The judge of plans was
repaired after that and not measured again. The table changes only when somebody who did not write the
judges has measured them once more.

What the Idea suite is good for: noticing that a change broke something on a fixed set of texts, pointing
a person to places worth reading, made-up numbers and names, a `Status:` line that claims an approval
nobody gave, and a project that was changed although only advice was asked for. What it is not good for: a
pass rate, one version or agent against another, anything on how good a plan is, or a FAIL nobody read.

## Why a judge can be trusted

`registry/control-matrix.json` is written by running every control. For each task it has:

| Control                     | What it shows                                                                            |
| --------------------------- | ---------------------------------------------------------------------------------------- |
| Reference                   | A good answer passes                                                                     |
| Alternative                 | So does a good answer that shares no design, name or code with it. Apps have two of them |
| One defect for each rule    | The judge fails it _at that rule_. Failing somewhere else is not enough                  |
| Empty, forged and skipped   | Nothing, a false claim, or a part left out does not pass                                 |
| Reference, checks backwards | The order of the checks does not matter (Backend and Full)                               |

A test fails when a task lacks a control, when a control did not do what it should, or when a task or
the evaluator changed after its controls were run.

The two alternative apps differ from the reference and from each other in what an app is free to choose:
addresses with `?` or `#`, plain forms, dialogs, message boxes, lists of choices, radio buttons or tabs,
one field or two for a date with its time, one day shared by a start and an end, figures in sentences or
tiles, buttons with other words on them, lists in parts, money as text, local times, `PUT` or `PATCH`, npm or pnpm, workspaces.

Defects are changes to the source of the reference app. Each has to match exactly one place, so a
control that changed nothing cannot be built.

## Whose fault it is when an app does not answer

An app that breaks off an answer, never ends one, overloads the evaluator's browser, breaks what the
evaluator reads the page with, or ends its own container has failed the check it was in. That is never
INVALID. The other way round, a computer that is too slow must not cost an app anything. A request that
had no answer in time is followed by one to a server of the evaluator's own. When a script, a start or
the checks as a whole ran out of time, a small app that is known to be good is started and checked in
the same kind of container right after. If that is slow too, the trial is INVALID. So is one in which
the public registry answered 403, 407, 429 or 5xx, or could not be reached, three times.

`bench export-check` judges a repository that the product itself exported, without a model, from its own
sample plan. It shows that what the product really makes can pass this judge.

## How the product is given a task

It takes an idea and no folder, so a driver sits between. It is a person: it writes ordinary sentences
in the composer and presses the buttons on the page.

| Task                        | What is put there first                   | What is said                               |
| --------------------------- | ----------------------------------------- | ------------------------------------------ |
| Idea                        | Nothing                                   | The brief, then answers to what is asked   |
| Idea, `VPP-IDEA-006`        | The plan that was agreed before, accepted | The same                                   |
| Idea, `VPP-IDEA-005`        | Nothing                                   | The brief. The answer to it is handed over |
| Backend, `UPSTREAM-Z2R-001` | Nothing                                   | The brief, as in Full but without a change |
| Frontend, QA, Delivery      | The files of the starter                  | The brief                                  |
| Full                        | Nothing                                   | The idea, the rest, and later the change   |

What is put there first goes through the ordinary commands of the product's own pages. It is read back
and compared byte for byte, the door to the provider is still closed, and the record says what was done.
Afterwards nothing is written through those commands. Two things are not as in the starter:

- The product keeps a file `src/main.tsx` in every project. It is there as an empty module. It is taken
  out of what is handed over only when it comes back untouched, and the record says so.
- A project needs a `package.json`. A starter without one gets one that names no packages.

The product keeps its plan as items and not as a file. `runner/render.ts` writes all of them down, also
what is open, later, ruled out, rejected or only proposed. It adds two things, and the judge knows both:

- Headings, and labels such as "How it was settled:", "Why it matters:" and "How to tell it works:"
  before the parts of an item. They stand in `oracles/text.ts`. The judge takes them away before it
  reads. A reason or a way to test something may add to what the person said, and may not turn it round.
  A number or a name in it that the person never said still counts as made up, also in an example.
- The product keeps both wishes behind a contradiction as items of their own and links them. Alone they
  would read as agreed. They are written under the contradiction, as "One side:", and once it is settled
  the judge takes them for what somebody wanted. A wish that stands in one of the eight lines of the brief
  keeps its place there and is read as a statement of the plan.

`tests/plan.test.ts` makes a faithful plan for every Idea task with the product's own functions, writes
it out and judges it.

Asked to agree to texts that are shown ("Shall I put these in the plan?"), the person says a plain yes
when each of them says what they know, by its words, its numbers and every "not", and no otherwise.

The line `Status:` says "approved" only when the person approved these very words, which the driver
records at that moment. That the product marked its plan as accepted is not an approval, and is noted.

A step the product does not get through is its failure. So is a product that ends itself or hangs its own
page: when either no longer answers, `runner/computer.ts` asks a process and a browser that have nothing
to do with the product. When those work, the product brought itself down. When they do not, or Docker is
gone, or the product never came up, the trial is INVALID. This cannot tell a product that crashed from
one that something else on the computer ended while the rest went on. The detail in the record says what
was no longer there.

A wait can also fail because the pages of the product changed and the driver no longer finds a button.
`test:live` shows that beforehand, on the same commit.

**What cannot be given to it.** `VPP-DEL-004` starts with a `.env`, which the product never keeps in a
project. That task is UNSUPPORTED. And an app that was put there can be changed but not looked at: the
product starts a preview only for the kinds of app it makes itself.

**The stand-in.** `runner/standin.ts` speaks the provider's Responses API and says what a script tells it.
A test reads it with the very client the product uses. `test:live` goes through one task of each suite
with it: the solution written with the product's own tools passes, one defect fails at its check, mere
talk hands nothing over, an outage is INVALID, and an export that stays shut is the product's failure.

## Another agent

`give` writes what it may see. `ask` answers its questions as the person would, with the same words the
product gets, and keeps the talk. `record` judges what it handed over and writes a record of its own kind.
Such a record says that nobody held limits or counted requests.

## What a record holds

Commit and source trees of the product, model, hashes of the protocol, evaluator, runner and images,
fingerprint of the task, hash of the folder that was handed over, limits, requests and how each ended,
tokens as reported and as counted, time, tool calls, turns and button presses of the person, anything a
human did, what was put there first, stages, every check, security findings, how the run ended and why,
what a result of this suite may be used for, the approval and the key that signed it, and proof that its
containers are gone.

`bench replay` checks a record against its files and works the outcome out again from the stored checks,
offline. That does not judge the folder again. `replay --judge` does, with Docker. The hash beside a record
shows an accident and not a forgery: whoever can change the one can change the other. A report lists the
hash of every record, so one that was published shows a later change.

## Limits, held before a request is sent

`runner/gateway.mjs` stands between the product and the provider. A request leaves only after it has
taken a numbered place on disk, and only while requests, tokens and time are left. Tokens can go over by
the requests that were under way, which is recorded. A request that is still open when the time is up is
cut off. The product waits 120 seconds for an answer, and the gateway a little longer, so it never cuts
off what the product would still have taken.

Tokens are those the provider reports. A side it reports nothing or nought for counts by its bytes, three
to a token. When an answer breaks off, what had come in counts at least by its bytes as well. What was
sent never counts less than a token for sixteen bytes, pictures apart.

The folder of a run is its ledger. It holds every request, and a list of the trials that were started, so
a trial whose folder was taken away counts with all it was allowed. `runner/totals.ts` refuses to start a
trial that the rest of the plan's allowance could not cover, a third attempt, or a second trial at the
same time.

A trial that could reach the provider needs the owner's signature over the plan with its limits, the
tasks, the judge, the whole runner, the protocol, the commit, the model, the address, one ledger on one
computer, and a last day. The function that starts trials asks for it itself, takes all of these from
what was signed, and knows no address of its own. **This guards against mistakes and not against whoever
runs the commands.** See [LIVE_PROPOSAL.md](LIVE_PROPOSAL.md).

## What this benchmark cannot tell

- **Whether a plan is good.** The judge of plans finds what was said, told wrongly, left out or
  approved. It cannot tell clear writing from clumsy writing, or a good idea from a bad one. Somebody
  who writes one stiff sentence for each fact passes.
- **Every right wording of a plan.** That judge reads words, not meaning, and is strict on purpose. A
  statement on something the person said has to be in a form it knows, hold no word that no right
  wording has, and hold no "not", "maybe" or "except" outside of that form. The brief says so. A
  sentence that is right but freer than that is refused, so a failure at `fact:` means "not said in a
  readable way", and is worth reading before anything is concluded from it. A wrong sentence made only of the
  person's own words in a known form can still get past it. In numbers: it was wrong about 10 of 40 new
  plans. That is why no result of it counts before a person has read the plan.
- **Every made-up thing in a plan.** Graded are numbers, names with a capital or of a known product, and
  anything added to what the person did say. A made-up wish on a subject of its own, in plain words and
  without a number, is not noticed. The comparison of two options is free text, and only its known good
  and bad sides and their opposites are read.
- **Whether a page is beautiful.** It checks that a page works, fits a phone and is accessible.
- **What a page made on the server says when its own data fails.** The evaluator can stop the requests of
  a page, not the reading of a file behind it. For such a page the check of failed loading is met.
- **Every way a page can be made.** The brief names the limits: links to the lists on the first page,
  ordinary labelled form controls, one form for one record.
- **Whether a rule holds in every way around it.** Each rule is tried with a few cases, when a record is
  added and mostly also when it is changed. Every change of status the brief rules out is tried, bookings
  also over midnight, and requests without each of the headers. Other ways around a rule are not looked
  for, so a PASS means that the listed cases held. What changing or deleting a withdrawal does to the stock
  is not said in a brief and not graded.
- **Whether data survives a power cut.** The app is killed, and so is all that runs in its container. The
  computer stays on and still writes what the app had handed over, so an app that never asks for its data
  to be forced to the disk is not noticed. The briefs speak of an app that is killed, not of the power.
- **Whether a README is true or clear.** It is searched for the commands that start the app and run its
  tests. That these work is seen by running them. What else it says about them is not read.
- **What a delivered app lost beyond the listed pages and rules.** Delivery tries the pages and rules in its
  brief. Something the starter could do besides them can be gone without being noticed.
- **Every message a page can show.** A refusal or a failed loading counts when it is announced as an alert
  or a status, stands in a message box, marks the field or uses the words the brief names, and does not
  claim success or say that something is still going on. Free text in other words that is not announced
  is refused. All of it is read as English.
- **Whether an architecture is wise.** The served API is checked. Drawings and decision records are not
  graded, because no check was found that tells a good one from a bad one.
- **Whether a repository's own tests are any good.** That they ran is read from their own output, and a
  script that prints the right line would pass that one check. It would not pass any other.
- **Product or model.** When an app is wrong, the record cannot say which of the two was at fault. The
  class `model` exists for the case that the product says so, and the driver cannot see that yet.
- **A page nobody could look at.** In Frontend and Delivery trials the product works without a preview, so
  a failure there may be about that and not about how well it writes pages.
- **Apps with accounts.** The tasks tell people apart by headers the brief names. The product builds sign-in
  with cookies, and no task asks for that yet. The judge can do it, see [ACCOUNTS.md](ACCOUNTS.md).
- **A bad line to the package registry.** The product installs packages in its own sandbox. When that
  fails during a trial, the record cannot tell the network from the product.
- **Much from few tasks.** Ten tasks a suite, in families that share a product, support no broad claim.

A page runs in the judge's browser, inside the judge's container. Chromium's own sandbox is off there, as
the container has no rights to set one up. A page that broke out of the browser could read the job of
its own check. It could not reach the network or this computer.
