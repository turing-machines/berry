# Language Machine: Implementation Reference

Status: design baseline with History, Control, graph bundles, native installation,
and conversational development inside the machine implemented.
Model integrations and the remaining stages are identified below.
Date: 2026-09-24.
Updated: 2026-09-26.

This document records the current direction for the new implementation. It is a
reference for designing contracts and evaluating code. The implemented subset
is distinguished from planned features in section 7. Earlier brainstorming and the protected [legacy implementation](../berry/)
provide evidence and examples; their terminology, formats, and mechanisms are
not automatically requirements.

The accepted [product frame](../PRODUCT_FRAME.md) defines the user experience,
agents and libraries, and the personal assistant's role. Computer and OS
comparisons explain relationships; agent terminology names product capabilities.
The standing [direction](DIRECTION.md) requires an environment that survives
supported component changes through open boundaries, scoped substitution, and
user ownership. It supplies decision criteria, not additional delivered APIs.
The resource foundation and lifecycle requirements are in [Resources](RESOURCES.md).
Startup bundles, source linking, installation, and the legacy comparison are in
[Bundles](BUNDLES.md). These documents distinguish accepted direction from APIs
that still need design and implementation.

The agreed directory layout, ownership boundaries, and dependency rules are in
[Structure and Composition](STRUCTURE.md).
The selected journal and content-addressed value model, recording guarantees,
and single-file starting point are in [History and Storage](HISTORY.md).
Model descriptors, settings, capability selection, prices, and provider research
are in [Model Catalog and Selection](MODEL_CATALOG.md).
The callable description, Tool interface, and call/result rules are in
[Tool Definitions, Calls, and Results](TOOLS.md).

## 1. Confirmed direction

- **The machine is the layer between agents and infrastructure.** Models are
  among the machine's computational components. Agents run on machines.
- **The machine has a control unit.** The von Neumann analogy identifies a
  responsibility: coordinating execution. It does not prescribe a hardware
  instruction set, memory layout, or software class hierarchy.
- **The control unit is provider- and flow-agnostic.** Provider-specific formats
  belong in adapters. Shared context preparation stays outside the control unit.
  Agent compositions determine call sequences, including whether to classify
  a generated result at all.
- **The machine provides input and output ports.** The intended scope includes
  information in different forms, including text, structured data, files,
  images, audio, video, and streams. Support must be implemented and declared
  for each concrete connection.
- **A routine's frontmatter puts model selection and invocation settings inside
  `model`.** It can name a model/provider explicitly or require capabilities.
  Routine `input` and `output` describe arguments and results separately. The
  implemented native contract is specified in [Tools](TOOLS.md); Control executes
  the resolved call rather than inventing a different selection.
- **Build the startup bundle before loading its selected agent.** The main entry
  is declared data. Its behavior and supporting agents belong to the bundle,
  while the machine provides common contracts. [Assembly](ASSEMBLY.md) implements
  startup through common bundle build and admission. [Development](DEVELOPMENT.md)
  uses the same compiler/linker for native installation and bounded iteration.
- **A routine is the native reusable computation; an agent is a complete
  composition.** An agent can compose Berry routines, code, tools, data access,
  and its own interface or execute through an external harness. Its behavior
  may be deterministic, model-directed, or both. The machine supplies resources
  and guarantees beneath these compositions. An execution holds running state and may issue many calls. Invoking a
  routine creates a child execution; an ordinary tool call need not.
- **Computer capabilities are the foundation beneath agents.** Execution,
  storage, network, devices, and events come through explicit host adapters.
  An agent's availability is separate from finite executions, conversations,
  and owned host resources; it does not imply a continuously running model loop.
- **Different kinds of models connect through adapters.** The machine must be
  able to expose their distinct computational capabilities to programs.
- **TypeSafe Jev, a System One model, is the selected initial classifier.** Its
  legacy integration is the first concrete reference alongside generation.
- **History is one journal of atomic commits with content-addressed immutable
  values.** Executions and calls have explicit identities. Causality, access,
  and export scope have separate meanings; current state is derived.
- **Initial physical storage is one file with one writer.** Rebuild in-memory
  indexes at startup and add further storage mechanisms when justified.
- **The machine is independent of its placement.** Its identity, configuration,
  state, and contracts are separate from the host process. Local/server hosting,
  later import/export, scaling, networking, and federation are part of its
  intended scope. These are design constraints, not implemented features.

Preserve the distinction between machine and agent. Honor explicit model/provider
selection and resolve capability requirements through declared assembly policy
when reconciling older design documents.

```text
Agents
  complete behavior: routines, code, tools, data, interfaces, external harnesses
                         |
Language machine
  identity, configuration, resources
  control unit, execution state, history
  model components, tools, input/output ports
  text, structured data, images, audio, video, supported streams
                         |
Adapters: bindings to concrete implementations
                         |
Infrastructure
  hosted APIs, local inference, storage, network, processes, devices
```

A model is part of the logical machine's available compute. Its serving process
or remote API belongs to the underlying infrastructure. An adapter connects
the two. The initial agent and other agents use the assembled machine.

### Placement, portability, and connected machines

The logical machine is the unit being assembled, hosted, operated, and eventually
transferred or connected to other machines. Agents use its capabilities through
their native execution support or an external harness integration. A desktop
client, host process, and machine are distinct; closing a client need not mean
stopping a machine hosted elsewhere.

Keep these directions separate:

| Direction | Framing condition |
|---|---|
| Hosting | Local and server deployments share machine contracts. Host adapters and composition supply the physical capabilities; unsupported capabilities remain explicit. |
| Import/export | Define a consistent boundary containing the selected configuration, programs, execution state/history, owned values, and external connection requirements. Specify what can resume and what needs reconnection. |
| Scaling one machine | Add resources or distribute execution while preserving the machine's declared state ownership, commit, call, permission, and accounting guarantees. A distributed design must establish these guarantees explicitly. |
| Networking and federation | Connect independent machines through explicit communication contracts. Each retains its own identity, state, resource ownership, and authority; communication does not merge their journals or automatically grant access. |

Machine identity must survive a host-process restart and must not be derived
from a process ID, filesystem path, or provider session. Current machine,
execution, and call identities are specified in [History](HISTORY.md#7-implemented-initial-format). Restoring
the same machine and creating an independent copy require different identity and
outstanding-effect rules. Current history restoration preserves identity, requires
empty storage, and never dispatches work by itself. Independent cloning and
transfer of external resource ownership remain unspecified.

Start with one host process, one writer, and one authoritative storage file.
Models and other components may already be remote behind adapters. Keep host
details behind those boundaries without introducing replication, distributed
scheduling, or federation protocols until a concrete scenario requires them.
Single-file persistence alone is not a portable machine export contract.

## 2. Proposed ownership boundaries

This is a responsibility overview. [Structure and Composition](STRUCTURE.md)
records the agreed source layout; exact method signatures and transaction
boundaries remain to be designed.

| Owner | Responsibility |
|---|---|
| Routine definition | Native instructions, model settings, available tools, and callable input/output. |
| Agent composition | Complete behavior, including optional interfaces and deterministic code, assembled from reusable capabilities or supplied through an external harness. |
| Machine assembly | Available components, their concrete connections, exposed ports, and the initial agent. |
| Memory and bundle encoding | Immutable content identities, explicit reference closure, generic content linking, and validated byte exchange; independent of agent interpretation. |
| History | Bounded asynchronous admission through durable acknowledgement and publication of execution changes and content, over one injected Store. |
| Installations and Bindings | Accepted installation projection and configured implementation identities; native resource binding is injected from `routines/`. |
| Control unit | Execution lifecycle, routing addressed events and results to executions, dispatch, waiting, cancellation, and enforcement of granted resources. |
| Tool definition and implementation | The callable description and its implementation through the Tool boundary; control owns the invocation lifecycle. |
| Model contract | The operation's inputs, results, supported interaction modes, and constraints. |
| Model catalog | Configured model connections, effective capabilities, settings schemas, limits, and price metadata; independent of control. |
| Context preparation | Selecting permitted information and constructing the input for an operation. |
| Adapter | Concrete protocol translation, authentication, transport, and response/error decoding. |
| Application policy | Semantic routing, completion criteria, thresholds, attention, and other decisions about meaning. |

Semantic routing means deciding which task a request concerns. Delivering a
result to its already identified caller belongs to execution. These must not
become the same responsibility.

Compose implementations explicitly. Use objects for state ownership and
lifecycle; use procedures for transformations and algorithms. Introduce an
interface where it represents a real boundary. Do not derive the decomposition
from a target class count, file count, or line count.

## 3. Startup and execution

Target startup sequence, extending the implemented [assembly path](ASSEMBLY.md):

1. Read the selected source and dependencies and build the startup bundle using
   the shared [bundle mechanism](BUNDLES.md). Resolve references, included
   instructions, metadata, and the declared entry before loading it.
2. Bind declared requirements to permitted host resources. Resolve native model
   selections and settings through the catalog; for external harnesses, validate
   only capabilities their integrations actually expose.
3. Construct the common machine and check its recorded active bindings before
   dispatch, including accepted installations. Admit the built startup closure
   through History. Credentials, user history, and physical storage stay outside the
   startup bundle. A separate history bundle may explicitly restore the recorded
   state. Source or compatibility errors must not start agent work.
4. Apply declared startup policy to the main entry. Reopening respects retained
   work and the [assistant continuation contract](ASSISTANT.md).
5. Admit subsequent input, calls, results, and completion through Control. A
   development agent can build and install further native capabilities using the
   same build rules and explicit host grants, as implemented in [Development](DEVELOPMENT.md).

An unavailable requested model or unsupported parameter should produce an
explicit failure. Any fallback should be declared by the program or assembly,
not introduced silently by an adapter.

Keep a routine definition, a complete agent composition, and a running execution
distinct. An installed capability, conversation, and host resource also have
their own lifetimes, as described in [Resources](RESOURCES.md#separate-lifetimes).
Multiple executions may use the same routine. Several agents may use
one machine; starting another agent need not construct another machine. Define
the state and resource relationship between their executions before delegation.
For external harnesses, record the integration's observable lifecycle rather
than claiming visibility into unobserved internal execution.

The proposed execution boundary is:

```text
incoming event
    -> validated state transition
    -> recorded transition and outgoing requests
    -> dispatch through the relevant contracts
    -> incoming results
```

The journal records accepted transitions with explicit execution and call
identities, causal links, and references to immutable values. One commit may
affect several executions; child progress does not require selecting new heads
through every ancestor. Initial storage uses one file and one writer, with
indexes rebuilt in memory at startup. The initial schemas, identity allocation,
and SQLite protocol are specified in [History and Storage](HISTORY.md#7-implemented-initial-format).
The finite implementation distinguishes a crash before dispatch, after dispatch,
and after an external action but before its result is recorded.
An accepted local result and an externally executed action require separate
guarantees.

## 4. Model operations and ports

Describe a connection by what it supports rather than assigning every model to
one mutually exclusive category. Keep these dimensions separate:

- Operation: generation, classification, ranking, embeddings, transcription,
  synthesis, or another explicitly defined computation.
- Input and output forms: text, structured values, media, and other supported
  representations.
- Interaction: a finite request, incremental input/output, or a persistent
  bidirectional interaction.
- Constraints and parameters: the concrete operation's supported options and
  limits, including provider-specific options when needed.

This is a proposed organization of capabilities, not a closed taxonomy of ML.
One model or adapter may implement several operations. The initial
implementation should exercise generation and Jev classification; the other
operations describe extension requirements, not completed support.

Contracts belong to the machine; adapters implement them. An adapter must not
choose application thresholds, decide whether a task is complete, or silently
invoke a substitute model. A catalog describes available connections and their
capabilities; it should not be restricted to models that run an agent loop.

A port is a boundary for information exchange. A call is a particular
interaction with a lifecycle. Their relationship must support both finite
results and ongoing streams. Bidirectional interaction needs explicit rules for
input, output, interruption, closure, and buffering; a streaming flag alone is
not its specification.

For context preparation, distinguish constructing the operation's input from
encoding it for a provider. A classifier need not receive a chat transcript.
Prompt rewriting or optimization is a separate behavior requiring evaluation;
it must not be hidden inside request serialization.

The extension criterion is:

- A new model implementing an existing contract should require a connection
  and adapter work, without changing the control unit.
- A new operation requires a contract and an implementation, plus a consumer
  that understands its result.
- A genuinely new interaction lifecycle may require extending the machine.

## 5. Jev: verified legacy reference

The following describes the legacy code, not the new machine's prescribed API.
Paths are relative to this document; symbol names identify the relevant code.

### Connection and contract

The legacy [catalog](../berry/catalog/models.yaml) binds `jev` to
`typesafe/jev-1.13` through OpenRouter, with class `classifier`. Its classifier
role resolves to that row. Legacy frontmatter usually says `model: classifier`;
the role binding supplies the provider and wire ID. That binding scheme is
historical and must not override the confirmed frontmatter direction above.

The [System One adapter](../berry/adapters/models/systemone/classifier-model.ts),
`ClassifierModel.classify`, sends `{model, state, questions}` to a decisions
endpoint and reads `{answers, usage}`. It applies request-size limits, bounded
retries, timeouts, cancellation, and response validation. This is a dedicated
classification request, not a chat request asking for JSON.

The legacy [model contracts](../berry/model.ts), `ClassifierQuestion` and
`ClassifierAnswer`, preserve three question types:

| Type | Question | Returned value |
|---|---|---|
| `noul` | Whether a stated condition holds, with optional true/false criteria. | A probability-valued `noul` in `[0, 1]`. |
| `choice` | Which named option applies, with criteria for the options. | A choice, probabilities, and confidence. |
| `score` | Where the state lies on declared ordered levels. | A numeric score, probabilities over levels, and confidence. |

`classifierAnswers` checks the answer types, option names, ranges, distribution
totals within its rounding tolerance, and correspondence to the questions.
Structural validation does not establish that a judgment is correct.

### Execution integration

`classifierFrame` in [model.ts](../berry/model.ts) connects classification to the
legacy frame mechanism:

1. The invocation argument supplies the state.
2. The program's text supplies context. When present, the state is packaged as
   `{context, input}`. The window's message history is not automatically sent.
3. Questions come from the program definition.
4. Validated answers are serialized as JSON text in a generation-shaped result
   with `finishReason: "stop"`, carrying usage when supplied.
5. The existing frame return path delivers the structured answers to the caller.

The [runtime composition](../berry/composition/runtime.ts) selects this bridge
for classifier programs and applies its existing metering and guards.

The new implementation preserves the common call lifecycle and returns structured
answers directly. It does not reproduce the legacy JSON-text generation bridge.
See the selected [classification contract](TOOLS.md#10-classification-routine-contract).

### Application uses worth retaining as examples

| Legacy program | Meaning of the questions |
|---|---|
| [completion](../berry/seed/completion.md) | Is the requested work covered? Are there unsupported action claims, concealed failures, unfinished work, or unanswered refinements? |
| [routing](../berry/seed/routing.md) | Does a request continue one of the listed tasks or start new work? |
| [attention](../berry/seed/attention.md) | How urgent is a message, and should it interrupt the person? |
| [compact-fold](../berry/seed/compact-fold.md) | Does a call still matter, and must its full result remain in context? |
| [intention-signal](../berry/seed/intention-signal.md) | Has an intention's cue occurred, or has the intention been invalidated? |
| [reflection-signal](../berry/seed/reflection-signal.md) | Does an episode warrant reviewing current understanding? |
| [reflection-assessment](../berry/seed/reflection-assessment.md) | Does a proposed revision add unsupported claims, lose independent information, or leave evidence unassessed? |

Questions and criteria live with these programs. Decisions about how to act on
the answers belong to their callers. For example:

- [task.md](../berry/seed/task.md), `on_stop`, calls completion. It accepts the
  candidate when `covered.noul >= 0.5` and the other four values are below `0.5`;
  otherwise it requests continuation.
- [Routing.choose](../berry/composition/routing.ts) uses the returned
  distribution over the actual candidates and `new`, then applies its configured
  threshold. It does not simply execute the returned choice string.

These thresholds and policies are examples, not control-unit constants.

### Provider evidence and validation limits

TypeSafe describes Jev as a "System One model" and says domain rules belong in
question instructions and criteria. Its native endpoint is `POST /v1/systemone`;
the legacy OpenRouter decisions URL is a different connection. Keep those
transport details in adapters. [TypeSafe models](https://docs.typesafe.ai/models),
checked 2026-09-24.

TypeSafe documents limitations involving numerical precision, indirect
reasoning, and irrelevant state, and recommends arithmetic in code and focused
questions. Retain task-specific evaluations when changing questions, thresholds,
or model versions. [Jev 1.13 limitations](https://docs.typesafe.ai/model-jaggedness/jev-1.13),
checked 2026-09-24.

During the reference inspection, these two legacy test files passed all eight
tests using a mock transport and scripted classifier:

- [classifier.test.ts](../berry/tests/classifier.test.ts): request construction,
  validation, retry, timeout, and cancellation behavior.
- [classifier-frame.test.ts](../berry/tests/classifier-frame.test.ts): definition
  parsing, state construction, and return through a called child frame.

This verifies those local integration paths. It does not measure live Jev
accuracy, calibration, latency, billing, or remote deduplication. The legacy
[classifier evaluation script](../berry/scripts/classifiers-eval.ts) and
[fixtures](../berry/tests/fixtures/classifiers/) are additional references for
task-specific evaluation; live evaluations were not run in this inspection.

## 6. Proposed first implementation witnesses

Use a small executable path to test the boundaries before expanding the system:

1. Start a machine with an initial agent composed from native routines; use the
   model/provider settings from those routines. Unsupported settings fail explicitly.
2. Let a generative routine call a classifier-backed routine, receive a structured
   result, and continue according to its application policy.
3. Change the classifier's questions and caller threshold without changing the
   control unit or transport adapter.
4. Run two independent invocations with identical targets and input in the same
   batch and verify distinct call identities and, for routines, distinct child
   executions. Exercise retries and duplicate result delivery separately.
5. Exercise failures before dispatch and after an external action but before
   recording its result. Preserve uncertainty where the connection cannot
   establish the outcome.
6. Verify that cancellation, resource limits, and malformed responses pass
   through the same execution boundary for generation and classification.
7. Connect an external harness through its actual supported lifecycle. Verify
   the machine's boundary without treating its internal state as native routine
   state or claiming control of resources that bypass the integration.

Use controlled Tool implementations to verify lifecycle behavior, then run live
provider evaluations. Neither substitutes for the other.

## 7. Implementation order and decision gates

Apply the [engineering priorities](DIRECTION.md#engineering-priorities) to each
stage: identify a concrete user journey, the owner of state and authority, the
guarantee existing composition cannot provide, and its behavioral witness.
Demonstrate reuse across agents and evaluated component changes. Broader platform
ambition does not justify advancing deferred integrations or freezing immature
v1 contracts; the concrete sequence below remains authoritative.

The first recording and finite-control contracts have been implemented and
tested. The CLI runs a code program or a native YAML routine calling a word-count
Tool. Native routines resolve the YAML catalog, invoke Anthropic or OpenRouter
through SDK adapters, and retain model requests and continuations in history.
Jev classification now uses the native System One API through the official
TypeSafe SDK on OpenRouter. Generation can call a classification routine as an
attached child and continue from its recorded answers after reopening storage.
The CLI also loads a directory of native routines with a named entry. Composition
resolves mutual references, pins a complete snapshot, and narrows child grants;
its flow remains in the routines or code programs. Control contains no
model-specific flow. [YAML assemblies](ASSEMBLY.md) now select installed code,
catalog connections, native sources, startup, grants and execution limits. The
host supplies state storage and credentials. Explicit context-window selection,
supplied summaries and usage-triggered summary routines are implemented outside
Control; see [Context](CONTEXT.md). A bounded whole-assembly acceptance now covers
a workspace repair and image/audio/video/PDF interpretation; the scenarios and
limits are recorded in [Media](MEDIA.md). This does not establish broad task quality. Exact
implemented limits and witnesses are in [History](HISTORY.md#7-implemented-initial-format)
and [Tools](TOOLS.md#8-implemented-finite-execution-contract).

The selected intermediate step before a production harness is now implemented:
[Ports](PORTS.md) provides bounded text/JSON messages, progress, input waiting,
cursor reads, live subscriptions, atomic fragment batches and duplicate handling.
A controlled HTTP executor and separate
machine processes verify clarification, cancellation and recovery uncertainty.
Computer and production harness integration use this common mechanism. The
first [workspace adapter](WORKSPACE.md) now supplies versioned text files and
finite native commands with streamed output. Interactive stdin, terminal sessions
and production harness adapters remain separate implementation work.

Native generation routines can now declare bounded input/output ports. Queued messages
are consumed with the next prepared request after a complete tool batch, including
across reopening. A pending correction continues past a model's otherwise final
answer. Request-mode output publishes nonblank assistant commentary once per tool
batch. Streaming model calls forward fragments to the routine port in their
source commit. Initial and queued input can carry text and MIME-typed media;
provider compilation handles the selected connection's supported formats.
Finite routines return final answers as Outcomes. Native `conversation: true`
publishes completed answers and waits for new input while retaining context and
the same lifetime limits. The [personal assistant](ASSISTANT.md) is the default
startup composition, with workspace tools and streamed replies. Continuous media
transport remains separate work.

The [local server](SERVER.md) exposes the same machine through HTTP and SSE.
Machine-scoped start receipts prevent duplicate local executions across lost
acknowledgements and restarts. Cursor reconnect, cancellation and server closure
retain the existing port and recovery contracts. `server/` owns the network
boundary; `composition/serve.ts` owns host startup. The initial listener is
loopback-only with trusted-owner bearer access. Assemblies opt into automatic
entry startup explicitly; the host reuses an unfinished conversation on restart.

The user postponed external harness work on 2026-09-25. Assembly loading, startup
and the first workspace adapter are implemented intervening steps; the harness
stage remains an eventual foundation check.

[External harness integration](EXTERNAL_HARNESSES.md) preserves inspected kagent
mechanisms, proposed Berry boundaries, and future acceptance scenarios. It is a
revisable reference for that deferred stage, not an approved API or implemented
integration.

Close subsequent stages' decisions in their owning documents before implementing
their behavior; illustrative trees and sketches do not replace those contracts.

The user's corrected 2026-09-26 priority is memory, closures, bundles, and loading.
Process and resource-lifecycle work is deferred. The implementation now provides
immutable content memory, explicit references, canonical closure exchange, atomic
history restoration, and source build through the same loader as built startup.
The subsequent [foundation work](FOUNDATION_REVIEW.md#order-of-work-and-completion-witnesses)
separates compilation and linking, retains admitted content, separates reusable
compositions from assemblies, and implements native installation. Scoped source
names, inclusion, rendered references, exports, logical call recursion, and
immutable revisions have behavioral witnesses.

The [development journey](DEVELOPMENT.md) passed build/install/start/inspect and
revision with a real model, separate-process reopening, and history restoration.
Its current product surface is the shared Conversation UI: the startup bundle
exports the developer, which creates and revises agents on the running machine.
The same UI opens compatible assembly and installed exports using the existing
native `conversation` parameter. Native library imports pin exported
composition closures; JavaScript routines provide portable exact logic under
the same Step and call contracts. [Tools](TOOLS.md#portable-javascript-routines)
owns the bounded code runtime. Standard skill-directory ingestion, other packaged code
runtimes, custom interfaces, and automatic updates remain work.
Binary-content encoding needs a demonstrated asset journey before a codec change.
Managed hosting and external harnesses remain deferred. The stage table below records
the earlier foundation gates rather than moving a harness ahead of this work.

| Stage | Decisions required | Deliverable and acceptance |
|---|---|---|
| 1. Recording | [History](HISTORY.md): value encoding and addressing; machine, execution, call, and commit identity and scope; minimal event records; atomic commit API; one-file encoding, durability, writer exclusion, and interrupted-tail handling. | One file and disposable indexes. Reopen, interrupt writes, lose acknowledgements, and detect committed corruption without partial acceptance or duplicate commits. |
| 2. Control | [Tools](TOOLS.md): finite call/result schema and transitions; binding identity; persisted program continuation contract; dispatch attempts and recovery; consumed input; child authority, reservations, deadlines, and cancellation. | Controlled tools and a small code-driven execution. Distinct equal calls, competing results, stale transitions, sibling budgets, and crash recovery follow one recorded path. |
| 3. Native routines and models | [Tools](TOOLS.md) and [Model Catalog](MODEL_CATALOG.md): frontmatter and schema subset; independent input/output defaults; completion semantics; descriptor/settings format and precedence; generation connection; Jev questions/state mapping and first transport. [History](HISTORY.md): historical inspection, retained model input, and separation of visible context from execution state. | A machine starts a native agent, calls generation and Jev through its programs, and resumes recorded children after restart. Its history establishes what each model call saw; window changes preserve pending work, and stale decisions cannot bypass current execution rules. Adapter encoding and live quality are evaluated separately. |
| 4. External harness boundary | The selected integration's start/result, cancellation, resume, and resource-port capabilities; permitted opaque state; connection and version identity. | One real harness integration exercises the common foundation. Record unsupported guarantees explicitly. Native format support is not required inside Control. |

Stage 1's initial record schemas must be checked against stage 2's concrete
scenarios before storage implementation, including parent/child completion and
uncertain dispatch. This prevents choosing a physical format without knowing
what its atomic boundary must preserve.

Start with finite calls, trusted code, one host process, one writer, attached
children, and explicitly configured model descriptors. Keep the first agent
composition explicit and supplied with the machine. Its packaging can be small;
it does not require a distribution format, marketplace, or third-party sandbox
before the first working machine.

OpenRouter text generation now connects through these shared ports; its configured
interaction and witnesses are in [Model Catalog](MODEL_CATALOG.md#streaming-generation).
Later work includes additional provider/media streams and resumable external sessions, untrusted extension
isolation, managed detached work, hot resource reconfiguration and installation removal, automatic catalog
synchronization, cost optimization, branching, full machine transfer/cloning,
selective history export, retention, and persisted indexes. Selected content roots
already export through the common closure mechanism. Scaling across hosts and machine
networking/federation follow the framing above; no protocol or distributed
storage architecture has been selected. These features must not be advertised
as implemented.
External harness integration remains a foundation check, not an optional rename
of native routines.

## 8. Documentation verification boundary

The 2026-09-25 review aligns terminology, ownership, failure semantics, model
resolution, and this implementation order across the design documents. Local
links and illustrative data formats are checked separately from runtime behavior.
Legacy evidence and public API research retain their stated dates and scope.
The first implementation has local tests for history integrity, process-crash
recovery, call lifecycle, attached children, resource limits, and the CLI. Native
routine tests cover schema/default behavior, model selection, pinned bindings,
historical inspection, provider continuations, and restart across actual SDK,
local HTTP, SQLite, and separate processes. A transport test detects dropped
image parts; it is not a media-quality evaluation. The test was independently
checked against an isolated mutation that removed image parts and made it fail.
Classification checks cover all three question types, malformed distributions,
single attempts, cancellation, pinned definitions, and cross-process composition
through the actual SDKs and local HTTP. An independent mutation that disabled
the distribution-sum check made its witness fail. A real Jev run on 2026-09-25
returned all three answer types; a real Haiku → Jev → Haiku composition returned
the expected billing topic. The repeatable `npm run test:live` command extends
these checks to all configured connections and records failures and unavailable
accounts explicitly. Throughput, representative task quality, power-loss recovery,
billing reconciliation, and external harnesses remain unverified.

Native composition adds witnesses for directory loading, duplicate or missing
dependencies, transitive host grants, narrowed child permissions, deterministic
snapshot versions, mutual calls, bounded self-recursion, and changed children
during recovery. An isolated mutation that delegated the parent's full grant
made the child-permission witness fail. The real CLI is also exercised through
both vendor SDKs and local HTTP, with inspection and resume in separate processes.
The broad composition live run passed 15 of 17 OpenRouter cases; two Haiku instruction-following
failures are recorded in the [README](../README.md#design-and-verification).
They do not establish a recording or permission failure, and are not reported as
passing task-quality evaluations.

Explicit context selection adds witnesses for completed-prefix omission,
restoration of original exchanges, pending batches and children across reopening,
changed policy versions, and a committed selected request surviving a failed
dispatch without running selection again. SDK/local-HTTP verification also
crosses process exit. An isolated mutation that ignored the selected start made
its witness fail. Sonnet passed the real context-summary composition through
Jev; Haiku completed it but failed the exact answer's capitalization check.
Direct Anthropic was blocked by account balance. The [README](../README.md)
records the scope and limits of these live results.
