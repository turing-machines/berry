# Language Machine: Structure and Composition

Status: foundation implemented; the broader structure is being built incrementally.
Date: 2026-09-24.
Updated: 2026-09-26.

This document gives the responsibilities in the
[implementation reference](IMPLEMENTATION_REFERENCE.md) their planned homes.
The source trees below describe the full intended layout. The implemented subset
is listed here; unlisted capabilities in those trees remain planned.

Implemented: `machine/{machine.ts,installations.ts,content.ts,memory/,control/,history/,models/,context/,ports/}`, storage and clock
adapters, Anthropic and OpenRouter generation, OpenRouter classification, workspace
files, finite native commands, bounded JavaScript evaluation and Playwright MCP browser tools, `routines/`,
`assemblies/*.yaml`, `bundles/{assistant,development,text,support,decisions,revision,resources,loading,workspace,context}/`, `composition/`, `utils/`, `clients/cli/`,
`server/{http.ts,resource.ts}`, `scripts/`, and `tests/`. The browser adapter supplies
a shared browser resource in the client's right-hand dock. Desktop embeds native
Electron guest views; the remote server supplies a screencast surface.
Model execution supports finite text generation and
classification routines, plus native media input and OpenRouter generation with
streamed text forwarded through routine ports. The local HTTP server exposes
the public machine API with bearer access, JSON input and SSE output. Its process
entrypoint is `composition/serve.ts`. The shared graphical client lives in
`clients/app/`; `clients/desktop/` owns its resident Electron shell and starts
the same native machine through `composition/desktop-host.ts`. General continuous media transport and external
harness adapters remain planned.
Bounded text/JSON input, output and progress ports now accompany executions and
Tools. The default personal assistant is a native conversation composition with
workspace resources; its answers and idle waiting are routine policy. Atomic
fragment batches, cursor paging and pull-based live subscriptions
share their recording contract; see [Ports](PORTS.md).
The working commands are in the root [README](../README.md).

## Design rule

The control unit defines execution rules. Components provide computation and
interaction. Native routines provide reusable behavior; agents compose routines
and tools or run through an external harness.

A machine assembly declares components, resource access, ports, and startup
configuration. The running machine supplies those resources and common
execution guarantees. Native routine support and external harness integrations
both sit above that common foundation.

The [resource direction](RESOURCES.md) separates installed agents, bounded
executions, conversations, interfaces, and host lifetimes. Computation, data,
IO, and events are the foundation; an agent need not continuously infer.
[Bundles](BUNDLES.md) owns implemented memory, closure, source compilation/linking,
startup admission and native installation. [Development](DEVELOPMENT.md) describes
the bounded in-machine creation journey. [Content](CONTENT.md) describes generic addressed reads and native interface
presentation. Agent behavior belongs outside Control.

The machine's identity and persisted state are independent of its host process.
Local and server placement use the same contracts; composition and adapters
supply host-specific resources. Text, structured data, images, audio, and video
belong to the IO scope, with each connection declaring its implemented support.

The control unit must remain independent of provider formats, model-specific
parameters, prompt construction, and application flows. A generation followed
by a Jev check is one possible program, not the machine's mandatory loop.

The architectural reference is Tim Sweeney and Martin Sweitzer's
[Building a Flexible Game Engine](https://www.gdcvault.com/play/1013183/Building-a-Flexible-Game-Engine).
The GDC description names "abstraction, indirection, and orthogonality".
For Berry, we apply these as explicit contracts, replaceable implementations,
and independently changeable responsibilities. This layout is our design, not
a claim about Unreal's internal structure.

## Repository layout

```text
berry/
├── machine/             the language machine
├── server/              optional network access to the public machine API
├── routines/            native routine definitions and execution support
├── adapters/            concrete infrastructure connections
├── bundles/             agent and library compositions with associated resources
├── assemblies/          declarations of particular machines
├── composition/         construction and wiring of concrete objects
├── utils/               component-independent operations, one concern per file
├── clients/             CLI and shared graphical client with platform packaging
│
├── tests/               cross-component and failure scenarios
├── evals/               task-quality evaluations against real models
├── scripts/             repository tooling and architecture checks
├── docs/
│   ├── IMPLEMENTATION_REFERENCE.md
│   ├── STRUCTURE.md
│   ├── RESOURCES.md     resource foundation and agent/host lifecycle requirements
│   ├── BUNDLES.md       build, startup, installation and activation requirements
│   ├── DEVELOPMENT.md   native creation, installation, revisions and restart
│   ├── CLIENTS.md       shared graphical client direction and platform boundaries
│   ├── TOOLS.md         callable definitions, Tool interface, calls, and results
│   ├── MODEL_CATALOG.md model descriptors, settings, selection, and pricing
│   ├── HISTORY.md       selected history model and recording guarantees
│   ├── CONTEXT.md       explicit context selection and provider compilation
│   ├── COMPOSITIONS.md  finite routing, verification, and dynamic search examples
│   ├── PORTS.md         running input, output, progress, ordering and recovery
│   ├── MEDIA.md         native content parts and provider media compilation
│   ├── WORKSPACE.md     local file versions and bounded command lifecycle
│   └── HISTORY_REVIEW.md legacy evidence and measurements
│
├── AGENTS.md
└── berry/               protected legacy reference
```

`routines/` implements Berry's reusable callable format. Complete native agents,
including the assistant's composition and semantic decisions, live in
`bundles/`. External harness connections live in `adapters/`. A bundle must not
need to edit the control unit to introduce an agent using existing call contracts.

Keep existing repository configuration and protected data in place. The tree
above assigns architectural responsibilities; it is not an exhaustive listing.

## Utility boundary

`utils/object.ts` owns object guards and exact field comparison;
`utils/string.ts` owns deterministic lexical comparison;
`utils/yaml.ts` owns strict YAML 1.2 parsing shared by native frontmatter,
assemblies and model catalogs. Their callers validate the domain and admit
immutable values. Import the concrete file; there is no utility facade.

Utilities cannot import Berry components or access ambient host capabilities.
Only the authoring layers may use the YAML parser. The dependency checker
enforces this boundary so an inward import cannot conceal an outward dependency.
Canonical encoding, hashes and graph traversal stay in `machine/memory/`;
routine name resolution stays in `routines/names.ts`. They define component
contracts and are not miscellaneous helpers.

Objects remain appropriate for state and lifecycle. Utility classes containing
only static functions would add no owner; TypeScript's handbook gives the same
example as an "Unnecessary \"static\" class" and recommends functions or objects.
[TypeScript classes](https://www.typescriptlang.org/docs/handbook/2/classes.html#why-no-static-classes)

## The machine

```text
machine/
├── machine.ts           public Machine object
├── installations.ts     accepted composition roots and callable export projection
│
├── control/
│   ├── control.ts       execution coordination
│   ├── bindings.ts      configured implementations with immutable identities
│   ├── execution.ts     one execution's state and transition rules
│   ├── call.ts          call identity and lifecycle representation
│   ├── step.ts          construction and validation of a transition
│   ├── events.ts        execution events
│   ├── tool-definition.ts common callable description
│   ├── tool.ts          Tool implementation boundary and result contract
│   ├── permissions.ts   authority representation and checks
│   └── limits.ts        resource-limit rules
│
├── memory/
│   ├── value.ts         canonical JSON encoding and content addresses
│   ├── memory.ts        immutable values, explicit references and closure
│   ├── closure.ts       shared bounded traversal over explicit edges
│   ├── cache.ts         evictable immutable payloads with byte and entry bounds
│   ├── link.ts          symbolic content dependency resolution during build
│   └── bundle.ts        common closure byte encoding and validation
│
├── history/
│   ├── history.ts       atomic commit journal, export and restoration
│   └── store.ts         physical persistence contract
│
├── models/
│   ├── catalog.ts       configured model descriptors and capability queries
│   ├── generation.ts    generation contract
│   └── classification.ts classification contract
│
├── ports/
│   ├── port.ts          message contracts, limits, ordered admission and consumption
│   └── subscription.ts pull-based delivery, cursor and observer lifetime
│
└── context/
    └── context.ts       completed exchanges, validated selection, input compilation
```

### Owners and procedures

| Element | Responsibility and code form |
|---|---|
| `Machine` | Public lifecycle and access to the assembled machine: startup, input, observation, and shutdown. Receives its collaborators explicitly. |
| `Control` | Coordinates events, transitions, and dispatch through generic execution contracts. Does not interpret prompts or select application flows. |
| `Execution` | Owns the invariants of one execution: admissible events, outstanding calls, and legal completion. Other objects do not rewrite its internal fields. |
| `Memory` | Owns a build's scoped immutable addressed content. Value preparation and closure traversal are shared with durable History. |
| `ValueCache` | Owns bounded, evictable immutable payloads; it is derived from accepted storage and has no persistence or authority. |
| `History` | Owns bounded asynchronous admission, durable acknowledgement and publication, content metadata, demand reads, graph admission and restoration over injected persistence; execution-event meaning belongs to Control. |
| `Bindings` | Owns configured implementations; one identity cannot change its declared meaning. Control resolves calls through this owner. |
| `Installations` | Projects accepted roots from History, observes per-installation availability during rebinding, and publishes new bindings only after durable admission. Native interpretation is injected from `routines/`. |
| Compiler, linker and build | Source semantics live in `routines/compile.ts`; generic content resolution in `machine/memory/link.ts`; `routines/build.ts` orchestrates the reusable composition build. Assembly and development use that same build. |
| `Resources` | `routines/resources.ts` validates packaged-file descriptors and owns a read-only URI map exposed through an ordinary scoped Tool. The composition root owns the bytes through content references. |
| Calls and events | Explicit values and lifecycle representations. They need classes only where behavior or invariants justify them. |
| Step, permission, limit, and context algorithms | Procedures where the responsibility is a transformation or check over explicit inputs. |

Execution state and history must not become independently writable sources of
truth. Specify the order of recording a transition and updating its in-memory
representation, including rejection and concurrent modification, in the step
contract before implementation.

`Machine` is a public facade, not a second scheduler or a second owner of
execution state. `Control` coordinates; `Execution` enforces its own transition
rules; `History` provides the recording boundary. The selected model is one
journal of atomic commits with content-addressed immutable values, explicit
execution/call identities, and causal links. Execution positions and the call
graph are derived; child progress does not require ancestor head selections.
The initial adapter uses SQLite, one writer, and in-memory indexes rebuilt at
startup. Its main file and temporary recovery journal, schemas, and recording
API are specified in [History and Storage](HISTORY.md#7-implemented-initial-format).

Keep value storage and journal acceptance behind that common recording
boundary. The semantic distinction between values, commits, and projections
does not introduce independent writable stores or require a new class for each
role. Decompose their implementation when the actual contracts require it.

The control unit should depend on the common Tool boundary described in
[Tool Definitions, Calls, and Results](TOOLS.md), without importing generation,
classification, routine parsing, or context compilation. Tool describes the
implementation boundary; control owns call state. A parallel Executor interface
with the same responsibility is unnecessary.
History, clock, and host lifecycle ports are direct internal dependencies;
they are not recursively dispatched as application Tool calls. The common
calling boundary concerns computations and effects exposed to programs.
The public machine object receives routine execution support and external
harness bindings through contracts rather than constructing a particular agent
or requiring Berry's native authoring format internally.

The [port contract](PORTS.md) adds running input and intermediate output through
that same execution boundary. Execution owns the recorded port projection;
procedures in `machine/ports` enforce message shape, bounds and FIFO consumption.
Control commits changes and owns disposable Tool receive waiters. No provider,
transport or application question-handling logic enters that mechanism.
Subscription owns the observer's cursor, stream and cleanup; Control supplies
read access, post-commit notifications and its injected clock. The standard
ReadableStream pulls bounded pages from the same projection. No copied per-reader
backlog or alternate authoritative stream log is introduced.

### Context and provider compilation

Shared context preparation belongs outside `control/`. It assembles permitted
information into inputs appropriate to the requested operation. It must not
force every operation into a chat transcript.

Concrete provider encoding belongs in the adapter. Jev's request format and a
realtime connection's configuration and event encoding must not appear inside
the control unit. Semantic policies about what to retain, summarize, or inspect
belong to programs; the shared preparation layer executes the declared choices.

Expose connection constraints through contracts so preparation can account for
them without checking provider names. Prompt optimization or substitution of
models is application behavior, not an implicit serialization step.

The implemented [context contract](CONTEXT.md) keeps pending exchanges separate
from the completed context. A program-composed, versioned procedure selects a
suffix and optional summary. The provider adapter checks opaque continuation
compatibility when that prefix changes. Context selection does not delete
original history and has no access to Control or its pending calls.

Native frontmatter can instead declare a usage threshold, a retained suffix and
a summary routine. `routines/context.ts` evaluates that policy from completed
exchanges; `Routine` calls the summary through ordinary child execution.
`bundles/context/summarize.md` provides one such routine. Generation adapters
share usage normalization in `adapters/models/usage.ts`; Control and the context
value do not count tokens or invoke models.

Generation routines can declare a bounded input/output port. `Routine` consumes its
messages when preparing the next generation and records them with the exchange
that used them. `Context` preserves their order; adapters compile their content
as user messages. This uses existing port events and atomic step consumption,
with no new Control flow or history event. Nonblank assistant text accompanying
tool calls becomes a Step update on the routine's port. The same commit records
that message and every call of the batch. Control schedules all calls under the
same shared concurrency limits. Subscription, cursor recovery and
limits remain owned by the existing machine port implementation.
With `conversation: true`, a complete validated answer, saved context and input
waiting share that same step commit. The next message resumes the routine;
there is no assistant loop inside Control.

## Routines and agent compositions

```text
routines/
├── parse.ts             frontmatter and body parsing
├── compile.ts           source scopes, inclusion and rendered metadata
├── names.ts             shared source and authored-call name resolution
├── code.ts              native code runtime contract and byte allowance
├── build.ts             composition root and shared compiler/linker build
├── resources.ts         packaged content validation and scoped read_resource Tool
├── content.ts           retained native content and granted interface presentation
├── load.ts              native installation binding to catalog and granted Tools
├── development.ts       build/install/start/inspect Tools using Machine
├── compose.ts           dependency resolution, snapshots, and delegated permissions
├── context.ts           usage trigger and inputs for the declared summary routine
└── routine.ts           native routine execution support

bundles/
└── assistant/
    └── main.md          entry routine for the assistant composition
```

Routine execution support connects a definition to the machine's mechanisms:
prepare inputs, request computations, consume results, and continue or finish.
Requests use the control unit's execution path; routine support does not acquire
its own untracked provider connection or dispatch queue.
Its continuation must be represented by recorded state and pending call IDs,
not a suspended Promise. The transition contract carries the program's proposed
state and calls through Control without teaching Control the routine's phases.

A routine's frontmatter keeps model selection and invocation settings in `model`.
It can name a model/provider or require capabilities; the assembly supplies
available connections, credentials, and selection policy. Routine `input` and
`output` remain separate argument/result contracts. Descriptor responsibilities
and proposed syntax are in [Model Catalog and Selection](MODEL_CATALOG.md).
The implemented frontmatter and composition contracts are specified in
[Tools](TOOLS.md#11-native-composition-contract). The source loader accepts a file
or a recursive Markdown directory; the compiler selects an entry and explicit
exports by logical name. Source paths are diagnostic and absent from built content.
The support example in `bundles/support/` composes generation, classification,
and response routines; `composition/load.ts` reads their source, while
`routines/compose.ts` resolves names and models without filesystem access.

Application names, Jev questions, thresholds, and call sequences remain in the
application programs or their accompanying code. The control unit must not
contain a completion check that runs after every generation, or an implicit
fallback model. A classifier-backed program may compute once and finish; a
generative program may continue through multiple calls.

The control unit must support both without application-specific branches.

An agent is the complete configured behavior assembled from these routines and
tools, or supplied by an external harness. It need not correspond to one file,
one model call, or one execution. Keep the agent's behavioral composition
distinct from the machine's resource configuration. The common bundle packages
native definitions and declared requirements. Native installation now retains
the graph and binds immutable callable exports. `composeRoutines` returns the
bound routines and content interfaces together, including instruction-only libraries.
Addressed reads use `machine/content.ts`; native presentation lives in
`routines/content.ts`. General distribution manifests and external harnesses remain open. The
native directory format accepts model instructions, reusable instructions, and
JavaScript routine bodies. Pinned imports connect public exports from other
composition closures. The host supplies ordinary Tools and an optional code
runtime; authored code returns Step proposals under the same Control contract.

The implemented [decision compositions](COMPOSITIONS.md) exercise that boundary:
classification selects a generation connection in a bounded cascade, or ranks
candidates returned by a retrieval Tool before grounded generation. Their code
and application policies live in `bundles/decisions/`; each computation remains
an individually recorded call. They do not extend the native Markdown loader.

## Adapters

```text
adapters/
├── code/
│   ├── javascript.ts    host-owned bounded worker transport and joined cleanup
│   ├── worker.ts        evaluation request/reply boundary
│   ├── evaluate.ts      fresh QuickJS heap per proposal, no host IO
│   └── limits.ts        shared evaluation bounds and runtime identity
├── browser/
│   └── browser.ts       persistent browser context, MCP tool discovery and bounded calls
├── workspace/
│   ├── workspace.ts     physical root, UTF-8 files, versions and serialized publication
│   ├── files.ts         file operations exposed through the common Tool contract
│   └── exec.ts          finite processes, common output ports and joined cleanup
│
├── openrouter/
│   ├── generation.ts    finite and streaming Chat Completions through the OpenAI SDK
│   ├── stream.ts        gateway delta accumulation and bounded text publication
│   └── classification.ts System One through the TypeSafe SDK
│
├── <provider>/
│   ├── generation.ts    generation implementation
│   ├── encode.ts        connection-specific request format
│   └── decode.ts        responses and events
│
├── <harness>/           external agent execution and resource-port integration
│
├── stores/
│   ├── memory.ts        in-memory implementation for controlled scenarios
│   ├── file.ts          bounded asynchronous requests and storage-worker lifecycle
│   ├── worker.ts        persistent worker and ordered operation acknowledgements
│   └── sqlite.ts        exclusive SQLite ownership, atomic writes and bounded read pages
│
└── terminal/
    └── terminal.ts      concrete terminal input/output
```

Angle-bracketed names denote future integrations, not literal directories.
Group an adapter by its integration boundary: provider, protocol, or host
facility. Do not create one adapter directory per model version. Jev uses
OpenRouter's TypeSafe-compatible System One endpoint; its questions and criteria
remain in native routine definitions. The legacy connection remains documented
separately in the [implementation reference](IMPLEMENTATION_REFERENCE.md#5-jev-verified-legacy-reference).

Separate encoding and decoding files when they have substantial independent
logic. A small adapter can remain a single file. Share protocol code when
multiple connections actually implement the same contract; do not duplicate it
by provider or generalize it before the common behavior is established.

Adapters implement contracts owned by the component requiring them: machine
operations or, for code evaluation, `routines/code.ts`. They own external connection
state and protocol details, not the machine's authoritative execution state.
Connection buffers, caches, and provider session handles must have an explicit
lifecycle without becoming a second execution history.

An external harness may own internal state that Berry cannot reconstruct. Its
adapter must declare what can be observed, cancelled, resumed, or supplied through
machine ports. Persist that boundary honestly; do not promise replay of unseen
internal actions or resource control the integration cannot enforce.

## Assembly and startup

```text
assemblies/
├── models.yaml          model connections, settings, prices, preference
├── assistant.yaml       default personal assistant, workspace resources and startup
├── text.yaml            code report, explicit components and permissions
├── report.yaml          native word-count routine and finite generation
├── stream.yaml          same routine with a streaming model connection
├── classify.yaml        native classification routine
├── support.yaml         native agent composition with generation and Jev
└── workspace.yaml       project inspection, mutation and command verification

composition/
├── assembly.ts          build sources, load bundles, resolve entry and check bindings
├── serve.ts             compose the HTTP host and apply declared entry startup
├── desktop-host.ts      the same native machine with desktop IPC ownership
├── reset.ts             confirmed reset of the dedicated desktop history/workspace
├── components.ts        installed host resources, bindings and asynchronous cleanup
├── compose.ts           storage, clock, Control and validated history restoration
├── load.ts              recursive native Markdown source loading
└── models.ts            validate model declarations and connect selected adapters

clients/
├── cli/                 bundle build/load, execution, history export and restoration
│   ├── main.ts          commands and explicit archive budgets
│   └── export.ts        streamed file output and complete, exclusive publication
├── app/                 shared graphical client and platform facilities
└── desktop/             native backend lifecycle, resident tray and packaging
```

These responsibilities are distinct:

- An assembly is data describing the machine to construct.
- Composition creates implementations and passes dependencies to their owners.
- An application entry point starts that composition in a particular environment.

The CLI is a client. The graphical application also lives under
`clients/`: one shared `app/` builds for web and mobile, and `desktop/` packages
its web renderer with desktop lifecycle support. Shared screens, conversation
state and machine access have one implementation; platform facilities are
explicit dependencies. See [Clients](CLIENTS.md) for the legacy evidence,
implemented layout and target-specific acceptance boundaries.

Composition is where concrete implementations meet. Control does not construct
a Jev adapter; history does not choose a filesystem; a routine does not resolve
a provider client through ambient global services. Keep secret values outside
routine definitions and assembly source files; inject them at the connection
boundary.

The [assembly contract](ASSEMBLY.md) now implements resource selection and
startup. The CLI uses `--assembly <path>`; the declaration selects connections
from a catalog such as [models.yaml](../assemblies/models.yaml), installed code,
native sources, permissions and limits. Selected models require credentials.
Model identity, settings, prices and preference remain catalog data. Binding
ports are preserved without a second wiring format. YAML parsing and active
binding preflight stay outside the machine. Live reconfiguration and persistent
full assembly revisions remain planned.

Provider SDKs stay inside their adapters. Anthropic uses `@anthropic-ai/sdk`;
OpenRouter Chat Completions uses `openai`, following the user's explicit choice.
OpenRouter System One uses TypeSafe's official `@typesafe-ai/sdk`.
Retries are disabled and cancellation is supplied by Control. The architecture
check permits each SDK only in its respective adapter. The SDK owns HTTP;
Berry's adapter owns request compilation and normalized results.

## Dependency walls

`server/` is an optional transport module beside the machine. It owns network
connections, authentication integration, protocol encoding, and stream transport.
It uses the public machine API; Control retains execution, authority, budgets,
and history. Machine never imports server. A physical server is infrastructure,
not this source module. Local CLI execution does not require the network module.

The implemented [server contract](SERVER.md) uses Node HTTP and SSE on loopback.
`Server` owns the listener and the supplied machine's lifetime. One background
task drives existing Machine reconciliation independently of observers. Execution
and message receipts remain in machine history. `composition/serve.ts` loads
host configuration, checks active assembly compatibility, constructs these owners
and joins resource cleanup. It applies explicit assembly startup and exposes the
selected execution ID. `npm start` launches this composition; `npm run cli`
provides finite execution and maintenance. Server hosting remains in composition,
outside the clients.

The directory layout does not prescribe deployment units. Start with one host
process; remote components already fit behind adapters. Future scaling or
communication between machines must use explicit contracts rather than exposing
mutable execution internals. Do not create speculative network/federation layers
now. Their framing is in the
[implementation reference](IMPLEMENTATION_REFERENCE.md#placement-portability-and-connected-machines).

The intended import graph is acyclic, not a single linear chain:

| Area | Allowed direction and boundary |
|---|---|
| `machine/control/` | Its execution contracts and the history API; no routine implementation, model-operation contracts, context compilation, or adapters. |
| `machine/history/` | Its values and persistence contract; no concrete store construction. |
| `machine/models/`, `machine/ports/` | Capability and interaction contracts; no concrete provider or application imports. |
| `machine/context/` | Input representations and relevant operation contracts; no concrete provider imports. |
| `routines/` | Public machine contracts and context preparation; no adapter imports or mutation of control internals. |
| `adapters/` | The contracts they implement; no access to mutable execution internals. |
| `composition/` | Public construction APIs from machine, routine support, and adapters. |
| `clients/` | CLI and desktop host startup may use composition; client interaction uses the public machine API or its network contract. Shared graphical code does not import host construction. |
| `server/` | Public Machine API, value/port/limit contracts and Node HTTP facilities; injected machine, clock and access configuration; no execution-internal mutation or separate agent loop. |
| `bundles/` | Definition formats and public capabilities; no dependency on internal execution classes. |
| `utils/` | No Berry component imports; only the YAML module imports its parser dependency. Core callers can use only the pure object and string modules. |

No part of `machine/` imports `adapters/`, `routines/`, application bundles, or
particular assemblies. Shared types remain with the contract that owns them;
do not create a miscellaneous common module to conceal a circular dependency.

Turn these walls into executable architecture checks as the source appears.
The new implementation must not import the protected legacy tree.

## Implementation discipline and sequence

Objects own meaningful state and lifecycle. Procedures express algorithms.
Use explicit constructor dependencies, immutable boundary values where
appropriate, and narrow contracts. There is no requirement to make every file
a class, or every dependency an interface. Avoid an all-purpose base class for
models, agents, ports, and stores.

Create source directories when their first real responsibility is implemented.

The implementation order and the decisions required at each stage have one home:
[Implementation Reference](IMPLEMENTATION_REFERENCE.md#7-implementation-order-and-decision-gates).
This structure assigns responsibilities; it does not require creating every
directory before a working path exists.

Keep focused unit tests near their owners, cross-component and failure scenarios
in `tests/`, and live model evaluation runners in `evals/`. Application fixtures
remain with their bundle. A lifecycle test and a live quality evaluation answer
different questions.

New provider formats belong in adapters; new flows belong in programs. Change
the control unit only for a demonstrated execution requirement that the existing
contracts cannot express, formulated independently of the requesting provider.
