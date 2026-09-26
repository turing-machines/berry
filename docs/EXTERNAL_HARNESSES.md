# External harness integration: architectural reference

Date: 2026-09-26.
Status: research-backed reference for deferred work, requested by the user.
This document preserves useful kagent mechanisms and proposed Berry boundaries.
It defines neither a delivered integration nor an approved adapter API.

**Revisit this reference when implementation begins.** The kagent choices below
are candidates, not a blueprint to copy or permanent architectural decisions.
Recheck upstream code and protocols, compare simpler or stronger alternatives,
and replace these proposals when evidence supports a better solution. Preserve
the required guarantee and its witness, not the original mechanism. Record the
selected contract and supersede rejected proposals rather than keeping parallel
designs. This document does not move external harness or resource-lifecycle work
ahead of the existing foundation priorities.

[Direction](DIRECTION.md), the [manifesto](../MANIFESTO.md), and the
[product frame](../PRODUCT_FRAME.md) govern the machine's purpose and boundaries.
[Implementation Reference](IMPLEMENTATION_REFERENCE.md#7-implementation-order-and-decision-gates)
owns sequencing. Requirements here remain proposals unless already established
by those documents or the component contracts linked below.

## Evidence and vocabulary

The inspected kagent checkout is commit
[`4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab`](https://github.com/kagent-dev/kagent/tree/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab),
checked on 2026-09-26. The findings below come from the linked compiler, adapter,
driver, continuation, and executor code, cross-checked against architecture
documentation and selected test assertions. Those tests were read, not run;
live kagent deployment and harness behavior were not verified in this review.
The findings describe this revision, not all releases or every harness.

Existing Berry terms retain their meanings. Protocol-specific terms stay at
their adapters. Primary naming references checked on the same date:

| Source | Source terms and use here |
| --- | --- |
| [MCP Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) | "tools/list" and "tools/call": discovery and invocation of capabilities exposed to a harness. |
| [Codex App Server](https://learn.chatgpt.com/docs/app-server) | "Thread", "Turn", and "Item": native conversation and activity identities; not replacements for Berry execution and call identities. |
| [Claude Code MCP](https://code.claude.com/docs/en/mcp) | "--mcp-config" and "--strict-mcp-config": native configuration entry points for tool connections. |
| [kagent native runtimes](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/harness/README.md) | "PendingTurn" and "continuation ID": kagent implementation names used when discussing its code, not proposed Berry types. |

## The boundary to preserve

An external agent remains a complete behavioral composition. Its harness can
own an internal model loop, tools, skills, subagents, and private conversation
state. Installing it must not require translating all of that into Berry native
routines. Conversely, native compositions must not become dependent on a
particular external runtime or its configuration format.

Berry records and enforces the interactions crossing its boundary. It cannot
infer control over internal actions from receiving a transcript of them.
This follows [Direction](DIRECTION.md#decisions-and-enforcement) and
[Tools](TOOLS.md#1-the-boundary).

| Responsibility | Proposed owner, following existing Berry boundaries |
| --- | --- |
| Instructions, internal composition, skills, task policy | Agent content; executed by its selected native or external implementation. |
| Available models, tools, grants, and host resources | Machine assembly and explicit host composition. |
| Accepted machine calls, budgets, scheduling, cancellation, recording | Control and History through their established contracts. |
| Native configuration, protocol translation, session handles, process cleanup | Harness adapter; host facilities supplied explicitly. |
| Harness-private context, compaction, and internal execution | External harness, except where a supported integration explicitly delegates a responsibility. |
| User interaction | Shared ports and compatible Conversation UI; native questions and approvals translated at the adapter. |

Use `adapters/` for external details and `composition/` for wiring. Native source
semantics remain in `routines/`. These are ownership constraints, not a proposed
new directory tree or requirement for one class per row.

## Useful kagent mechanisms

The last column is Berry's interpretation, not a claim that kagent implements
Berry's guarantees.

| Mechanism observed in kagent | Primary evidence | Candidate lesson for Berry |
| --- | --- | --- |
| Separate `Harness` runtime configuration from `AgentTemplate` behavior; resolve references before runtime-specific translation. | [Compilation design](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/docs/architecture/configuration-and-compilation.md), [compiler](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/core/internal/translator/compiler.go). | Preserve assembly versus composition. Reuse Berry's bundle/build/bind boundaries rather than adopt Kubernetes objects as agent source. |
| A prepared revision captures resolved configuration; existing instances stay attached to their selected revision. | [Revision pipeline](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/docs/architecture/configuration-and-compilation.md). | Pin implementation and effective configuration for accepted work. Editing installed content must not silently change an in-flight invocation. |
| Runtime-specific adapters materialize native files; drivers implement native protocols; a small shared runtime contract carries activity and outcomes. | [Runtime contract](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/harness/runtime/runtime.go), [Codex adapter](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/harness/codex/internal/adapter/adapter.go), [Claude adapter](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/harness/claude/internal/adapter/adapter.go). | Share lifecycle guarantees; keep vendor encoding and state private. Reuse calls and ports before inventing another common event bus. |
| Drivers can check an expected executable version; Codex uses strict configuration and rejects workspace configuration; Claude disables native updates in its adapter. | [Codex driver](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/harness/codex/internal/driver/process.go), [Claude adapter](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/harness/claude/internal/adapter/adapter.go). | Make runtime identity and configuration precedence explicit. Validate actual compatibility; a version string alone is insufficient. |
| One durable continuation binding rejects a different native session ID; Codex verifies the resumed thread identity and Claude passes an exact resume ID. | [Continuation store](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/harness/runtime/continuation/store.go), [Codex driver](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/harness/codex/internal/driver/process.go), [Claude driver](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/harness/claude/internal/driver/process.go). | Resume the recorded session, never whichever session happens to be latest. Keep one owner of its association with Berry work. |
| A pending turn retains the live process/session while waiting for input. The shared executor owns active, parked, and canceling transitions. | [Runtime contract](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/harness/runtime/runtime.go), [executor](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/harness/runtime/a2a/executor.go). | Waiting, completion, and process cleanup need distinct meanings and one owner. Do not reproduce the same pending state in several components. |
| Codex events preserve tool-call identity, pair results with calls, and bound captured data. | [Event translation](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/harness/codex/internal/driver/events.go). | Preserve correlation, ordering, errors, and truncation limits. Observed tool activity must remain distinguishable from a Berry-admitted call. |

Kagent's Kubernetes resources, Actor deployment, WorkerPools, PostgreSQL task
store, and snapshot infrastructure serve its hosting design. The transferable
lessons above do not require importing that infrastructure into Berry.

## Tools: use the harness extension boundary

The inspected adapters connect custom tools through native MCP configuration:

- Claude materializes `mcp.json` and starts the CLI with `--mcp-config` and
  `--strict-mcp-config`; interaction uses JSON input/output streams.
  [Adapter](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/harness/claude/internal/adapter/adapter.go),
  [driver](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/harness/claude/internal/driver/process.go).
- Codex materializes `[mcp_servers.*]` in `config.toml`, including selected tools,
  then drives `codex app-server` through `thread/start` or `thread/resume` and
  `turn/start`.
  [Adapter](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/harness/codex/internal/adapter/adapter.go),
  [driver](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/harness/codex/internal/driver/process.go).

For these integrations, the harness owns tool discovery and execution through
its MCP client. Tool registration does not require intercepting model responses
or rewriting the model API's tool list outside the harness.

A candidate Berry connection, **not implemented by this document**, is:

```mermaid
flowchart LR
    C[Berry Control] -->|accepted invocation| A[Harness adapter]
    A <-->|native protocol| H[External harness]
    H <-->|supported provider connection| M[Model API]
    H -->|MCP tool request| B[Berry MCP adapter]
    B -->|authenticated request under caller grants| C
    C -->|admitted call| T[Berry tool or routine]
    T -->|recorded result through adapters| H
```

The outward harness invocation and incoming tool requests have separate call
identities but must retain causal association, permissions, and shared limits.
An MCP server must not directly execute a Berry binding behind Control's back.
Tool discovery exposes only eligible capabilities; invocation still validates
authority and arguments. Installing or activating a skill grants nothing.

This return path needs a real contract. The current
[`Tool.execute`](../machine/control/tool.ts) receives a call ID, abort signal,
and optional port; it does not expose a general child-call admission operation.
Determine how existing execution composition can supply the path before adding
a mechanism. In particular, a harness waiting for a Berry tool must not occupy
the last concurrency slot needed to execute that tool. Control remains the only
machine scheduler; an adapter-local scheduler is not the solution.

MCP is a strong candidate, not a universal requirement. Codex also documents
experimental `dynamicTools` and `item/tool/call` for client-executed tools.
Re-evaluate their guarantees and maintenance cost when selecting the adapter.
[App Server dynamic tools](https://learn.chatgpt.com/docs/app-server#dynamic-tool-calls-experimental).
Prefer maintained vendor interfaces and official SDKs where suitable. Native
process control, tool extension, and agent-to-agent transport are different
boundaries; a remote agent protocol need not become an internal tool protocol.

## Declare guarantees at the actual boundary

Do not advertise one undifferentiated "supports external harnesses" promise.
For a selected implementation, establish the following capabilities and limits
before admitting work that depends on them. This table is a review aid, not a
new descriptor schema.

| Area | Evidence needed and limit to preserve |
| --- | --- |
| Invocation and IO | Supported argument/result schemas, text/media handling, incremental output, and later input. Map only supported interactions to [Ports](PORTS.md). |
| Tool authority | Whether execution crosses Berry admission, is stopped by a native approval gate, or is merely observed afterward. Native shell/file tools need their own demonstrated controls. |
| Models | Which catalog selections, providers, settings, and modalities can actually be bound. Reject required unsupported choices; do not silently choose another model. |
| Accounting | Distinguish a Berry harness invocation, Berry-mediated child calls, and internal model/tool activity. A call budget cannot count unobserved internal calls. Missing usage or cost remains unknown. |
| Context | Whether exact model requests, only transcript events, or just final output are observable. Configuring instructions does not establish the complete context the model saw. |
| Cancellation | What can be interrupted, how termination is confirmed, and what may continue remotely. A canceled local call does not prove an external effect was undone. |
| Continuation | Whether a completed session can continue, a live waiting turn can resume, and interrupted work can be recovered. These are three distinct guarantees. |
| Compatibility | Runtime/protocol identity, configuration precedence, required extensions, and supported session-state formats. Structural compatibility and task quality need separate checks. |

Reuse [Model Catalog](MODEL_CATALOG.md), [Context](CONTEXT.md), [Tools](TOOLS.md),
and [History](HISTORY.md) for their existing responsibilities. If hard per-model
limits require model access to cross a Berry-controlled connection, prove that
the selected harness can use it and cannot bypass it within the claimed scope.
Do not claim those limits merely because a provider URL can be configured.

## State, waiting, and recovery

Machine History remains authoritative for accepted Berry interactions. Native
session files and opaque checkpoints belong to the harness integration; an
association recorded in Berry is not a second copy of their internal truth.
Define their storage owner, retention, access, and restoration boundary under
[Resources](RESOURCES.md) and [Bundles](BUNDLES.md). A distributable composition
must not implicitly include live sessions, private workspace data, or credentials.

A native transcript is evidence at its exposed boundary. It is not necessarily
an editable model context or a portable long-term memory format. Keep the
harness's compaction and memory policy with that harness unless it explicitly
supports external control. Berry memory exposed as tools is a separate
capability; connecting it does not replace the harness's private context.

Candidate lifecycle requirements:

1. Record acceptance before starting external work. Bind the exact native
   continuation identity without replacing an established association silently.
2. Preserve event identity and order. Incremental output, tool observations,
   and human-input requests do not independently complete the machine call.
3. Correlate questions and approval responses with the waiting native request.
   A user answer is input; it becomes authority only through the applicable
   authorization contract. Reject stale or duplicate responses.
4. Give each live process/session one cleanup owner. Serialize conflicting work
   for that session when required, without serializing the entire machine.
   Resolve cancellation races before making that session reusable.
5. Bound waits, protocol frames, buffered diagnostics, and cleanup. Reuse port
   limits and caller cancellation. An observer disconnect follows Berry's
   subscription contract; it must not accidentally submit another turn.
6. After a crash or lost acknowledgement, distinguish known completion from
   unknown outcome. A resume token alone never authorizes replay of an uncertain
   side effect. Do not reset consumed limits when continuing retained work.

Kagent provides useful test designs: its
[Codex approval test](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/harness/codex/internal/driver/process_test.go)
checks that a simulated native request remains unanswered until a correlated
decision; its
[executor cancellation-race test](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/harness/runtime/a2a/executor_test.go)
checks that pending cleanup blocks reuse. These are inspected test assertions,
not evidence that an arbitrary real harness survives host loss while parked.

## Composition and configuration limits

The user's example remains one agent: a main prompt, tools, two skills, and a
child prompt executing in its own context. Internal decomposition does not
require separately deployed agents or new machine execution types. A skill,
a native subagent, and a remotely invoked independent agent have different
context and lifecycle semantics; an adapter must preserve those differences.
For example, Claude documents subagents with their own context windows within
one session. [Claude subagents](https://code.claude.com/docs/en/sub-agents).

Kagent demonstrates native configuration of this shape in its Claude adapter:
skills are materialized and local agents are supplied through `--agents`.
However, its pinned
[Claude compiler](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/core/internal/translator/claude/compiler.go)
rejects child-declared MCP tools, nested agent bindings, skills, and plugins,
and requires the root's provider/authentication configuration. These are limits
of that translation path, not universal laws for agent composition or a claim
that native children cannot inherit tools.

Keep required-versus-optional compatibility explicit. Kagent's
[Codex MCP compiler](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/go/core/internal/translator/codex/mcp.go)
rejects unsupported transports and name collisions but warns and ignores some
fields, including custom TLS configuration. For Berry, a required authority,
security, or lifecycle guarantee must fail admission when unsupported. Do not
copy warning-and-ignore behavior for a requirement the caller relies on.

## Credentials are a separate problem

Kagent's
[credential-injection design](https://github.com/kagent-dev/kagent/blob/4ef51aa99614fbf0e5404c0e581b089ebb0ea1ab/docs/architecture/credential-injection.md)
uses Substrate HTTPS interception to replace outgoing authentication headers
with secrets resolved by the gateway. The native SDK receives a placeholder.
This is distinct from MCP tool configuration and from controlling the model loop.

Preserve the useful objective: separate secret custody from distributable
content and retained execution evidence. Do not adopt interception by default.
Compare supported credential providers, scoped credentials, ephemeral delivery,
and an explicitly authorized gateway against the selected host and harness.
Any gateway needs its own trust and destination-scoping contract. Do not copy
kagent's permissive native execution flags into a local Berry adapter without
establishing the host controls that would justify them.

## Decisions and witnesses before implementation

Select one real harness and one useful agent journey first. Resolve where its
configuration and opaque state live, how catalog resources bind, how callbacks
cross Control, and which guarantees can be promised. Use that implementation
to test the boundary; use a second harness to test which mechanisms deserve
sharing. Avoid a speculative universal harness framework.

The proposed minimum acceptance scenarios are:

| Scenario | Required witness |
| --- | --- |
| One composed agent | Main instructions, tools, skills, and a native child work together; document actual context and tool inheritance. |
| Tool admission | A permitted Berry tool completes through recorded admission; a denied tool cannot act. Identical repeated arguments still represent distinct intended calls. |
| Nested resource use | A harness callback works at the smallest supported concurrency limit, retains the caller's grants, and cannot evade budgets through recursive delegation. |
| Streaming and interaction | Output preserves order and correlation; reconnect does not duplicate work; an approval or question resumes the same native request. |
| Cancellation and waiting | Cancellation during execution and while awaiting input releases owned resources; racing completion is accepted at most once. |
| Restart and uncertainty | Exact session continuation is demonstrated separately from recovery after dispatch or a lost result; uncertain effects are not replayed automatically. |
| Configuration changes | Unsupported required settings fail before work; ambient configuration and runtime updates cannot silently change the declared guarantee; accepted work retains its binding. |
| State and credentials | Bundle exchange excludes private state by default; continuation storage and diagnostic capture follow the declared retention and credential boundaries. |
| Model substitution | A supported alternate catalog binding passes structural and lifecycle checks, then a task-quality evaluation; record any unsupported combinations. |

These are future witnesses, not tests added or passed by this document. At
implementation time, update the governing component contracts with the chosen
representation and evidence. Keep existing v1 markers and user history intact;
this reference authorizes neither format-version changes nor state resets.
