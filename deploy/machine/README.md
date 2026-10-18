# Machine container artifact

Build from the repository root:

```sh
docker build --file deploy/machine/Dockerfile --iidfile /path/to/image.id .
```

The Dockerfile pins official Node 24.21.0 base images and uses the locked public
dependencies. It compiles the native Linux PTY with two build jobs and builds the
existing UI resource catalog through the canonical `ui:build` owner. Like desktop
delivery, it carries every UI catalog of the image it replaces forward through
`scripts/ui-catalogs.ts`, so retained generated views keep their renderer; Cloud
supplies that image as the named build context `predecessor`. Its build
stage includes the shared client sources, their locked dependencies and the
build owner's cache/lease inputs; those build-only files are removed before the
runtime stage. Its explicit context allowlist excludes private
Cloud implementation, credentials, machine data, repository metadata and host
dependencies. The locked public Cloud client enters through `vendor/`. The resulting content digest,
not a mutable tag or source commit alone, identifies the deployed artifact.
Keep the OCI index/manifest and image configuration digests distinct when moving
between Docker image stores.

The process is the ordinary `node composition/serve.ts`; there is no hosted
machine implementation or second execution lifecycle. The build compiles the
hosted Assistant into an immutable `machine.bundle`, using the same assembly
compiler as desktop packaging. `composition/hosted-assembly.ts` derives that
declaration from `assemblies/assistant/machine.yaml`; no second hosted declaration
is authored. It leaves out devices of the user's own computer, key-only providers
and the Docker daemon. The default command reads
that exact bundle and supplies `/data/workspace` explicitly; startup does not
recompile the shipped packages. The source declaration remains the configuration
authority, and the image digest binds both source and generated content. Model
selection, installed behavior and permissions retain their
existing explicit machine owners. The model-free `assemblies/machine.yaml`
remains available to operator-selected finite fixtures through the existing
positional arguments.

The host provisions one bounded persistent filesystem at `/data`, owned by
UID/GID 1000, with `state`, `workspace` and `home` directories. SQLite History and
State use `/data/state/machine.sqlite`; workspace files use `/data/workspace`.
Existing secret custody follows the machine profile. Never mount the Cloud
database, Docker socket, provider keys or another machine's directory.

An independently verified storage owner may supply `BERRY_WORKSPACE_IDENTITY`
as an exact `sha256:` scope digest. Workspace uses this host assertion in its
binding identity while retaining live inode, root and path checks. Omission
preserves the original physical-identity contract. The scope must change when
ownership, volume or selected directory changes; it must not change merely
because a virtual filesystem assigns another inode number after container
replacement. An equal supplied digest is not proof of storage continuity.
Changing an existing machine from physical identity to this explicit scope is
an ordinary reviewed installation/conversation update, never an old-Target alias.

Supply the separate machine administrator bearer as `BERRY_SERVER_TOKEN`; it
is not an account session or provider credential. The ordinary server listens
only on container loopback port 8080 and retains its Host/authentication checks.
Publishing a Docker port alone does not establish a hosted client route. Cloud
must qualify its authenticated transport before exposing tenant access.

Hosted account initialization uses the optional `BERRY_HOSTED_ACCOUNT` file path.
The file contains exactly the public `berry-hosted-account-v1` projection:
`contract`, canonical Cloud `origin`, `accountId` and Cloud directory `machineId`.
The host publishes it outside `/data` and mounts it read-only at
`/run/berry/cloud-account.json`. It contains no session, key or permission. The
ordinary account owner retains exact affinity through State and uses Secrets
after normal human sign-in. A changed or missing projection cannot silently
adopt retained account state. See [Berry Account](../../composition/CLOUD_ACCOUNT.md#hosted-affinity).
An older image that ignores the file does not pass projection-aware readiness.

Runtime selection, hard CPU/memory/swap/PID limits, scratch bounds, rotated logs,
network admission and persistent-volume ownership belong to the host. The image
declares no anonymous volumes or automatic restarts. SIGTERM invokes the ordinary
machine shutdown; the outer owner must independently confirm complete container
termination and storage release. A lost heartbeat never proves either fact.

The artifact alone does not provide Fleet supervision, network/edge
authorization, a hosted user journey, off-host recovery or measured capacity.
Optional browser, Python/audio and external-provider facilities require their
own host capability and acceptance profiles.

The image prepares Node's portable module compile cache during its build. It
compiles the public assembly and loads the exact code worker under runtime UID 1000,
which is part of Node's cache namespace, then closes that worker
without submitting a guest proposal. Runtime workers inherit the cache location
and read root-owned immutable image files; no customer history, credentials or
execution results enter this cache. Node validates source bytes, options and
version, and a miss falls back to normal compilation. `NODE_DISABLE_COMPILE_CACHE=1`
retains Node's explicit disable control. The image remains usable without cache
hits; compare actual cold-start latency on the destination CPU and pinned Node.

## Shared process activation

The ordinary CLI delegates its complete machine lifetime to
`composition/run-host.ts`. `runHost` takes an explicit assembly, captured host
configuration and cancellation signal. It reads no process environment and
installs no process signal handlers. It publishes the existing readable and
running announcements and preserves account initialization. Its `closed` promise
retains the activation outcome; `released` confirms joined original Host,
component attachments and SQLite writer cleanup. An operational failure can have
confirmed release; failed cleanup never becomes positive evidence. Reopening an
unstarted account configuration retains its selected listener port.

`composition/host-pool.ts` supplies `HostPool` for a trusted physical host owner.
The constructor takes explicit evaluator and queue capacities. `open(id, start)`
returns one independently closeable use with `readable`, `ready`, `closed` and `released`
promises. Each machine still has its own ordinary HTTP server, bearer, History,
workspace, grants, account binding and credential custody. The code evaluator
pool alone is shared. A duplicate activation ID refuses before dispatch; `get`
observes the original use. `close()` joins its original release, independently of
the activation result. A failed activation can leave the pool only after confirmed
release; uncertain cleanup retains the original use and refuses replacement.
Pre-handoff assembly failures remain conservative: a generic rejection is no
storage-release receipt. Closing the pool joins all
uses before releasing compute; one machine's ordinary close never stops peers.

This is an in-process lifetime boundary, not an additional machine inventory,
account identity or durable scheduler. Cloud Directory/Fleet remains responsible
for placement and its original lease/start identity. Kernel storage exclusion
remains with FileStore/SQLite. Losing a process or connection is not evidence
that a remote writer has stopped; a new owner still needs positive fencing.
Neither an observed lack of requests nor a quiet HTTP connection permits idle
eviction of accepted work, resident Services or Schedules.

The boundary follows the separation between logical identity and temporary
activation described by [Orleans](https://learn.microsoft.com/en-us/dotnet/orleans/host/configuration-guide/activation-collection).
[Cloudflare's lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/)
likewise distinguishes persistent state from an in-memory activation and accounts
for pending IO before hibernation. These are design references, not Berry scale
benchmarks or imported actor scheduling semantics. Machine Control retains
execution ordering; the host pool adds no second step scheduler.

`tests/host-pool.test.ts` exercises actual HTTP authority, separate native
executions, graceful close/reopen, startup cancellation, a colliding SQLite
writer, a failed neighbor and SIGKILL/restart of the shared process. Existing
server-process and Cloud account tests cover the unchanged standalone entrypoint.
Additional witnesses cover a real occupied listener, subsequent SQLite writer
reacquisition and same-ID activation replacement while a peer continues. A Host
accepts the machine before starting fallible listener IO; assembly initialization
cannot reclaim that writer after an HTTP failure. Synchronous listener errors,
failed channel cleanup and pending releases keep their original evidence.
These controlled cases do not qualify multi-host failover or performance at
scale. Tenant native code never runs in the shared process: see Machine
sandboxes below.

### Machine sandboxes

A pooled activation receives `sandboxEndpoint` (`{socket, scope}`): the host's
private sandbox socket and the activation's storage volume. Computer keeps its
tools, workspace file access and credential custody in the pool and runs every
program, PTY, service and MCP stdio server through the existing Computer worker
protocol in that machine's sandbox (`components/computer/sandbox.ts`). The
browser runs headless Chromium in the same sandbox and is driven over DevTools
through a tunnel (`adapters/sandbox/connection.ts`), so a page served by a
program there is what the browser sees. Credentials are resolved in the pool;
only their values cross, and output withholds them as before.

A component reaches the sandbox on first use, so a turn that runs no program
starts none. The host gives each machine one sandbox container, mounting only
its `workspace` and `home` at the pool's paths, and ends it a short grace after
the machine's last connection: a sleeping machine holds no sandbox, and the
processes of a lost sandbox end as unconfirmed. A live command session keeps
its machine awake (`Resource.resident`). Docker services and installed host
modules are refused in a hosted machine; the hosted assembly omits Docker
services. Cloud owns the sandbox host (`src/sandboxes.ts`): gVisor in
deployment, an operator bridge that reaches only the public Internet, and
per-sandbox memory, CPU, PID and temporary-storage bounds.

The Dockerfile's `sandbox` target is the sandbox image: Debian with Chromium,
ffmpeg and this runtime. `sandbox-base` is the same without the runtime, for a
development host that mounts its checkout's code. `pool` is the default target.

### Private pool process control

The same artifact also publishes `node composition/serve-pool.ts <config.json>`
for the supervised pooled placement driver. This entrypoint composes the same
`HostPool`/`runHost`; it does not import private Cloud implementation or schedule
agent steps. Configuration contains `endpoint`, `root`, the required `sandbox`
socket, `artifacts` (each admitted artifact's bundle and runtime code directory),
`codeWorkers`, `codeQueue` and optional `storageWorkers`, `leaseMs`, `idleMs`,
`residentLimit`, `bind` and `clientOrigin`. SIGHUP reloads the admitted artifact
set without ending running machines; every other setting is fixed for the
process. Machine workers run their artifact's own code directory, so machines
of several runtime releases share one pool. Native capability constraints still
use `BERRY_HOST_CONFIG`.
Process-wide workspace identity is refused. No ambient provider credentials or
host account session are imported into a machine.

The Unix socket requires a canonical directory owned by the process UID with no
group/other permissions; the socket is mode 0600. It never unlinks a pre-existing
socket. The supervising operator supplies an exact new socket path for a fresh
process and removes an old path only after positively fencing its old process.
This is trusted operator IPC, never a tenant endpoint or a sandbox. The transport
bounds headers, JSON bodies (16 KiB), connections and incomplete-request time.

`GET /` reports `berry-host-pool-v5`, a randomly generated process `incarnation`,
the admitted sequence high-water mark `through`, and the retained receipt count.
Every POST captures that exact incarnation and a positive safe integer `sequence`:

| Path | Input beyond incarnation/sequence | Meaning |
| --- | --- | --- |
| `/prepare` | `volumeId`, machine `token`, optional public `account` projection and `workspaceIdentity` | Reserve one activation with a generated UUID; validate existing owned directories. No machine is opened. |
| `/start` | original activation `id` | Dispatch its original `HostPool.open` once. Repeats observe that use, including a failed or closed use. |
| `/observe` | original activation `id` | Read phase, stopping intent, original release observation and available endpoint. |
| `/close` | original activation `id` | Request original cleanup. The response does not wait for it or claim completion. |
| `/acknowledge` | original activation `id` | Forget only positively confirmed release, after the supervisor has retained the receipt durably. |

The supervisor journals and orders preparation sequences per process before
dispatch. Exact repeated preparation returns its original UUID; changed intent
refuses. New sequences must exceed the high-water mark, so delayed requests
cannot recreate a collected activation, even with gaps. A 404/410, disconnected
socket or new incarnation is never positive release evidence. This bounded
receipt protocol avoids a permanent tombstone inventory. Preparation sequences
belong to this process control exchange; Fleet's admitted allocation/start and
the Machine's accepted operation IDs retain their existing meanings.

Volumes already exist under `<root>/<volumeId>/{state,workspace,home}`; preparation
refuses symlinked or differently owned directories. History remains
`state/machine.sqlite`, and each machine receives its own workspace and HOME.
Cloud's volume owner must retain and fence the original filesystem. A confirmed
activation release joins Host/components/SQLite cleanup; it does not detach a
mount or certify termination of unknown external effects. Full Fleet stop
evidence additionally requires the original outer storage release.

Control responses return immediately after admission; observing a slow machine
does not join its IO or block a peer. Losing the connection does not cancel an
accepted operation. Process shutdown stops accepting commands and joins the
original HostPool. SIGKILL cannot emit a graceful-release receipt. The private
process tests exercise two actual machines, separate credentials, lost responses,
repeated commands, receipt collection, socket collisions, malformed assembly,
and original accepted History through SIGKILL/restart. The first fixture expected
HTTP 201 instead of the machine API's actual 202; that failed attempt is retained.

This contract follows [AWS's idempotent request guidance](https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/)
on caller intent and late arrivals, [Orleans lifecycle](https://learn.microsoft.com/en-us/dotnet/orleans/grains/grain-lifecycle)
on activation and crash boundaries, and [Kubernetes fencing guidance](https://kubernetes.io/docs/tasks/run-application/force-delete-stateful-set-pod/).
It uses Node's ordinary HTTP server over Unix IPC, not a new wire framing library.
None of those references establishes Berry's capacity or latency. The physical
Cloud pool driver, its independent expiry, complete native-effect isolation and
matched deployed measurements remain unqualified; this process is not enabled
on staging by merely publishing its entrypoint.
