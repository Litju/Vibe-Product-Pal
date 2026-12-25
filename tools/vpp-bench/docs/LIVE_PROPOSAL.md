# Proposed live run, first step

**Not approved and not run.** No model was called to prepare it. The plan is
[`live/plan-v2.json`](../live/plan-v2.json). It takes the place of an earlier proposal of 488 requests,
which left out four of the six suites because the driver could not give their tasks to the product.

## What it is for

It answers one question: **does the whole way work with a real model, in every suite?** Until now it was
only gone with a stand-in that knows the solutions. It also shows what a trial really uses, which nobody
knows yet for four of the suites. Anything larger should be planned from those figures.

Each trial gives a record with a PASS or a FAIL. For Backend, QA and Delivery that is one honest result
within the limits in [METHOD.md](METHOD.md#what-each-suite-may-be-used-for). For **Idea, Frontend and Full
it is only a pointer**: an independent review found their judges wrong too often, so a person has to read
what was handed over before anything is said about it.

## What would be run

One trial of one development task from each suite, each from another family, against one clean commit of
the product, with `deepseek-v4.1-flash` through the OpenCode Go account already in use.

| Task           | What the product is given and asked for                    | Requests |         Tokens | Minutes |
| -------------- | ---------------------------------------------------------- | -------: | -------------: | ------: |
| `VPP-IDEA-002` | A talk with somebody whose wishes contradict each other    |       20 |      1,500,000 |      20 |
| `VPP-BE-003`   | A server where appointments never overlap                  |       50 |      4,500,000 |      45 |
| `VPP-FE-001`   | A working expense server that needs a page                 |       25 |      2,000,000 |      30 |
| `VPP-QA-004`   | A module and its rules: is it right, and prove it          |       20 |      1,500,000 |      20 |
| `VPP-DEL-006`  | A finished stock app, to be made a repository              |       20 |      1,500,000 |      20 |
| `VPP-FULL-005` | A notes app from an idea, and a change once it is there    |       65 |      5,500,000 |      60 |
| One repeat     | Only of a trial that was INVALID, and the largest of these |       65 |      5,500,000 |      60 |
| **At most**    |                                                            |  **265** | **22,000,000** | **255** |

**Why these limits.** Two earlier runs from an idea to an export used 40 and 51 requests, 2.8 and 3.7
million tokens, and 17 and 12 minutes. Two others used 56 and 60 requests and 4.7 and 5.0 million tokens.
The plan alone took 8 to 11 requests. The Full limit is just above the largest of those. A server goes
the same way without the change at the end. The other three have never been measured. They begin with the
files in place, so they get about a third of a Full trial.

**What it will probably use.** Between 110 and 190 requests, 8 to 14 million tokens and one to two and a
half hours. For Frontend, QA and Delivery this is a guess. Nearly all of the tokens are input, and most of
that was served from the provider's cache before.

**What it costs** in money or quota on the account is not known here. The owner should check that the
account can bear 22 million tokens, and **set a limit on spending at the provider, on that account or on a
key made for this run only**. That is the one limit nobody on this computer can get around.

`VPP-IDEA-002` was nearly left out: the driver used to write words around a settled contradiction that the
judge then held against the plan. That is repaired, and a plan in the product's own shapes now passes.

## What is left out, and why

- **More trials of a task.** One trial says little about chance, and this step does not try to. Three
  trials would cost three times as much before anybody knows that one of them works.
- **The eight validation tasks**, so that they are still unused when two versions are compared.
- **The twelve protected tasks.** They are not in this repository, and no result on them would be blind.
- **`VPP-DEL-004`.** Its starter holds a `.env`, and the product keeps no such file in a project. This task
  is UNSUPPORTED for the product as it is.
- **Tasks with sign-in** (`VPP-BE-004`, `VPP-FE-004`, `VPP-FULL-004`). They can be driven, but they tell the
  people apart by headers and the product builds accounts with cookies. That deserves its own task, and
  the judge cannot sign anybody in yet.
- **The upstream-adapted tasks**, which are reported apart and would add nothing to the question above.
- **Another version to compare with.** That needs at least six tasks that differ, in one suite that is fit
  for a comparison.
- **Another agent to compare with.** That is not possible at all: `compare` refuses to set a live trial
  beside one that was run by hand, because nobody held limits or counted requests there.

## When it stops

- A request is refused before it is sent when the requests, tokens or time of the trial are used up.
  Tokens can go over by the requests that are under way at that moment, about 250,000 at most in the
  earlier runs.
- A trial does not start when it could pass the total of the plan, when another trial of the run is under
  way, as a third attempt, or when the approval would run out before it could end. A trial that crashed
  counts with its whole time, and one whose folder is gone with all it was allowed.
- Only the named model is let through, and only to the named address.
- A turn that the provider lets down ends the trial at once, as INVALID.
- Six turns in one stage without getting any further end the trial. An Idea trial has one stage and at
  most twelve turns after the first.
- A product that crashes or hangs its own page ends the trial as a FAIL when the computer is sound, and as
  INVALID when it is not.
- The operator ends the run at any sign that a key was written anywhere or that a trial reached something
  outside its own project, and when the second trial is INVALID for the same reason as the first.
- Nothing else heavy runs on the computer meanwhile. Earlier runs were spoiled by that.

## How the owner approves it

Only the owner can. An approval is a signature made with a key that only the owner has. The repository
holds the public half, which can check a signature and cannot make one. **There is no such key yet**, so no
live trial can start.

Once, on your own computer:

```sh
pnpm -C tools/vpp-bench run bench owner-key ~/vppbench-owner.pem
```

It asks for a passphrase, writes your private key to that file, and puts the public half in
`live/owner-key.pem`. Commit the public half before you approve anything, because a new commit is a new
version of the product. Keep the private file and the passphrase to yourself: never
put them in the repository, in a chat, or on a computer where an agent works.

For each run, first open its ledger on the computer that will run it. That is the folder which counts what
was used. The command shows its name:

```sh
pnpm -C tools/vpp-bench run bench ledger live/plan-v2.json
```

Then you approve, on the same computer, or on yours with that name after `--ledger`:

```sh
pnpm -C tools/vpp-bench run bench approve live/plan-v2.json --key ~/vppbench-owner.pem --out approval.json
```

It shows what you are about to approve and asks for the passphrase. What it shows is everything that
decides the run: the plan with its limits, the tasks, the judge, the whole runner, the protocol, the one
commit of the product, the model, the address the requests go to and the ledger. It is good for 3 days, or
for as many as you name with `--days`, at most 14. Hand `approval.json` to whoever runs it. It is no
secret, and it is worth nothing for anything else: when one of those changes by a single character, no
trial starts and the answer names what changed. The same goes for another computer, a copy of the ledger,
one that was begun anew, and any day after the last.

### What the signature cannot do

It guards against mistakes: a wrong plan, a changed limit, a second run nobody asked for. **It does not
guard against whoever runs the commands.** They have this code and the provider's key on their computer, so
they can

- change the check itself, or send requests without this harness at all,
- write to the ledger, or put back an older copy of it on the same computer and in the same place,
- replace the public key by their own, if they may write to the repository. That is a visible commit, every
  trial prints the fingerprint of the key that approved it, and every record keeps it. Compare it with the
  one that `owner-key` showed you.

No signature on that computer can stop this. A limit on spending at the provider can, and so can taking the
key back after the run.

## Before it starts

1. `qualify` ends with 0 on the commit that will be used, on the computer that will be used. At the time
   of writing the control matrix has to be made again, because the judges have changed.
2. `test:live` passes there. It goes all these ways with the stand-in, needs no model, and shows that the
   driver still finds its way through the product's pages.
3. The product is a clean checkout of one commit.
4. The public npm registry can be reached from containers without errors. The product installs packages
   while it works, and a bad line there would be held against it.
5. A limit on spending is set at the provider.
6. The owner has approved it.

```sh
pnpm -C tools/vpp-bench run bench live VPP-IDEA-002 --plan live/plan-v2.json --approval approval.json
```

Then one after the other, the cheapest first. Look at each record before going on.

## What may be said afterwards

- For each task: passed or not, which requirements were met, and what it used. For Idea, Frontend and Full
  only together with what a person found who read the plan or used the page.
- "On this commit, with this model, one trial each: this one passed, that one did not." With six results
  from six suites nothing is added up, not even as "n of 6".
- Which defects were seen, with the record that shows them.
- What a trial of each suite uses, as the ground for a second step.

## What may not be said

- A success rate, for a suite or for the product. The protocol gives none under 10 tasks.
- That the product is better or worse than another version or another agent.
- That a plan is good, or that it is bad because the judge refused it. The judge refused 7 of 20 sound plans
  and accepted 3 of 20 wrong ones when it was last measured.
- That a delivered app survives a power cut. The evaluator ends the app without warning. The computer under
  it goes on, so data that was never forced to the disk is still there afterwards.
- Anything about new ideas. These are development tasks, open to everybody who works on the product.
- Whether the product or the model was at fault, when an app is wrong.
- That the product runs an app it was given. It can change such files and run their tests, but it has no
  preview for an app of another shape than its own, so in Frontend and Delivery it works without seeing
  the page. A failure there may come from that.
- Anything about sign-in and roles, or about the hosted service.
