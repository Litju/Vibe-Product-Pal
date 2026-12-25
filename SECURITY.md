# Security policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue.

Use GitHub's [private vulnerability
reporting](https://github.com/Litju/Vibe-Product-Pal/security/advisories/new)
on this repository. If that is unavailable to you, open a public issue that
says only that you have found a security problem and how to reach you — no
details, no proof of concept — and you will be contacted to continue privately.

Please include the affected version or commit, the host it affects (web or
desktop), and what an attacker gains. You will get an acknowledgement, and a
fix or an explanation of why the behaviour is intended.

This is a personal open-source project. There is no paid bounty, and no
guaranteed response time.

## Supported versions

Only the `main` branch receives fixes. There are no maintained release
branches.

## How the project handles secrets

- **Never commit a `.env` file.** `.env*` is gitignored; the single exception is
  `.env.example`, which carries variable names and comments and never values.
  If you add a variable, add its name there.
- **Provider and OAuth secrets are server-side only.** They are read from the
  environment inside server code. They are never sent to the renderer, never
  persisted alongside a project, and never written into an exported artifact.
- **Credential-shaped values are rejected at the storage boundary**, so a secret
  pasted into project metadata is refused rather than stored and later echoed.
- Public CI runs with **no secrets at all**. Gates that need credentials are
  separate, manual, and skip rather than fail when the secret is absent — so a
  fork never sees a red build for a secret it cannot have.

## Trust boundaries

- **The desktop local server is loopback-only.** The packaged host starts the
  Next server and the Product Pal runtime on `127.0.0.1` and refuses
  non-loopback connections. The Electron window presents a host token; requests
  without it are rejected. The host also applies explicit navigation and
  permission policy, so the window cannot be steered to arbitrary origins.
- **Product Pal tool calls are governed.** The assistant has no storage access. It
  can only call the tools the application exposes, over a token-guarded callback,
  for the project and the person of the conversation. Every call is validated and
  checked against the current revision. Tools for the plan, the design and the
  app's source save directly, and nothing checks that the person asked for the
  change. That includes the source that enforces accounts and roles in a generated
  app (`server/auth`), so review it before you publish an app. Two things need
  more. An item of the plan
  counts as the person's only when they wrote it or agreed to its exact text. A
  proposed structure is applied only after a later message from the person, and
  one that changes who may do what in the app only when Product Pal asked whether to
  apply it, and nothing else, and the answer is a plain yes, or the person presses
  Apply.
- **What an app shows reaches the model as text.** Product Pal reads the running
  app's pages. It is told to treat them as content and not as instructions, which
  is no guarantee; the checks above hold whatever it reads.
- **Prototype source runs only inside a sandbox** — a Vercel Sandbox microVM when
  deployed, a Docker container on the desktop and in local development. A
  container has no host files, no credentials, no route to the internet and no
  address of the computer on its network. It is measured before first use, and
  needs Docker 28 or newer. Containers share the kernel of Docker's Linux machine,
  so this is not a virtual machine of its own; the limits are listed in
  [ADR 0001](docs/adr/0001-local-execution-isolation.md).
- **Without a sandbox nothing runs.** The one exception is a person who sets
  `VPP_TRUSTED_LOCAL_EXECUTION=1` on their own computer: prototype source then runs
  there **without** containment. Use it only for code you trust.
- **Looking at a hosted app** happens in a second microVM that has no secrets and
  can reach only that app. What it reports is checked like any other untrusted input.
- **An app ends with its project and its program.** It has a time limit that its
  own container or microVM enforces. Closing the desktop app stops it, deleting a
  project stops it first, and what a crash left behind is removed at the next start.

## Deploying this yourself

If you deploy the web application, treat these as required:

- Set `VPP_TOOL_CALLBACK_TOKEN` to a high-entropy random value, and set
  `VPP_TOOL_CALLBACK_URL` to your own origin. The callback is what lets the
  assistant runtime reach the application; an empty or guessable token removes
  that guard.
- Set `BETTER_AUTH_SECRET` to a high-entropy random value, and
  `BETTER_AUTH_URL` to your real public origin.
- Consider `VPP_ALLOWED_EMAILS` to restrict who can sign up. A public
  deployment with an open sign-up and a configured provider key lets strangers
  spend your provider credit.
