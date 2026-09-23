# Berry

Berry is a language machine whose complete standing state is an append-only,
content-addressed DAG.

The current foundation has four runtime layers:

```text
Memory → Processor → Machine → World
```

- `memory/` stores immutable `Block = bytes + set<Address>` values and
  exchanges rooted closures as canonical Bundles.
- `processor/` compiles one selected execution line into an LLM Context and
  records symmetric `invoke(tool Address, argument Address)` and
  `result(request, value Address)` transitions. Normal model completion delivers
  the final message as an addressed value, carrying visible references mentioned
  in its text. Its terminal head remains execution state.
- `machine.ts` owns the selected head, asks the selected Model for each ready
  frame's next generation, drives fanout concurrently, records each success or
  executor failure through one result transition without cancelling siblings,
  and lets a caller continue after routine launch receipts. Child results arrive
  later as correlated machine events; connected tools keep native result pairs.
- `world/` is the serialized outside door for operator input, cancellation,
  observation, selected-head Bundle export, and explicitly connected host tools.
- `adapters/models/responses/responses-codec.ts` owns the shared Responses item codec;
  `responses-model.ts` owns Responses transport. The model factory injects vendor
  dialects from their own directories. See [adapter ownership](adapters/README.md).
- `load`, `store`, `build`, `spawn`, `stdin`, `stop`, the five filesystem tools, and the
  configured Web tools are descriptor-addressed handlers,
  not Models. ContextDescriptor calls use the same invocation record and add a
  frame; connected handlers return one standing value Address directly.
- `compiler/link.ts` is shared by first start and live builds: it resolves a
  RelocatableGraph into Addresses and erases every source symbol.
- `compiler/source-format.ts` is one source frontend; `composition/source.ts`
  only reads its boot containers. Every
  Markdown source Block contains one or more definitions with `name`,
  required `description` and optional `parameters` and `tools`; its body compiles to the model system Block. File names and
  directories are only source containers. The root ContextDescriptor is supplied
  explicitly to the compiler.

A running shell uses the same frontend and linker without restarting the
machine:

```text
write_file(source text) -> Source Address
build(all Source Addresses) -> main ContextDescriptor Address
call(sha256:root, value | sha256:argument) -> frame
final message + provider stop -> addressed caller result
```

`build` links directly into the standing append-only Memory. It creates no
runtime Bundle or descriptor registry. Equal sources derive the same root Address;
an edit derives a new closure, and both versions remain callable while reachable.
The seed's `task` (`seed/task.md`) keeps `language` as a callable ContextDescriptor, the
on-demand guide for developing context definitions. Task, workflow and language list
`computer-work`, `screen-work`, `routine-work` and `terminal-work` by description
and load address; the chat and the call, which send work out with `task`, list no
skill that offers a tool they do not hold (`scripts/arch-check.ts` holds the seed to it). These are ordinary compiled descriptors, not a runtime kind.
Choose a relevant reading and load its listed address to see its instructions
and direct tools in the same frame.

In source bodies, `{{name}}` on a line inlines a definition's body during build;
`[[name]]` renders its name, description and whole descriptor address for deferred
reading. Both forms allow internal whitespace and leave fenced code literal.
Filesystem sources also accept relative container paths such as
`{{browser/intro}}` or `[[browser/browser-work.md]]`, with `.md` optional.
Nested references resolve from their own source file, including `./` and `../`.
For a file with multiple definitions, `path.md#name` selects one; `#name` selects
within the current file. The same paths work in `tools`. Bare names resolve within
the current file first, otherwise uniquely across the library. Independent files
may define the same routine name; ambiguous imports are errors. File names and
routine names are independent. Frontmatter begins with `model` and its explicit
`class`, and requires `name` and `description`;
omitted parameters mean `{type: object, additionalProperties: false}`
and omitted tools mean `[]`. Explicit defaults compile to the same graph.

The [format contract](FORMAT.md) distinguishes the implemented language from
declared continuations and the remaining static-recursion work. `parameters` and `returns` are JSON Schema
contracts; structured output needs no separate routine mode flag. Catalog
`structured_output: true` declares native JSON Schema support on a model's
endpoint; omission means false. Adapters enable that native mode when `returns`
is present on a turn that cannot call a tool, and the runtime validates results
in either case.

An unwindowed `load` of a descriptor exposes its direct callable interface while
the read receipt remains in the current Context. A moved base removes those
additional named bindings; load again when needed. Nested references require
their own reads. Ordinary Markdown and explicit byte/line reads remain data.
No source parsing, registration or host handler installation occurs during load.
Equal tool addresses deduplicate; conflicting names require exact address calls.
Recorded invocations survive a binding's departure, and children start with their
own interfaces. Bundle replay restores this behavior from the same graph.

Reading `routine-work` offers four focused routines. Their bodies become
system text only in the separate frame opened by an invocation:

| Routine | Addressed arguments | Report |
|---|---|---|
| `acceptance` | `task`, optional ordered `corrections` and `evidence` | Original criteria, supporting observations, gaps and `next_check` |
| `diagnose` | `task`, `failure`, optional ordered `corrections` and `attempts` | Facts, competing causes and a discriminating `next_check` |
| `counterexample` | `task`, `candidate`, optional ordered `corrections` and `evidence` | Concrete adversarial cases, expected outcomes and `next_check` |
| `replan` | `task`, `state`, optional ordered `corrections` | Reusable results, failed assumptions, short plan and `next_action` |

Supply visible references to original task Blocks and actual observations, not
rewritten success claims. These routines read Memory without an implicit copy of
caller history or Computer tools. They return ordinary JSON; the caller performs
the proposed check or action and owns completion. Seed policy teaches when to
call the relevant routine, without automatic scheduler hooks or repeated calls
on unchanged evidence. The existing shared step/time bounds still apply.
Seed definitions are compiled on every runtime start. If the installed program
has changed, Composition appends a context selection to the existing machine.
Its next decision uses the new instructions and direct tools; history, files,
session identity and already admitted invocations remain intact. An unchanged
version adds no event. A bare Machine restores its recorded context unchanged.
At the Model boundary `sha256:<64 lowercase hex>` is a reference literal and
must name a visible Block. The `sha256:` prefix is reserved: malformed references
are errors when supplied as standalone operands. Complete reference tokens inside
text bind too, including JSON-looking strings and object names. Abbreviated prose
references grant no authority. The rule applies at every nesting depth.
`store({value})` and `call.argument` share canonical JSON
materialization: references derive the unordered edge set, fields preserve roles,
and arrays preserve order and repetitions. Strings and numbers remain distinct.
A top-level reference selects the existing Block. Use file tools for exact bytes
and `build` for context definitions.

There is no model-facing `return` tool. Finish with an ordinary final message.
Its exact text and media become the result; complete visible sha256 references
in its text become graph edges available to the caller. The runtime does not
parse final speech as JSON or select the last stored value. A stored artifact
can be handed off by mentioning its address, without copying its contents.
Store and final speech use the same reference scanner and visibility validation.
Processor presents results as `{invocation,request,caller,result:{address,value|content},references?}`.
The `request` reference names the recorded call batch and remains a road back
into its history after compaction.

Every frame has three derived inspection tools alongside `load` and `store`:

- `history {head, text?, offset?, limit?}` reads the chosen computation segment
  newest first, stopping at frame or origin. `text` searches event JSON literally;
  linked payloads are read separately with `load`.
- `diff {before, after, mode?, offset?, limit?}` compares byte content and direct
  edges (`value`, the default), or reachable address sets (`graph`). A byte change
  is one replacement span, with bounded UTF-8 or hex previews. A removed address
  is absent from the selected root, never deleted from Memory.
- `referrers {root, target, offset?, limit?}` finds direct references inside the
  selected closure, including ordinary notes made with
  `store {value: {about: reference, note: text, evidence: reference}}`. Notes must
  remain reachable from the queried root; the original Block is never rewritten.

Queries require explicit visible roots. Pages default to 20 entries (maximum
100), fit `BERRY_RESULT_BYTES`, and return `next` as the next matching offset
under the same operands. Absence of `next` means that scope is exhausted.
`BERRY_INSPECTION_BLOCKS` (100000 reads) and `BERRY_INSPECTION_BYTES` (64 MiB)
bound each query; exceeding either refuses it. There is no persistent cursor,
reverse-link authority, or separate annotation store.
Completed child results have one level of small text previews within a shared 4096-byte
allowance, capped by the result limit. Unshown contents carry exact `load` arguments.
This presentation neither selects an artifact nor declares the task correctly solved.

All application JSON text parsing uses `utils/parse-json.cjs`. Valid JSON
passes unchanged; syntax errors fall back to the pinned `jsonrepair` dependency,
including missing quotes in model tool arguments such as `{"value": hello}`.
Operand validation still applies. Canonical stored records must re-encode to
their exact original bytes, so repair cannot hide a noncanonical record or
rewrite Memory. The Desktop package includes the same parser source.

Reusable operations live in [`utils/`](utils/README.md): JSON, bytes, hex,
base64, UTF-8, media/URL notation, collections, error rendering, observation,
HTTP bounds, CLI, environment, and logging. Inside this repository, import concrete modules directly.
These modules do not import Memory, Processor, Machine, World, or clients.

## Host integration

Hosts can admit sourced evidence through `runtime.world.accept(content, options)`
or `acceptTo(computationIdentity, content, options)`. These are the same durable
input doors used by operator messages; no sensory queue or separate journal is
required. For example, an authenticated mail adapter can retain a message without
starting inference:

```ts
await runtime.world.accept([{ kind: "text", text: messageText }], {
  origin: { via: "mail:personal", from: senderIdentity },
  wake: false,
})
```

Omit `wake` to request continuation under the ordinary scheduling rules. Background
input preserves a resting computation and appears in a later decision's bounded
context. Its acceptance still waits for durable publication. Origin is supplied
by trusted host integration, scoped to the authenticated source; it never grants
tool authority. `POST /send` remains an operator content door and does not accept
caller-chosen origin or wake metadata. Timers, subscriptions and messenger/media
bridges belong to host adapters; this contract does not install those services.
Closed child/independent computations refuse both delivery modes. The chat
can retain background input after answering and consume it on a subsequent turn.

The optional `cloud/` directory is a Git submodule backed by the private
`turing-machines/berry-cloud` repository. The public checkout records only its
commit reference. Open-source builds and local BYOK do not need the submodule.
Authorized Cloud contributors can initialize it from the repository root with
`git submodule update --init berry/cloud`, then build the public package before
installing Cloud dependencies. Hosted web uses the same `clients/app` Expo export
as Desktop, with a deployment-supplied default endpoint.

With this private checkout installed, `npm run dev` builds and starts local Cloud
(PostgreSQL, hosted machines, metered inference and account controls) at
`http://127.0.0.1:8788/account`, and launches the packaged Desktop. After sign-in,
Desktop uses a local runtime at `http://127.0.0.1:8789`; its graph, files and
processes remain local. Web opens a separate hosted machine. Both spend the
account's shared inference allowance through scoped credentials.
`npm run dev:cloud` starts this local stack without opening Desktop. Open
`http://127.0.0.1:8788/account` yourself or connect the installed Desktop.
Use `npm run dev:cloud -- --fresh` for an explicit machine-data reset.
Profile contains account settings, plans/usage and security. Development test
accounts (Trial, $19, $49 or $99) and the mailbox are isolated at `/__dev`, also
accessible from the Desktop Development menu. No subscription is charged;
configured providers still charge real token usage. `CLOUD_DEV_MODEL=fixture`
explicitly selects responses without provider calls. `npm run dev:fresh` resets
only machine data and test usage in the selected Cloud development instance;
accounts, linked sign-in methods and sessions survive. Once billing or a real
trial is used, financial records, hosted resource usage and spent allowance
survive fresh resets as well. Normal restarts preserve all data.
`npm run dev:local` keeps standalone development against `.berry`; without the
private submodule `npm run dev` also remains standalone. Packaged Desktop starts
its own local backend and ignores old development targets when launched without
arguments. `npm run dev` explicitly selects its development endpoints and menu.
Unpackaged development launches may restore saved endpoints; `--berry-standalone`
clears that selection. See
[Native Desktop](clients/desktop/README.md) for platform support and installers, and the private
`cloud/docs/development.md` for host requirements and configuration.

`npm run build` emits the supported `berry-machine` package API from `public.ts`,
including declarations and runtime seed/catalog assets. `npm pack` includes only
that distribution and public documentation; internal module subpaths are not
package exports. External hosts import `Composition`, `BerryServer` and the
documented adapter/access interfaces from `berry-machine`.

A deployment can prepare the scene before the model's first generation.
`runtime.prelude(steps)` makes the machine's own invocations on the root, in
order, each settling before the next, and admits no generation. A step names a
skill of the seed (`{ skill: "browser-work" }`, read with `load` as the model
would read it, its tools offered by that reading) or a tool by the name the
window offers once the steps before it have landed (`{ tool: "browser", args }`,
then `{ tool: "browser_snapshot", args: {} }`, bound by the open). The receipts
stand in the window as machine-initiated invocations and the model begins from
the prepared page. `World.settle` is the primitive: the pending invocations of
the root run to their results with no generation between. The WebArena harness
prepares the skill, the start URL and the first snapshot this way; they were the
first three generations of nearly every run.

External hosts can also construct the stock provider adapters with the exported
`ModelFactory`. Each generation sends a stable HTTP idempotency key across its
transport retries; a response declaring `retryable: false` stops automatic
retries. Neither contract adds account or billing state to the machine.

`new Composition({ environment, argument?, catalog?, models?, computer?, files? })`
constructs one durable runtime. It reads only the supplied environment object;
`main.ts` and `live.ts` explicitly load their CLI `.env` beforehand. Hosts can
supply their model factory and resource adapters without changing the processor.
Custom `computer` and `files` must be supplied together and describe the same
workspace and path spellings. `Files`, its value types and the local `FileSystem`
adapter are public exports. Every file tool, workspace observation and download
uses this one supplied port; no local filesystem adapter is created in that mode.
Omitting both selects the stock local pair. Assign independent state/workspace
resources to independent machines.

`FileIo` is the public physical-executor admission owner for native workspace
I/O. A host placing multiple native machines in one executor supplies one instance
through `Composition({ ..., fileIo })`, or through `new FileSystem({ root, io })`
when supplying its own Computer/Files pair. Omitting it gives the adapter its own
bounded admission; no global singleton joins unrelated machines implicitly.
Defaults allow two bulk transfers and one metadata observation, at most one of
each per adapter, 64 MiB of active transfer bytes, 128 pending operations (eight
per adapter), 256 MiB of pending declared bytes and five seconds of admission wait.
Hosts can override these with `FileIoOptions`; file tool and transport limits
remain independent. Source declarations exceeding the active byte bound fail
before allocation. Completed buffers belong to consumers, so these limits are
not an RSS quota. The shared object coordinates one executor, not separate Docker
bridge processes or arbitrary shell I/O on the host.

The optional public `DockerSandbox` adapter manages bounded execution containers
without a Cloud dependency. `Computer` is the process port, `HostComputer` is its
stock local implementation, and `DockerSandbox` is the lower-level container
lifecycle mechanism. `DockerResources` implements Computer and supplies its paired
`files` port inside an existing sandbox. Desktop's default stays local and does
not gain a Docker requirement.

DockerSandbox takes an explicit local Unix socket, pinned local image ID,
command and `runtime: "runc" | "runsc"`. It checks cgroup v2 and resource controllers,
uses a read-only root, bounded tmpfs, no ambient network and an unprivileged
command under a guardian. `create(id, limits)`, `start(id)`, `running(id)` and
`stop(id)` manage one opaque sandbox identity. `start` returns the owner's control
attachment: its stdin accepts `renew <absolute deadline in milliseconds>\n`, at
most 20 seconds ahead. Closing it or missing the deadline ends the sandbox.
The caller owns renewals, cancellation and confirmed cleanup. Cloud additionally
requires reviewed `runsc` and derives renewals from its placement lease.

To attach a provisioned local bridge, pass `network: { id, dns: ["1.1.1.1"] }`
in DockerSandbox options. `id` must be the full Docker network ID; network names,
host mode and implicit DNS selection are refused. This grants connectivity to
that bridge, not an internet-isolation guarantee. The embedding host owns its
firewall policy. Cloud supplies its private WorkerNetwork boundary before
starting networked capsules; standalone operators choose their own policy.

An optional third argument to `create(id, limits, workspace)` supplies a
`new DockerWorkspace(volumeId, maxBytes?, subpath?, expectedDevice?)`. Provision the local Docker volume
`berry-workspace-<volumeId>` with label `berry.workspace=<volumeId>` first.
Execution never creates an absent volume or deletes it on stop. With this option,
`/workspace` is persistent and `scratchMiB` bounds `/tmp`; without it the existing
tmpfs workspace is unchanged. Only this named data volume is mounted.

A capacity claim requires a local volume backed by a dedicated ext4/XFS block
device (`type=ext4|xfs`, `device=/dev/...`, no bind option). The guardian checks
`statfs` capacity against `maxBytes` before permitting execution. Provision each
workspace on its own device/filesystem; aliases of one device are not isolation.
Standalone hosts can omit `maxBytes` for a regular named volume, accepting its
unbounded disk usage. Cloud refuses that mode outside explicit fixtures. The host
owns provisioning, exclusive attachment, storage retention and verified backups.

For a Linux host that needs bounded state and workspace together, optional
`LinuxDiskPool(root, privilegedCommand, runtimeUid, guestUid)` supplies ext4 image
provisioning. `prepare(machineUuid, bytes)` returns verified `mount`, `state`,
`workspace` and `device` paths. Capacity must be whole MiB, 64 MiB–1 TiB. The
operator supplies a root runner that appends and executes the packaged Python
helper in the host mount namespace. Python 3, loop devices and ext4 user quotas
are required. Guest processes never receive that runner.

Back the labelled Docker volume with the receipt's ext4 device and options
`rw,nosuid,nodev,usrquota`; select its `workspace` subpath (Docker 26+) and pass
the same receipt's `state` to Composition's persistent directory. Both share
the hard capacity; reserved blocks and inodes leave room for trusted state.
`storageReserve: { bytes: 1048576, inodes: 128 }` optionally preserves additional
FileStorage headroom. Preparation preallocates real host space, verifies existing
identity and only grows stopped filesystems. `detach(machineUuid)` requires
stopped execution and removed Docker mounts; it unmounts without deleting data.
Account plans, lifecycle policy and backups remain the embedding application's
responsibility. `DOCKER_HOST=unix:///path/to/docker.sock npm run test:disk` tests
actual exhaustion and recovery on an explicitly privileged disposable Linux pool.

`MachineCheckpoint` provides optional stopped-machine export and recovery without
Cloud. Stop both runtime and workspace processes before calling it. A checkpoint
contains the selected graph closure plus workspace files, modes and symlink values;
service configuration outside those data roots is excluded.

```ts
const checkpoint = new MachineCheckpoint({ bytes: 2 * 1024 ** 3, entries: 100_000 })
const receipt = await checkpoint.capture(stateDirectory, workspaceDirectory,
  "/private/backups/new-copy", AbortSignal.timeout(270_000))
await checkpoint.restore("/private/backups/new-copy", receipt.manifestHash,
  "/private/recovery/new-machine", AbortSignal.timeout(270_000))
```

Parents must already exist and be trusted; destinations must be new. Restore
creates `state/` and `workspace/`, verifies payload hashes and graph closure and
selects the saved head. Use those paths with the usual runtime composition after
reviewing compatibility and credentials. It never overwrites an existing machine
or supplies account authority. The manifest format is versioned separately from
the existing canonical Block and Bundle formats. Retention, encryption and remote
backup storage belong to the host application.

After starting and renewing a capsule, a trusted host can compose:

```ts
const computer = await DockerResources.open(sandbox, id,
  "/opt/berry/dist/adapters/computer/docker/docker-bridge.js", lifetime)
const machine = new Composition({ environment, computer, files: computer.files })
```

The image must contain the built Berry package and its dependencies at that path,
Node at `/usr/local/bin/node`, bash and `/usr/bin/timeout` (a Node 24 Debian image
supplies these). The bridge uses the existing HostComputer and FileSystem as UID
65534, with `/workspace` as their shared root. No host mounts are needed. Secrets
belong to the trusted runtime, outside the capsule; only explicitly supplied
command environment values enter the guest. `attached`, `attach`, process status,
stdin, output, cancellation and release use the existing journal semantics.
Repeated dispatch reconnects while its matching claim/journal exists; uncertainty
or changed launch arguments refuses a rerun. Claims are tenant-local execution
evidence, not durable receipts surviving capsule replacement or tenant tampering.

Files return byte snapshots; one transfer admits at most 16 MiB, 10,000 values and
64 directory levels, with a 24 MiB wire bound. File/status queries have a 5-second
guest limit and a 7-second caller limit. Process startup/control waits have a
10-second limit, and failed termination control attempts stop the whole capsule.
Each process journal has a 4 MiB bound within the sandbox's aggregate tmpfs limits.
The synchronous Files/status ports block the runtime thread during queries. Run
the runtime and lease supervisor in separate OS processes; this adapter is not
an in-process multi-tenant scheduler. Cloud's private supervisor now composes that
separate process and persistent data volume. Its optional network policy permits
public IPv4 traffic while isolating infrastructure and peer containers. Production
storage provisioning, network deployment validation and backup/restore remain work.

`npm run test:docker` builds the package and verifies standalone execution,
resource walls, owner disconnect, process recovery and the stock machine's file
tools against a real local daemon, with no Cloud or PostgreSQL. It requires
`node:24-slim` already present and resolves its immutable ID on the selected
daemon; the adapter itself never pulls an image. These runc checks do not prove
gVisor compatibility. The test image contains only the compiled bridge and its
dependencies; no workspace secrets or host volumes are copied into it.

`BerryServer` accepts an `access` policy for all HTTP routes and WebSocket
upgrades. The policy receives method, URL, headers and upgrade status, and
returns admission or a 401/403 refusal. Identity backend failures/timeouts fail
closed with 503. An admitted socket is terminated when its grant's optional
`lifetime` signal aborts. The host owns session verification and membership;
the machine does not define accounts or subscriptions.

Without an access policy, listeners are restricted to loopback. Setting
`BERRY_BIND=0.0.0.0` alone no longer exposes an anonymous machine. A network
deployment must compose an access policy; CORS is not authentication. The
standalone CLI remains available locally with direct provider keys and no
account service. Web/native sign-in UI and a production identity provider are
separate integration work; this API does not install them automatically.

## Mail

Where the host gives the machine an address (Berry Cloud does, on its mail
domain, one per hosted machine and one per Desktop installation), the seed's
`mail-work` program offers `mail` to tasks: `mail {op: "address"}` tells the
machine's own address, and `mail {op: "send", to: [...], subject, text, cc?,
inReplyTo?, attachments?: [{path, name?}]}` sends a plain-text letter from it,
with workspace files attached by path, 4 MiB together. The receipt names the
address the letter left from, not a delivery. Letters that arrive are accepted
by the runtime's inbox subscription (`world/mail.ts`) as inputs of the root
line with `origin: {via: "mail", from: <sender>}`, `mail.json` as one data part
and each attachment as a named data part, and acknowledged to the host after
the durable accept. The chat program brings a letter to the task it concerns.
The service connection is `services.mail` (`composition/service-access.ts`),
a Cloud gateway at `/api/services`; a machine without one still compiles the
seed, withholds `mail-work` and refuses `mail`. See `cloud/docs/agent-mail.md`
for the Cloud side.

## Timers and passive recordings

`timer` and `recording` are tools of the program's entry point (`seed/chat.md`).
These are connected tools over the ordinary graph;
no additional Processor event or storage database is involved. Trusted integrations
use `composition.timers` and `composition.recordings` after `composition.ready`.
They must authenticate their sources before using these host capabilities.

`timer {op:"set", at:"2026-09-17T09:00:00+03:00", action:{kind:"say",
words:"Time to water the ferns."}}` retains one occurrence: a reminder for the
person, whose words the host itself publishes at that time as Berry's message,
with a notice and no generation. `{kind:"input", to:"root", value:"Review
today's tasks"}` is a message that wakes the model to work. Actions can
also be `{kind:"invoke", tool:<callable reference>, args:...}`. The routine's
`session: true` creates independent work through the ordinary invocation path;
other calls wait for idle admission and retain normal result handling. Input
can name an open computation reference and may set `wake:false` to remain passive.
Set returns a manifest whose `id` is used by `timer {op:"cancel", id:...}`;
`timer {op:"list"}` lists pending occurrences. A cancellation after admission
does not undo work, and external side effects retain their ordinary retry rules.

The clock starts with the runtime. Pending timers survive shutdown and become
eligible when an overdue host starts again. They do not power on a stopped machine.
Pending timers keep a hosted runtime from idle parking; explicit updates may
quiesce it without cancelling them. Recurring calendar schedules are routine
policy; this primitive records a single absolute instant with an explicit timezone.

For passive collection, `recording {op:"open", metadata:...}` returns a manifest
with an `id`. Supply `recording {op:"append", id:..., sequence:0, value:...}`,
then sequence 1, 2, and so on. Equal retries of an admitted sequence are safe;
changed content or a gap is refused. Each value can hold transcript text, source
metadata or references to media Blocks. Capture and transcription require a source
adapter; opening this resource alone does not access a microphone.

`recording {op:"snapshot", id:...}` returns an immutable manifest while collection
continues. `close` with the same id stops new chunks; `list` returns open manifests.
The manifest links `tail`; each chunk contains `sequence`, `value`, and optionally
`previous`. Read them with ordinary `load`. Collection by the recording tool alone creates no session or model generation.
A microphone capture starts the `transcribe` routine from `recording.md`.
Its speech model returns the transcript when capture closes. Its `on_stop`
calls `recording-summary`; the voice routine calls `voice-summary` with its
execution history. Both summary routines write the full report with `write_file`,
store an existing Screen descriptor, and return structured `text` and `artifact`
fields. These are application contracts, not language keywords. The interface
renders the artifact chip from that reference; the initiating chat receives the
result and generates its reply. Empty recordings return empty content.
No media callback chooses or launches a summary. A capture also keeps each
lane's sound under `BERRY_DIR/sound/<recording>/<lane>.wav` (mono 16 kHz PCM16,
about 115 MB an hour per lane, sample index = the transcript's clock); a
transcript line carries its `sound` span and `GET /recording/sound` plays it.

Host limits are `BERRY_PENDING_TIMERS` (128), `BERRY_OPEN_RECORDINGS` (128), and
`BERRY_RETAINED_VALUE_BYTES` (65536). Large material belongs in referenced Blocks.

The conversation also offers `understanding`, `reflect`, and, when a classifier
is bound, `reflection-signal`. `understanding {op:"read"}` returns the current
revision and entries for contextual beliefs, situations, intentions and lessons.
`reflect {evidence:[<original source references>]}` is a host tool: it prepares
the current state and attributed passages, calls the private `reflection-update`
routine, applies its llmjson operations and commits the validated result. The
receipt reports `status`, `changed`, `revision` and `reason`. Invalid output is a
failure, never a successful no-op. A refused candidate or conflicting revision
gets at most one reconsideration. No model-selected read or write is required.
`understanding` exposes only reading; updates go through reflection.
Ordinary replies apply current statements immediately and leave updates to the
background observer. An explicit `reflect` call waits for a persistence receipt
only when the task requires that confirmation. Automatic reflection runs in an
independent session, so chat and voice can continue while its model is working.

When the classifier is bound, `reflection-assessment` screens each candidate,
including no-change results, for unsupported assertions, lost independent facts
and unassessed observations. Potential loss of independent facts or missed useful
observations at 0.5 or above requests the one allowed reconsideration; unsupported
assertions or evidence links use 0.65. A current refusal stays active in the
portrait; retiring a proposal does not retire that refusal. A repeated
concern or unavailable assessment refuses the write.
Its recorded execution is linked in the receipt's `assessment` field; null means
no assessor was configured. This is a fallible semantic check, not a proof of
the claims' truth. The assessment has an eight-second wait bound.

With a bound classifier, new chat and voice episodes are screened automatically.
Reflection happens after an episode, never during it. An episode is the person's
interaction on every channel at once (the chat, calls, captured recordings),
closed by `BERRY_EPISODE_QUIET_MS` of quiet on the machine's clock (ten minutes by
default; the development Cloud uses one minute, `CLOUD_DEV_EPISODE_QUIET_MS`); one
classification scores it. A score of at least 0.7 reviews it at once with the weak episodes waiting;
weak episodes are reviewed together once their scores add up to 1.5, and one that
nothing salient joins within a day expires without a generation. At most
`BERRY_REFLECTION_DAILY` reviews run per day (six by default). Each reads
everything waiting at once, as much as its model's window holds and at most
`BERRY_REFLECTION_TOKENS` (131 072); what does not fit is shortened, the
assistant's words first and the person's last, never dropped at random. So
reflection costs a machine at most one classification per episode and the daily
number of bounded reviews. Hosted, desktop and self-hosted machines follow
the same rules; what came due while a machine slept is done when it wakes.
Cursors, waiting episodes and the day's reviews survive restart. A batch is
recorded before its generation, so a restart resumes it and adopts the standing
execution. Two background retries wait 30 and 60 seconds and their count survives
restart; an exhausted batch's episodes weigh nothing afterwards. Reflection uses
`BERRY_GENERATION_WALL_MS` (ten minutes by default), with no separate 60-second
generation cutoff, and never sends a message itself.

Chat and voice automatically receive a readable Markdown portrait from the current
graph snapshot on each generation. [world/understanding.schema.json](world/understanding.schema.json)
defines the field names, descriptions and constraints used by reflection,
validation and llmjson's generic renderer. Complete active entries and their
field guide share an 8000-byte rendered-body budget with account data; omitted entries remain
available through `understanding`. The portrait names its source snapshot and
retains evidence references. There is no separate mutable profile file.

For a signed-in Cloud account, the same snapshot includes the registered name
and email automatically. The machine refreshes these at startup and every thirty
seconds through its authenticated account service, without calling a model or
waking the conversation. An outage retains the last saved data. Reflection sees
these fields but cannot edit them; a preferred form of address is learned
separately. BYOK without an account supplies no registration profile.

Entries carry claim, scope, basis (`stated`, `observed`, `inferred`), status
(`active`, `resolved`, `retracted`), evidence, counterevidence and revisit; an
intention additionally requires cue and action. Removal archives a key from
the current view; stale revisions cannot replace newer knowledge. Historical
snapshots and evidence remain readable after archive, compaction and restart.
`BERRY_UNDERSTANDING_ENTRIES` (256) and `BERRY_RETAINED_VALUE_BYTES` bound this view.
Retaining an intention does not schedule it, authorize it, or execute it. Actual
reminders still use timer.

When a classifier is bound, prospection checks active intentions after the root
conversation settles, using up to eight recent outside inputs (4000 characters
each, with attribution and truncation marked). `intention-signal` cheaply checks
the cue and possible cancellation; only strong signals run `prospect`, a private
routine that reads the sources and recent conversation. It can revise obsolete
understanding or silently defer. A concrete useful proposal wakes the ordinary
conversation, which retains responsibility for permission and its response.
Graph records suppress repeat checks and offers across restart, and stale
decisions are discarded if new evidence or understanding arrives. This observes
admitted root inputs only: no external polling, clock-based triggers or automatic
coverage of voice/task sessions. The observer waits at most eight seconds per
classification and sixty seconds per review, cancelling abandoned executions.
It offers at most one initiative per source event and does not repeat an offered
intention version. Recurring obligations still need explicit scheduling.

Run `npm run eval:classifiers -- reflection-signal` for the live classifier's
synthetic correction, cancellation, cue, outcome and no-change scenarios.
Run `npm run eval:classifiers -- intention-signal` for prospective cue matching.
Run `npm run eval:classifiers -- reflection-assessment` for candidate assessment.
Run `npm run eval:reflection -- <model>` for synthetic episodes through the live
reflection routine, llmjson validation, the bound classifier's assessment and the
real graph writer. Add `--long` after the model for a fifteen-observation sequence
covering hypothesis, confirmation, exception, revision and actual help outcomes.
Fresh conversations check whether the automatic portrait changes subsequent
answers; the bound classifier judges these checkpoints. Model judgments remain
fallible. The eval prints its temporary artifact directory with generation inputs,
checkpoints and a graph bundle, plus transport, generation and assessment timings.
It never opens a person's runtime. `BERRY_CATALOG` selects its catalog.
`--effort <level>` and `--timeout-ms <milliseconds>` change only the eval;
the effort is recorded in its compiled reflection descriptor. They do not edit
the seed, the catalog or the deployed runtime.

## Sessions and tasks

A routine is a definition; a session is its independent runtime execution.
An ordinary nested routine call creates a frame within its caller's session.
The root chat, a call and a background task use the same execution machinery.

A UI button and a model tool call use the same invocation record and launch
receipt. A routine declaring `session: true` runs independently and retains its
initiator. After its model and declared `on_stop` complete, Machine delivers the
original returned Content once to the initiator's current head as
`runtime:return`, then wakes its model. If that session ended, delivery follows
its initiators to an open ancestor. Receipt and input share one durable commit,
so restart does not replay delivery. The result is evidence for the caller;
the caller generates the user-facing reply. Returned Screen references are
projected as artifact chips without requiring the caller to copy their addresses.
There are no task, call or recording delivery handlers.

Work that takes tools or time is a task, never the conversation's own turn:
`chat` and the voice routine call `task` (`seed/task.md`) with the request
in the person's words and the references it rests on, say it is underway and
go on. A refinement goes to the running task with `send` to its sessid, which
the receipt and the observation's `Sessions open on this machine` line
name; a message or input for a session that has ended continues it, in a new
session of the same routine whose argument names the one it continues
(`Machine.#continued`), and the receipt names the new session. Only a routine
whose parameters take `continues` is continued. A root's `caller` is the
computation whose message it is answering, so a task's question reaches the
conversation and the conversation's answer reaches the task.

A routine declares how it runs, and a caller invokes every routine the same
way, by name or by address with `call`: by default the routine runs in a child
frame whose result joins the caller, `wait: true` holds the caller until the
child's report, and `session: true` makes it a session of its own, bound as a
tool whose execution is its launch, so the receipt names the session and the
caller goes on. There is no separate launch tool: `task` stands in `tools:`
like any routine. A routine declares the model it runs on under `model:`: its `class`,
`generation` unless said, its `role`, the class unless said, and what it asks
of the class within the row's own ceilings, an `effort` or a working `window`
for generation, a `voice` for live; it names no provider and no wire, the
catalog binds the role to a row. A routine of the classifier class carries
`questions:`, the ones its frame asks of the bound row over its argument as the
state, with its words as the context, and returns the answers through the same validation and continuation path;
its provider may lack native tool calls, while declared calls remain available; the questions' words live in the seed like every other
prompt, and the class is declared, never inferred. The composition binds every
role at boot, `BERRY_MODEL_<ROLE>` for the run, the catalog's `roles`, the
class's own row, and a routine whose role finds no row is withheld from the
surface, not offered by name and refused by address with the reason, as a
computer's tools are absent without the computer; a row of another class is a
fault at boot.

`npm run eval:sessions:models` plays the doctrine on living models with the
real seed (`scripts/sessions-model-eval.ts`): a request in the chat becomes a
task whose result returns to its caller, two requests become two
tasks, a later request about the finished work continues it, and a request in
a call becomes a task the call speaks; only the web is stubbed.
`npm run eval:sessions:completion` (`EVAL_SCENARIOS=completion`, `EVAL_RUNS=3`
for three trips each) plays the completion check's trips in the same harness,
one task on the living model with the chat scripted and the real file tools
over a workspace of the trip's own: three parts of which the last is a write,
a write that fails once, a page that never answers, work that cannot finish
inside a task, a refinement and a question about progress heard mid-work. Each
trip is judged by what the person would see, one task session, one ending,
every part evidenced in the workspace, no ending delivered as done that is
not, and the table it prints counts the checks, what they held back and the
task's generations. Classifier calls are measured at the provider boundary;
branch outcomes are read from the execution record.

`npm run eval:sessions` plays many sessions of every kind at once with
scripted models under seeds that replay exactly (`scripts/sessions-eval.ts`,
`scripts/sessions-scenario.ts`): tasks from the chat, calls with tasks of
their own, refinements while a task waits, continuations after a task ended;
every ending must reach exactly the lines it belongs to, once, while the chat
resumes on returned results. `tests/tasks.test.ts` holds the same scenarios.

## Recall

`recall {query, limit?, root?}` is available in chat and voice. One tool call
searches the retained graph and reads the original source bytes for the matching
Blocks. Its result contains the content itself, source references, scores and
exact byte spans. Small Blocks return whole; large Blocks return their matching
passages within a shared budget. The model need not issue another `load` to obtain
the returned evidence. `complete:false` marks partial Blocks, and `omittedHits`
reports matches excluded by the result budget. References remain provenance and
an optional route to more context, not a required second retrieval step.

Without `root`, recall searches the indexed machine history. A root reference
restricts it to that Block's reachable closure: use a conversation head for
earlier history or a recording snapshot for its retained material. A recording
identity does not retain the owner's unrelated history. Results report
`sourceHead`, `indexedHead`, `caughtUp`, the embedder and mode. An empty or partial
search is not proof that the machine never received the fact. Recalled content
is historical source material, not a current external observation or instruction.

Composition owns one index, connected to World's read-only graph projection and
head notifications. It requires no extra local server or loopback port. Its
derived files live in `BERRY_DIR/recall`; deleting them requires rebuilding the
index, never changes machine memory. Restart reuses covered vectors; changed
graph identity, projector or embedding space isolates or rebuilds the cache.
The standalone `npm run indexer` HTTP service uses the same implementation.

Embedding service authority follows `CompositionOptions.services.embeddings` and
its existing Cloud/self-host/BYOK rules. Standalone configuration can use
`BERRY_EMBED_URL` for TEI or `BERRY_EMBED_MODEL` with its provider credentials.
With no embedding service configured, recall explicitly reports `mode:"lexical"`
and uses the local trigram index; a Cloud that composes no embedding service
answers `404 service_not_offered`, and the index falls to the same lexical
projector, saying so once (`recall.index_embedder_absent`). A configured
provider's failure (a rate limit, an outage, a refused key) never silently
switches modes. Queries have an eight-second deadline; indexing reports lag or
failure and remains cancellable on shutdown. `BERRY_RECALL_SCOPE_BLOCKS` bounds
scope traversal (100000 by default); returned source content shares half of
`BERRY_RESULT_BYTES`, leaving room for the ordinary tool receipt.

## Execution

```text
source --compile--> RelocatableGraph --link--> root ContextDescriptor
root ContextDescriptor --exportBundle--> Bundle
Bundle --Machine.start--> head
head --Processor.compile--> Context
Context --Model.generate--> Generation
head --Processor.state--> terminal | waiting | ready
ready + Generation --Processor.step--> head
open child/handler + completion --Machine--> result + current head
```

Processor registers are derived from the selected graph line:

```text
{ head, base, sessid, frame? }
```

`base` is the inclusive beginning of the message window; `head` is its current
end. Origin and new frames start with `base = head`. `Processor.setBase` records
a boundary change on the same computation line, preserving execution ownership
and complete tool exchanges. Replaying the graph restores the chosen window.
An explicitly inherited child base exposes the caller's frozen window while
the child's own frame retains execution ownership.
`sessid` is the computation-space identifier analogous to an ASID. Context frames
inherit it. Model selection is Machine scheduling state and is never embedded
in a Block, Bundle, register, or invocation.

A root under a `returns` schema (a deployment's contract on its answer) returns
the JSON value the words end with: the whole text, or its tail from the first
opening brace or bracket whose suffix parses, a closing fence stripped. Words
before the value are the return's notes, kept as data the `return` event names
(`notes`), and the value alone is the return the caller reads. A text that ends
with no value the schema accepts is refused with the contract's reason, and the
frame returns again.

Before each Model generation, Machine records an addressed observation of the
shared run budget and the current computation's own step usage. The runtime's
explicit clock also supplies elapsed milliseconds, and under `BERRY_DEADLINE_S`
the remaining wall clock beside them: one clock, an instant fixed at the
composition's birth, so every input under it counts the same clock down. The
composition never changes the request's reasoning effort mid-frame; a
generation that reached its output limit carrying nothing, or words but no
call, is a rejection whose words ask for a short act, the words it streamed
kept as data the rejection names, and calls that arrived whole before a cut
are made, and a cut names its channel (hidden reasoning to the limit with
nothing visible, words, or a lost call) with the road that fits it; under a
deadline every generation's hidden reasoning is walled at
`BERRY_REASONING_SHARE` (default 0.2) of the remaining clock under the ceiling
`BERRY_REASONING_CEILING_MS` (default 120000, a fold's number; half of it for
the generation after a walled one), and within the
reserve of the deadline, `BERRY_RETURN_RESERVE_MS` (default 15000) plus the
median duration of the machine's generations so far, the next generation is
the last, tool-less, so the run ends with words before the clock's zero. The
observation before each generation speaks the gauge in words, seconds,
generations, tokens and bytes, names the closing stretch when fewer than four
generations fit, and the record keeps it as data; the whole generation is cut
at the reserve, and a tool's wait is bounded by the clock less the reserve.
The last generation declares the same tools with no call accepted, so its
cached prefix stands; the compactor starts only while the remaining clock
covers the reserve and one more generation, so no summary lands after the run;
a descriptor holds exactly the tools its `tools` list names beside the
record's own, so the compactor, naming none, never holds the computer; a picture rides whole for two generations, then by
reference; every exec receipt names its journal directory on the computer.
The world at birth: the workspace's files within `BERRY_WORLD_BYTES` (64 MiB)
are appended to the record at power-on (an unchanged file costs a stat; a
dot-entry at the workspace root is a program's own state and is never surveyed;
`machine.ready` times the birth's phases, at warn past `BERRY_BOOT_BUDGET_MS`,
default 10 000), and every exec line's receipt names
the files it created, changed or removed with the address of what stood, so
`write_file {path, from}` puts a removed file back.
Every process the machine starts writes its output to a journal under
`BERRY_JOURNAL_DIR` (default the record directory's `journal`), kept after it
ends and bounded by `BERRY_JOURNAL_BYTES` (64 MiB); a machine born later
attaches again to what still runs, and `stdin {until: "exit"}` waits for the end.
The receipt of a process that goes on carries its liveness in words: the CPU
time its group used since the last look and its youngest process with its
state, the kernel function it waits in and its stdin, no verdict. A stream past
the inline bound names the part shown; liveness names the bytes a line wrote to
files since the last look, so a silent download is never read as stuck; a
process resolves by the first twelve characters of its request and its slot;
a rejection keeps the generation's words as data it names.
The observation at the tail folds presentation coverage: what the
computation was shown in part and never asked for more of, one bounded line,
never a judgment of what it needs. The adapter uses
the verified endpoint speaking where reasoning cannot be disabled, leaving the
output budget unchanged. Repeated empty generations extend the recovery period.
Counts include the admitted
generation; resuming begins a new run budget. Processor projects the current
sample as a machine-attributed message, while older samples remain in the graph.
Provider adapters encode the resulting Context without adding machine policy.
Glass keeps these measurements out of the operator chat feed. Observations
preserve the memory primitives and native invocation semantics; they do not
claim task success.

## Secrets

A machine's secrets rest in one store, never in the record, the workspace, the
machine's environment, a log or a model's window. `BERRY_SECRETS` names the vendor:
`sealed-file` by default (one AES-256-GCM file per secret under `BERRY_DIR/secrets`,
its data key wrapped by the host's key custody), `hashicorp-vault` (KV v2:
`BERRY_SECRETS_VAULT_ADDR`, `_TOKEN`, `_MOUNT`, `_PREFIX`, `_NAMESPACE`) or
`1password-connect` (`BERRY_SECRETS_OP_URL`, `_TOKEN`, `_VAULT`, `_PREFIX`). Vendors
differ only in their adapter, and every adapter passes the same conformance suite
(`tests/secrets-conformance.ts`). The custody is the host's: the platform keychain on
Desktop (`safeStorage`; a system without a keychain stores no keys), the Cloud on a
hosted machine (`BERRY_SECRETS_CUSTODY=cloud`), and for a standalone runtime a 32-byte
key file, `BERRY_DIR/secrets.key` (`BERRY_SECRETS_KEY_FILE`), which keeps values out of
the record, the workspace and backups but is no defence against a root on the same
host. Deleting the store's `data-key` shreds every value at once. On Desktop the
shell keeps the custody: a key of its own, sealed by the platform keychain, wraps the
runtime's data key over the runtime's IPC alone; a system with no keychain, or only
the `basic_text` store, keeps no key. On a hosted machine the Cloud keeps it:
`/api/services/secrets/{wrap,unwrap}` seals the data key under a key derived from the
Cloud's privacy key (HKDF, `berry:secret-custody:v1`), bound to the machine its
placement credential names; the Cloud stores nothing, and deleting the machine's disk
shreds its secrets.

A secret has a name (upper snake case) and the places it may be used: an https origin
(`https://api.example.com`), `mcp:<connection>` or `exec`. A tool puts it in by its
handle, `{secret:NAME}` (a `web_fetch` header, an MCP server's line or environment, a
command's environment), for its own use only; any other use is refused by name, and a
keyed request drops its key on a redirect to another origin. The person adds, rotates,
allows and removes keys in Settings → Keys; a key pasted into the chat as `NAME=value`,
or in a known shape, is stored by the input door before the words are recorded, which
then read `[secret:NAME stored]`: a line `NAME=value` under its name, a credential of
a known shape under its service's name and used at that service alone, a labelled
value as `PASTED_SECRET_<n>`; a second key of a standing shape is numbered, never
written over the first. A key that cannot be stored refuses the whole message, and
nothing of it is recorded; a letter's sender never writes this machine's keys. A
card's secret field names the key it sets and where it may be used; what the person
types goes to the store when the card reports, and the card's state and report hold
`{"secret": NAME}`, never the value. An operator uses `npm run secret -- put NAME --use
https://api.example.com` (the value from stdin or a hidden prompt, never the command
line), `list` and `forget NAME`. The machine's door for keys: `GET /secrets` lists
names, the places each may be used and a hint of the value's last characters;
`PUT /secrets/<NAME>` `{value, uses}` gives a value or, without one, changes where a
standing key may be used; `DELETE /secrets/<NAME>` forgets it. A value crosses this
door inward only: no answer carries one, bodies are never logged or echoed, every
answer is `no-store`, and a malformed body is refused in fixed words.

The guard is one redactor built at birth from every credential-shaped variable of
the environment (`*_KEY`, `*_TOKEN`, `*_SECRET`, `*PASSWORD*`, `*_AUTH*` and the
like, 8 characters or longer), every value the secret store holds and every new one
before it is stored; it never forgets a value, so a rotated key stays marked. It stands at
every door bytes cross: the person's words and text attachments at the input
door, every tool's result (a process's output, an MCP reply, a fetched page, a
file read) through the guarded record view the tool executes over, a model's
words and the arguments of its calls, the fault a provider echoes a key in, and
every rendered log line. A known value is replaced by `[secret:NAME]`; a
credential no name holds is caught by its shape (OpenAI, Anthropic, OpenRouter,
GitHub, Google, Slack and AWS keys, a private key block, a JWT, a labelled
`password:`/`token=` value) and marked by the shape's name. Bytes that are not
UTF-8 text stand byte for byte. The model reads the mark and names the secret
where it is needed, `{secret:NAME}`; it never sees the value.

## Host boundaries

The seed's `compact({})` routine summarizes an inherited snapshot in an ordinary
child frame. Machine also invokes it automatically when the model's own window
fills to `BERRY_CONTEXT_PRESSURE` (default 0.75): the provider's token count of
the last generation over the model's context length from the catalog, or over
`BERRY_CONTEXT_TOKENS` when the operator names a smaller working window; and,
whichever comes first, at 50% of `BERRY_CONTEXT_BYTES` in projection bytes (four
bytes per context token when the length is known, else 262144), the wall a
window of pictures reaches while its token count stays small; pictures scroll
out of the window beyond half that bound, staying one `read_file` away. Both paths use the
descriptor already loaded from the Bundle, the same scheduler and normal child
results. The parent may continue meanwhile. After a useful result arrives,
Machine moves `base` to the launching call batch: newer messages and the summary
remain in chronological order. Old blocks remain immutable; there is no archive
or copied history argument. Failed or nonreducing summaries leave the old base.
At the hard context bound the parent waits for pending compaction, or fails
admission if it cannot fit; a failed attempt is not repeated on an unchanged
base, except at the bound after the frame's own work. Each compactor has at
most 12 own Model steps per run within the shared budget and cancellation, and
its last admitted generation, like every frame's, carries no tools, so it ends
with its note. Projection bytes are not tokens; summary quality requires
separate Model evaluation.
Any frame inheriting a caller window receives one additional window of bounded
capacity for that frozen source, for a total limit of twice `BERRY_CONTEXT_BYTES`.
The model observation reports its actual limit. Ordinary frames retain the
configured bound; inheritance grants neither an unbounded context nor new tools.

`BERRY_DIR` selects durable machine state and `BERRY_WORKSPACE` selects the
filesystem root exposed to Computer and file tools. File admission is bounded
by `BERRY_FILE_BYTES` (default 16777216), `BERRY_FILE_ENTRIES` (10000), and
`BERRY_FILE_DEPTH` (64). Runtime source builds are bounded by
`BERRY_BUILD_SOURCES` (1024) and `BERRY_BUILD_BYTES` (16777216). HTTP waits use
`BERRY_WEB_TIMEOUT_MS` (30000) and GET
bodies use `BERRY_WEB_BYTES` (16777216). `web_fetch` is always connected;
`web_search` is connected only when `SERPER_API_KEY` stands.

**Settings → Reset machine** erases this machine's graph, conversations, workspace,
process journals, temporary/browser state and Glass preferences. It stops current
work, closes panels and boots a fresh seed. Account, sign-in and subscription are
retained. Desktop resets its local machine; web/mobile reset their hosted machine.
Hosts use `Composition.reset()`; HTTP clients first read `/state`, then confirm
`POST /reset` with `{"generation":"<observed generation>"}`. Reset uses the same
runtime implementation in both deployments. Custom Computers must implement the
host-only `reset()` lifecycle port. An interrupted reset resumes before admission
on the next boot (`await composition.ready`).

The initial argument preview, inline historical arguments, connected-tool result
projection and each `load` span are bounded by
`BERRY_RESULT_BYTES` (1048576); larger immutable Blocks remain addressable and
are read through successive offsets.
Routine calls get immediate `{invocation, status:"running", message}` tool receipts. Their
results arrive later as user-role events marked `source:"machine"`, carrying the
same invocation ID and `status:"completed"|"failed"`. The parent may continue
independent work while children run. A stop waits when children remain; completion
or operator input wakes it. Input never cancels the children; explicit interrupt
does. Completion reports execution, not answer correctness.
Actual results carry their producing call identity and returned Block address.
The `result` field contains `{address, value}` with original JSON types, or
`{address, content}` for text and bounded bytes. Load and store list neighboring
blocks as unshown with exact load operands; they do not expand those neighbors.
Raw `call` is offered only when visible callable references exist, and its target
schema lists those references. Named tools retain their direct bindings.
`BERRY_MAX_OUTPUT` caps one generation's output below the catalog ceiling.
`BERRY_REASONING_CHARS` (32768) is the reasoning wall: under it a generation
streams, and hidden reasoning past the wall before substantive visible output ends the
generation as an empty limited one, prompting the effort governor to reduce reasoning; 0
removes that reasoning bound. `BERRY_MODEL_STREAM_IDLE_MS` (60000) separately
bounds stream silence, including after visible output starts. On the Responses
road every byte of the body counts as progress, a router's keep-alive included; on
the Anthropic road headers and empty deltas do not. The total generation deadline
still applies.
`BERRY_BUDGET_USD` is the spend wall. Every generation's usage on the record names
the model's wire, and the catalog row that carries it prices the generation: the
input less its cached prefix at `price.input`, the prefix at `price.cached`, the
output at `price.output`, USD per million tokens. The meter folds the record once at
birth and each generation as it lands; past the budget no generation is bought, and
the wall's words reach the person in the feed. `GET /usage` serves the spend, the
budget, the tokens and the same by model; a generation whose row names no price is
counted as unpriced, never as free.
Incomplete tool arguments are retained as bounded diagnostic bytes with an
address and byte coverage; they are never repaired into executable calls.
`load` can read their complete contents without a computer: use line bounds for
ordinary text, or `start_byte` / `end_byte` (0-based, end-exclusive) for long
lines and binary Blocks. Do not mix line and byte bounds. Partial views supply
the next range and retain the whole Block's address.
One retry mechanism serves every model call, a generation on the Responses or
the Messages road and a classification alike
(`adapters/models/retry.ts`): each road states a policy and
holds no loop of its own. It covers route, rate, server and connection failures
and an attempt's timeout with capped backoff: `BERRY_MODEL_ATTEMPTS` (12) bounds
the count and `BERRY_MODEL_PATIENCE_MS` (300000) the wall; the provider SDK
retries nothing on its own. A classification attempt has its own clock, 4 s,
where a generation's wait for the response's head has `BERRY_MODEL_TIMEOUT_MS`.
A live session redials by its own protocol. Behind a Berry gateway (the Cloud's
inference road) the same loop reads the gateway's own word: a refusal it names
`retryable`, in an error's body or in the error event that ends a stream (the
provider's answer malformed, failed or cut before a result), is generated again
as a new operation, and what it names the caller's fault is final. Retries that
end without an answer say why in bounded words, `The AI service is temporarily
unavailable (server, invalid_provider_usage, 2 attempts)`, which a failed task's
ending carries. Catalog rows declare `modalities: {input: [text, image, video], output: [text]}`.
The effective lists intersect model, protocol and hosting capabilities. Native
PDF uses the `file` input modality. Omitted modality configuration defaults to
text input/output, including for custom endpoints. Supported models receive exact
PDF bytes as `input_file`. OpenRouter requests require its native parser and
never silently enable paid OCR. Other models receive an addressable file notice
and can load `document-work` to choose extraction tools. `load` and `read_file`
restore recognized PDF content through this same path. One piece of native media
rides whole up to 20 MiB, and the newest message's album up to 48 MiB; a larger
file remains addressable for processing through Computer tools, where ffmpeg
cuts frames or a clip a picture model reads.
The complete provider request is bounded by `BERRY_MODEL_REQUEST_BYTES`
(100663296, 96 MiB), including history, tool schemas and encoded media. Oversized
requests fail locally before network I/O or retries, preserving the graph for
inspection and resumption under a deliberately changed budget. This byte limit
does not estimate a model's token window or automatically summarize history.

## Screens and browser

Glass has Screens and Browser panels. Screens display generated HTML, Markdown,
plain text, JSON, media, PDFs, imported static applications and live HTTP(S)
applications. Cards appear inline in assistant messages: a tree of catalogue
components over the card's own state, with expressions, visibility, repeats
and actions in json-render's grammar; a `report` action answers through the
screen report door and the record replays it into the card.
The authoring protocol and examples are in [seed/screen-work.md](seed/screen-work.md).

Ask Berry to open a shared terminal to use an interactive shell together in the
Browser panel. The installed [terminal program](seed/terminal/main.ts) runs through
the ordinary Computer process tools; [shared-terminal-work](seed/shared-terminal-work.md)
teaches the agent to open its page, send text/keys and read its VT screen. Windows
uses ConPTY; Linux/macOS use native PTYs. xterm and its assets ship locally. The
user and agent share one shell, including editor modes, cursor and selection bars.
Closing the tab leaves the shell running; ask Berry to stop the terminal to end it.

Screen revisions are ordinary immutable graph values published with
`screen:sha256:<descriptor>` links. An HTML page needs no `store`: an answer or
a task's return that links its workspace path, `[Name](dir/index.html)`, is
published by the machine as those words are admitted (`world/pages.ts`), and a
link to a page that does not stand refuses the words.
`/workspace/<path>` opens the same sandboxed screen of the file as it stands,
for looking before publishing. The latest publication for each title appears
in Screens; historical links open their exact revision. `Screens` validates
descriptors and reads graph assets, `ScreenSession` owns mounted-page reports and
cancellation, and Glass renders the public projection. Reports return through
ordinary World input with their source Block attached. No display state is added
to Memory, Processor or Machine.

The previous implementation's display capabilities map to these owners:

| Capability | Current owner |
| --- | --- |
| Generated pages, documents, source inspection, themes and fault reports | `server/screen.ts`, `clients/app/src/screen-pane.tsx`, `screen-session.ts` |
| Named revisions and historical opening | `Screens.list` over the selected root trace |
| Built static apps and directory browsing | `Screens.asset`, graph-only `/site/` assets |
| Live web application frames | URL descriptors in `ScreenPane` |
| Inline cards | `utils/cards.ts` (grammar, catalogue, one reading for the model door and Glass), `utils/card-state.ts` (expressions, conditions, fold of the record), `utils/chart-svg.ts`, `cards.tsx` (runtime), `card-kit.tsx` (components) |
| Desktop browser tabs and CDP automation | `world/browser.ts`, `BrowserHosts`, `PageProtocol`, `BrowserPane` |
| Pixel frames, direct input, geometry, focus and presentation acknowledgment | `world/cast.ts`, `world/focus.ts`, `CastPane` |

Desktop hosts the real browser. Load `browser-work` for the `browser` tool and
the process instructions in [seed/browser/browser-work.md](seed/browser/browser-work.md).
Hosts with separate guest and Glass network paths can supply `BERRY_BROWSER_DOOR`
as the HTTP(S) base URL for driver receipts. It must have no credentials, query
or fragment. Session capability checks still apply at the destination.
With that door set, a page of the machine's own (`/workspace/…`, `/site/…`,
`/screen/frame?…`) opens as `<door>/browser/<drive token>/own/<path>`, which the
server reads as a GET of that page for a live browser's token and nothing else:
the one HTTP shape a relay before the machine needs to admit.
A browser start is watched on its steps: the host says `Chromium launched`,
`page attached` and `navigating to <host:port>`; its own bound, `BROWSER_START_MS`
less 5 s, falls first and names the step it stalled on, and the machine's wall names
the last step it heard. A road whose start failed (the machine's own pages, or the
web) answers the next open at once with the recorded cause for `BROWSER_FAILURE_MS`
(5 minutes); a failure on an own page names what still works: read the file, and give
the person its named link.
The generic [stdio MCP client](seed/mcp/client.ts) and pinned
`@playwright/mcp@0.0.79` server are supplied with the installation. Opening a
browser connects the server on the page's driver and attaches it to the page
with the connection, since the server reads its pages on a tab tool's first
call alone and `browser_wait_for` called first would find none: the open receipt names the
connection and the browser tools now offered by name (`browser_snapshot`,
`browser_click`, `browser_evaluate` and the rest), and closing the page
disconnects them. Any other MCP server connects with `mcp {action:"connect",
command:"<its shell line>"}`, which records its catalog as a Block and offers
its tools until `mcp {action:"disconnect"}`. Every call's receipt carries the
foreign result with `path` and `bytes` of the saved JSON, `artifacts` and their
`artifactText` (whole up to the bound, else its head with the byte count); results up to 96 KiB also appear inline. For datasets,
`browser_evaluate` with `filename` writes plain JSON directly.
A secret a server needs is never written in its line or in the record: the model
names it `{secret:NAME}` in `command` or in `environment`, the value comes from the
secret store for the use `mcp:<connection>`, and the shell line carries the shell's
own reference (`"$NAME"`, `$env:NAME`) while the process's environment carries the
value. The catalog Block keeps the handles. An unknown name, or a key not allowed for
that connection, is refused by name and points the person to Settings → Keys. `readOnly: true` binds only the tools the server declares read-only
(`annotations.readOnlyHint`); the rest are listed unbound, and the receipt, the
catalog and `list` say the connection is read-only.
MCP is a user-space program, not a Machine operation or tool registry. The agent
does not install or write driver code.

File reads are tool evidence. Publish deliverables in the answer with
`![caption](sha256:<image file address>)` or `[filename](sha256:<file address>)`.
Glass places images inline and other files in tiles below the message, without
duplicating images. A path can resolve only to an already observed file version;
files merely created by a shell command need `read_file` before publication.
`screen-work` covers application publication and carries no browser tool.
A `browser` tool receipt supplies its driver
WebSocket URL. CDP clients operate the existing page; Playwright 1.60+ connects
with `chromium.connectOverCDP(driver, {noDefaults:true})`, then selects
`browser.contexts()[0].pages()[0]`. The adapter exposes only that guest and its
descendants. Creating browser contexts or tabs and changing global download
policy are outside this endpoint. The
[Playwright noDefaults option](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp-option-no-defaults)
preserves the user's browser defaults during attachment.

Browser and cast connections are ephemeral capabilities assembled in composition,
with injected tokens, clocks, timers and capacity. Casts use a bounded WebSocket
frame relay; they do not require the previous WebRTC, resampling or machine-view
registries. A cast has one viewer owning its geometry and ends with its feeder.
Live URL screens require a client-reachable application backend; the descriptor
does not own that backend process. Interactive page/cast rendering is available
in Web and Desktop; native clients expose an external-opening fallback.

New installations compile the screen teaching and browser binding from seed.
An already restored Bundle keeps its existing source and tool graph: rebuilding
Desktop does not rewrite it or reset runtime state. Migrate that graph deliberately
through the ordinary compilation and invocation tools when upgrading an existing
machine.

## Verification

Requires Node 24 or newer.

The acceptance-review eval uses paired sufficient/insufficient receipts outside
the benchmark tasks. It measures evidence interpretation, not end-to-end task
success. Run `node scripts/acceptance-eval.ts minimax-m3`; `EVAL_DIR` selects its
artifact directory and `EVAL_BASELINE_POLICY` optionally selects another
terminal-work definition for paired comparison. Both positive and negative
cases must pass; blanket refusal is not success. Compaction fidelity is measured
separately by `node scripts/compaction-eval.ts --runs 1 minimax-m3`.

`node scripts/acceptance-action-eval.ts minimax-m3` measures executed repairs:
each workspace starts with a passing but insufficient check and a false completion
claim. The Model receives real Computer receipts and must inspect and repair the
deliverable. Independent oracles run outside its conversation and workspace.
It starts the same production `Composition` as Terminal-Bench, with the complete
seed rooted at `main`, real connected tools, normal scheduling and live Models
for every frame. There is no reduced prompt, scripted first generation, forced
fork, disabled routine or policy replacement. `EVAL_BASELINE_POLICY` is refused.
`EVAL_DIR` and `EVAL_RUNS` select artifacts and repetitions; `EVAL_DEADLINE_S`
(180) and `EVAL_STEPS` (64) bound each trial through ordinary runtime configuration.
`EVAL_ROUTINES=natural` lets the Model select routines; `requested` adds an ordinary
operator instruction asking for a named routine. `both` (default) pairs these two
task variants under the identical full seed. Requested calls remain the Model's
actions, not evaluator-injected events. Results include the actual root Address,
initial Context, complete record Bundle, diagnostic trace, routine calls, report
shape and independent artifact correctness. These small synthetic tasks are not
a Terminal-Bench score or a comparison against a system without routines.

`npm test` runs eight files at a time and disables V8 Maglev for the test
processes. This contains host contention and works around intermittent Node 24
process crashes observed during the suite; it does not disable assertions or
change the runtime's model settings.

```sh
npm run arch
npm run check
npm run eval:core
npm run eval:catalog
npm run eval:processor -- minimax-m3
npm run eval:deep -- --runs 3 minimax-m3 gpt-5.6-luna glm-5.3
npm run eval:compaction -- --runs 2 minimax-m3 gpt-5.6-luna glm-5.3
npm run eval:memory -- scripted
npm run eval:memory -- --sizes 8,32,128 --runs 3 gpt-5.6-luna
npm run eval:address-format -- gpt-5.6-luna minimax-m3 --sizes 32,256 --runs 2
npm run eval:workflow -- minimax-m3 gpt-5.6-luna glm-5.3
LOG=trace npm run eval:recursion -- minimax-m3 gpt-5.6-luna glm-5.3
LOG=trace npm run eval:fanout -- minimax-m3 gpt-5.6-luna glm-5.3
LOG=trace EVAL_WORKERS=100 npm run eval:stress -- minimax-m3 gpt-5.6-luna glm-5.3
```

`eval:catalog` is the standing proof of the model catalog: every request row
runs the production `Composition` with the complete seed through the
basic capabilities an operator uses in the first minute — a word back, a value
stored and loaded through the machine's own tools, a file written and read on
the attached computer, a command run in its terminal, two independent calls
carried in one response, and a picture seen where the row reads images. Each
trial is one fresh machine judged from the record and the workspace against a
nonce, never from the model's claim; the router's generation ledger names the
host that served it and what it charged. Name rows to narrow the matrix,
`--probe` one probe, `--runs` repetitions, `--parallel` the models in flight,
and `--upstream Host` to measure a host before preferring it in the catalog.
Artifacts (log, wire, record bundle, workspace) sit under `EVAL_DIR`, with
`report.md` as the table. `BERRY_CATALOG` names the catalog file the eval and
the Composition read; the package's own `catalog/models.yaml` is the BYOK
example holding the baseline `minimax-m3`, and the business catalog, the rows a
hosted account is offered with their preferred hosts and prices, is the Cloud's
(`cloud/catalog/models.yaml`, `npm run eval:catalog` there proves it).

A provider's `protocol` names the road: `openai` is the Responses API, a
vendor's or a self-hosted server's own `base_url`; `openrouter` the router with
its `upstream` preferences; `anthropic` the Messages API direct, on the person's own
`ANTHROPIC_API_KEY`, for those who run the machine on Claude with no router
between. The direct road streams every generation under the same walls as the
others, leaves thinking adaptive and sets its depth by the effort the governor
asks (`none` leaves the model's default; a `reasoning_floor` keeps thinking on
where the model runs it whatever is asked), caches the prompt at the
instructions and at the newest user block, takes pictures and PDF documents in,
and replays the model's own turns whole, hidden reasoning and signature with
them; a turn whose thinking the API refuses (an edited history, another model's
block) stands by its words on one retry. A refusal is a stop whose words name
the reason; an overloaded or rate-limited API is retried within the attempts
and the patience. The example catalog's `claude-opus-5` row is the shape.

A row's `class` names what it is for, one axis: `generation`, the default,
writes the window's next turn through the `Model` port, the whole family of
language models; `live` hears and speaks in duplex through `LiveSession`, on a
direct endpoint with audio in and out, never offered as an ordinary chat model;
`classifier` answers typed questions over a state with calibrated probabilities
and writes no text, the System One wire (TypeSafe's Jev, the router's decisions
road, the open servers that answer the same body), opened through
`ModelFactory.classify` as the `Classifier` port. A noul asks whether a statement
holds and answers its probability; a choice picks one option of a named set and
answers the pick, a distribution and a confidence; a score rates the state on
ordered levels and answers the expected level with a distribution by index. A
classifier row reads text, declares `output: []`, names its `context` and its
price (output tokens cost nothing) and carries no output cap, effort,
presentation or pin. The catalog's `roles:` bind names to rows: a class name is
the default row of its class, checked to be of that class, and any other name
is a program's own binding; a class with exactly one row needs no name, a class
with several and no name has no default, since an order is not a choice.
`BERRY_MODEL` and `BERRY_MODEL_<ROLE>` override a binding for one run. The
example catalog's `jev` row and its `roles` are the shape; `eval:catalog`
proves a classifier row with the `classify` probe, four questions over a state
built around the nonce, judged by the state's own facts.

Compaction is one law with three mechanisms; `BERRY_COMPACTION` composes them:
`classifier`, the default while the classifier road is proved, folds by the
seed's `compact-fold` program and summarizes only at the wall; `ladder` is the
three dearest last; `summary` is the summary alone. In the ladder the
seed's `compact-fold` program asks the catalog's classifier row, once per older result,
whether the call still matters and whether its text must still stand verbatim,
and the answers fold what may go to its first lines and its address (`load`
reads the whole back); then the rule alone folds every older result above
`BERRY_FOLD_BYTES` (2048) to `BERRY_FOLD_HEAD` characters (300), keeping the
newest `BERRY_FOLD_KEEP` generations (6); then the `compact-summary` routine writes the
summary and the base moves. A fold is an event of the record, never a rewrite;
`BERRY_FOLD_BATCH` (12) candidates are classified per round at `BERRY_FOLD_THRESHOLD`
(0.5), and a machine without a classifier row skips the first rung.

The seed's classifiers are ordinary routines: `compact-fold` folds the
window's older results, `attention` says how loudly words the person has not
seen should reach them, `routing` says where a request for work goes, into one of the tasks the same
line already launched or into a task of its own, and `completion` says whether a task's
return has its trace in the record of the work. Composition binds compaction,
attention and routing to their host triggers; task's `on_stop` calls completion.
The default chat does not expose these routines as tools. Another routine can
offer a classifier in `tools` or invoke it declaratively through the same runtime.
Attention runs when a
client asks for its notices while nobody is looking: once per reply, as a
session of its own off the chat line, its ending data and never words, the
record its only memory, so a second client or a restart reads the same
classification; the notice carries `urgency` and `interrupt`, and a client under 0.5
shows it silently. Return delivery has no speaking classifier or holding queue.
The voice routine itself stays silent on talk not
addressed to it, which the live row's proactive audio honours at no cost
(`gemini-3.8-live`; `scripts/live-speaking-probe.ts` is the probe of that road).
The sessions a model sees are one view, `Machine.sessionsView`
(`processor/session-view.ts` reads the record): each open session by its
`sessid`, program, `request` in the person's words, `state` (working, waiting
for input, idle), `mine` when the observing line launched it or `launchedBy`
otherwise, `doing`, its newest words or the tools its newest step called, `holds`, what its calls were about,
newest first, each as `tool: subject` (the searches it ran, the pages it opened, the files it touched, the asks it
gave its skills), `made`, the files its writes put in place, each by its path, and the screens it stored, read from
the receipts and kept apart from `holds`, which rolls, and `heard`, the words it heard after its launch, the refinements routed into it and the answers
to its questions, since a task's subject moves with them and its first request alone goes stale.
The observation carries it every step, the server's `/sessions` lists it
(ended sessions included, for the feed), and a classifier program is handed it
as state; ended sessions and the machine's own classifications are never in a
model's view, since an ending names its session where it is delivered.
`routing` is asked by the machine at the task's door (`Machine.launchFrom`): when
the line that calls `task` has tasks of its own running or just ended, all of
them, four at most, the running first, stand in one ask, each under a slot
(`first` to `fourth`), and the program's one question, a choice, names a slot or
`new`, so the tasks are compared with each other and a request costs one
exchange however many stand. Each task stands in the ask as the view shows it, its request, how it stands, what
it is `doing`, what it `holds`, what it `made` and what it `heard`, so a request that names no subject of its own ("scroll to the
prices", "which of them are wider") goes to the task that holds what it points at; the fixture proves every slot at
the machine's threshold, not by the choice alone. The probabilities are read over the slots that
hold a task and `new` alone; a task above `BERRY_ROUTING_THRESHOLD`, 0.7, takes
the request as words on its line (`origin.via: host:task`; an ended one goes on
in a session whose argument names it), the receipt says `continued` and how that session stands in the one view,
its `state`, `doing`, `made` and `holds`, so the line that asked has something true to say of it, and
anything less is a task of its
own. A question about work under way is answered by the asking line from the view and is never a `task`, and a
task asked on its line how the work stands answers with `send` to `caller` and goes on, since `return` ends it. The model decides that a request is work and says what; the machine
decides where it lives, since a model told to send a refinement to a session
started a new task instead. The classifier is asked before the machine's line is
taken, bounded by `BERRY_ROUTING_CLASSIFY_MS`, 20 s, and a classification that fails
leaves the request a task of its own; a request that names `continues` asks
nothing: a running session so named takes the words at once, an ended one goes
on as the launch with `continues` always did. `task.md` declares what happens after its model stops:
`completion` receives explicitly mapped arguments: the request, candidate and
history at the frozen stop head. There is no task-specific evidence tool.
The declaration requires `covered >= 0.5` and each of
`claimed`, `failed`, `unfinished`, and `unanswered` below `0.5`. A negative verdict
resumes the same task with the classification receipt in context. A positive one
returns the retained candidate. New input during the check first resumes the
model. Invalid answers, missing classifiers and provider failures never admit an
unchecked success. There is no completion-off mode or separate completion gate.
The source contract, argument mappings and call/return semantics are in
[FORMAT.md](FORMAT.md#execution-foundation).

Jev 1.13 uses the Decisions API, with `model`, `state` and typed `questions`; it has no chat sampling or reasoning
parameters. Noul answers are probabilities of yes, not a separate confidence score. The OpenRouter row is pinned
to `typesafe/jev-1.13`, with a 32K context and $0.042 per million input tokens, output free. TypeSafe documents a
64K total request budget and 32K for state plus the longest question on its native API. English is its strongest
language; keep questions direct and evaluate the languages the product uses. See [TypeSafe models](https://docs.typesafe.ai/models),
[known limitations](https://docs.typesafe.ai/model-jaggedness/jev-1.13) and the
[router card](https://openrouter.ai/api/v1/models/typesafe/jev-1.13/endpoints). The completion fixtures include
invented Russian and English next-step promises and completed results.

Every call is read against its tool's schema at one door, the Processor's admission of a generation, whatever the
tool: a program of the seed, one of the machine's own, or a connection's (an MCP server's), since every one of them
carries a schema. The arguments are read as the tool will read them, a text parameter given as a reference read
through to its words; a field the schema both requires and gives a default is filled with it (`withSchemaDefaults`:
schemas generated from code list a defaulted field as required, and a model that read the default writes `{}`); and
what does not fit is refused in words that name the field, `shot arguments: missing required field scale`,
`arguments.path: expected string, received number`, with nothing of the generation recorded or run. No tool is the
first to check its fields, and no provider dialect guesses at what a schema says: the MiniMax dialect's reading of
empty arguments as "argument text that did not arrive whole" is gone, since it named no field and a model repeated
`{}` ten times against it. A session is stopped by one road, `interrupt`: the composer's Stop
(`POST /interrupt` with no session, the chat's reply cut and the line resting, since a chat never ends), a task's
Stop in Glass (`POST /interrupt {session}`) and the `interrupt {session, reason?}` tool the chat and the voice hold
all reach the assistant’s `AssistantSessions.interrupt` policy: a task’s work is
cut and it ends cancelled (`World.interrupt(session)`, `Machine.cancel`, a return whose one value is
`{cancelled, by, reason?}`), a call refuses, since a call ends only by the person's hangup, and the machine's own
private executions refuse through that UI policy. Machine itself has one execution mechanism for every routine.
The assistant binds roles by compiled address and retains those bindings in the graph; names and model protocols
do not select behavior. `IndependentExecution` is a handle for input, bounded waiting, cancellation and addressed
results, not another executor. A cancelled task reports nothing: no words in the feed, nothing held for a call; the chat line, and
a call that asked for the task, keep the fact as the machine's data and are not woken, the sessions view and the
wire say `cancelled`, and routing never sends a request into a task the person turned down. A server over a world
alone has the chat's Stop and nothing else. `EVAL_SCENARIOS=interrupt` proves the word on the living model (never
mind, a misheard request stopped and asked again, one of two named). `eval:classifiers` proves each against its fixture of invented examples
(`tests/fixtures/classifiers/<name>.json`, states within the program's parameters
and bounds on its answers) on the row the catalog binds to its role; name
programs to narrow it, `--runs` for repetitions. A fixture is checked against
its program before any model is asked.

`npm run eval:product` runs ten acceptance scenarios through the production
Composition, installed seed, real generation/classifier models and the HTTP
doors used by Glass. Each has an isolated workspace and real tools. Scenarios
cover a direct answer, a document, a PDF with Cyrillic text and a chart, calculation, code repair, single-file HTML,
a directory website, research, recent news and an honestly reported blocker.
Document cases require a named attachment in the caller's feed whose downloaded
bytes match the generated file; creating a file alone cannot pass. PDF text is
parsed independently, including its Cyrillic labels and supplied figures.
File contents and executable behavior are checked independently; website cases
open the delivered page and exercise it in Chromium. Session settlement,
completion checks, caller delivery and stable reopened feeds are also checked.
The news oracle checks research and delivery, not the truth of every claim.
This suite does not exercise cloud billing or substitute for the Glass UI tests.
Pass case names after `--` to select them. `EVAL_RUNS`, `EVAL_MODEL`,
`EVAL_DEADLINE_S` (default 240), `EVAL_BUDGET_USD` (default 1 per case) and
`EVAL_DIR` control the run. Private traces, bundles, contexts and results remain
under `.berry/product-evals/` by default. These runs spend real provider credit.

`eval:compaction` checks a no-compaction control, fact retention, artifact
retrieval, a correction arriving during summarization, three consecutive
compactions, restoration of a pending frame, a parallel worker, and recovery
after a controlled empty generation in the compactor. Each case
retains model-facing contexts and generations, an execution Bundle, a trace,
and a summary under `EVAL_DIR`. Scheduling and historical input are controlled;
live models produce summaries, worker results and final answers. Thus the suite
tests continuation semantics, not autonomous decisions about when to compact.
The oracle accepts JSON wrappers and numeric strings but checks each expected
fact. Mechanical checks cover base advancement, invocation correspondence,
frozen source history, visibility and replay. `--scenario NAME` selects a case;
`scripted` validates the harness without measuring model accuracy.
`--context-bytes N` changes admission capacity, `--window-bytes N` fixes the
initial window target independently, and `--launch manual` invokes `compact-summary`
through a controlled native call. These allow headroom controls with the same
historical workload; the default exercises automatic pressure-based launch
except for the explicit fanout batch.

`eval:memory` compares `load/store` alone (`baseline`), each individual inspection
tool (`history`, `diff`, `referrers`), and the full set (`all`). All arms receive
the identical initial graph, task and visible references. The evaluator masks
schemas and rejects forbidden calls before execution, including raw `call`
bypasses; the production tool algebra is unchanged. The model-facing byte budget
includes the offered schemas. Run order rotates across scenarios and repetitions.

Five scenarios cover a quota correction outside a controlled base cut, a changed
setting in a large text, complete closure differences with a shared subtree,
evidence-backed annotations, and scoped absence. The history control retains the
same receipt `request` reference as the inspection arms. This tests retrieval
after a base move, not autonomous summarization. Annotation fixtures include
misleading higher revisions, contradictory verification evidence, and a later
valid note standing outside the selected root. Success requires the answer and
exact source Blocks; original history/annotation evidence must be loaded. Absence
also requires a contiguous exhausted referrer query or reading the entire scoped
closure. A first page alone cannot certify absence.

`--scenario NAME`, `--modes baseline,all`, `--sizes 8,32,128`, and `--runs N` select
the matrix. Sizes mean history events, shared graph leaves, or eight text lines
per unit. Defaults are all five modes/scenarios, size 8, one run, and `scripted`.
`--context-bytes`, `--generations`, `--calls`, and `--timeout-ms` set identical
per-arm bounds. No providers run unless model names are supplied. Scripted runs
exercise real Machine/tools and replay, but use fixture-aware read plans and
oracle-fed final speech: their accuracy and timing are not evidence of model
benefit. Use live models and multiple runs for that comparison.

Artifacts go to a fresh temporary directory or `EVAL_DIR`: `report.md` shows
success rates and paired costs, `pairs.json` contains treatment-minus-baseline
deltas, and `summary.json` keeps every outcome including failures. Token counts
come only from provider usage; missing counts are null, and `usageComplete`
distinguishes partial accounting after failures. Portable context/schema bytes,
completed tool receipts (`executedCalls`), attempted calls, elapsed time, Memory
reads, appended Blocks/bytes and annotation setup bytes are reported separately.
`callsByTool` and the report's tool-receipt column show whether the model actually
used an inspection operation or continued using only `load` with a larger schema.
Cost comparisons are meaningful only for live pairs where both arms succeed;
a failed baseline is a quality comparison, not proof of token savings. Each run
also saves model-facing contexts/generations, execution trace, replayable final
Bundle and a fixture Bundle whose envelope includes the inaccessible outside
note. Existing per-run artifact filenames are never overwritten.

The model catalog's `address_format` selects presentation per model: `line`
renders `[sha256:a1b2c3d4e5f6]\ncontent`, `xml` renders
`<block address="sha256:a1b2c3d4e5f6">\ncontent\n</block>`, and `address` renders
`[address=sha256:a1b2c3d4e5f6]\ncontent`.
GPT-5-mini uses `line`; MiniMax-M3 uses `address` (18 of 18 probes exact, 4 tokens
fewer per block than `xml`); Claude reads `xml`, the notation it is trained on.
Other entries default to `line` until evaluated. These settings change provider rendering, never stored Blocks
or the common `sha256:` operand notation.

`eval:address-format` compares source presentations: a short `sha256:`
reference inline, on its own line, before a blank line, as a `source:` field,
inside a small XML element, a short `#` label, a full digest, and the former
nested XML wrapper. The small XML variants compare `ref`, `address`, `addr`,
`id` and `source` attributes. Experimental variants remain in the evaluator;
production supports only the two selected presentations above. Each arm
receives the same source bytes, addresses, native roles, ordering and questions.
Target records move between the beginning, middle and end of the archive.

To isolate the XML attribute for MiniMax-M3, run:

```sh
npm run eval:address-format -- minimax-m3 --formats sha-xml,sha-xml-address,sha-xml-addr,sha-xml-id,sha-xml-source --sizes 32,256 --runs 2
```

To compare the selected XML with compact address labels, including a plain
bracket control without the `address` keyword, run:

```sh
npm run eval:address-format -- minimax-m3 --formats sha-xml-address,sha-address-bracket,sha-address-colon-bracket,sha-address-line,sha-address-equals,sha-line --sizes 32,256 --runs 3
```

The four compact candidates are `[address=sha256:…]`, `[address: sha256:…]`,
`address: sha256:…` and `address=sha256:…`, each followed by one newline and
unchanged content. Reports pair against `sha-xml-address` when present, otherwise
`sha-line`, `sha-xml`, or the first available format. These candidates do not
change the production catalog or renderer.

The probes measure observable context use, not internal attention weights:
source binding, fact retrieval, reverse address lookup, adjacent-block boundaries,
and author-role binding. Correct source identity is scored separately from valid
operand syntax, exact copying and metadata echo. There are no tools or runtime
output transformations. Decoding failures, incomplete generations and transport
errors remain visible; results among decoded answers are also reported separately.
The shared JSON repair reader is used only by the oracle.

`--formats`, `--sizes`, `--runs`, `--concurrency` (per model), `--timeout-ms`, and
`--max-output` bound the matrix. The default models are `gpt-5.6-luna` and
`minimax-m3`; this command makes live provider requests. Both use low reasoning
effort, with 8192 output tokens by default shared by hidden reasoning and final
answers. `EVAL_DIR` or a fresh temporary directory
holds the configuration, prompts with separate oracle expectations, raw answers,
per-case grades, `summary.json` and `REPORT.md`. Expectations are never sent to the
model. Rates from this small matrix are descriptive; checks within one answer
are correlated and cannot be treated as independent trials.

`eval:deep` exercises four addressed artifact contexts: asymmetric branches of
depth seven, dynamic recursion of depth six, dependent pipeline stages of depth
five, and a shared DAG with repeated calls at depth five. Depth counts calls below
the root. Task values, artifact references and ordering, call-tree coverage,
parallel batch conformance, repetitions, and graph integrity are reported
separately. Every Model decision is reconstructed from the exported root Bundle
and checked for frame isolation and complete call/result pairing. Results and
failures retain their Bundle, diagnostic log, trace, and summary under `EVAL_DIR`
(a temporary directory by default). `--scenario NAME` selects one context;
`scripted` selects the deterministic reference executor without provider calls.
Parallel operand permutations preserve graph correctness; requested array order
is reported separately as `orderOk`. Pipeline dependencies remain ordered.
Message and handed-off artifact addresses are accepted when they preserve the
actual invocation provenance. A skipped immediate child remains a failure.
`node scripts/deep-inspect.ts EVAL_DIR [FILE_PREFIX]` rechecks saved graphs and writes per-frame
arguments, operations, and results without invoking a Model. The matching tests
also vary settlement order, cancel and restore at depths five through seven,
inject a deep provider failure, and reject an invalid mixed batch atomically.

`node scripts/window.ts BUNDLE [TEXT] [--outputs] [--tools] [--brief]` folds a saved
record into the exact window each generation received. For every final message,
and every tool-calling output with `--outputs`, whose text, invocation argument
or address contains TEXT, it prints the compiled system text, messages, receipts
and calls as of the observation that admitted that generation; `--tools` prints
the native tool schemas instead and `--brief` only the final messages and calls.
The window is a projection of the record, so nothing is logged twice.
`node scripts/seam-audit.ts <results/<run>/1 | task dir>...` reads a round's
records and classifies every generation by what decided it (a ritual, a reading
after the act, a page read one per generation, a filter panel, a refused prior,
a blind probe, a loop, or a decision), with the model seconds per class, the
replies that rode by a page's head and the stale references that followed; the
classes name the mechanisms, see `.claude/skills/seam-audit/SKILL.md`; `--story`
prints each record first as a storyboard, one line per step with what the
reply carried, which is how a class is settled by reading.
`BERRY_WIRE_DIR=DIR` captures what the record cannot derive: every provider
exchange as one JSON file per attempt with the request body, HTTP status and
response body, in every eval script and the standing machine. Diagnostics logs
never carry payloads; `model.generate.end` records only each call's name and raw
argument byte length plus the provider status. The wire directory may contain
provider error echoes of credentials or input, so keep it local.

`EVAL_RUNS=3 node scripts/result-eval.ts minimax-m3 gpt-5.6-luna glm-5.3`
isolates five known result-consumption failures: artifact handoff, child/descendant
perspective, an explicitly loaded child artifact, a completed parallel batch,
and dependent-stage provenance. Each run
restores a deterministic prefix and evaluates the resumed parent with the chosen
Model; descendants remain scripted. These `parentOnly` results measure the
handoff boundary, not full-model deep-context success. `EVAL_DIR`, Bundles, traces,
summaries and `deep-inspect.ts` provide the same inspection path as deep runs.
Pipeline stages that always consume a previous result declare it required in
their tool schema and task value. The context returns an input error if it is
missing; the caller retries that stage with corrected arguments. This is a
context contract, not a Processor rule that guesses dependencies or arithmetic.

`eval:core` is deterministic and includes runtime source compilation followed
by an addressed call and an addressed Computer tool that is never mistaken for
a Model. `eval:processor` additionally exercises configured live models. The seed
frontend compiles the explicit `chat` root (`seed/chat.md`, the language program's entry point) and its direct OS ContextDescriptor
dependencies into the initial closed Bundle; source symbols and file locations
do not enter runtime Memory. `eval:workflow` separately compiles the isolated
`tests/fixtures/workflow` context and starts its `workflow` root in a fresh
Machine for every selected model. It verifies the final artifact, terminal state,
and machine invariants while measuring fanout, joins, load, and store without
requiring a particular stochastic execution path or changing the OS seed.

`eval:recursion` uses the same runner and diagnostics with the isolated
`tests/fixtures/recursion` context. Its single definition has `tools: []` and
receives its own already-built Address in `{self, n: 4}`. It computes factorial
through raw `call` with the same target and a decreasing argument. Acceptance
requires the semantic numeric result 24, terminal state, exactly one result
per invocation, and evidence of an actual self-recursive frame. Wording, extra
reads, retries, and exact call counts are not gates. The summary records every
frame's target, argument, and depth. Deterministic witnesses additionally cover
the base case and restoring an unfinished depth-eight computation from a Bundle.

`eval:fanout` compiles two definitions, `main` and `worker`. Main receives ten
distinct jobs and invokes the same worker Address ten times in one native batch.
Each worker squares its assigned number and returns an identified result. Main
returns all ten results (references or inline values) and their total, 385.
Acceptance checks the final aggregate, ten distinct jobs dispatched together,
separate frames, and exactly one result per invocation.
Completion order, additional reads, and repaired attempts are unrestricted.
Numeric strings, a results array wrapped in `item`, and JSON text containing the
aggregate are accepted representations by this task's oracle. It still requires
every job's correct value and the correct total; missing jobs and wrong arithmetic
fail. This interpretation is confined to evaluation and never rewrites Memory.
Intermediate worker value deviations and numeric strings remain diagnostic signals.
The summary reports batch widths, completion order, and peak overlapping worker
model requests. A deterministic barrier witness forces all ten workers to start
before any finishes, then verifies collection after reverse completion order.

`eval:stress` exercises the same single-worker fanout with 1 through 1000 jobs
(`EVAL_WORKERS`, default 100). Each worker loads its own addressed ledger of 12
rows, filters paid rows with positive quantity, and sums quantity times unitCents.
Main is asked to dispatch all jobs together and return every partition value
plus the total. Stress acceptance requires terminal state, separate frames,
exactly one result per invocation, and all jobs dispatched in one batch. Model
arithmetic or aggregate mistakes do not fail this stability evaluation. The
verifier independently derives expected values from the actual input ledger
Blocks and reports artifactOk separately from mechanicsOk and parallelismOk.
Main receives max(32,768, 128 times the worker count), capped at 128,000 output
tokens, to express the full dispatch and aggregate;
workers receive 4,096 each. The run is bounded by 4 times the worker count plus
64 model steps and 15 minutes (EVAL_TIMEOUT_MS). Each provider attempt is bounded
by EVAL_REQUEST_TIMEOUT_MS, default three minutes. Large main generations may
need longer explicit limits; all selected limits are retained in the summary.
Stress summaries retain partial-run measurements
after execution failure. EVAL_FRAME_STEPS (default 64) separately bounds each
child frame's own Model steps per run; exhaustion becomes an error result for
the parent to handle. The runtime uses BERRY_FRAME_STEPS (default 256). These
budgets reset when a run is resumed. Summaries add observed provider token usage, HTTP errors,
retries, CPU time, and process peak RSS. EVAL_MODEL_CONCURRENCY bounds provider
generations (default 64); logical frames still dispatch in one batch. The runtime
uses BERRY_MODEL_CONCURRENCY with the same default. Summaries distinguish logical
worker overlap from provider.peakGenerations. Provider usage is observed through
the log; use LOG=trace to retain admission and completion metrics. Saved
traces are read incrementally for verification. The deterministic 100-worker
witness includes real Memory loads and reverse-order completion.

EVAL_INJECT_ADDRESS_TYPO=1 replaces each stress worker's first generation with
a scripted load containing a dropped-and-appended digit. Subsequent generations
use the real Model. This fault-injection variant requires a visible-reference
hint, recovery to a valid invocation, and a correct final artifact. It is
reported separately from fully Model-generated stress runs.

`EVAL_WORKERS=500 npm run eval:stress:mechanics` runs the same workload with a
deterministic Model and reports CPU, RSS, Memory operations, and event-loop delay.
Add `-- --durable` to exercise FileStorage and FileHead. To test process loss,
set EVAL_DIR to a fresh directory and EVAL_CRASH_AFTER to a completed-worker
count below EVAL_WORKERS. The process kills itself after committing that many
joins (exit 137). Rerun with the same directory and worker count, omitting
EVAL_CRASH_AFTER, to recover from the persisted head and verify the whole graph.
Alternatively use EVAL_CRASH_SELECTIONS to cut after a number of durable child
advances, before workers finish, and omit that variable on restart.
Adding `--before-commit` to that crash run kills after the selection Block is
persisted but before HeadStorage publishes it, exercising an unpublished tail.
Omit this flag as well when restarting.
This witnesses process-crash recovery; external effects still require request
idempotency, and power-loss guarantees depend on filesystem durability.
A restored line reads on. A call the machine held open to a tool no standing
binding offers when it starts again (a page's automation or an MCP server that
ended with the process) is answered on the record at start, before anything
else runs: a result stating the call was not made and how to make the
connection again, in the line that made it and in every frame and session
below it. The processor itself still refuses to read a line with such a call
unanswered, so nothing disappears: the call, its argument and the answer stand
together, and the model reads the loss and connects again.

Processor keeps a disposable execution index for up to 4096 computations.
`state`, `status`, `select`, `result`, and `join` fold new events after an
indexed head instead of repeatedly scanning its entire ancestry. Worker Context
compilation starts at its frame, so a long caller prefix adds no child messages
or repeated prefix reads. Eviction and process restart rebuild the same state
from the graph; no index files or additional persisted state are required.

Each indexed observation still verifies the requested head, reused prefix head,
unresolved request Blocks, and executable context targets through Memory.
It does not audit every unread historical ancestor. Explicit trace, graph closure,
and Bundle export retain their full traversal and integrity checks.

## Game evaluation

The single-file recursive game studio is
`tests/fixtures/platformer/main.md`. Run its Mario task on three Models in
parallel with `LOG=trace npm run eval:game -- minimax-m3 gpt-5.6-luna glm-5.3`.
Each Model receives the same compiled Bundle, its exact root reference for
runtime recursion, and an independent durable machine and workspace. Outputs
default to `.berry/game-evals/<timestamp>/<model>/`; set EVAL_DIR to choose a
fresh location. Each model directory contains `play.sh`: run `bash play.sh 8000`
to serve its independently built, captured `playable/<artifact-id>` directory,
then open localhost:8000.
Use different ports to play the versions simultaneously.

The runner requires working bubblewrap and an installed Chromium. Set
EVAL_CHROMIUM explicitly or use the discovered local Puppeteer Chrome cache.
It uses Chromium's native debugging protocol with the existing WebSocket
dependency; it adds no runtime package. EVAL_TIMEOUT_MS defaults to 20 minutes,
EVAL_STEPS to 384, EVAL_FRAME_STEPS to 128, and EVAL_MODEL_CONCURRENCY to 6 per
Model. EVAL_BRIEF overrides the game task. `--resume` restores each selected
Model in EVAL_DIR; EVAL_FEEDBACK_FILE optionally supplies an ordinary input
message before resuming. Source changes require a fresh run: resumption uses
the already standing descriptor.

The context receives `browser_check` plus persistent `browser_open`,
`browser_act`, and `browser_close`. Each session serves captured artifact bytes
and returns actual game state, all console levels, exceptions, network events,
DOM/accessibility, PNG screenshots and WAV destination audio. Complete observations
and media are addressed graph values; short responses link to them through load.
Sessions expire after ten minutes, 64 observations or 500 actions, with at most
six live sessions. Log/media limits explicitly mark incomplete observations.

Image and audio reviewers consume native media and return concrete findings to
the production Model, including when that Model accepts only text. Defaults are
EVAL_VISUAL_MODEL=gpt-5.6-luna and EVAL_AUDIO_MODEL=gemini-3.8-flash; these are additional
bounded provider calls. Review failures remain unverified. Original evidence and
review requests/responses are retained in Memory. Perceptual verdicts concern
observed samples and are not guarantees about unseen content.

A Model return triggers independent acceptance: freeze source, run build.mjs in
a clean isolated copy without stale dist, and test the captured output. Functional
checks measure movement, upward jump and landing, stationary pause, audible/muted
output and changed rendered pixels. Three-level completion requires a successful
observed route replayed on identical independently built bytes. Source, artifact,
browser evidence and reviews remain linked by identity.

Rejected acceptance automatically supplies ordinary input and resumes the
workflow. EVAL_ROUNDS defaults to four; time and step budgets span all rounds.
Only evidenced acceptance yields status=complete and CLI success; exhaustion,
missing evidence or failed reviews yields incomplete. EVAL_REQUEST_TIMEOUT_MS
defaults to 300000 and EVAL_MAX_OUTPUT to 24000. Runtime verification reports
and playable builds remain under each model's output directory.

## Diagnostics

`LOG` selects `trace`, `debug`, `info`, `warn` (default), `fault`, or `off`.

To inspect a running dev or staging machine without sending it model input:

```sh
npm run trace -- --server http://127.0.0.1:8787 --out /tmp/berry-trace
npm run trace -- --server https://app.stage.strawberry.ai --out /tmp/berry-stage-trace --auth-file /private/diagnostic-auth.json
```

The optional private auth file contains `email` and `password`. The command uses
normal account authentication and signs out only the session it creates. An
existing session can instead be supplied in `BERRY_TRACE_COOKIE`. No diagnostic
authentication bypass is installed. The output directory must not already exist.
It contains the public event trace, compiled model context, live browser status,
and addressed raw blocks (including original provider continuations). Files have
private permissions and contain conversation data and capabilities; keep them
outside Git. `summary.json` reports whether the machine remained idle at the same
head and whether the 512-block / 64 MiB export budget truncated block collection.
Channel overrides use the same syntax: `LOG=info,memory=off,processor=debug`.
JSONL records contain `time`, `level`, `channel`, `event`, and `data`.
In a terminal, stderr shows local time, level, event, and compact fields:

```text
01:05:03.371 INFO  machine.start  head=e0439e8346da…  restored=false
```

Addresses are abbreviated only in this terminal view. `LOG_FILE` appends the
complete JSONL records, and redirected stderr also remains JSONL for tools and
pipelines. No extra flag is needed. Sink failures cannot interrupt machine
transitions.

- `info`: lifecycle and model completions, elapsed time and token usage.
- `warn`: rejected generations, output limits, retries and contained executor failures.
- `fault`: storage integrity, transition and uncaught run failures.
- `debug`: scheduling, request/turn correlation, HTTP metadata and tool results by Address.
- `trace`: individual Memory operations, state folds and Processor transitions.

Provider logs omit prompt text, call arguments, response text, raw error bodies
and credentials at every level. `request` and `turn` connect provider calls to
`machine.model`; request/slot and frame Addresses connect invocations to results.
Provider queue records expose active requests, queued requests, admission wait,
and queued cancellation; allowlisted transport error codes distinguish network
failures without logging raw exception messages.
Trace timings include diagnostic overhead and concurrent durations overlap;
their sum is not wall time. Use a lower level when benchmarking throughput.

```sh
LOG=trace EVAL_DIR=/tmp/berry-eval npm run eval:workflow -- minimax-m3 gpt-5.6-luna glm-5.3
```

Workflow eval writes a per-model `.jsonl`, `.summary.json`, and selected-head
`.bundle` into `EVAL_DIR` (a fresh temporary directory by default). Use a fresh
directory for each evaluation. The Bundle preserves execution data for offline
inspection, including when a run fails. Success requires terminal state with
the original sessid, one result per recorded invocation, and the correct final
artifact bytes with the three root invocation result edges. The path to that
result is stochastic: call counts, fanout, depth, retries, intermediate wording,
and exact final-response spelling are not acceptance gates. Recoverable errors,
output limits and response spelling remain diagnostic signals. Memory counters and
timings in the summary cover setup and execution, excluding verification and
Bundle export. All artifacts remain outside the source tree.

`npm run eval:inspect -- /tmp/berry-eval/1-minimax-m3.summary.json` reruns the
workflow, recursion, or fanout checks against the saved Bundle and trace log without calling a Model.
It writes a separate `.verified.json` and preserves the original report. Capture
at least `LOG=debug` so the invocation and join observations needed for inspection
are retained; `LOG=trace` additionally supports Memory and fold analysis.
