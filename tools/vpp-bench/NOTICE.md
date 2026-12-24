# Sources and licences

Everything under `tools/vpp-bench` was written for this repository and has its licence.

No task text, test, data, image or code of another benchmark is included. Four tasks follow the
_method_ of a published one. Their product, wording, rules and checks are original, and a result on
them is not a result on that benchmark.

| Task               | Follows the method of                                                                                            | Licence of the source |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- | --------------------- |
| `UPSTREAM-BF-001`  | [BackendForge](https://github.com/PKU-ASE-RISE/BackendForge): a written behaviour, judged from outside over HTTP | Apache-2.0            |
| `UPSTREAM-BAX-001` | [BaxBench](https://github.com/logic-star-ai/baxbench): function and hostile input together                       | MIT                   |
| `UPSTREAM-SWT-001` | [SWT-Bench](https://github.com/logic-star-ai/swt-bench): tests that fail before a fix and pass after it          | MIT                   |
| `UPSTREAM-Z2R-001` | [Zero2Repo](https://github.com/OpenEdgeHQ/Zero2Repo): from requirements to a repository, tried in a clean place  | Apache-2.0            |

The licences were read again from the four repositories on 2026-12-23. A task whose source is not
clearly permitted does not pass `validate`. `registry/research-registry.json` lists all 36 sources that
were looked at, including those that must not be copied.

Packages used by the harness and not shipped with it: puppeteer-core (Apache-2.0), axe-core (MPL-2.0),
pnpm (MIT), and Chromium from Debian. The alternative control app installs `ms` (MIT) from the public
registry when it is judged.
