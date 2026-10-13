# Berry language machine

**The user's environment should outlive changes of models, agents, providers,
and hosts.** This is Berry's [long-term direction](docs/DIRECTION.md): an open
language machine where people create, install, and adapt agents and libraries
while retaining their work. It is the design objective; the delivered scope
is described below.

Berry is a machine beneath agent compositions: configured resources, IO, and
common execution guarantees. The current implementation includes durable history,
Control, attached executions, finite Tools, YAML routines, a configured model
catalog, Anthropic/OpenRouter text generation, and Jev classification through
OpenRouter, YAML machine assemblies built into portable bundles, durable native
installation, a conversational development agent, history export and restoration, and
bounded text/JSON ports with live subscriptions. OpenRouter text
generation streams through output-enabled native routines; media input accepts
text and MIME-typed parts, compiled separately by provider adapters. Local
files support version-checked mutations. A local HTTP server exposes the same
machine with JSON input and SSE output. Production harnesses and continuous
media streams are subsequent stages.

Ordinary web sites use packaged HTML/CSS/JavaScript or their own native server.
`serve` hosts files from an installed bundle on an isolated loopback origin;
`machine.service.start` owns a native process independently of the calling execution.
The common launcher and sidebar open their web views without inference. Native
exports can be called through the site's scoped HTTP API; data lives in the
existing versioned State. Finite schedules admit ordinary bounded executions
with recorded occurrence identities, explicit missed-event policy and no overlap.
See [Web runtime](docs/WEB_RUNTIME.md) for lifecycle, access and recovery limits.
Public hosting, native mobile web views and automatic recovery of an uncertain
external process are not delivered. `npm run test:web:ui` checks real presentation;
`npm run eval:web` separately evaluates authored applications with MiniMax M3;
`npm run eval:applications` evaluates a webhook with native fanout, a process
listener with resident state, and scheduled background work with two web views.
It retains authored sources, failed attempts, execution traces and browser
evidence. Pass a case name and an authored JSON path to replay it without another
authoring request. These are artifact/platform evaluations, separate from the
development agent's conversational journey.
`npm run eval:calories` checks a generated photo diary through real browser upload,
vision inference, State, duplicate requests and host reopening.
`npm run eval:calories:process` tests the full browser → authored Node process →
stdio → native composition → real vision model → process → browser path.
Live process IO connects to existing machine ports or fresh installed invocations
through `machine.service.connect`. Source identity, retained context and service lifetime
remain separate; [Process IO](docs/PROCESS_IO_REVIEW.md) describes the protocol
and bounded connection/recovery guarantees.

SQLite runs in one persistent worker behind asynchronous durable admission.
Accepted memory reads stay local; model and Tool execution does not hold the
write queue. Run `npm run test:storage:stress` for the bounded 50-execution,
2,000-call workload with HTTP latency and recovery checks. It uses disposable
storage and no model credentials. [Storage performance](docs/STORAGE_PERFORMANCE.md)
separates the measured responsiveness gain from write and replay limits.

The [product direction](PRODUCT_FRAME.md) is an environment for creating,
installing, and using agents and libraries, including deterministic behavior and
dedicated interfaces. [Terminology](docs/TERMINOLOGY.md) distinguishes foundation
subsystems, installed components, resources and behavioral software;
[Resources](docs/RESOURCES.md) defines operational access. [Bundles](docs/BUNDLES.md) defines memory, closure, and startup
contracts, source linking, and installation. [Development](docs/DEVELOPMENT.md)
describes the implemented in-machine build/install/run journey.

## Terminal-Bench 2.1

The [benchmark runner](bench/terminal-bench/README.md) installs a frozen snapshot
of the new machine inside Harbor task containers and runs the ordinary workspace
agent. It defaults to DeepSeek V4 Flash, one concurrent trial and one attempt.

```sh
bench/terminal-bench/run.sh -i constraints-scheduling
```

Harbor's verifier supplies the reward. Native history, model dispatch evidence,
configuration and source hashes remain beside each trial's result.

## Start the personal assistant

Use Node 24 or later. Set `OPENROUTER_API_KEY` and a random 32–256 character
`BERRY_SERVER_TOKEN` in the host environment or untracked root `.env`.

```sh
npm ci
npm --prefix clients/ui-kit ci
npm run ui:build
npm run browser:install
npm start -- /tmp/berry-assistant.sqlite
```

The default [assistant assembly](assemblies/assistant/machine.yaml) boots a personal
assistant with file and command Tools, streaming responses and continuing
conversation. It waits for input without inference. The workspace defaults to
the current directory; supply another directory explicitly with:

```sh
npm start -- /tmp/berry-assistant.sqlite assemblies/assistant/machine.yaml /path/to/workspace
```

The server prints its URL, machine ID and startup execution ID; `GET /machine`
returns that ID too. Send messages to `/ports/{encoded-execution-id}/messages`
and observe `/ports/{encoded-execution-id}/events`. Encode the complete execution
ID as one URL segment. For example, with the same token exported in the client
shell and `BERRY_EXECUTION` set to that encoded ID:

```sh
curl "http://127.0.0.1:8080/ports/$BERRY_EXECUTION/messages" \
  -H "Authorization: Bearer $BERRY_SERVER_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"messages":[{"id":"question-1","content":"Help me organize my project notes."}]}'
curl -N "http://127.0.0.1:8080/ports/$BERRY_EXECUTION/events" \
  -H "Authorization: Bearer $BERRY_SERVER_TOKEN"
```

Each answer publishes an output message with `type: response.completed`; the
conversation then waits for the next input. Streaming strings are provisional
fragments; use the completion message as the authoritative full answer. Follow-ups
can include [media](docs/MEDIA.md). Reopening retains an unfinished conversation's
context and limits. The supplied limits are 256 calls, 768 steps and 24 hours;
they apply to the whole execution and never refresh on another message. Restarting
after termination preserves the chat; only an explicit new message requests a
successor execution. See [Assistant](docs/ASSISTANT.md).

`npm run test:assistant` runs a separate paid two-turn conversation with a restart,
image interpretation, a verified file edit, duplicate input and cancellation.
It permits at most eight provider requests and a 120-second execution. Reports
and history stay in a fresh temporary directory; failures are not retried until
they pass. One successful run is recorded in the assistant contract.

The graphical client and resident desktop are described in [Clients](docs/CLIENTS.md).
Storage must be outside the workspace; use a persistent host location for actual conversations. `/tmp` is a
disposable example. Stop the server before opening its state with the CLI.

## Graphical client and desktop

**Agents** is the installed launcher. Each card offers Open and a separate
management page for new work, connection updates and confirmed removal.
**My work** separates recent conversations and results, apps and tools, and
scheduled work. Search and status filters use the existing instance observations;
opening a saved item does not start replacement work. Internal identifiers and
original diagnostics are available through details instead of appearing in the
overview. Removing an agent keeps its earlier instances and history.

The assistant also has [browser tools](docs/BROWSER.md) backed by official
Playwright MCP. Desktop embeds live Chromium pages in its right-hand dock and preserves
its site profile outside the installation directory. `npm run test:browser`
runs a bounded paid model task against a local page, including a screenshot and
form interaction. Desktop uses Electron's Chromium; the server installs its own.
Browser actions return page identity and console errors to their ordinary caller;
explicit console and network tools support further inspection. `npm run eval:browser`
checks three repairs by installed DeepSeek Flash agents, including an error after
a successful mutation that must not be repeated.
`npm run eval:assistant:web` uses the shipped assistant with an English request
to create and launch a complete website, then independently checks its assets,
button interaction, console errors and mobile layout in Chromium. It records the
actual model and output allowance; the evaluator never repairs generated files.

```sh
npm --prefix clients/app ci
npm --prefix clients/desktop ci
npm run client
```

For web development, start the machine with `BERRY_CLIENT_ORIGIN` set to the exact
origin printed by Expo. Connect using the host's access token.

Use root `npm run ui:build`, `npm run client:build` and `npm run desktop:build`
for generated UI, web export and desktop packaging. They own the workload guard,
content cache and prerequisites. The former package-local direct packaging and
web-export npm scripts have been removed.

`npm run desktop:build -- win32 x64` builds the shared UI and packages the native
backend with Node. Targets also include `darwin arm64` and `linux x64` on their
build hosts. `npm run desktop` builds and deploys Windows to `C:\Berry` from
Windows or WSL. Add `-- --replace` only to remove all existing destination contents.

`.github/workflows/desktop.yml` independently checks the current root platform on
Linux and builds Windows x64 with the root's exact `cloud` gitlink and lockfiles. The Windows
job runs the existing isolated `desktop-smoke` journey against that package before
uploading its complete ZIP, manifest digest and both source revisions. It uses no
user profile or paid provider. The `CLOUD_DISPATCH_TOKEN` repository secret must
allow reading `turing-machines/berry-cloud`; only its public client package is
checked out. Forks without that credential cannot qualify a distribution.
Both jobs must pass to qualify the revision. Artifacts remain private CI outputs,
unsigned and without an installer; successful
packaging does not qualify live models, voice, other OSes or a commercial release.

The desktop starts the local machine, stores its provider key using OS encryption,
and keeps running in the tray when its window closes. Quit Berry stops its owned
backend. State and workspace live in the `Berry Language Machine` application-data
profile, outside the install folder. Windows packaging and real-model behavior
are verified; macOS/Linux builds and mobile execution remain unverified.

The Browser button opens a right-hand dock with the same pages the assistant
operates. It supports addresses, tabs, clicks, keyboard input and scrolling.
Hiding the dock retains its pages. `npm run test:browser:ui` checks the shared
view against real Chromium; [Browser](docs/BROWSER.md) records its boundaries.

## Build and run compositions from an external editor

Use Node 24 or later. TypeScript runs through Node's native type stripping.
Install dependencies and Chromium once:

```sh
npm ci
npm --prefix clients/ui-kit ci
npm --prefix clients/app ci
npm run browser:install
npm run check -- --suite evals/suites/smoke.json
```

Start one ordinary machine. Set `BERRY_SERVER_TOKEN` to a random 32–256 character
visible-ASCII secret in the host and client environment. Keep state outside the
workspace. `/tmp` below is disposable, not a durable storage recommendation.

```sh
mkdir -p /tmp/berry-workspace
npm start -- /tmp/berry-machine.sqlite assemblies/machine.yaml /tmp/berry-workspace
```

This assembly has no entry and starts no inference. It supplies portable code,
State capabilities. Demonstrations use ordinary authored packages. Other assemblies select models, tools and
optional startup agents. `BERRY_SERVER_PORT=0` chooses an available port; the host
prints a readiness JSON containing its URL. In another terminal:

```sh
export BERRY_MACHINE_URL=http://127.0.0.1:8080
npm run cli -- info
npm run cli -- targets
npm run cli -- build examples/echo/package.yaml /tmp/echo-v1.bundle
npm run cli -- admit /tmp/echo-v1.bundle
npm run cli -- prepare <content-root> --permissions '[]'
npm run cli -- invoke <prepared-root> echo --request-id echo-v1-1 --input '{"name":"Ada"}'
npm run cli -- wait <execution-id> --timeout 60000
npm run cli -- calls <execution-id>
```

Use each returned root/ID in the next command. `wait` returns the execution view;
this example completes with `{"message":"Hello, Ada!"}`. For scripting, invoke
`node clients/cli/main.ts` directly to omit npm's banner. JSON flags also accept
`@file`. The [Berry agents skill](.agents/skills/berry-agents/SKILL.md) guides Codex
through this workflow and native composition authoring.

The same machine operations serve external clients and its own development
composition. CLI execution and observation never reopen the server's database.
The graph, grants, journal and scheduler retain one owner.

Native authoring starts with `package.yaml` beside the source files:

```yaml
kind: agent
name: example/notebook
version: "1"
title: Notebook
description: Organize notes and answer questions about them.
entry: converse
exports:
  - summarize
```

The package describes one agent directly. Its name is the public identity;
entry names a local callable routine by its technical frontmatter name. Helpers,
additional exports, instructions and resources belong to this same package.
Use kind: library with name, version and exports for a reusable library.
There is no agents map, metadata wrapper or extra authored ID.
Source discovery stays inside the manifest directory. Tool requirements are
derived against the connected machine's catalog (or `build --catalog
@targets.json` offline). No `main.md` convention is required.

`machine.yaml` selects components and agents in one package map:

```yaml
packages:
  berry/openrouter:
    version: "2"
  berry/playwright-browser:
    version: "1"
    config:
      headless: false
  berry/assistant:
    version: "1"
  berry/agent-builder:
    version: "1"
entry: berry/assistant
startup: true
```

This excerpt omits the remaining packages, callable declarations, models,
permissions and limits; the complete default is `assemblies/assistant/machine.yaml`.
Package defaults apply unless `config` overrides them. `distribution.yaml`
advertises available releases; only selected packages activate. Both applications
are installed on a fresh machine; only its declared startup is opened. Optional entry names one selected package. Existing
machines retain their saved package set, including removal tombstones, across
distribution changes. Replacing source files does not update an accepted
installation: build, prepare and explicitly select the new revision. The
authenticated `configuration` HostChannel exposes current package selections and
version-checked edits through their existing owners.

| Operation | Effect |
| --- | --- |
| `build` | Compile sources/resources into an immutable composition bundle locally. |
| `pack` | Convert a native bundle, .skill ZIP or supported Agent Plugins archive into a portable package. |
| `admit` | Retain verified content; no binding or execution. |
| `prepare` | Bind exact dependencies under explicit grants; no launcher membership. |
| `invoke` | Start a prepared export and immediately return its durable execution ID. |
| `inspect`, `calls`, `read`, `value` | Observe execution, nested calls, port records and retained values. |
| `select` | Version-checked installation selection for continued use in the launcher. |

A source manifest may additionally declare `imports`, `resources` and
`interfaces`. Paths are relative to it. Agent declarations require distribution
`package` metadata (`name`, `version`, optional `description`); library metadata
is optional. No root `entry`, source list or manual requirements list duplicates
the declared agents and discovered source graph. Credentials, machine models,
grants and execution budgets belong to the receiving environment.

`pack` and `admit` accept a local file or HTTPS URL, `--format
bundle|skill|agent-plugin`, optional `--package <JSON>` and `--integrity
sha256:<hex>` of the source bytes. Native package names and release labels do not
replace exact content addresses. Preparation retains those addresses and grants;
selecting an update or an older revision leaves accepted work and user data intact.
Agent Skills imports retain instructions and supporting files as ordinary library
resources. The Agent Plugins 1.0.0 import profile supports skills; MCP servers and
client extensions are explicitly refused until their runtime adapters exist.
Import never runs scripts or installs host dependencies. See
[Packages](docs/PACKAGES.md) for boundaries and examples.

Edit, build to a new filename, admit and prepare another root to iterate. Both
revisions coexist; accepted work keeps its exact original bindings. No desktop
rebuild is needed for agent source changes. To retry a lost acknowledgement,
reuse the request ID, root, export and input; a new intended invocation uses a new
ID. Observation timeouts and client disconnects do not cancel accepted work.
`resume` explicitly continues supported instances; it is not a command to read
old results. `cancel` explicitly stops attached work.

`preparations` lists bound revisions. `instances` observes launched work even
when uninstalled. `installations` lists current selections. Install only when
wanted: `select <id> 0 <prepared-root>` creates a selection. Updates must use the
exact returned version; it is a journal position, not an incrementing counter.
Selecting null removes membership without erasing history or stopping work.

## Bundles and retained history

`build` compiles portable native compositions. `build-assembly` compiles host
configuration, including its selected catalog and optional initial agent:

```sh
npm run cli -- build-assembly examples/machines/text/machine.yaml /tmp/text.bundle
npm start -- /tmp/bundled-machine.sqlite --bundle /tmp/text.bundle
```

The built assembly loads without its source files. Credentials and configured
host code come from the receiver. With the owner client connected to that host:

```sh
npm run cli -- start --request-id words-1 --input '"One two three"'
npm run cli -- export /tmp/history.bundle
npm run cli -- export /tmp/composition.bundle <content-root>
```

An export without an explicit root is a pinned history prefix. It streams to a
staged file and publishes only the complete result, without overwriting a file.
The default budget is 64 MiB and 100,000 values; `--max-bytes` and `--max-values`
set explicit export/restore budgets without increasing preparation grants.

`restore <archive> <empty-state>` is an offline import, not another executor.
It preserves identities/results and refuses existing history. Stop the former
owner before resuming restored work. Bindings and external resource recovery
remain host requirements. SQLite may retain a `-journal` companion; preserve it.
No command rewrites or resets retained history to accept an incompatible binding.

For a combined backup, stop the machine and every process writing its workspace,
then run `npm run cli -- checkpoint <state-file> <workspace> <archive>`. The
existing SQLite exclusive lock refuses a running owner. A single canonical
bundle retains History (including State and installations) and the complete
workspace directory, with binary files, executable flags and empty directories.
Other filesystem writers are the operator's responsibility: capture is not an
OS filesystem snapshot. Links and special files are refused. Host checkpoint
limits are 512 MiB encoded, one million graph values, 100,000 directory entries,
64 levels, 16 MiB per file and 256 MiB of file bytes; exceeding any limit refuses
the whole capture, never silently skips files.

`npm run cli -- restore-checkpoint <archive> <absent-directory>` validates both
closures before creating the destination. A successful receipt also appears as
`checkpoint.json`, beside `machine.sqlite` and `workspace/`. A crash may leave an
incomplete directory without that receipt; restore again into another absent
directory. Stop the old owner before opening the restored machine. Credentials,
browser profiles, live processes and external services are not portable history
or workspace data and must be provisioned separately. Tool grants and existing
binding compatibility checks still apply.

Native model state retains `head` and `base` references into completed exchanges.
Ordinary inference reads only the selected interval `(base, head]`; automatic
compaction advances `base` and retains a derived summary with its source and call
references. Original exchanges remain available in History. Shared composition
data and exact prepared requests use addressed JSON documents, so unchanged
instructions, tools and message prefixes are not copied into every checkpoint.
Retries expand the accepted request without rebuilding it from current settings.
The former full-context state reader is removed; this development change does
not automatically migrate old native checkpoints. The isolated
[trajectory stress scenario](evals/scenarios/trajectory-stress.ts) checks storage,
restoration and reset, alongside repeated automatic-compaction runtime tests.

## Create an agent inside the machine

In the running Berry client, open **Agents → developer** and describe the desired
agent or application. It uses the same compiler, preparation, invocation,
inspection and explicit installation mechanisms. Created agents use the machine's
catalog and granted Tools. They can expose conversations, UI, or background work.
The external CLI adds no alternate execution semantics.

## Run model compositions

Select an assembly such as [report](examples/machines/report/machine.yaml),
[classify](examples/machines/classify/machine.yaml), [support](examples/machines/support/machine.yaml), or
[stream](examples/machines/stream/machine.yaml), then invoke its configured entry:

```sh
npm start -- /tmp/berry-support.sqlite examples/machines/support/machine.yaml /tmp/berry-workspace
# In the client shell, connected to that host:
npm run cli -- start --request-id support-1 --input '"My payment failed today"'
npm run cli -- wait <execution-id>
```

Set required provider credentials in the host environment or untracked `.env`.
Installed provider components supply their supported connections and settings:
[OpenRouter](components/openrouter/models.yaml) and
[Anthropic](components/anthropic/models.yaml) own their dated descriptions.
Assemblies may set `models.preference`; explicit permissions control access.
Additional environment keys do not install providers or expand grants. Requests are billable.
Execution limits bound calls, steps, concurrency and time; settings bound output.
Those limits do not establish a monetary spending cap.

Every host assembly records model usage in the machine's existing State. Read
it with `npm run cli -- resource usage`. USD amounts are estimates from each
accepted connection's dated catalog rates, including cache buckets and prompt
tiers; they are not provider invoices. Missing usage or pricing remains unknown.
Set `BERRY_BUDGET_USD=5` on the host to stop new model dispatches at that estimate
or after an unknown charge. Requests already in flight can exceed this threshold.
The ledger survives restart and history restoration; it starts at its reported
`since` revision and does not retroactively price older history. Removing the
threshold permits work despite unknown charges; it does not erase accounting.

Settings has General, Components and Secrets tabs. Secrets manages saved keys;
declared component credential fields reuse its picker and private creation form.
Component settings retain references only. Berry Vault is the default managed
storage component, with encrypted custody at `<state-file>.secrets/`. Independent
storage components implement the same `secret-store-v1` contract. References pin
the selected store custody namespace and item; they do not attest an upstream
account or store incarnation. An unavailable store never silently selects another.

The connected `npm run cli -- secrets` lists metadata. `secret-write` reads one
private JSON command from stdin and calls the same authenticated Secrets HostChannel.
Use `create`, `replace`, `remove` or `bind` with the observed `revision`; creation
also requires `name`, `store` and `identity`. Replacement and removal require the
entry's immutable `id`, not its display name. New environment imports use names
such as `OPENROUTER_API_KEY`; components select the saved reference. Writes compare revisions atomically and
refuse stale edits. Do not put credential values in arguments, prompts or workspace
files. The granted `machine.secret.list` Tool returns metadata only.
`computer.exec` and `machine.service.start` accept, for example,
`environment: [{name: "API_TOKEN", secret: "ACCOUNT_TOKEN"}]`; the owner must
have granted that secret the exact destination `process`. Ordinary literal
environment values use `value` instead of `secret`.

Values are resolved immediately before launch and exact matches are filtered
across output chunks before Tool or port recording. This prevents accidental
echoes, not deliberate encoding or exfiltration by an authorized program. Only
trusted programs should receive credentials. AES-256-GCM protects local records.
Desktop wraps the master key with Electron safeStorage and refuses unavailable
protection or Linux basic_text. Existing raw keys migrate only after the sealed
copy can be reopened; protected custody never falls back to the raw-key mode.
Headless hosts without a supplied key protector use a private local key file
(POSIX 0600 inside a 0700 directory). Copying both files defeats that mode's key
separation. Neither mode isolates malicious code running as the host user.
Checkpoints exclude values and key material. State retains only reference metadata.

Set `BERRY_HOST_CONFIG` to the absolute path of a host-owned YAML file to configure optional sandbox,
MCP and mail capabilities. The server and desktop use the same composition path:

```yaml
sandbox:
  image: sha256:<installed-linux-image-id>
  memoryMB: 512
  cpus: 1
  pids: 64
  temporaryMB: 64
  fileMB: 64
  processes: 4
  # Optional: requires a separately provisioned bounded ext4 workspace on Linux.
  # workspaceMB: 1024
mcp:
  servers:
    - id: example
      transport: http
      url: https://example.com/mcp
      tools: [search]
      headers:
        - name: Authorization
          secret: EXAMPLE_AUTH
    - id: local
      transport: stdio
      command: node
      args: [mcp-server.mjs]
      tools: [lookup]
  # Optional authority to admit new endpoints/programs during work.
  connect:
    transports: [stdio, http]
    tools: ["*"]
mail:
  - id: personal
    provider: resend
    address: machine@example.com
    secret: MAIL_KEY
```

Omit `sandbox` for ordinary host execution. Enabling it requires an installed,
immutable Linux image and a local Docker endpoint with quota enforcement; no
image is downloaded and a failed sandbox never falls back to host execution.
`computer.exec`, `machine.service.start` and stdio MCP share the same Computer launch owner.
Inside a container the existing workspace is mounted at `/workspace`, captured
service programs at read-only `/program`, the image is read-only, network is
disabled and HTTP ports are not published. Processes run as the host UID/GID on
Linux or 1000:1000 with Docker Desktop. The configured image supplies programs
and libraries, including Node when needed. Standard file Tools still access the
same host workspace; `cwd` accepts ordinary workspace paths and direct absolute
workspace arguments are translated. Code strings are never rewritten.

Limits cover each container's CPU, RAM without swap, PIDs, temporary filesystem
and individual file size, plus the shared count of running containers. Optional
`workspaceMB` additionally bounds aggregate allocated workspace storage through
its filesystem. Browser, web and HTTP MCP
capabilities retain their own boundaries; sandboxing a process does not confine
all host adapters. Container creation is acknowledged before execution starts;
normal completion, cancellation and orderly shutdown remove its exact owned
container. Persistent services and yielded commands keep that launch boundary
inside a separate process owner. After a backend crash, authenticated reattachment
preserves the original resource and its remaining limits. Loss of the process
owner itself remains uncertain; no effect is automatically repeated.

`workspaceMB` requires a separately mounted, persistent ext4 filesystem on a
Linux host, with total capacity no greater than the declared MiB limit. It is
checked before file access and process admission; missing/replaced volumes and
nested mounts refuse work. Container bind mounts exclude nested mounts too.
All ordinary file writes, service processes, MCP processes and downloaded files
consume the same OS-enforced capacity and inode supply. `computer.list_directory` returns
`disk` with capacity, used/available bytes and inode availability. These are
observations, not reservations; filesystem metadata and temporary atomic-write
staging also consume capacity. Sparse logical lengths are not allocated bytes.
History must reside on a different filesystem, so a full workspace cannot fill
its acceptance journal. Omit the setting for an ordinary workspace without an
aggregate quota; unsupported hosts refuse the setting rather than simulate it.

The administrator can provision an **unused** Linux volume directory with the
separate [host helper](scripts/workspace-volume.py):

```sh
sudo python3 scripts/workspace-volume.py prepare /var/lib/berry-workspace 1024 1000 1000
```

The arguments are volume directory, MiB, workspace UID and GID. The returned
`workspace` is the path to supply to the machine. The helper reserves backing
storage, formats only a new image, and retains its filesystem identity. Repeating
`prepare` reopens that identity without formatting or growing it. Changed capacity,
partial creation, occupied mountpoints and mismatched owners require explicit
operator recovery. Stop all writers before `detach /var/lib/berry-workspace`;
ordinary unmount refuses busy filesystems, and detach never deletes data. The
machine never runs this privileged helper, mounts a disk, migrates existing data,
or passes its backing image to an agent. This implements the local disk boundary
seen in legacy Cloud without importing its fleet allocator or runtime state.
The mechanism follows [ext4 allocation](https://docs.kernel.org/filesystems/ext4/overview.html)
and [Docker bind semantics](https://docs.docker.com/engine/storage/bind-mounts/).

`tests/sandbox.test.ts` runs real containment checks when
`BERRY_TEST_SANDBOX_IMAGE=sha256:<installed-node-image>` is supplied.
`tests/workspace-disk.test.ts` uses `BERRY_TEST_VOLUME_IMAGE` for an explicitly
privileged disposable Linux container with Node 24, Python 3, e2fsprogs and
util-linux. Only selected source files enter it, read-only; no daemon socket or
user workspace is mounted. It fills a private volume through an independent
unprivileged writer, checks atomic file failure, remount preservation and mount
substitution refusal. Neither witness downloads an image or provisions user data.

The granted `mcp` Tool lists configured and dynamic servers (`action: servers`), discovers a
server's complete Tool catalog (`action: list, server: example`), and calls a
permitted name using that exact returned `catalog` and JSON object text in
`arguments`. For example: `action: call, server: example, catalog: <receipt>,
tool: search, arguments: '{"query":"example"}'`. Discovery and results use the
existing content envelope, with complete JSON in `parts[0].text`; third-party
`$ref` values never create machine graph edges. Binary protocol content is
retained in that JSON, not automatically interpreted as a media observation.
`action: disconnect` closes the session. An empty `tools` list permits discovery
only; `tools: ["*"]` explicitly permits all advertised names. Endpoint discovery
never expands the assembly's grants. Server descriptions and annotations remain
untrusted data.

Host `mcp` configuration is an object with `servers` and optional `connect`;
the earlier bare server array is no longer accepted. Omitting `connect` preserves
configured-server-only authority. Its `transports` and `tools` explicitly grant
dynamic admission; `stdio` authorizes starting supplied programs through Computer,
under the same sandbox and secret-use policy as commands. HTTP authorizes chosen
endpoints under the existing URL/credential rules. An agent cannot enlarge this
policy through a server's advertised annotations or requested tool names.

For example, `mcp({action: "connect", configuration: {id: "notes", transport:
"stdio", command: "node", args: ["notes-server.mjs"], tools: ["search"]}})` starts
and discovers one explicitly permitted connection. Configured and dynamic servers
share one owner, protocol implementation, bounded queue and maximum of 16 records.
A catalog pins the connection identity, complete configuration digest, tool grants
and original schemas. Even an identical replacement invalidates its predecessor's
catalog. A name cannot be changed while held: disconnect, then connect and inspect
the new receipt. A stale call does not restart a stopped configured server either.
Dynamic connections are deliberately session resources: transport loss or backend
restart does not relaunch their programs. Inspect `servers`, then explicitly
disconnect/reconnect if appropriate. Retained calls and catalogs stay in History;
configuration is not a credential store or an installation default. Starting or
initializing a server may itself have effects, even when discovery fails before
any remote Tool call. No uncertain startup or Tool effect is replayed automatically.

MCP uses the official SDK for stdio framing and Streamable HTTP. It validates
original JSON Schema 2020-12 or explicit draft-07 contracts independently of
Berry's smaller Schema, refuses unsupported constraints, checks pagination and
catalog changes, and retains invalid output with its diagnostic. Each operation
is bounded to 60 seconds, each catalog to 128 Tools/32 pages/1 MiB, stdio messages
to 1 MiB, and HTTP response streams to 4 MiB. No uncertain call is automatically
replayed. Sampling, elicitation, roots, task execution, resource subscriptions,
legacy SSE transport and remote UI authority are not enabled by this finite
Tool client. See the [MCP Tool contract](https://modelcontextprotocol.io/specification/2025-11-25/server/tools).

HTTP credential grants use the exact canonical destination, for example
`mcp:https://example.com/mcp`; store the complete header value (including `Bearer`
when required). It is resolved afresh for each request. Redirects are refused.
Stdio credentials use the same `environment` entries and `process` destination
as commands and services. Never put raw credentials in the host YAML file.

The `mail` Tool lists configured addresses, sends plain-text letters with optional
workspace attachments, reads original incoming correspondence, and admits unseen
mail to an explicitly granted `Endpoint` recipient. `MAIL_KEY` must grant exactly
`mail:https://api.resend.com`; configure the domain and receiving address in Resend
separately. Provider acceptance does not establish recipient delivery. Sending
never retries an uncertain request. Received text, HTML, headers and attachment
metadata remain evidence, not instructions or authority; at most ten attachments
and 4 MiB of attachment bytes are loaded. Discovery must cover the prior frontier
within 500 messages before delivering anything new. Initial `after` can explicitly
select an existing provider message as the starting boundary. The retained cursor
acknowledges machine input admission, not successful processing. Exact pending
content and stable message identities survive lost acknowledgements.

`bundles/mail` exports `mail.receive` for polling through ordinary Schedules.
Applications expose a local wrapper around that imported routine and schedule
their exact prepared export with `{mailbox, recipient, after?}`. No hidden poller,
webhook server, model polling turn or second scheduler is installed. Use a finite
prepared recipient for recurring background work; an execution recipient must
already have an open input port. With no configured mailbox, `addresses` is empty.

`notify({title,text})` publishes exact text in the durable Notifications feed,
without model inference or a synthetic conversation input. A connected desktop
claims one OS presentation attempt before showing it; an interrupted claim can
lose the popup, while the feed remains available. Neither publication nor an OS
attempt proves the person saw the message. Dismissal does not erase History.
The feed permits 128 unread items. `bundles/reminders` exports
`reminders.publish`; the assistant's `schedule_reminder` uses its own exact
prepared export and ordinary Schedules for one bounded occurrence. Supply the due
Unix timestamp and acceptable lateness explicitly. The machine must be running
within that window. `machine.schedule.pause` cancels future admission, not an occurrence
already accepted.

The support composition calls classification and generation routines with typed
inputs. Classification's declared output schema maps to Jev questions; full
answers remain recorded. `tools` declares nested calls and `next` declares
successors. All share the same machine call and control guarantees. Native source
linking, models and tools stay outside Control. Incompatible prepared revisions
are reported unavailable; they cannot silently rebind accepted work.

## Serve a machine locally

Set `BERRY_SERVER_TOKEN` to a random 32–256 character visible-ASCII token in the
host environment or untracked `.env`, then run:

```sh
npm start -- /tmp/berry-server.sqlite examples/machines/text/machine.yaml
```

The listener binds to `127.0.0.1:8080`; `BERRY_SERVER_PORT` selects another port
(zero chooses an available one). An optional third argument supplies the workspace
for an assembly that selects file/command Tools. The state file needs one owner;
the CLI connects through HTTP while the server remains its owner.

With the same token exported in the client shell:

```sh
curl http://127.0.0.1:8080/executions \
  -H "Authorization: Bearer $BERRY_SERVER_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"requestId":"example-1","input":"One two three"}'
```

The response contains the accepted execution ID. Repeating `example-1` returns
that execution, including after restart; a new intended run uses a new ID.
[Server](docs/SERVER.md) specifies inspection, input, cancellation, addressed
values and SSE reconnect. Bindings must declare output ports for SSE observation.
Closing a client connection does not cancel work. SIGINT/SIGTERM close the host
while retaining accepted tasks for recovery.

`npm run test:server` performs one paid image/tool/streaming task through HTTP,
reconnects its observer and reopens its completed machine. It allows at most
three provider requests, 512 output tokens per request and a 60-second execution;
it retains reports in a fresh temporary directory and does not retry failed tasks.

## Work in a local project

Supply an existing directory separately from the machine state:

```sh
npm start -- /tmp/berry-project.sqlite examples/machines/workspace/machine.yaml /path/to/project
# In the client shell connected to this machine:
npm run cli -- start --request-id project-1 --input '"Inspect the project, fix the failing test and verify it"'
npm run cli -- wait <execution-id> --timeout 180000
```

This assembly provides `computer.create_directory`, `computer.delete`, `computer.list_directory`,
`computer.read_text`, `computer.read_media`, `computer.write_text`, `computer.edit_text`, `computer.exec` and
`computer.write_stdin`. Text reads
return whole-file versions; mutations refuse stale versions. Media reads return
native content parts. Finite commands close stdin and allow at most 30 seconds
and 64 KiB of output. Their stdout/stderr fragments use the common call port.
Explicit `yield_time_ms` returns a process session for later input and observation.
Sessions have a fixed timeout (default two minutes, maximum fifteen), bounded
output and explicit termination; host close joins cleanup. The CLI can observe execution, nested calls and port output independently.

Commands execute with the host account's authority; the workspace is not an OS
sandbox. State must be outside it. Pipes use POSIX process groups or the Windows
live-tree termination boundary. Persistent hosts keep yielded commands and process
services in private owners at `<state-file>.processes/`. A backend crash leaves
the original owner running; observation authenticates its random identity and
exact binding, never a retained PID. Reconnecting `computer.write_stdin` preserves the
session's original deadline. An unavailable owner returns retained evidence with
unknown state and refuses further input. Journals contain filtered output and
bounded metadata; environment credentials cross private IPC only. At most 128
owner journals are retained, evicting only confirmed completed resources. They
are host resources, excluded from portable History/checkpoints; accepted Tool and
port observations remain in History. Finite non-yielded commands and MCP sessions
retain their existing disposable lifetime. Orderly host shutdown still stops
owned work; `restore` on a service permits a fresh start only after confirmed
orderly termination.

`machine.service.start` with `terminal: {cols: 100, rows: 30}` allocates a real PTY on
POSIX or ConPTY on Windows. Choose the executable and arguments explicitly. Its
service view and the agent share one authoritative VT screen, including cursor,
alternate screen and resize state. `machine.service.inspect` returns the visible lines;
`machine.service.connect` without a recipient observes screen revisions, and
`machine.service.write` sends exact characters to that same terminal. Enter is `\r`; a
terminal has no pipe EOF. The scoped service view accepts human keyboard input
and dimension changes, and closing it leaves the process running. It can reopen
the original screen after backend recovery. Terminal mode cannot also declare a
JSONL recipient or an application URL. Its screen keeps 256 scrollback lines;
views receive up to 64. Pipe and terminal backends share Computer's credential,
sandbox and lifetime ownership. `node-pty` supplies the OS facility; xterm owns VT
interpretation and rendering. Linux installation must build `node-pty` if no
native prebuild is available (`npm rebuild node-pty --foreground-scripts`).

The assistant additionally has `computer.retain_directory`, `computer.inspect_directory`
and `computer.export_directory`. Retain captures a selected directory as a common immutable bundle and returns its
root; inspect lists its files, sizes and digests; export restores that root into
an absent workspace path. Binary files and
empty directories survive reopening and bundle exchange. Limits are 1,024
entries, depth 32, 1 MiB per file and 16 MiB total. These snapshots are shared
machine content under explicit Tool grants; capture is not an atomic filesystem
snapshot. [Directory bundles](docs/WORKSPACE.md#directory-bundles) specifies the
format, publication and host-platform limits.

`npm run test:workspace` runs a paid Haiku acceptance in a fresh temporary
project: failing test → versioned edit → passing test, followed by an independent
check and completed resume. Its first run passed; the report and SQLite history
are at `/tmp/berry-workspace-live-KBQn9G/`.

## What is implemented

- Content-addressed immutable JSON values and an ordered atomic journal.
- Shared source compilation and content linking, scoped names, included
  instructions, rendered metadata references, and explicit exports/requirements.
- One closure encoding for startup, compositions, data, and history. Journaled
  graph admission and native installation retain content and exact receiver
  bindings; immutable revisions coexist without retargeting accepted calls.
- One SQLite main file, exclusive ownership, recovery and integrity checks.
- Recorded program continuations, distinct calls, attached children, and pinned
  binding versions. Ordinary Tools return data without receiving all of History.
- Granted binding IDs, shared call/step allowances, concurrency, deadlines,
  cancellation, and one accepted terminal outcome per call.
- Parallel call batches through one Control scheduler, including nested routine
  calls. A model's whole tool-call batch is admitted together, runs under shared
  limits, and joins in request order before the next generation.
- Dispatch recorded before effects. Uncertain external calls are not retried.
- Declared input/output ports for running executions and Tools: durable messages,
  progress, FIFO consumption, duplicate receipts, atomic fragment batches, cursor
  paging and pull-based live subscriptions without a growing reader backlog.
  Native code can wait for input and recover that continuation; an interrupted
  external Tool remains unknown. Native generation routines can declare an input
  port and apply queued text/JSON at the next model request. A complete tool batch
  finishes first. A pending correction continues past an otherwise final answer.
  With output enabled, assistant commentary accompanying tool calls is published
  once per batch on the routine port; its final answer remains the Outcome.
  Streaming primary model calls forward fragments to the routine's output port.
  With `conversation: true`, a validated answer is published and the routine
  waits for new input with its context. Finite routines still return an Outcome.
- A loopback HTTP server with owner bearer access, durable start receipts,
  execution inspection/cancellation, text/media input and SSE cursor reconnect.
  Client disconnection does not cancel work; shutdown preserves accepted tasks.
- Explicit composition, strict TypeScript, dependency/cycle checks, and bounded
  test concurrency. YAML frontmatter and model declarations use the pinned
  `yaml` parser. Anthropic uses its official SDK; OpenRouter uses the official
  OpenAI SDK for OpenRouter Chat Completions and the official TypeSafe SDK for
  OpenRouter System One. Provider SDK dependencies stay with their concrete components;
  shared wire helpers remain adapters without another provider owner.
- Native text routines with tool calls and attached routine calls, persisted
  model selection and requests, provider continuation, and schema-checked output.
- Classification routines with schema-shaped output, recorded model answers, complete
  probability distributions, and the same finite-call and recovery guarantees.
- Historical execution inspection at a committed revision. Explicit context
  selection keeps a completed suffix, with an optional supplied summary, while
  preserving original history and pending work. Native generation automatically
  manages capacity using the selected model, including nested agents and media.
  Large evidence is summarized in recorded fragments under existing budgets.
  Code composition or Markdown can supply an explicit policy override.
  Native context accepts text and supported media. Hot instruction changes remain
  future work.

Portable JavaScript routines run in a bounded QuickJS worker and can import
installed library exports through the [same bundle path](docs/DEVELOPMENT.md).
The [revision example](bundles/revision/main.md) composes generation,
classification, structured JavaScript transformation, and generation again;
[its assembly](examples/machines/revision/machine.yaml) runs through the ordinary CLI.
Host adapters and explicitly configured host bindings remain trusted code; the
machine cannot preempt arbitrary synchronous host code or prove that a remote
action stopped. Unresolved attempts after a process crash retain capacity until
the owner explicitly reconciles them. This releases accounting without changing
accepted outcomes or retrying effects. Stop the old host and check the external
operation before recording an owner decision through the connected CLI:

```sh
npm run cli -- unresolved
npm run cli -- reconcile '<call-id>' 'Checked external operation; previous worker stopped.'
```

For a running server, use the authenticated [owner HTTP API](docs/SERVER.md).
The current machine API is for its trusted owner, not a multi-user access boundary.

## Design and verification

- [Product frame](PRODUCT_FRAME.md): agents, libraries, the personal assistant, and the language machine's product scope.
- [Documentation map](docs/README.md): governing contracts, current maps and dated research/audits.
- [Terminology](docs/TERMINOLOGY.md): platform entities, roles, contracts, identities and refactor criteria.
- [Resources](docs/RESOURCES.md): independent operational access root and specialized family boundaries.
- [Bundles](docs/BUNDLES.md): content closure, loading, preparation and software membership.
- [Development](docs/DEVELOPMENT.md): native creation Tools, installation authority, revisions and restart.
- [Tasks](docs/TASKS.md): shared goal execution, model work, classification, feedback and asynchronous callers.
- [Implementation reference](docs/IMPLEMENTATION_REFERENCE.md): scope and stages.
- [Structure](docs/STRUCTURE.md): ownership and dependency directions.
- [Assembly](docs/ASSEMBLY.md): YAML resource selection, startup, limits and reopening.
- [Assistant](docs/ASSISTANT.md): the default composition and continuing conversations.
- [Server](docs/SERVER.md): local HTTP endpoints, access, SSE and start receipts.
- [History](docs/HISTORY.md): exact encoding, SQLite guarantees and limits.
- [Context](docs/CONTEXT.md): selection, summaries, pending work, and compilation.
- [Content](docs/CONTENT.md): addressed reads, retained references and native interface presentation.
- [Tools](docs/TOOLS.md): schemas, continuations, call and result contracts.
- [Ports](docs/PORTS.md): running input, intermediate output, progress and reconnect limits.
- [Workspace](docs/WORKSPACE.md): files, media reads, finite commands and bounded process sessions.
- [Model catalog](docs/MODEL_CATALOG.md): declarations, selection, settings, and pricing.
- [Compositions](docs/COMPOSITIONS.md): classifier-led cascade and dynamic evidence selection.
- [Native format](docs/NATIVE_FORMAT.md): YAML, JSON Schema, JSONPath, JavaScript and Berry-specific authoring contracts.
- [Jev use cases](docs/JEV_USE_CASES.md): public examples and remaining coverage gaps.
- [Manifesto](MANIFESTO.md) and [product hypothesis](PRODUCT_HYPOTHESIS.md).

`npm run check -- --suite <suite.json>` runs typechecking, architecture checks,
and the suite's selected test files. Use `--plan` before `--suite` to inspect the
scope, or `--all` for an intentional full regression. Unchanged successful static
checks reuse verified logs; selected behavioral tests execute. The tests cover
process termination during SQLite commits, writer exclusion, lost acknowledgements,
restart, sibling budgets, cancellation races, and CLI runs across processes.
The native-routine witness uses the actual SDK, local HTTP, a real Tool, SQLite,
and two processes. Adapter tests check cancellation, single attempts, provider
continuation, and image-part preservation at the SDK transport boundary; native
media input is not yet available.

`npm run eval:development` runs paid authoring evaluations with GPT-6 Luna
for generation, Jev for classification, and the shipped developer
through the shared Conversation client.

The default generation model is GPT-6 Luna through OpenRouter's OpenAI route,
for both request and streaming routines. Classification stays on Jev. The catalog
exposes `tool_choice` modes before model selection: Luna supports `auto`, `none`
and `allowed_tools`; other configured connections currently expose auto/none.
Internal `configure` policies may select a supported mask without removing any
tool definitions. `model.select.tool_choice` can require subset support.
Luna's dated prices include prompt-length tiers through `min_prompt_tokens`.

The assistant and developer use the shared `bundles/task` composition for complex
work. A generator performs the work, a classifier chooses completion, continuation
or blocking, and native `next` implements the loop. The assistant calls it
asynchronously; quick answers and simple operations stay direct. The developer
supplies a specialized worker with artifact/test inspection and independent source
and runtime classifiers. Rejected criteria return to the next stage; accepted
work proceeds to installation selection. There is no private three-attempt loop.
The existing machine call, step and deadline limits bound each task.
The conversation selects the work action; code reads its retained invocation
context and forwards the original user request and prior report. Models do not
regenerate these arguments. Earlier conversation is supplied separately for
follow-ups, and duplicate work for one input is rejected before rebuilding.

`node --env-file-if-exists=.env scripts/task-live.ts` evaluates simple answers,
small direct corrections and multi-file work through the shipped assistant in an
isolated machine. Controlled task tests also cover independent asynchronous
completions, feedback, blocking and propagation of failures.
Pass `--direct` to evaluate the finite task itself independently of conversation
streaming; this does not test the caller's decision to delegate.
Pass `--scope` for a short live delegation check that stops after the task is
accepted; it does not certify the eventual task result.

The scenarios cover:

- Typed checker → revision → recheck, including rejection, acceptance, and
  bounded exhaustion without inventing unavailable evidence.
- One installed JavaScript library reused by two agents, real overlapping model
  calls, ordered joining, and pinned consumers after a library revision.
- Packaged price data, loading a calculator interface on demand, exact code
  arithmetic, missing-input clarification, and conversation continuation after
  reopening the same machine.

Each case uses isolated temporary state, at most 128 provider requests, and a
sixty-minute deadline. Select one with `npm run eval:development -- reuse` (or
`feedback`, `resources`). Sources are authored by the model; assertions inspect
actual calls and values. The printed directory retains reports, authored builds,
executions, and history bundles, including failed cases. These evaluations are
separate from `npm run check` and do not reset the desktop machine.

On 2026-09-27, feedback and resources passed with Jev review. An earlier reuse run
failed because the conversation rewrote a constraint; delegation now forwards
retained data in code, and the full reuse case subsequently passed. Failed and
subsequent runs remain distinguished in
[Development](docs/DEVELOPMENT.md#historical-verification-before-agent-builder).

`npm run test:live` separately runs paid, real-provider checks using configured
keys, including the optional root `.env`. Cases run sequentially with at most
six provider requests, 512 output tokens per generation, and a 45-second
execution deadline. It checks text, absent input, tools, structured objects and
scalars, image transport, all three Jev question types, and model composition
across storage reopening, the directory-based support composition, and explicit
context summaries. Pass connection IDs to limit a run, for example
`npm run test:live -- openrouter-haiku`. Missing keys and account blocks are
reported explicitly; any failure or skip exits nonzero. Histories and a JSON
report are saved outside the repository in a printed temporary directory.
These are integration checks on small known cases; task-quality calibration,
hardware power loss, and billing reconciliation require separate evidence.

`npm run test:minimax` exercises the shipped M3 dialect and Together route with
five sequential paid requests: typed and arbitrary JSON arguments, complete
continuation in request and streaming modes, and strict structured output.
It compares the decoded values with an independent expected object and records
the actual provider, wire requests, original responses and visible text.
Representation rules and the failed-response regression are documented in
[Model dialects](docs/MODEL_DIALECTS.md).

Use `--case context-summary` to run only the new context scenario, for example
`npm run test:live -- openrouter-sonnet --case context-summary`.

Verified on 2026-09-25. The earlier broad paid run selected the three OpenRouter
connections; failures were retained rather than retried until passing:

| Connection | Real-provider result |
|---|---|
| OpenRouter Haiku | Six of eight cases passed. It greeted instead of returning `READY` in one case, and rewrote the child response instead of preserving its `Topic: billing` prefix in the directory case. |
| OpenRouter Sonnet | All eight cases passed, including the directory composition. |
| OpenRouter Jev | The standalone case passed all three question types; classification also succeeded inside both generation compositions. |
| Direct Anthropic Haiku | Rejected for insufficient credit (HTTP 400). The later context run received the same account rejection. |

That broad run had 15 passing live cases and two failed model-behavior checks.
Reopening in the live composition
cases issued exactly three provider requests: generation, classification,
generation. The separate local-HTTP witness additionally crosses process exit.
Both directory compositions made the intended five provider requests and
delegated the expected permissions. A successful call lifecycle does not ensure
that a model follows a text instruction. Mandatory sequencing or verbatim result
forwarding requires explicit code behavior rather than a prompt alone.

The subsequent context-only run passed on Sonnet. Haiku completed the same
generation → Jev → generation sequence but returned `Topic: Billing` instead
of the required `Topic: billing`; its exact-answer check remains failed. Both
issued three provider requests across reopening and retained the original
classification exchange while sending the summary. Direct Anthropic was blocked
at the first request by its account balance. These results do not establish
general summary quality or reliability.

The local suite also covers selected-context
recovery across separate processes,
selection committed before a failed dispatch, pending batches and children,
restoration of omitted evidence, and adapter rejection of incompatible reasoning
replay. An isolated mutation that ignored the selected start made the context
witness fail. Native execution remains `routine-v1`; current feature development
is part of v1.

`npm run test:context` runs a paid workspace task with automatic compaction and
an actual process restart after an accepted summary. It retains two recent
exchanges, verifies the repaired file independently and checks that completed
resume issues no provider requests. The routine policy reads the last recorded
`usage.total_tokens`; this is a soft trigger, not a prediction of the next input
size. See [Context](docs/CONTEXT.md) for the policy and acceptance results.

`npm run test:live -- openrouter-haiku --case routine-input` checks a queued
correction across storage reopening: the first answer remains recorded, and one
continuation applies the new destination. The host uses `Machine.send` with the
routine execution ID; the workspace routine declares a bounded input/output port.
See [Ports](docs/PORTS.md) for consumption and completion rules.

`npm run test:live -- openrouter-haiku --case routine-output` checks commentary
before a tool call, subscription reconnect from its cursor and final completion
without copying the final answer into messages. It uses the routine execution ID
with `Machine.subscribe`. This case uses whole-message output between model
steps. Streaming-model routines with output enabled forward live fragments
through that same execution port.

`npm run test:assembly` runs five bounded paid tasks: a workspace repair with
streamed commentary, image analysis, audio analysis, video analysis and PDF
reading. It requires local ffmpeg for media fixtures, retains reports and SQLite,
and verifies results and completed reopening independently. Select a subset with
`npm run test:assembly -- image video`. All five passed in one run on 2026-09-25;
see [native media and acceptance](docs/MEDIA.md).
The resulting full check passes 186 tests and checks 48 source files for inward
dependencies and cycles.

Two code compositions in `bundles/decisions/` exercise classifier-led routing
with bounded verification, and retrieval → dynamic classification → grounded
generation. Their model connections are injected; Control has no prescribed
call sequence. Run the paid checks with:

```sh
npm run test:compositions -- openrouter-jev openrouter-haiku openrouter-sonnet
```

All six cases passed on 2026-09-25: 11 provider requests, including five storage
reopenings without repeated inference. Retrieval uses an explicit local corpus
fixture. Escalation, malformed responses, permissions and changed dependencies
have deterministic witnesses; broader task quality and media streaming remain open.
See [the composition reference](docs/COMPOSITIONS.md) for exact coverage,
limits and artifacts. These code bindings are assembled through the existing
Step contract, not the Markdown directory loader.

The protected `berry/` directory is read-only legacy reference. The new sources
neither import it nor invoke its build tools.

Berry Cloud lives in the private [`cloud/`](cloud/README.md) submodule, backed by
`turing-machines/berry-cloud`. Its [internal foundation](cloud/docs/FOUNDATION.md) provides account
and machine enrollment, shared resource budgets for local and hosted machines,
and concurrent server placement. Desktop enrollment allocates no hosted compute
or disk. Public signup, payments, provider dispatch and real hosted execution
remain integration work; this is not a production deployment.

The port witnesses run with
`npm test -- tests/streams.test.ts tests/ports.test.ts tests/ports-http.test.ts`. They exercise a real
local HTTP connection to a controlled executor, a text question and JSON answer,
separate process reopening, and SIGKILL after accepted external progress.
The question and subsequent completion arrive through live subscriptions, with
cursor-based reconnection. Stream witnesses check slow readers, cancellation,
deadline waits and atomic batches across storage failures. The public
`Machine.subscribe` returns a standard ReadableStream of recorded pages;
OpenRouter's text streaming is connected through that API; continuous binary
media transport remains a subsequent integration. The CLI prints final results rather than live
fragments.
The common subscription extension passed 106 tests. An isolated mutation that
enabled prefetch made the slow-reader witness fail; the source retains zero
prefetch. No paid model request was needed for these common port semantics.
The SQLite records are checked independently. Local failure witnesses include
lost acknowledgements, duplicate replies while another receive waits, quotas,
FIFO order, cancellation and expiry during input delivery. These verify machine
lifecycle behavior, not a production harness or model's interactive quality.

Before the streaming extension, `npm run check` passed all 96 tests. The paid composition
regression passed five of six task checks: Jev scored the complex Sonnet answer
at 0.77 against the unchanged 0.8 threshold, so that program correctly retained
a failed verification outcome. All 11 provider requests completed with one
recorded result per call. See [Compositions](docs/COMPOSITIONS.md) for the failed
case and artifacts; it was not retried to obtain a passing report.

The catalog also contains `openrouter-haiku-stream`. Require
`model.select.interaction: stream` with `operation: generation` in a routine to
select it. Enable the routine's output port and subscribe using its execution ID
for intermediate text; the routine continues on the validated final model result.
The model call's own port also remains readable. Existing request-mode model
selection remains unchanged. See [streaming generation](docs/MODEL_CATALOG.md#streaming-generation).

`npm run test:live -- openrouter-haiku-stream` passed three real checks: streamed
text, a complete tool loop, and cancellation after initial output (four provider
requests, no retries). Artifacts: `/tmp/berry-models-live-aIiEag/`. These checks do
not establish that upstream billing stops when the client cancels.
The streaming extension passed 122 tests, including 16 streaming-provider
witnesses. Independent SQLite reads confirmed single outcomes and retained text.

Assembly loading adds strict configuration and active-binding witnesses. Three
actual CLI assemblies (code report, streamed report and Jev classification)
passed, including reopening without new calls or history changes. See
[Assembly verification](docs/ASSEMBLY.md#commands-and-witnesses) for scope and
artifacts.
The assembly stage passed 141 tests and checked 40 source files. Workspace
verification extends those checks with actual filesystem and process witnesses.
At that stage the full check passed 152 tests across 43 checked source files. Disabling
stale-version checks in an isolated copy made two file witnesses fail.
