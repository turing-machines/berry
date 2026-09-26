# Language Machine: Tool Definitions, Calls, and Results

Status: finite Tools, code-driven execution, and the first text routine path are
implemented. Sections 8 and 9 describe their concrete contracts and limits.
Date: 2026-09-25.

This document develops the [implementation reference](IMPLEMENTATION_REFERENCE.md)
alongside [History and Storage](HISTORY.md) and
[Model Catalog and Selection](MODEL_CATALOG.md).

## 1. The boundary

`ToolDefinition` describes what can be called. `Tool` connects that description
to an implementation. A call identifies one intended invocation; its result
belongs to that invocation. Control owns the rules for accepting, recording,
dispatching, completing, and recovering calls.

There is no additional `ExecutionContract` entity. Execution rules are laws of
control, not another descriptor alongside `ToolDefinition`.

| Concept | Responsibility |
|---|---|
| `ToolDefinition` | Name, description, argument schema, and result schema. |
| `Tool` | An implementation exposing a definition and an execution method. |
| Call | One invocation with its own identity, caller, resolved target, and arguments. |
| Result | The outcome associated with that invocation. |
| Control | Admission, durable transitions, dispatch, result acceptance, cancellation, and recovery. |

A routine is a reusable unit in Berry's native authoring format. Its instructions
and `model` settings describe its implementation; its callable description is
the ToolDefinition. An execution holds running state and can issue many model
and tool calls. A routine call starts a child execution tied to that call;
an ordinary tool call need not create another execution. A root execution can
start without a parent call.

An agent is a complete composition that works on a machine. It can be built
from Berry routines and tools or supplied by an external harness. The machine
provides configured resources, ports, and execution guarantees beneath both.
The same calling boundary can expose a routine, a code tool, or a whole agent.
Exposing a whole agent as a tool does not make every tool or routine an agent.

This follows the [product hypothesis](../PRODUCT_HYPOTHESIS.md#routines-and-composition).
The archived OpenAI Cookbook uses "routine" for instructions together with
available tools, while explicitly saying the term is "not strictly defined".
It supplies naming precedent, not a standard for Berry's execution semantics.
[OpenAI routines](https://developers.openai.com/cookbook/examples/orchestrating_agents)

## 2. Verified vocabulary and legacy evidence

MCP distinguishes a tool description, a `tools/call` request, and a tool result.
Its description includes `name`, `description`, `inputSchema`, and optional
`outputSchema`. Results can carry content and structured data. These names and
the separation are references; Berry's internal serialization need not duplicate
the MCP envelope. [MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)

The legacy [ToolDefinition](../berry/model.ts) contains `name`, `description`,
and `parameters`. Its [Tool interface](../berry/processor/invocation.ts) contains
`definition`, `execute`, optional connection metadata, and optional `window`.
Its execution signature is:

```ts
execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address>
```

The inspected implementations establish specific tradeoffs:

| Evidence | Keep or improve |
|---|---|
| [WebSearch](../berry/world/search-tool.ts) receives its search service through the constructor. | Keep explicit dependencies and a small object owning its behavior. |
| WebSearch decodes an argument from Memory, calls the search service, encodes the answer, and appends it to Memory. | Move common argument decoding and result persistence to the machine boundary. Ordinary tools should return data. |
| [Load and Store](../berry/processor/tools.ts) use addressed values directly. | Preserve explicit reference-based access for operations that need it, through narrowly granted ports. |
| [ToolSet](../berry/processor/invocation.ts) binds implementations using definition addresses and skips colliding connected names. | Separate implementation binding from definition identity; make unresolved ambiguity explicit. |
| [GuardedMemory](../berry/world/guard.ts) redacts appended bytes while retaining the underlying reads and storage. | Preserve redaction, while designing authority separately. This wrapper's behavior alone does not establish per-call read isolation. |

These are observations of the linked code, not a claim that every legacy tool
has the same properties or that the new design has already improved performance.

## 3. Minimal ToolDefinition and frontmatter

Use the user's frontmatter vocabulary as the common definition:

| Field | Meaning |
|---|---|
| `name` | Name offered within a caller's available tools. |
| `description` | What the callable does and when it is useful. |
| `input` | Schema of the invocation argument, when explicitly declared. |
| `output` | Schema of the successful result value, when explicitly declared. |

For a routine, derive this definition from its frontmatter. Do not maintain a
second handwritten tool schema for the same routine. Invocation settings stay in
`model`; the document body supplies instructions.

Illustrative definition, with both schemas explicit:

```yaml
name: summarize
description: Summarize the supplied text.
input:
  type: object
  properties:
    text:
      type: string
  required: [text]
  additionalProperties: false
output:
  type: object
  properties:
    summary:
      type: string
  required: [summary]
  additionalProperties: false
```

Provider and protocol adapters translate these fields to their native forms.
For a compatible object schema, MCP uses `inputSchema` and `outputSchema`.
Those wire spellings do not add a second `parameters` field to frontmatter.
MCP's argument envelope is object-shaped; text or other Berry argument forms
need an explicit reversible encoding at that boundary.
[MCP tool schemas](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#tool)

The implemented defaults are optional text input and a required text result.
They apply independently: specifying only output does not change the input
default. Absent input, an empty string, and null are distinct; null is accepted
only under an explicit matching schema. These rules govern both parsed routines
and code-bound ToolDefinitions.

Successful results must satisfy the declared output schema. Failures and
cancellation have their own machine outcome and are not fabricated values that
pretend to satisfy the successful-result schema. A schema-valid answer is not
proof that the task was performed correctly.

A model response is not automatically the routine's successful result. Native
execution must distinguish final completion from tool requests, truncation,
refusal, and malformed output. An explicit output schema is checked at the
routine's return boundary. The first routine format must specify these cases.

## 4. Tool: a small implementation interface

Retain the legacy's useful shape: `definition` plus `execute`, with constructor
dependencies for the actual operation. Implemented finite-call boundary:

```ts
export interface Tool {
  readonly definition: ToolDefinition

  execute(
    args: unknown,
    call: Readonly<{ id: string; signal: AbortSignal; port?: Port }>,
  ): Promise<ToolResult>
}
```

The source interface is [Tool](../machine/control/tool.ts). `ToolResult` is
`Readonly<{ isError: boolean; content: Json }>`. Successful content satisfies
the output schema; error content is explicit operation evidence. Control adds
authoritative call correlation and terminal state. The first boundary supports
finite JSON results. An explicitly declared [port](PORTS.md) additionally exposes
durable intermediate messages/progress and input through `emit/emitBatch/receive`. It is
scoped to this call, not a machine-wide service locator. OpenRouter streaming
generation publishes text fragments through this port. Native media input uses
the [content-parts convention](MEDIA.md); tool arguments and results retain
their declared JSON schemas.

The boundary has these rules:

- **Arguments are prepared once.** The machine decodes and validates against
  the selected definition before execution. `unknown` reflects a dynamically
  loaded schema, not permission to pass unchecked input. A typed binding may
  narrow it for an implementation without inventing a second schema. Dispatch
  uses the admitted value; later mutation of the original object must not change
  the recorded request's meaning.
- **Call identity belongs to the machine.** The supplied ID identifies the
  intended call and is stable across allowed retries. Equal arguments do not
  imply the same ID. Remote use of this ID requires actual protocol support.
- **Cancellation is always available.** The machine supplies a signal, including
  when no cancellation has yet occurred. Tools cooperate; control still owns
  deadlines and completion if an implementation does not stop promptly.
- **Tools return data.** The machine validates, applies its recording policy,
  stores required values, and commits acceptance. Validate the final value after
  any recording-policy transformation; a redacted value that breaks the output
  schema cannot become a successful result. Resolving the promise alone does
  not make the result durable or deliver it to the caller.
- **Dependencies are explicit.** Inject clients and narrowly scoped resource
  ports through construction. Bind caller-dependent authority explicitly;
  a generic execution context must not become a service locator or provide the
  entire Machine, History, filesystem, or credential store.
- **References remain explicit.** Tools such as load can return or consume
  authorized value references. Resolve them through the relevant scoped port;
  an address written in arbitrary text is not an access grant.

Keep configured credentials out of recorded arguments and results; inject them
through adapter dependencies and filter known secrets from diagnostics. A secret
reference is distinct from the secret value. Reject inadmissible input rather
than silently recording redacted arguments while executing different originals.
Filtering is defense in depth, not proof that arbitrary content contains no
sensitive information. Removing the mandatory Memory argument does not remove
these responsibilities.

Logical cancellation does not prove that a worker has stopped. Retain accounting
for unresolved attempts and physical work until the binding establishes their
outcome or the owner explicitly accepts release after checking the external
operation. Do not reclaim capacity solely because local waiting ended. Narrow
interfaces and AbortSignal do not sandbox arbitrary in-process code. Host
bindings run trusted code. Portable body code uses the separately bounded guest
runtime described below; its direct IO restrictions do not extend to host Tools.

Connection ownership and registration belong to assembly and the connection
lifecycle, rather than optional `connection` or `connects` flags on every Tool.
Input preparation and result presentation own windowing. A data-reading tool
can still implement an explicit range operation and return continuation data;
this does not require a presentation callback in the base interface.

The new common callable interface should use `Tool`. Do not introduce a parallel
`Executor` with the same definition-and-execute responsibility. Specific model
operation ports remain typed; a binding can expose their computation through
the common call path without converting classification into chat generation.

A routine-backed Tool delegates to the machine's execution support. A child
execution and its relationship to the parent call must be recorded before it
runs. Its continuation is derived from history, not only from a suspended
JavaScript promise. On restart, reconnect to the recorded child instead of
creating another child or repeating accepted model calls.

The Promise interface is only a live invocation boundary. Before implementing
native routines, specify their persisted continuation: definition version,
current phase, consumed input/results, pending call IDs, and prepared operation
inputs. Computing the next transition uses those recorded facts; new IO is an
outgoing call. A suspended async function or an unrecorded callback queue is not
a recovery representation. This support uses Control's scheduler and recording
path, without adding a competing execution loop or a second Tool interface.

An external-harness adapter exposes only the lifecycle, resource control, and
state that the integration actually supports. Record its observed requests and
results; do not represent unobserved internal steps as native routine executions.
A connection alone does not establish control of that harness's model choice,
memory, retries, or external side effects.

## 5. Calls, results, and binding identity

The internal record has these meanings. The concrete initial fields are in
section 8; ID allocation and value encoding are in [History](HISTORY.md):

| Record | Required information |
|---|---|
| Call | Distinct call identity; caller execution; selected callable binding and definition version; arguments or their authorized value reference. |
| Accepted result | Call identity; local completion outcome; result value or error evidence; known external outcome where relevant. |

Permissions, deadlines, and resource allowances come from the owning execution
and admission rules. Persist any call-specific narrowing needed for recovery;
do not copy an entire execution into every call or permit argument text to
override those grants.

Definition identity, implementation binding, and call identity are distinct.
Two connections can expose equal definitions while acting in different accounts.
A definition hash pins the description, not the executable code or connection.
Resolve the offered name within the caller's allowed bindings before recording
the target. Ambiguity must be resolved explicitly rather than by registration
order. The recorded binding must not silently change on recovery.

The target and admitted arguments stay fixed for an existing call. A deliberate
change of target or arguments, including fallback to another model, is a new
call linked to the earlier attempt. A retry preserves the intended operation;
attempt accounting remains separate from its single accepted result.

The executor returns a proposed result to the waiting machine path. Control
correlates it with the call it dispatched; result text cannot nominate another
call or declare itself committed. A provider's request ID is protocol metadata,
not an automatic replacement for the machine's call identity.

## 6. Control rules for a finite call

Apply the recording guarantees in [History and Storage](HISTORY.md#3-recording-and-execution)
through this common path:

1. Resolve an allowed target and validate arguments, authority, and limits.
2. Commit the accepted call intent, required values, and resource reservation
   before dispatch. Concurrent admissions must not reserve the same allowance.
3. Invoke the bound Tool with the prepared argument, call identity, and signal.
4. Apply the recording policy and validate the final result or failure evidence.
5. Commit the accepted outcome and its availability to the caller together.
6. Resume the caller from that committed state under its program's rules.

Record consumption and the continuation transition atomically. Control does not
choose whether the program waits for one result, a batch, or a quorum. Repeated
notification cannot consume the same result twice in the recorded continuation.

An invalid or unauthorized proposal does not reach the Tool. Its rejection must
be represented to its caller without claiming an external action occurred.
After admission, waits and retries are bounded by the caller's granted limits.
Recheck cancellation, expired deadlines, and revoked authority before dispatch;
accepted but unsent work does not bypass those changes. Reserve each permitted
retry before sending it, including uncertain previous attempts in the accounting.
Completion requires a running machine and functioning durable storage; bounded
waiting is not a promise of progress during permanent storage failure.

Only one terminal outcome is accepted for a call. Serialize competing result,
cancellation, and deadline transitions; the first valid committed terminal
transition wins. Duplicate or late responses cannot deliver another terminal
result. Retain later evidence where needed to reconcile an external action.

Keep the reason local waiting ended distinct from knowledge of an external
effect. Cancellation, timeout, or a lost connection does not establish that an
action never happened or was rolled back. Recover committed results directly;
retry an unresolved external call only when the binding's verified repetition
or reconciliation guarantees permit it. Otherwise preserve an unknown outcome.
MCP likewise allows receivers to ignore cancellation when processing has already
finished or cannot be cancelled.
[MCP cancellation](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/cancellation)

Progress and streamed partial output do not complete the call. MCP separates
progress notifications from request results.
[MCP progress](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/progress)
The implemented [message ports](PORTS.md) preserve finite completion while
allowing bounded intermediate IO, atomic fragment batches and live subscriptions.
Information that authorizes actions or affects continuation must enter the
recording boundary. All fragments in the current contract are durable before
delivery; transient display-only deltas are not implemented.
Resumable external sessions and media streaming need additional contracts.
These port contracts must apply to any participating component. Jev examples
may reveal a need for progress or new input during execution; they do not define
a Jev-specific machine port. Operation preparation stays in model contracts and
provider encoding stays in adapters. The implemented finite-call examples in
[Compositions](COMPOSITIONS.md) require no new interaction lifecycle.

Child grants must not exceed the parent's delegated authority. Shared budget
reservations must account for all siblings; giving each child the parent's full
remaining allowance would oversubscribe it. Parent cancellation closes admission
for its attached descendants and requests their cancellation. Independently
supervised work requires an explicit transfer of authority and resource ownership.
The first finite-call implementation may reject such detachment. Strict monetary
caps require a verified upper cost bound; a price estimate alone cannot enforce
one, as detailed in [Model Catalog and Selection](MODEL_CATALOG.md#7-pricing-and-usage).

Define each resource's unit and scope. A parent waiting for a child must not hold
the sole active-work slot that child needs to run. Keep total call allowances,
active external attempts, and reserved spend distinct; one ambiguous concurrency
counter cannot express all three.

## 7. Ownership and first witnesses

Planned homes, following [Structure and Composition](STRUCTURE.md):

- `machine/control/tool-definition.ts`: the common callable description.
- `machine/control/tool.ts`: the Tool boundary and its shared result contract.
- `machine/control/call.ts`: invocation identity and lifecycle representation.
- `routines/`: definition projection and native routine execution support.
- `adapters/`: concrete protocol and infrastructure implementations.
- `bundles/`: complete agent compositions and other application capabilities.
- `machine/history/`: the single authoritative recording boundary.

These roles do not require a class per value or a second scheduling layer.
Objects own resources and lifecycle; procedures handle schema projection,
validation, decoding, and encoding.

The first implementation must demonstrate:

1. Two intentional calls with the same definition and arguments stay distinct.
2. A normal tool needs its actual dependency, arguments, and cancellation
   signal, without direct access to the whole history.
3. Invalid arguments do not dispatch; malformed output cannot become success.
4. Failed recording does not publish a result or authorize a new effect.
5. Completion racing cancellation delivers one terminal outcome and preserves
   uncertainty about external effects.
6. Restart restores an accepted result and reconnects a routine call to its
   existing child execution.

The first finite implementation and its witnesses now exist; their concrete
scope is below. Native routine support is described in section 9.

## 8. Implemented finite execution contract

Vocabulary remains grounded in the earlier sources: MCP names "Tool Result",
"content", and "isError"; ADK names "State Changes" and "function_call_id".
[MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools),
[ADK events](https://adk.dev/events/). Berry retains the user's `input`, `output`,
`execution`, and `Control` terminology. The protocol names inform our boundaries;
the following JSON records are Berry's own internal format.

### Definitions and bindings

The schema subset supports explicit `type` (string, number, integer, boolean,
null, array, object), `description`, `enum`, object `properties`, `required`,
boolean `additionalProperties`, array `items`, and numeric `minimum`/`maximum`.
Arrays require an item schema;
integers must fit JavaScript's safe-integer range. Unknown keywords fail binding
admission, rather than pretending to enforce a schema. References, unions,
patterns, and full JSON Schema compatibility are not implemented. Numeric bounds
follow the inclusive [JSON Schema definitions](https://json-schema.org/understanding-json-schema/reference/numeric).

A [Binding](../machine/control/step.ts) has `id`, `version`, and either an ordinary
Tool or a definition plus a pure `step` procedure. This second form supplies
the persisted continuation for a program; it is not a second effect-execution
interface. Both are callable through the same admitted call path. Starting a
root selects a step binding; calling one starts an attached child. A Tool call
does not allocate a child.

Mutation and scheduling methods are asynchronous: callers await durable starts,
input, cancellation, resume, and reconciliation passes. A step computes a proposal
from accepted facts, either directly or through a Promise for isolated computation.
Asynchronous computation waits outside History admission. Before accepting its
proposal, Control rechecks the execution snapshot, binding, deadline and shared
allowance. New input, call results or cancellation invalidate the old snapshot;
the next pass computes from current recorded facts. No effects occur in that wait.
Control serializes
admission and publication through History, while external Tool Promises and
attached executions remain eligible for concurrent work. Repeated `pump()` calls
join the current pass. A full concurrency allowance leaves subsequent calls
queued in request order; a newly freed slot cannot make a later queued call
overtake an earlier blocked call within that pass.

The recorded target pins `id`, `version`, `kind`, the copied definition, and any
declared `port` directions and limits from [Ports](PORTS.md).
Missing or changed bindings fail before further computation or dispatch.
Version is an assembly author's explicit code/connection version, not a proof
or automatic hash of executable code. A deployment must change it when behavior,
account, or connection identity changes. Arbitrary code upgrades are not replayed.

### Portable JavaScript routines

A native source can select `language: javascript` instead of `model`. Its body
is an ECMAScript 2023 module exporting a synchronous `function step(input)`.
The frontmatter retains `name`, `description`, input/output schemas, `tools`, and
optional ports. The body is ordinary JavaScript.

`input` and `output` have the same meaning for model and code routines. An
omitted schema keeps the ordinary optional-text input and text output. An
object schema validates an object argument before execution; `step({ input })`
receives that value, not the schema or a JSON-encoded string. Successful results
are checked against `output`. Call state, results and messages are execution
context, separate from the author's argument. The same routine can be selected
as an entry/export or called as a tool dependency without changing its body.

For example, this body delegates to a declared dependency:

```javascript
export function step({ state, input, results }) {
  if (state === null) return {
    state: { phase: 'checking' }, consume: [],
    calls: [{ target: 'validate', args: input }],
  }
  return {
    state, consume: results.map(result => result.id), calls: [],
    result: results[0].outcome,
  }
}
```

The frontmatter for this body declares `tools: [validate]`. That name can select
a local routine, an imported public export, or a granted external Tool. Code
calls use declared names; composition resolves their exact targets and narrows
permissions. The code cannot supply its own `permissions` override. Arrays of
calls use Control's existing fan-out, attached children and shared budgets.

Input is the ordinary StepInput: retained `state`, optional invocation `input`,
recorded `calls`, unconsumed `results`, and pending `messages`. Return the
ordinary Step fields: `state`, `consume`, `calls`, optional `result`,
`consumeMessages`, `updates`, or `wait`. Pending results can be consumed across
several steps, and call identity/request order remains the join key. Schemas and
port rules are checked by Control. JavaScript routines do not currently declare
the native continuing-conversation policy; model routines still own that policy.

The source reader uses Acorn for syntax and entry validation without evaluating
module initialization. Imported host modules are rejected. The runtime is
explicitly injected into composition; generic memory and Control do not import
a JavaScript engine. The contract lives in [routines/code.ts](../routines/code.ts).
Hosts without it reject code-containing compositions.
Existing v1 markers and ordinary model-only composition identities remain intact.

The supplied adapter uses QuickJS in WebAssembly inside a Node worker. Every
proposal gets a fresh guest heap; globals and module variables do not retain
state between steps. Host APIs and modules are not exposed, and guest Date and
Math.random are removed. Requests for IO or model work must return calls.
Async guest functions, suspended promises, Node/npm modules, other languages,
and arbitrary native binaries are outside this contract. A long-lived host
process has separate ownership, IO and lifetime requirements under
[Resources](RESOURCES.md); it is not a suspended JavaScript step.

The [revision example](../bundles/revision/main.md) uses code to call a generator,
a classifier, [prepare_revision](../bundles/revision/prepare_revision.md), and
the generator again. The preparation routine receives the classification as a
nested object and returns the generator's structured argument. The entry's
`state` and `calls` specify the order; neither the `tools` list nor the bundle's
dependency graph schedules this sequence. Exporting `prepare_revision` also
makes the same definition available for a direct structured-input start.

Guest source, input and output each have a 1 MiB limit; the guest runtime has
16 MiB allocation and 512 KiB stack limits, and 256 interrupt callbacks of
compute allowance. These are runtime limits, not total host-process memory or
an instruction-count promise. A bounded worker transport admits at most 32
requests and terminates the worker after a two-second request deadline, including
queue/startup time. Idle workers terminate after one second. Failure rejects
pending computations; subsequent work can create another worker. Each host
creates its own `JavaScript` instance through `components()`, injects it into
assembly and installed-composition loading, and awaits `close()` after closing
its machine. Closing rejects pending requests, joins worker termination, and
prevents further computation on that instance. No process-global queue or
QuickJS initialization is shared by the supplied hosts. Runtime and
limit identity participate in the accepted composition's version.

The worker returns data only. A late proposal after cancellation or input cannot
dispatch calls. Uncommitted computation can be repeated after restart because
it has no external effects; committed calls retain ordinary recovery semantics.
Trusted host bindings remain outside this guest isolation boundary.

Dependency decision, checked 2026-09-26: Acorn describes itself as a
"JavaScript parser" and reports syntax errors without executing code.
[Acorn](https://raw.githubusercontent.com/acornjs/acorn/master/acorn/README.md)
QuickJS documents that "no host functionality is exposed" by default and
provides memory, stack and interrupt limits.
[QuickJS](https://github.com/justjake/quickjs-emscripten)
Node explicitly says its VM module "is not a security mechanism".
[Node VM](https://nodejs.org/api/vm.html)
These dependencies provide parsing and isolated execution, not provider protocol
implementations. The inspected QuickJS 0.32.0 `compileOnly` path returned an
undefined error for a valid module containing a loop; parsing is therefore kept
in Acorn rather than evaluating authored initialization to validate a build.

### Continuations and authority

A step receives frozen recorded `state`, original `input`, its ordered `calls`,
available call `results`, and pending port `messages`. `calls` is the execution's
existing Call projection, including pending and consumed terminal calls; it adds
no journal format or independent result store. It lets a program correlate a
batch with accepted outcomes even when results arrive out of order or were
consumed before reopening. `results` remains the inbox for explicit consumption.
The step returns `state`, explicit `consume` IDs, outgoing `calls`, and an
optional terminal `result`. Each call names a configured target and optional
`args`; child `permissions` may narrow the caller's binding IDs. A state may
encode an application's current phase or aggregation without exposing it to
Control. Time and IO must be requested through configured Tools when a program
needs them; a pure step must not read ambient clocks, randomness, or services.

An execution with a declared port may also return `consumeMessages` (a FIFO
prefix of input IDs), `updates` (message/progress output), and `wait` (explicit
input readiness). Message consumption, output and continuation share the step's
commit. Waiting input occupies no Tool slot. Original invocation input remains
unchanged; receiving a message does not implicitly edit a model conversation.

A step binding with input may additionally provide a pure `resume` procedure.
It receives the terminal execution's recorded state, original input, ordered
calls, unconsumed results, pending messages and outcome, and returns state for a new waiting root.
This is explicit continuation after termination, distinct from recovery of an
unfinished execution. By default Control preserves the pinned target and grants.
The host can explicitly supply a new grant set to continue using the currently
configured binding with the same ID. That binding's pure procedure must reject
incompatible retained state. Control records the selected target, grants and
waiting state atomically and performs no calls during resume. The host supplies
fresh limits. Native conversations use this to keep
one chat across bounded work; Tool adapters do not inherit resumability.

Control checks the history revision after computing a proposal. It validates
consumption, arguments, authority, reservations, and completion before recording.
It records state, consumed results, call intents, and child starts atomically.
Only then are execution projections published. An invalid program transition
fails its attached subtree. A rejected individual call becomes a failed result
without dispatch. A completed program cannot leave open calls behind.

Root limits are `calls`, `steps`, `concurrency`, and an absolute millisecond
`deadline`. Calls and steps are cumulative shared allowances across that root's
attached tree. Rejected calls also consume the accepted step's call allowance.
Children inherit those limits and share reservations; they never receive an
independent copy of the allowance. Tool attempts use both root and machine
concurrency capacity. Waiting parents consume no Tool slot. Child authority can
only narrow; parent cancellation closes the attached subtree in one commit.

Control alone schedules calls. Every outgoing batch is admitted atomically and
its members are eligible to run concurrently, whether they name ordinary Tools
or child routines. A batch larger than available capacity queues within the
existing shared limits. Completion order does not establish request order;
programs join the recorded calls by identity. Dependent work belongs in a later
step after its prerequisites return. A routine must not add another scheduler
or turn an already proposed batch into a sequence of separately issued calls.

This version does not expose revocation, separate child quotas, detachment,
retries, monetary reservations, or resumable external Tool sessions. Trusted
in-process steps must terminate cooperatively; a deadline cannot preempt their
synchronous code. Portable JavaScript routines execute in the bounded worker
described above.

### Recorded events and outcomes

Every event has `type`, `executionId`, and observed wall-clock milliseconds `at`.
The [event source](../machine/control/events.ts) defines the fields. Payload
addresses refer to values recorded atomically with the events:

| Type | Recorded meaning |
|---|---|
| `execution.started` | Pinned target, input address or absence, parent call or root, root ID, permissions, limits; optional start receipt or `previousExecutionId` continuation link. |
| `execution.stepped` | New state address, consumed result IDs, new calls with their IDs, targets, argument addresses, optional child IDs, optional `consumeMessages` and input `wait`. |
| `port.message` | Endpoint ID and sequenced input/output message or progress, with an addressed payload. |
| `port.consumed` | Tool input delivery recorded before resolving its receive; native input consumption belongs to its step. |
| `call.dispatched` | A durable attempt marker recorded immediately before invoking an ordinary Tool. |
| `call.completed` | One accepted outcome address and whether a live Tool completion was observed. |
| `call.observed` | Late Tool evidence, or confirmation a deadline prevented sending, without reopening or redelivering the terminal call. |
| `call.reconciled` | Owner's explicit reason for releasing unresolved attempt accounting; neither a Tool result nor permission to retry. |
| `execution.completed` | Terminal outcome address; a child's parent-call completion is in the same commit. |

An outcome value is `{ status, content }`. Status is `completed`, `failed`,
`cancelled`, `deadline`, or `unknown`. It describes local execution knowledge,
not proof that external side effects were undone. Tool exceptions and malformed
results become `unknown`; explicit `isError` responses become `failed`.
Original exception messages are not recorded automatically, since connection
exceptions may contain credentials. Successful results are validated before
acceptance; a late result does not resume the program again.

An intent without a dispatch marker remains eligible under its recorded grants
and current deadlines. A marker without a committed outcome becomes `unknown`
on recovery. There is no automatic retransmission. A committed result is restored
directly. Control checks deadlines again after durable dispatch recording; if
the write consumed the remaining time, it records that no Tool was invoked.
Cancellation and deadline outcomes retain unresolved attempt accounting;
a live late completion can release that attempt's capacity. After a process
loss, unresolved capacity stays reserved until the owner uses
`Machine.reconcile(callId, reason)`. A returned Tool promise establishes adapter completion,
not necessarily the completion of work a remote system started independently.

`Machine.unresolvedCalls` reports the execution, recorded call, and whether its
Tool is still running locally. Reconciliation refuses a locally running Tool,
an undispatched call, a child execution, or an already observed attempt. The
owner must first stop any previous host and check the external operation. A
nonblank reason, at most 4096 characters, records that decision. `unknown`,
`cancelled`, and other accepted outcomes remain unchanged. If recovery has not
yet recorded an outcome, `unknown` and the reconciliation commit together; the
dependent step receives that unknown once. Terminal executions stay terminal.
Repeated identical decisions reuse the existing receipt; a different reason
conflicts. A failed write stops Control without publishing the release; reopening
replays whichever decision actually committed. There is no automatic Tool retry.

This is a trusted-owner operation, exposed through CLI and authenticated HTTP,
not a model-facing Tool. Per-provider automatic reconciliation remains future
work. The name follows the existing Control reconciliation vocabulary and the
Kubernetes [Reconciler](https://pkg.go.dev/sigs.k8s.io/controller-runtime/pkg/reconcile)
contract: "compare the state specified in an object by a user against the actual
cluster state" (checked 2026-09-26). Berry's explicit owner decision is its own
policy; it does not claim an observation by the external executor.

[Reconciliation witnesses](../tests/reconciliation.test.ts) cover capacity one,
lost dispatch acknowledgement, admission failure, repeated decisions, live work,
terminal outcomes, history replay, and HTTP owner authority.

The [Control tests](../tests/control.test.ts) cover equal calls, failure and lost
acknowledgement at each recording boundary, cancellation/late evidence, deadline
races, sibling allowances, child grants, atomic child completion, changed bindings,
stale proposals, and immutable input. The [schema tests](../machine/control/tool-definition.test.ts)
cover defaults and the supported subset. The [CLI test](../tests/cli.test.ts)
runs a code program and a real word-count Tool across separate processes.
No live model, Jev transport, external harness, or streaming behavior is claimed
by these tests.

## 9. Initial native text routines

The [parser](../routines/parse.ts) accepts YAML 1.2 frontmatter between `---`
lines and an instruction body. Name, description, and model selection are
required; input and output retain their independent defaults. Optional `tools`
lists configured callable binding IDs. Unknown fields, duplicate keys, aliases,
unsupported tags, and duplicate tool IDs are rejected. The body is retained as
written. The `yaml` dependency implements this authoring format; the machine's
recording format and Control do not depend on YAML. Optional generation `port`
declares the existing input/output directions and limits, with at least one
direction enabled. For example:

```yaml
port:
  input: true
  output: true
  limits: {messages: 128, bytes: 1048576, pending: 16}
```

Incoming messages are separate from the invocation's `input` schema. They become
user content at the next primary model request. With output enabled, nonblank
assistant text accompanying accepted tool calls is published as one port message
per batch. Finite routines return final answers as the existing Outcome; port
commentary does not use the routine's terminal `output` schema. With
`conversation: true`, a final answer is schema-validated and published before
waiting for more input with saved context. This policy requires generation and
both port directions. See [Assistant](ASSISTANT.md) and [Ports](PORTS.md).
The declaration is pinned both in the routine snapshot and in child targets.
Assembly entries and installed exports expose the existing `conversation: true`
declaration to the [shared client](CLIENTS.md#agent-interfaces-product-direction).
Any compatible agent can use that UI; finite routines do not implicitly become
chats, and an agent's development or assistant role adds no separate UI flag.

The [routine](../routines/routine.ts) derives one ToolDefinition and one step
binding. Its version pins the complete composition snapshot described in section
11, including sources, resolved models and settings, permissions, external tool
targets, and routine implementation version. Changing these while an execution
is suspended fails its old binding check rather than silently rebinding it.
Assembly supplies the catalog and callable implementations.

A pure step prepares a credential-free model request and issues it through
Control. Recorded continuation retains the composition snapshot, prior model
responses, opaque adapter continuation, and associated tool outcomes.
Only committed results advance the routine. The complete model tool-call batch
is submitted in one step through Control's common parallel call path. The saved
pending exchange contains the model response and its input messages; partial
outcomes remain in the execution's Call projection. The generation call identifies
the following ordered batch, including equal targets and arguments. After every
call has a terminal outcome, the routine constructs a complete exchange in the
model's original call order and continues generation. A failed Tool contributes
its own outcome and does not discard successful siblings. Recovery preserves
accepted results, dispatches only undispatched calls and retains ambiguous
external outcomes as `unknown`. Calling another routine uses the same attached-child
mechanism and shared limits. No classifier or completion judge is implicit.

Anthropic calls this interaction "Parallel tool use" and specifies: "Match each
result to its call with `tool_use_id`" ([primary source](https://platform.claude.com/docs/en/agents-and-tools/tool-use/parallel-tool-use),
checked 2026-09-25). Berry retains its existing `calls`, `id` and `results` names;
provider IDs remain distinct from machine call identities. Parallel scheduling
is Berry's explicit machine policy, not a claim that the provider prescribes it.

The fan-out witnesses in [routines.test.ts](../tests/routines.test.ts) hold Tool
results until every permitted branch starts. They cover reverse completion,
failed siblings, reused provider IDs, nested routines, shared dispatch limits,
reopening with consumed and unconsumed results, uncertain external calls,
cancellation, and deadlines. Restoring the previous sequential Routine in an
isolated copy makes the start-before-results witness fail. The paid
`npm run test:live -- <connection> --case tool-fan-out` case also requires an actual model
to emit two calls together, holds both results until both Tools start, releases
them in reverse order, and checks that the model returns both observed tokens.

On 2026-09-25, `openrouter-haiku` and `openrouter-haiku-stream` both passed this
live case, each with two provider requests. Their SQLite journals independently
show one two-call admission, both dispatches, then the second result before the
first. Reports and journals remain in `/tmp/berry-models-live-SHPXhr/`. This
verifies these two configured paths; other models were not exercised by this run.

The routine's `permissions` includes its model, offered tools, and reachable
children's dependencies. Composition validates them against host grants and
delegates only the child's required set, as specified in section 11. Calling a
child does not manufacture grants for its model or tools.

Natural completion yields text by default. With explicit output, the response
must decode to JSON and satisfy that schema. Refusal, truncation, malformed
output, unoffered tools, or duplicate model call IDs cannot become successful
completion. A conversation publishes that validated value with its generation
call ID and waits; a finite routine returns it. Model-call failures retain their recorded outcome. Tool failures
are reported to the model as failures; a new proposed call still passes normal
admission and consumes the remaining allowance.

Provider spelling is confined to the adapter. Anthropic names `tool_use`,
`tool_result`, and `stop_reason`; its `end_turn` means natural completion.
[Message reference](https://platform.claude.com/docs/en/api/messages/create),
[stop reasons](https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons).
The adapter preserves native content and signatures between calls, wraps scalar
tool arguments in an object at the wire boundary, and reverses that wrapping
before invocation. Explicit output is similarly wrapped and locally validated.
Absent and empty logical inputs remain distinct; the adapter records a start
message describing either case when a nonempty initial message is required.

Input is finite text or JSON, including [media content parts](MEDIA.md).
Generation receives the full
conversation by default. An explicitly composed context policy can select a
completed suffix and supply a summary; pending work remains separate. The exact
contract and provider continuation limits are in [Context](CONTEXT.md).
Parent-context inheritance and replacing system instructions mid-execution remain
future work. [Addressed content](CONTENT.md) can be read through `load` and held
in Context; native interpretation exposes only already-granted interfaces and
presents content as labeled user messages. A routine can select a streaming generation connection as described
in [Model Catalog](MODEL_CATALOG.md#streaming-generation). Its continuation still
advances on a complete model result; observing text does not dispatch tools.
Native routine code does not read parent history or obtain authority from text.

OpenRouter uses the official OpenAI SDK against its compatible Chat Completions
endpoint. The adapter maps `tool_calls`, `tool_call_id`, and `finish_reason`, and
retains the assistant message including opaque `reasoning_details` for the next
request. Gateway routing requires parameter support and disables automatic
provider fallback. Both SDKs disable automatic retries, retain cancellation, and
bound error diagnostics without recording raw provider errors or credentials.
[OpenRouter tool calling](https://openrouter.ai/docs/guides/features/tool-calling),
[reasoning tokens](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens),
[provider routing](https://openrouter.ai/docs/guides/routing/provider-selection).

## 10. Classification routine contract

Classification uses the existing call and attached-execution lifecycle. The
operation consumes `state` and named `questions`, and returns structured
`answers` plus usage and serving metadata. These names and the `noul`, `choice`,
and `score` question types follow the [TypeSafe API](https://docs.typesafe.ai/api).
Instructions and criteria may contain text or structured JSON. Question IDs
identify answers; they grant no authority and select no executable target.

A classification routine declares `questions` beside its common frontmatter
fields. `model` selects a classification connection. The instruction body and
the invocation argument form state as `{instructions, input?}`; absent input
remains absent. No parent conversation or execution history is implicitly read.
Classification routines cannot offer tools. They require an explicit object
`output` schema because their return is the answers object, not generated text.
The ordinary default text contract remains unchanged for routines without an
explicit output. Question/type mismatch and incompatible model selections fail
before execution. Classification does not manufacture a generation or stop token.

The prepared request, selected descriptor, effective settings, and routine source
are recorded before dispatch. Every question must receive exactly one answer of
its declared type. Choice labels, complete probability keys, score bounds and
legends must correspond to the supplied criteria. Probabilities and confidence
are finite numbers in [0, 1]. Berry initially accepts a distribution sum within
0.01 of one (plus floating-point epsilon) without renormalizing it; this is a
local structural acceptance bound, not a correctness or calibration guarantee.
Invalid or incomplete answers cannot complete a routine successfully. Programs
own semantic thresholds and what happens next.

The first transport is OpenRouter's `/api/v1/systemone`, using the official
`@typesafe-ai/sdk` with its retries disabled and the caller's cancellation.
OpenRouter documents this [TypeSafe-compatible endpoint](https://openrouter.ai/docs/guides/community/typesafe-sdk).
Chat Completions continues to use the OpenAI SDK. No provider or question type
enters Control. Live quality and billing require separate evaluation.

Implemented in [classification.ts](../machine/models/classification.ts), the
[OpenRouter adapter](../adapters/openrouter/classification.ts), and the existing
[Routine](../routines/routine.ts). The example [classify.md](../bundles/text/classify.md)
is runnable as a CLI entry. Its explicit output is `{type: object}`; the operation
contract additionally validates every answer against the fixed questions.
The adapter enforces the documented limits of 255 choice options and 10 score
levels, uses a ten-second attempt timeout, and rejects redirects. These limits
do not create a retry or an application decision.

[Classification tests](../tests/classification.test.ts) cover mixed question
types, invalid/missing answers, settings, cancellation, HTTP errors, retained
usage, and changed questions on recovery. The [process witness](../tests/classification-http.test.ts)
uses both actual SDKs, local HTTP, SQLite, a child classification routine, and a
restart before its recorded response is consumed. A live CLI request also
returned validated answers for all three question types on 2026-09-25.
Task-level calibration and quality still require a representative evaluation set.

## 11. Native composition contract

A composition supplies a finite set of routine definitions and selects one entry
by its `name`. Each `tools` list names dependencies, not an execution sequence or
an authority grant. MCP names this callable boundary `name`, `description`,
`inputSchema`, and `outputSchema`; Berry retains its selected `input` and `output`
spellings. [MCP Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
Runtime call order belongs to routine instructions or an explicit code program.

The host loads a Markdown file or the immediate `.md` files of one directory.
It does not recursively scan, follow directory-entry symlinks, or import code
from the directory. Code Tools are supplied explicitly by host composition.
The CLI selects a [machine assembly](ASSEMBLY.md) with `--assembly <yaml-path>`;
the assembly always declares its startup entry explicitly.
File names and loading order do not determine callable identity or behavior.

Composition resolves all definitions before constructing their executable
bindings. Routine and external binding IDs must be unique; missing dependencies,
ambiguous offered tool names, unavailable models, and insufficient host grants
fail before opening the machine's history or sending a model request. Models
retain their own settings and schemas. Argument values are checked when each
call is made; arbitrary caller inputs are not assumed to match a child's schema.

Each routine needs its selected model, its declared tools, and the dependencies
of every reachable child routine. Compute this finite closure with visited IDs,
including self and mutual references. The host must grant the whole closure;
its presence in a definition never manufactures permission. The trusted CLI
uses the assembly's explicit permission ceiling. Installed components and loaded
routines outside that ceiling do not automatically become callable.

A routine call delegates exactly the child's computed closure. Sibling-only
tools and the parent's model do not pass to a child unless that child needs
them. Ordinary Tools receive no execution authority. The initial native composer
accepts ordinary external Tools and local or explicitly imported model and
JavaScript routines. An imported export supplies its exact target and computed
permission closure. Opaque host steps still need explicit host composition;
the loader does not infer their private dependencies. Child input is the supplied argument, with no
implicit parent context. Shared limits and cancellation remain Control's rules.

The composition snapshot contains all loaded definitions, their resolved model
descriptors and settings, their computed permissions, the referenced external
Tool targets, and the routine implementation version. Sort definitions and
external targets by ID so file enumeration order is immaterial. A digest of this
finite snapshot versions every routine binding; references inside the snapshot
use names rather than recursively embedded child-version hashes. This supports
self and mutual calls without a circular hash definition.

The snapshot is retained in recorded routine state. Recovering unfinished work
requires the same snapshot and external binding versions. Changed source,
settings or dependencies cannot rebind an unfinished execution. A host-authorized
continuation of a terminal conversation can adopt updated instructions and tools
while retaining context, provided the native state format, callable definition,
model descriptor and settings match. Other changes are rejected. The predecessor
remains immutable; no old call is resumed. Relocating identical files does not
change the snapshot. Existing histories remain intact; there is no fallback
reader for the superseded routine continuation format.

A recursive dependency is legal, not a promise of termination. Execution still
consumes the shared finite call/step budgets and deadline. The native routine
submits all calls from one model response together, including calls to other
routines, and joins the whole batch before its next generation. Nested fan-out
uses Control's shared scheduling, authority and resource rules. The dependency
graph alone starts no work and grants no detached lifecycle.
