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
- **Product Pal tool calls are governed.** The assistant has no write authority
  and no storage access. It can only call tools the application exposes, over a
  token-guarded callback, and those tools produce an inert _proposal_. Canonical
  state changes only when a person presses Apply. There is no second write path.
- **Prototype source runs only inside a sandbox** — Vercel Sandbox when
  deployed, a bounded local sandbox on desktop. With no sandbox available the
  execution port fails closed rather than running untrusted source on the host.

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
