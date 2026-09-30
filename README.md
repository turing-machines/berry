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
`start_service` owns a native process independently of the calling execution.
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
through `connect_service`. Source identity, retained context and service lifetime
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
dedicated interfaces. [Resources](docs/RESOURCES.md) defines the foundation beneath
them; [Bundles](docs/BUNDLES.md) defines implemented memory, closure, and startup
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

The default [assistant assembly](assemblies/assistant.yaml) boots a personal
assistant with file and command Tools, streaming responses and continuing
conversation. It waits for input without inference. The workspace defaults to
the current directory; supply another directory explicitly with:

```sh
npm start -- /tmp/berry-assistant.sqlite assemblies/assistant.yaml /path/to/workspace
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

`npm run desktop:build -- win32 x64` builds the shared UI and packages the native
backend with Node. Targets also include `darwin arm64` and `linux x64` on their
build hosts. `npm run desktop` builds and deploys Windows to `C:\Berry` from
Windows or WSL. Add `-- --replace` only to remove all existing destination contents.

The desktop starts the local machine, stores its provider key using OS encryption,
and keeps running in the tray when its window closes. Quit Berry stops its owned
backend. State and workspace live in the `Berry Language Machine` application-data
profile, outside the install folder. Windows packaging and real-model behavior
are verified; macOS/Linux builds and mobile execution remain unverified.

The Browser button opens a right-hand dock with the same pages the assistant
operates. It supports addresses, tabs, clicks, keyboard input and scrolling.
Hiding the dock retains its pages. `npm run test:browser:ui` checks the shared
view against real Chromium; [Browser](docs/BROWSER.md) records its boundaries.

## Run a finite code agent

Use Node 24 or later. TypeScript runs through Node's native type stripping.

```sh
npm ci
npm --prefix clients/ui-kit ci
npm --prefix clients/app ci
npm run browser:install
npm run check
npm run cli -- run /tmp/berry-machine.sqlite "A language machine runs programs"
npm run cli -- inspect /tmp/berry-machine.sqlite
```

The supplied code agent calls a real word-count Tool and returns its report.
Its resources, permissions, entry and limits come from
[assemblies/text.yaml](assemblies/text.yaml), the CLI's default assembly.
`run` creates a new root execution. `inspect` prints the recorded machine identity
and execution state. To resume an existing execution or cancel its attached tree:

```sh
npm run cli -- resume /tmp/berry-machine.sqlite <execution-id>
npm run cli -- cancel /tmp/berry-machine.sqlite <execution-id>
```

One process owns a storage file at a time, so close the running process before
opening that file in another CLI. SQLite may retain a `-journal` companion while
open or after a crash; preserve it for recovery. Put runtime data outside tracked
source. `/tmp` is only a disposable example, not a durable storage recommendation.

## Build and load a bundle

```sh
npm run cli -- build assemblies/text.yaml /tmp/text.bundle
npm run cli -- run /tmp/bundled-machine.sqlite "One two three" --bundle /tmp/text.bundle
npm run cli -- export /tmp/bundled-machine.sqlite /tmp/history.bundle
npm run cli -- restore /tmp/history.bundle /tmp/restored-machine.sqlite
npm run cli -- inspect /tmp/restored-machine.sqlite
```

Built startup loads without its source files. Native definitions and selected
model declarations travel in the artifact; credentials and installed code come
from the receiver. `--assembly` uses build then the same bundle loader. The HTTP
host also accepts `npm start -- <state-file> --bundle <bundle>`.

History uses the same closure encoding, with the latest commit as root.
Restoration preserves identities and results into empty storage and starts no
work. Stop the former owner before resuming the restored machine; bindings and
external resources remain host requirements. CLI output files are created
exclusively, so an existing bundle is not overwritten. The journal envelope has
been replaced during v1 development: earlier files are rejected without automatic
conversion or reset. Existing user histories are not rewritten by this change.

Export streams to a staged file and publishes the complete result exclusively.
The default bundle budget is 64 MiB and 100,000 values. For a larger history,
specify an explicit budget on both commands, for example
`cli export <history> <bundle> --max-bytes 134217728` and
`cli restore <bundle> <empty-history> --max-bytes 134217728`.
`--max-values` sets the value budget. Stored payloads load asynchronously on demand
with an 8 MiB / 1,024-entry cache. Commit/graph metadata and execution projections
still grow with history; restoration still materializes archives. Run
`npm run test:history:stress` for the bounded growth/round-trip witness.

## Create an agent inside the machine

In the running Berry client, open **Agents → developer**. Ask it to create,
install, and test an agent. Open the new agent from **Agents** and use it through
the shared Conversation UI. Return to the developer to request another revision.

The bundled developer uses the same native compiler, linker, and bundle encoder
as startup. It receives explicit build/install/start/inspect Tools; created agents
use the host's model catalog and granted Tools. These operations use the current
Machine and server, without launching a CLI or opening another state file.
Revisions have immutable installation roots and exported entries. They coexist, survive restart, and
travel with whole-history export. A standalone composition export leaves the
receiver's grants and bindings behind.

The assembly bounds each execution. `start_agent` launches independent work and returns
its execution receipt; ordinary native calls still create attached children.
The shared client's Agents view opens startup and installed exports that declare
`conversation: true` with bidirectional ports,
preserving each agent's draft and conversation independently. Native routines
can [load addressed content](docs/CONTENT.md) and use its pregranted interfaces.
Standard skill-directory ingestion and custom graphical interface hosting remain later work; development
has no special chat mechanism. See
[Development](docs/DEVELOPMENT.md) for contracts and verified limits.

## Run a language routine

Set `OPENROUTER_API_KEY` in the process environment or the
root `.env`. `npm run cli` loads that optional file without overriding existing
environment variables. Then run:

```sh
npm run cli -- run /tmp/berry-language.sqlite "A language machine runs programs" --assembly assemblies/report.yaml
npm run cli -- inspect /tmp/berry-language.sqlite
npm run cli -- resume /tmp/berry-language.sqlite <execution-id> --assembly assemblies/report.yaml
```

The supplied routine chooses a configured text model, requests the word-count
Tool, and uses its result. [assemblies/models.yaml](assemblies/models.yaml) declares
the configured connections, supported settings, dated prices, and selection
preference. An assembly selects exact connection IDs from that catalog; every
selected connection requires credentials. Additional environment keys do not
expand the selection. To use Anthropic, select its connection in your assembly
and supply `ANTHROPIC_API_KEY`. Pass `--assembly <yaml-path>` to use another
assembly; catalog and routine paths resolve relative to that file. Explicit provider/model
selection in the routine takes precedence over capability-based selection.
Model requests are billable. Assembly limits bound calls, steps, concurrency and
time; model settings bound output tokens. Monetary spend is not capped. No
automatic provider retries occur.
Use the same routine and connection declaration to resume unfinished work;
changing them cannot silently rebind a recorded execution.

The classification example declares an output JSON Schema. Berry derives Jev
questions and returns the declared values; full model answers remain in History:

```sh
npm run cli -- run /tmp/berry-classification.sqlite "My payment failed today" --assembly assemblies/classify.yaml
```

The support assembly loads a routine directory and selects its entry by name:

```sh
npm run cli -- run /tmp/berry-support.sqlite "My payment failed today" --assembly assemblies/support.yaml
npm run cli -- resume /tmp/berry-support.sqlite <execution-id> --assembly assemblies/support.yaml
```

The loader recursively reads Markdown files from selected directories. Each file
defines a routine or reusable instructions;
`tools` names the routines or host Tools it may call. The supplied support agent
is instructed to call a classifier, then a response routine with an explicit structured argument.
Each child receives only the permissions its dependencies require. Missing names,
ambiguous tools, and denied dependencies fail before runtime storage is opened.
Code Tools are installed by the host; files in the directory cannot import code.

Self and mutual calls are supported under the same shared budgets. A complete
composition snapshot pins sources, resolved models, settings, and dependencies.
Use the same files and connection declaration to resume; editing any selected
routine changes the composition version. File paths and enumeration order do not.
The assembly always declares its startup entry explicitly.

The [assembly contract](docs/ASSEMBLY.md) separates installation, permissions and
startup. Code components are supplied by the host; YAML selects them without
importing code. Ports remain part of each selected component's contract. The
streaming report assembly selects the same routine with a streaming connection:

```sh
npm run cli -- run /tmp/berry-stream.sqlite "One two three four" --assembly assemblies/stream.yaml
```

The CLI still prints the final result. Streamed fragments remain accessible
through the model call's common port. Active assembly binding or permission
mismatches refuse execution before reconciliation and leave history unchanged.
An incompatible installed composition remains listed as unavailable; other
installations can run. Its unfinished work fails before dispatch.
`inspect`, `cancel`, and `reconcile` use only the state file, with no assembly
or provider credentials.
New runs use current assembly limits; resumed runs retain their recorded limits.

## Serve a machine locally

Set `BERRY_SERVER_TOKEN` to a random 32–256 character visible-ASCII token in the
host environment or untracked `.env`, then run:

```sh
npm start -- /tmp/berry-server.sqlite assemblies/text.yaml
```

The listener binds to `127.0.0.1:8080`; `BERRY_SERVER_PORT` selects another port
(zero chooses an available one). An optional third argument supplies the workspace
for an assembly that selects file/command Tools. The state file needs one owner;
stop the server before opening it through the CLI.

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
npm run cli -- run /tmp/berry-project.sqlite "Inspect the project, fix the failing test and verify it" --assembly assemblies/workspace.yaml --workspace /path/to/project
```

This assembly provides `create_directory`, `list_directory`, `read_text_file`,
`read_media_file`, `write_file`, `edit_file`, `exec` and `write_stdin`. Text reads
return whole-file versions; mutations refuse stale versions. Media reads return
native content parts. Finite commands close stdin and allow at most 30 seconds
and 64 KiB of output. Their stdout/stderr fragments use the common call port.
Explicit `yield_time_ms` returns a process session for later input and observation.
Sessions have a fixed timeout (default two minutes, maximum fifteen), bounded
output and explicit termination; host close joins cleanup. The CLI prints the
agent's final answer.

Commands execute with the host account's authority; the workspace is not an OS
sandbox. State must be outside it. Pipes use POSIX process groups or the Windows
live-tree termination boundary. PTYs and crash-surviving process reattachment
remain separate work. See [Workspace](docs/WORKSPACE.md)
for publication, cleanup and recovery guarantees.

The assistant additionally has `import_directory` and `export_directory`.
Import retains a selected directory as a common immutable bundle and returns its
root; export restores that root into an absent workspace path. Binary files and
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
  OpenRouter System One. SDK dependencies stay inside adapters.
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
[its assembly](assemblies/revision.yaml) runs through the ordinary CLI.
Host adapters and explicitly configured host bindings remain trusted code; the
machine cannot preempt arbitrary synchronous host code or prove that a remote
action stopped. Unresolved attempts after a process crash retain capacity until
the owner explicitly reconciles them. This releases accounting without changing
accepted outcomes or retrying effects. Stop the old host and check the external
operation before using the offline CLI:

```sh
npm run cli -- inspect /path/to/state.sqlite
npm run cli -- reconcile /path/to/state.sqlite '<call-id>' 'Checked external operation; previous worker stopped.'
```

For a running server, use the authenticated [owner HTTP API](docs/SERVER.md).
The current machine API is for its trusted owner, not a multi-user access boundary.

## Design and verification

- [Product frame](PRODUCT_FRAME.md): agents, libraries, the personal assistant, and the language machine's product scope.
- [Resources](docs/RESOURCES.md): computer capabilities, distinct lifetimes, and proposed scenario checks.
- [Bundles](docs/BUNDLES.md): build, startup, installation, activation, and the legacy comparison.
- [Development](docs/DEVELOPMENT.md): native creation Tools, installation authority, revisions and restart.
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

`npm run check` runs typechecking, architecture checks, and tests. The tests cover
process termination during SQLite commits, writer exclusion, lost acknowledgements,
restart, sibling budgets, cancellation races, and CLI runs across processes.
The native-routine witness uses the actual SDK, local HTTP, a real Tool, SQLite,
and two processes. Adapter tests check cancellation, single attempts, provider
continuation, and image-part preservation at the SDK transport boundary; native
media input is not yet available.

`npm run eval:development` runs three paid authoring evaluations with MiniMax M3
for generation, Jev for classification, and the shipped developer
through the shared Conversation client.

The developer itself uses a finite builder, direct artifact/test inspection, and
an independent Jev completion classifier. MiniMax M3 generates artifacts;
Jev evaluates the declared acceptance criteria in one classification request.
Code collects rejected choices without another model-generated explanation.
Rejection returns concrete criteria to the next attempt; acceptance stops
rebuilding. The loop allows at most three attempts.
The conversation selects the work action; code reads its retained invocation
context and forwards the original user request and prior report. Models do not
regenerate these arguments. Earlier conversation is supplied separately for
follow-ups, and duplicate work for one input is rejected before rebuilding.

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
[Development](docs/DEVELOPMENT.md#verification).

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
[Assembly verification](docs/ASSEMBLY.md#verified-implementation) for scope and
artifacts.
The assembly stage passed 141 tests and checked 40 source files. Workspace
verification extends those checks with actual filesystem and process witnesses.
At that stage the full check passed 152 tests across 43 checked source files. Disabling
stale-version checks in an isolated copy made two file witnesses fail.
