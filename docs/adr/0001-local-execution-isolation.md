# ADR 0001: Local execution isolation

Status: accepted for the container port; hosted Vercel path unchanged in trust model.

## Context

Prototype source (generated or user-edited TypeScript, npm scripts, a dev server)
runs on the person's machine in the desktop and web-development hosts. The
previous `BoundedLocalExecutionSandboxPort` gave a scrubbed environment and a
private directory, and nothing else: no process isolation, no filesystem
isolation, and on Windows `child.kill()` left grandchildren running. It was the
only local option.

## Decision

1. **Container port is the default local runtime.** `ContainerExecutionSandboxPort`
   drives the Docker CLI with argument arrays (never a shell string) behind an
   injectable `ContainerRuntime`.
2. **Unisolated runner only on explicit opt-in.** `VPP_TRUSTED_LOCAL_EXECUTION=1`
   must be set exactly by the person running the host. Otherwise, when the
   container runtime is not ready, local execution fails closed with a message
   that says how to fix it.
3. **Selection is per process and probed once.** `selectLocalExecutionSandbox`
   reaps abandoned labelled resources, probes Docker, and runs a containment
   self-check. `SelectedLocalExecutionSandboxPort` resolves that lazily because the
   platform port accessor is synchronous.

### Container settings applied to every run

Non-root uid 1000 (the official `node` user); `--read-only` root filesystem;
`--tmpfs /tmp` with `noexec,nosuid,nodev`; `--cap-drop ALL`;
`--security-opt no-new-privileges`; `--pids-limit`; `--memory` equal to
`--memory-swap`; `--cpus`; `--init`; no bind mounts (named volumes only, source
copied in with `docker cp` from a tar on stdin); no Docker socket; no
`--privileged`; no host network; environment is an explicit allow-list; each
container is named and labelled `com.vibeproductpal.owner=vpp-sandbox` with its
owner pid and handle id.

Image: `node:24-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202`
(the multi-arch index digest, from `docker buildx imagetools inspect`). A local
runtime image adds pnpm 9.15.4 via `npm install -g` at build time and is tagged
with a hash of its Dockerfile. Pulling and building happen only when a person asks: with
**Set up this computer** in Preview, or with `prepare-container-sandbox.ts` in a checkout.
Running tasks never pulls. Saving source needs no sandbox, so an editor works without Docker.

### Network phases

| Phase                                         | Network                                                                                                                                |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| typecheck, lint, test, build, package scripts | `--network none`                                                                                                                       |
| install / lock                                | internal network whose only route is an egress gate; the gate forwards CONNECT to `registry.npmjs.org:443` and refuses everything else |
| preview app                                   | internal network, no route out                                                                                                         |
| preview forwarder                             | bridge (publishes `127.0.0.1::8080`) and the internal preview network; forwards bytes to the app only                                  |

Install runs `pnpm install --frozen-lockfile --ignore-scripts`, so no package
lifecycle script runs with egress.

### Preview

The profile is read from `package.json` `vpp.profile`. For
`fullstack-hono-pglite.v1` the port runs `build` in the no-egress runtime,
then `node server/index.ts` with `PORT`, `HOST=0.0.0.0` (inside the container
only) and `DATA_DIR=/data` on a separate per-session volume. Readiness is a
host-side `GET /api/health` returning 200 through the published port. Anything
else is treated as the frontend profile, which needs any HTTP answer. A preview
is reported `running` only after readiness. Otherwise the start throws with
redacted logs and removes everything it created. A crash after start is
reported by `readDiagnostics` as `previewState: 'crashed'` with the exit code.
A 30-minute watchdog stops a preview. Stopping needs only the project: no revision, no
active step and no new sandbox. A container that is still up after `docker rm` is reported
as not stopped and keeps its owner. `restart` keeps data. `resetPreviewData`
removes the data volume explicitly.

### Cleanup

A sandbox is removed only by the backend that made it. Setting the computer up again
therefore keeps a working container backend, and when a container takes over from the
unisolated runner, that runner's sessions end first, prepared changes included. `destroy`
waits for a start still under way.

`destroy` removes, by handle label only, every container, network and volume
that handle created. A task that times out is removed by its own container name.
At startup, `reapAbandonedResources` removes labelled resources whose owning pid
is no longer alive. It never touches a resource without the label, and it
keeps anything whose pid it cannot interpret.

### Unisolated local runner

Kept for `VPP_TRUSTED_LOCAL_EXECUTION=1` only. It now kills the whole tree on
timeout, stop and destroy: `taskkill /PID <pid> /T /F` on Windows and a process
group kill on POSIX. Its probe still reports `not-production-isolation`.

## Verified (real Docker, `VPP_CONTAINER_TESTS=1`)

See the report that accompanies this ADR for the exact run counts. The canaries
are: a host temp file is unreadable; another session's volume is unreadable; a
host environment variable is absent; outbound HTTPS, raw TCP, DNS, the metadata
address and `host.docker.internal` fail in a runtime phase; root is read-only and
the uid is 1000; a fork loop is limited by the pids limit; a memory hog is killed;
a timeout kills the whole tree; the preview answers on `127.0.0.1` only, its
application network is internal, and restart keeps data while reset clears it;
the install gate allows only the registry; after destroy nothing labelled remains.

## Limits (stated plainly)

- **Shared kernel.** Containers share the Docker Desktop Linux VM kernel. A kernel
  escape in runc or the VM is out of scope. This is container isolation, not a
  microVM boundary.
- **Install egress is an allow-list, not a per-package check.** Anything reachable
  on `registry.npmjs.org:443` is reachable from the install phase. Exfiltration
  through the registry host is not prevented, because the phase has no token.
- **Preview forwarder keeps bridge egress.** It runs only the forwarder script with
  no secrets, but it is not network-less.
- **Windows-specific.** Each container is still a Linux VM guest. The host
  filesystem is never mounted, but host-side Docker Desktop itself is trusted.
- **Probe is a self-check, not a proof.** It measures uid, read-only root and
  egress from a fresh container. It does not measure every capability or syscall.
- **Pid-based reaping** can be fooled by pid reuse. The safe direction is that a
  reused pid keeps its leftovers instead of losing live ones.
- **`data/` is excluded from the diff by policy** at the top level, matching the
  brief. A project that keeps real source in a top-level `data/` directory would
  not have it promoted.
- **Host Node version.** The unisolated fullstack preview runs `server/index.ts`
  with the host `node`, which must be Node 24 or a version with type stripping.

## OpenSandbox (Alibaba) assessment

Source: github.com/opensandbox-group/OpenSandbox README; npm package
`@alibaba-group/opensandbox` (npm page not retrievable at review time, so no
version was checked).

- **Licence:** Apache 2.0 (per the repository README).
- **Runs as:** a separate FastAPI server (`uvx opensandbox-server@1.3.1`) that
  orchestrates Docker, Kubernetes or a fast backend. SDKs and the CLI connect to
  it over HTTP.
- **Windows needs:** Docker (for local execution), Python 3.10+ with `uv`, a
  running server process, and the server's Docker access. The README says nothing
  about Windows or how the Docker backend reaches the daemon.
- **Auth:** an API key that is required when configured. Without one the server
  asks for an interactive confirmation or the `OPENSANDBOX_INSECURE_SERVER=YES`
  environment variable. That means an unauthenticated local server is a documented
  default and would need to be locked down by us.
- **Isolation:** standard containers, or VM runtimes such as Kata. The README
  notes that umbrella releases currently lack signing and provenance evidence.

**Recommendation: defer.** Reasons: it adds a second long-running server
process with its own Docker access and an optional unauthenticated mode, which
enlarges the trust surface rather than shrinking it; it does not remove the need
for the containment rules above, which would still have to be configured on its
server; and its Windows path and provenance story are not established. It can
be revisited later behind the same `ExecutionSandboxPort`, with its API key
required and its Docker access reviewed. No dependency has been added.
