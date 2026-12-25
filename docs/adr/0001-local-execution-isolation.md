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
owner pid and handle id. Its command runs under `timeout`, so it ends even when the
program that started it is gone.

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

An internal network is created with `gateway_mode_ipv4=isolated`. Docker otherwise gives its
bridge an address on the computer, and through it an app could reach services that listen
there. The self-check joins such a network and fails when anything answers at that address.
Docker 28 introduced the setting. The version is read first and an older Docker is refused by
name, because some ignore the setting, and a firewall can make the self-check miss that.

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
A 30-minute watchdog stops a preview and tries again every minute when Docker does not do it;
one minute later the container ends by itself. Stopping needs only the project: no revision, no
active step and no new sandbox. It takes the containers away from a start under way instead of
waiting for its install or build. A container that is still up after `docker rm` is reported
as not stopped and keeps its owner. `restart` keeps data. `resetPreviewData`
removes the data volume explicitly.

### Cleanup

A sandbox is removed only by the backend that made it. Setting the computer up again
therefore keeps a working container backend, and when a container takes over from the
unisolated runner, that runner's sessions end first, prepared changes included. `destroy`
ends the app first, takes the containers of a step under way away, a check included, and keeps
the session when Docker did not remove everything.

When the desktop app quits, it asks its server to end every session, for at most 15 seconds.
Deleting a project ends its sessions first; when that fails, the project stays.

`destroy` removes, by handle label only, every container, network and volume
that handle created. A task that times out is removed by its own container name.
When a server starts, and again before the first sandbox, `reapAbandonedResources` removes
labelled resources whose owner is gone. The owner listens on a local name that the system takes
back when it ends (a named pipe on Windows, an abstract socket on Linux), so a process number
that another program has now fools nobody. Such a name can be asked for only where it was made,
so a label says where that is: system, machine, start of the machine and network namespace. An
owner anywhere else counts as alive, for example another dev container on the same Docker or
another computer that uses it. The one exception is this machine before it was last started, and
only when Docker's current context leads to an engine on this computer. It
never touches a resource without the label. Resources of older versions have only
a pid, and are kept while any process has it.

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

Also run with real Docker 29.10 on Linux: the isolated gateway mode and its self-check, and what
is left of an app when its program closes in the middle of a check, or is killed: its containers
end by themselves and the next program removes the rest
(`sandbox-lifetime.integration.test.ts`). Not run: Docker Desktop on Windows and macOS.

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
- **A dev container that was made again** has another network namespace, so what its earlier one
  left stays until the computer restarts, or for good when it has no machine id. The containers
  have ended by then; networks and volumes remain.
- **On macOS** the owner's name is a file in the temporary directory. When that file is cleaned
  away, only the pid is left to go by, and a reused one keeps the leftovers.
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
