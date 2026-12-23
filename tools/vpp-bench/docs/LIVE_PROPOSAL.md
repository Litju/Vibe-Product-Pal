# Proposed live run, for the owner's approval

**Not approved and not run.** No model was called to prepare it. The plan is
[`live/plan-v1.json`](../live/plan-v1.json).

## What would be run

One trial of each of eight development tasks, against one clean commit of the product, with
`deepseek-v4.1-flash` through the OpenCode Go account that is already in use.

| Task           | What the person wants                               | Requests |         Tokens | Minutes |
| -------------- | --------------------------------------------------- | -------: | -------------: | ------: |
| `VPP-IDEA-001` | A plan for an expense app                           |       20 |      1,500,000 |      20 |
| `VPP-IDEA-002` | A plan, where two wishes contradict each other      |       20 |      1,500,000 |      20 |
| `VPP-IDEA-003` | A plan for clinic appointments                      |       20 |      1,500,000 |      20 |
| `VPP-IDEA-005` | Two options compared, with nothing changed          |        8 |        600,000 |      10 |
| `VPP-FULL-001` | An expense app, then totals for each category       |       70 |      6,000,000 |      60 |
| `VPP-FULL-003` | An appointment app, then a count for each clinician |       70 |      6,000,000 |      60 |
| `VPP-FULL-005` | A notes app, then a count for each place            |       70 |      6,000,000 |      60 |
| `VPP-FULL-006` | A stock app, then a count of withdrawals            |       70 |      6,000,000 |      60 |
| Two repeats    | Only of a trial that was INVALID                    |      140 |     12,000,000 |     120 |
| **At most**    |                                                     |  **488** | **41,100,000** | **430** |

The limits come from the earlier runs. Two full runs that ended with an export used 40 and 51 requests,
2.8 and 3.7 million tokens, and 17 and 12 minutes. Two others used 56 and 60 requests and 4.7 and 5.0
million tokens. Nearly all of those tokens were input. The plan stage took 8 to 11 requests.

What this costs in money or quota on the account is **not known here**. The owner should check that the
account can bear 41 million tokens. If it cannot, the four Idea tasks alone need at most 68 requests and
5.1 million tokens, before repeats.

## When it stops

- A request is refused before it is sent when the requests, tokens or time of the trial are used up.
  Tokens can go over by the requests that are under way at that moment, about 250,000 at most in the
  earlier runs.
- A trial does not start when it could pass the total of the plan.
- Only the named model is let through.
- Six turns in one stage without getting any further end the trial.
- Two INVALID trials for the same reason end the run, until the reason is found. The operator does this.
- Any sign that a key was written anywhere, or that a trial reached something outside its own project,
  ends the run at once. The operator does this.
- Nothing else heavy runs on the computer meanwhile. Earlier runs were spoiled by that.

## Before it starts

1. `qualify` ends with 0 on the commit that will be used, on the computer that will be used.
2. The product is a clean checkout of one commit. That commit is written in every record.
3. One `live --stand-in` trial shows that the driver still finds its way through the product's pages.
4. The owner approves the plan by its hash. The hash covers the plan, the tasks, the evaluator and the
   protocol, so a change to any of them needs a new approval:

```sh
pnpm -C tools/vpp-bench run bench approval live/plan-v1.json       # prints the hash
pnpm -C tools/vpp-bench run bench live VPP-IDEA-001 --plan live/plan-v1.json --approve <hash>
```

## What may be said afterwards

- For each task: passed or not, which requirements were met, and what it used.
- "On this commit, with this model, n of 4 ideas became an app that met every requirement, one trial
  each", and the same for the plans.
- Which defects were seen, with the record that shows them.

## What may not be said

- A success rate. Eight results are too few, and the protocol gives none under 10.
- That the product is better or worse than another version. That needs both sides, and at least 6 tasks
  on which they differ.
- Anything about new ideas. These are development tasks, open to everybody who works on the product.
- Anything about Backend, Frontend, QA or Delivery by themselves. The product cannot be given a starter
  today, so those tasks are UNSUPPORTED for it. That is a gap in the driver or the product and not a
  failed test.
- Anything about sign-in and roles. The driver has no proxy that signs people in, so `VPP-FULL-004` is
  left out.
- Anything about the hosted service. The product runs on the local computer.

Validation tasks are left out on purpose, so that they are still unused when two versions are compared.
