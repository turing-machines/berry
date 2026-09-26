# Machine resources and agent lifecycles

Date: 2026-09-26.
Status: accepted architectural direction with proposed resource requirements
and scenario checks. Concrete APIs and implementation are limited to the linked
contracts; the tables below do not declare new implemented components.

The [product frame](../PRODUCT_FRAME.md) defines agents as complete solutions.
This document owns the foundation beneath them: computation, data, IO, events,
and resource lifetime. [Bundles](BUNDLES.md) owns build and installation;
[Implementation Reference](IMPLEMENTATION_REFERENCE.md#7-implementation-order-and-decision-gates)
owns sequencing. This is a requirements map, not a mandatory class hierarchy.

## Foundation and terminology

Build agents from computer capabilities exposed through the machine's contracts.
Use the host's existing execution, storage, networking, and device mechanisms
through adapters. A process is an implementation mechanism with a lifecycle;
it is not the identity of an agent or the language machine. Creating a new
operating system or reimplementing a host scheduler is not this direction.

MCP calls data/context capabilities "Resources" and callable operations "Tools"
([resources](https://modelcontextprotocol.io/specification/2025-11-25/server/resources),
[tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools),
checked 2026-09-26). Berry already uses resources more broadly for configured
compute and host capabilities. This does not turn process supervision into an
MCP data-resource operation or prescribe one interface for every resource.
For the current host, Node supplies "Child process" and `spawn`
([primary source](https://nodejs.org/api/child_process.html), checked 2026-09-26).
These names describe infrastructure, not additional user-facing agent types.

```text
Agents: complete behavior, with optional interfaces and background work
    routines, libraries, code, model operations, and tools
                         |
Machine contracts: resources, IO, authority, execution, and recording
                         |
Adapters: concrete execution, storage, network, devices, and model connections
                         |
Host infrastructure
```

Models remain first-class configured components with operation contracts,
capability selection, and usage accounting. Native agents use the catalog under
their grants; an external harness's access depends on its integration. Exact
computation and deterministic behavior do not require inference.
Files, data, rendering, and process operations retain their own responsibilities;
they do not each acquire an agent loop because they participate in an agent.

## Minimal capability requirements

These are groups of requirements to exercise with small working scenarios,
not a new instruction set or an exhaustive list of future APIs.

| Capability | Required distinction and guarantee |
| --- | --- |
| Computation | Pure procedures propose steps; effectful execution uses explicit calls. Code, model operations, and external executors declare their supported behavior and resource requirements. |
| Persistent data | Store and retrieve text, structured data, and supported media with explicit ownership, access, and mutation rules. Data can outlive the execution that created it. |
| Input and output | Exchange requests, results, messages, observations, and supported streams with people, interfaces, agents, and external systems. Specify addressing, ordering, capacity, and closure. |
| Time and events | Wait without inference; admit configured triggers with bounded work and an explicit policy for duplicates, missed events, and restart. |
| Resource lifetime | Acquire or start, observe, interact, stop or release, and reconcile a resource through a declared owner. State which capabilities survive caller completion or host failure. |
| Authority and accounting | Resource use stays within grants and allowances. Executable extensions require a concrete isolation boundary; a declarative permission list alone does not isolate host code. |

Start from existing calls, ports, storage, and adapters. Add a shared mechanism
only when a demonstrated guarantee cannot be supplied by their composition.
The first foundation work should prove a small useful path; it is not a request
to implement every operating-system capability before building an agent.

## Separate lifetimes

| Concept | What lasts |
| --- | --- |
| Agent definition | Reusable behavior, dependencies, and supported interaction forms. |
| Installed agent | The configured capability associated with owned data and permitted resources. Native installations are projected from accepted History roots; their contract is in [Bundles](BUNDLES.md#build-stages-and-installed-compositions). |
| Agent instance | An independently launched use of an installed agent, with its own identity and state. It may span bounded executions; a view or host process does not define its identity. This requirement does not yet prescribe a new storage record or runtime type. |
| Execution | One bounded instance of accepted work, potentially with many calls and waits. |
| Conversation | A retained interaction context that can span bounded executions. |
| Visual interface | A way to view data and issue actions; opening or closing it has an explicitly selected effect on work. |
| Host resource | A process, listener, connection, or other physical capability with its own owner and cleanup/recovery rules. |

Several instances of one agent must be possible. The concrete motivating case
is two Claude Code or other harness sessions for separate projects. Their
conversation state and cancellation are independent; access to shared files or
other mutable resources must be explicit. The adapter determines the necessary
host processes. A single-instance personal assistant remains an application
policy, not a restriction on other agents. External harness integration is
still deferred.

Claude Code's primary documentation calls this "Run parallel sessions with
worktrees" ([common workflows](https://code.claude.com/docs/en/common-workflows),
checked 2026-09-26). Chromium separately defines its `Browser` object as a
"top-level browser window" within its browser process and allows renderer
sharing across windows ([architecture](https://www.chromium.org/developers/design-documents/multi-process-architecture/),
checked 2026-09-26). These examples establish why session, view, and process
must not be equated; they do not prescribe Berry's runtime representation.

Availability over months does not mean a recursive or continuously running
agent loop. A tracker can retain records while no model runs. A site can serve
requests through deterministic code. A monitor can wait for an event or sample
on a schedule. Its composition invokes a model only when the selected behavior
requires one. Reflection likewise needs a trigger policy, not continuous inference.

Closing a view, ending a conversation execution, stopping a background activity,
and uninstalling an agent are separate actions. Define what each releases and
what it preserves. Data retention is explicit; a stopped invocation does not
implicitly delete the person's records.

Long-lived availability must not be implemented by silently renewing one
execution's deadline or recursively starting successors to evade its budget.
A recurring policy needs its own authorization, cancellation, and accounting;
each accepted work instance remains bounded. Limits on ongoing host resources
must be specified separately from finite call allowances. Restoring a declared
configuration is not proof that a prior process or external action survived.

## Host work and recording

Distinguish a finite command from an independently hosted capability. The first
belongs to its call and must finish or be cancelled under that call's contract.
A hosted site or monitor needs a named owner after the start operation returns.
Do not simulate that ownership by allowing a finite command to detach silently.

Before introducing such a resource, specify who can create and stop it, how it
is addressed, whether several consumers share it, how observations reach an
execution, what shutdown does, and how restart distinguishes survival, loss,
and uncertain external state. Admission and any durable machine-owned lifecycle
facts must use one authoritative recording boundary. Disposable host handles
must not become a competing execution journal.

Choose recording granularity at the component boundary. Rendering a frame or
performing an internal numerical operation need not create a model call or a
machine step. A component may perform these operations within its declared
lifecycle. Inputs, results, or observations used for an agent's recorded decision
must enter the appropriate recorded boundary. High-rate media and strict timing
need explicit capacity and timing contracts; generic message IO alone does not
establish their performance.

Before adding separate scheduling for interactive media and longer work,
establish a concrete workload's latency, capacity, cancellation, and interference
requirements. The existence of both kinds of work does not by itself require
two schedulers. Use host mechanisms and add machine guarantees only where a
measured need justifies them, following [Direction](DIRECTION.md#engineering-priorities).
This requirement does not advance resource-lifecycle work ahead of the current
memory, bundle, and loading priority.

Domain data, execution history, and diagnostic observations have different
owners and uses, as specified in [History](HISTORY.md#2-distinguish-the-responsibilities).
A library must not store a second authoritative copy of execution state.
Shared domain data needs mutation and conflict rules when multiple agents or
people can edit it; retaining a chat transcript does not provide those rules.
External effects remain outside the journal transaction. A lost result cannot
be replaced by a classifier's assertion that an action probably succeeded.

## Three initial scenario witnesses

These are proposed acceptance scenarios, not completed tests.

1. **A site created inside Berry.** The development agent writes and builds
   source, starts hosting through an owned resource, and opens the result inside
   the environment. Ordinary page reads work with zero model calls. Closing the
   development agent's interface preserves or stops hosting according to its declared
   policy. Stop, host restart, and unavailable dependencies have visible outcomes.
2. **A nutrition tracker.** Its interface reads and edits retained records without
   inference. Adding a photograph invokes a permitted vision-capable model through
   a routine. That work completes; the interface and records remain usable. An
   iteration changes behavior while preserving data, and a library can be reused
   by another agent under its own grants.
3. **A resource monitor.** Deterministic collection produces observations; a
   configured condition may invoke analysis. Idle waiting generates no inference.
   Repeated events, bounded work, cancellation, and restart do not duplicate
   accepted actions. The monitor's consumers receive observations through an
   explicit contract rather than scraping an unrelated conversation.

These exercise resource primitives beneath both deterministic and model-assisted
behavior. They do not require special site, nutrition, or monitoring logic in
Control. A separate reflection composition can reuse the same event and lifetime
mechanisms while supplying different inputs and semantic policy.

## Coverage review

The discussion tested the proposed model against the following classes of work.
This is conceptual coverage, not delivery or a proof of universal computation,
task quality, latency, scalability, or compatibility with every external system.

| Scenario | Composition | Additional contract to establish |
| --- | --- | --- |
| Notes, calendars, trackers | Interface, data, exact operations, optional models | Data ownership and retention beyond one execution. |
| Tables and accounting | Deterministic calculations with model interpretation | Exact calculation and controlled mutation. |
| Image, video, or drawing editor | Visual interface, media assets, compute and models | Large data, cancellable work, intermediate results. |
| Game or simulation | Rendering, world state, rules, optional agent decisions | Appropriate timing and resource limits for internal work. |
| Voice conversation or translation | Models and bidirectional streams | Interruption, buffering, simultaneous input/output, latency. |
| Search and research | Parallel retrieval, selection, generation and assessment | Evidence identity, result joins and work limits. |
| Monitoring, reflection, reminders | Triggers, observations, procedures, optional inference | Recurrence, missed events, shutdown and recovery. |
| Collaborative document or team board | Shared data and several people or agents | Participant identity, authorization and concurrent edits. |
| Orders and reservations | Interface, data and external actions | Idempotency, partial failure and external confirmation. |
| Public request handler | Agent entry exposed through a transport | External access, admission and load limits. |
| Large data processing or model training | Delegated compute, data and progress | Compute allocation, checkpoints and cancellation. |
| Offline use | Local data, code and available models | Explicit network dependencies and later conflict handling. |
| Several machines | Agents with explicit remote interactions | Separate authority, connection loss and result identity. |
| External agent harness | Adapter exposing actual supported operations | Observable versus opaque state and recovery. |
| Creating and updating agents | Development agent, shared build and installation | Dependency resolution, code isolation and active-work compatibility. |

The extension test is whether a scenario can use composition and suitable
adapters without adding its domain rules to the machine. A new interaction
guarantee may still require a justified shared contract. Naming a solution an
agent does not supply missing storage, isolation, timing, or network guarantees.
Advanced scenarios above are not all prerequisites for the initial delivery.

## Current foundation and remaining decisions

As of 2026-09-26, the current foundation has concrete, narrower contracts:

- [Steps and calls](../machine/control/step.ts) separate pure proposals from
  effectful Tools; [Control](../machine/control/control.ts) schedules accepted work.
- [Ports](PORTS.md) provide bounded recorded messages and waiting;
  [Assistant](ASSISTANT.md) specifies its continuing chat across bounded executions.
- [Workspace](WORKSPACE.md) supplies versioned text files and finite `exec`.
  [Exec](../adapters/workspace/exec.ts) bounds commands to at most 30 seconds and
  cleans up owned live work. It is not a resident hosting contract.
- [Host composition](../composition/components.ts) owns installed resources and
  cleanup. [Server resources](../server/resource.ts) expose disposable observations;
  that narrow interface is not a general durable resource registry.
- [Assembly](ASSEMBLY.md) selects installed bindings and a startup entry.
  [Bundles](BUNDLES.md#legacy-evidence-and-current-boundaries) distinguishes
  implemented native build and durable installation from remaining activation
  and extension work.

Managed hosting, installation removal and automatic updates, general recurring
triggers, participant authorization, arbitrary agent interfaces, continuous
binary streams, and distributed execution need explicit contracts before
implementation. Their mention here does not expand current call lifetimes or
host authority. Preserve the single-process starting point and postponed
external-harness integration.
