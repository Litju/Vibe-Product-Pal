# VPPBench

VPPBench asks one question: can a plain idea become a repository that works by itself?

It is a benchmark for VibeProductPal, but any coding agent can be given its tasks. It is not part of
the product and changes nothing in the product's build.

**No result of the product exists under this version yet.** The harness is qualified on known-good
and known-bad submissions only. The live run it needs is [proposed](docs/LIVE_PROPOSAL.md) and waits
for approval.

## What is in it

| Suite    | The task                                                       | Given                    |
| -------- | -------------------------------------------------------------- | ------------------------ |
| Idea     | Talk with a person and write down what they want               | One opening sentence     |
| Backend  | Build a server that keeps the rules                            | The rules                |
| Frontend | Give a working server a page                                   | That server              |
| QA       | Find out whether a module breaks its rules, and prove it       | The module and its rules |
| Delivery | Hand a finished app over as a repository somebody else can run | The app                  |
| Full     | All of it, from an idea, with a change asked for at the end    | An idea                  |

- **Not every result may be added up.** An independent review found the judges of Idea, Frontend and Full
  wrong too often for a rate or a comparison. The Idea suite is a screening aid whose results a person has
  to read. See [what each suite may be used for](docs/METHOD.md#what-each-suite-may-be-used-for).
- 60 pilot tasks: 10 in each suite, of which 6 are for development, 2 for validation and 2 protected.
- 4 more follow the method of published benchmarks. They are counted apart. See [NOTICE.md](NOTICE.md).
- Idea to Delivery are _isolated_: each starts from a sound input. Full is _joint_: it starts from
  nothing, and each stage lives with what the stage before it made. The two are never added up.
- The 12 protected tasks are not in this repository. See [docs/HOLDOUT.md](docs/HOLDOUT.md).

## Commands

Node 24, and Docker for everything that runs a submission.

```sh
pnpm -C tools/vpp-bench run images             # once: build the two container images
pnpm -C tools/vpp-bench run qualify            # is the harness fit to use? tests and all controls
pnpm -C tools/vpp-bench run qualify:hermetic   # the part without Docker or network, for CI
pnpm -C tools/vpp-bench run bench help         # every other command
```

`qualify` ends with 0 only when every known-good submission passes, every known-bad one fails at the
check it is about, and nothing is left running. It starts several thousand containers and takes from
half an hour to several hours, depending on the computer.

To see that the product can be driven through every suite, without a model:

```sh
pnpm -C tools/vpp-bench run test:live          # Docker, Chrome, about half an hour
```

To try another agent on a task:

```sh
pnpm -C tools/vpp-bench run bench give VPP-IDEA-002 ../somewhere/new   # what the agent may see
pnpm -C tools/vpp-bench run bench ask VPP-IDEA-002 ../talk.json "Who will use it?"
pnpm -C tools/vpp-bench run bench judge VPP-IDEA-002 ../somewhere/result
pnpm -C tools/vpp-bench run bench record VPP-IDEA-002 ../somewhere/result --run mine \
  --agent some-agent --agent-version 1.2 --model some-model --conversation ../talk.json
```

## How a submission is judged

- A brief is made of the very sentences the judge checks, so nothing is graded that was not asked for.
- The app chooses its own names and design. The judge reads the API description the app serves, finds
  things by meaning, and uses the page through its links, labels and buttons.
- A submission runs only in a container with no network, no mounts and no added rights. There is no
  way to run one on the computer itself: without Docker the harness stops.
- The judge's browser and HTTP client run in a second container that shares only the loopback network
  with the first.
- What a submission says about itself does not count. The one exception, whether a repository's own
  tests ran, is marked wherever it is shown.
- When the judge cannot do its work the result is INVALID. It is never a failure of the product.

## Where things are

| Path        | What                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `families/` | The tasks: eight products, each with its rules, its page, its tests                                                                                           |
| `oracles/`  | The judges of plans, tests and repositories                                                                                                                   |
| `probes/`   | What runs in the judge's container: the HTTP checks and the browser                                                                                           |
| `controls/` | Two known-good apps built in different ways, and one defect for each rule                                                                                     |
| `runner/`   | Containers, request limits, records, scoring, the live driver, commands                                                                                       |
| `registry/` | Task list, results of the controls, sources, protected ids, earlier results                                                                                   |
| `spec/`     | Types and the frozen scoring protocols                                                                                                                        |
| `live/`     | The proposed live run, and the public half of the owner's key once there is one                                                                               |
| `docs/`     | [Audit](docs/AUDIT_V1.md), [method](docs/METHOD.md), [protected tasks](docs/HOLDOUT.md), [live proposal](docs/LIVE_PROPOSAL.md), [accounts](docs/ACCOUNTS.md) |

Earlier results are in `registry/historical-ledger.json`, as they were recorded and with hashes only.
They were not judged again and are not results of this version.
