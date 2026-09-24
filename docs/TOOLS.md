# Language Machine: Tool Definitions, Calls, and Results

Status: design reference. The ownership boundaries are the direction for the
new implementation; the interface sketch and schema choices are proposals.
Date: 2026-09-25. No runtime implementation is introduced here.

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

Use the user's frontmatter vocabulary as the proposed common definition:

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

Finalize omitted-schema behavior before writing the parser. The proposed small
default is optional text input and a text result; omission must not silently
mean arbitrary JSON. Distinguish an absent argument from an empty string and
from null. Specify input and output defaults independently, including when only
one schema is present. This default remains a proposal, not an implemented law.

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
dependencies for the actual operation. Proposed finite-call boundary:

```ts
export interface Tool {
  readonly definition: ToolDefinition

  execute(
    args: unknown,
    call: Readonly<{ id: string; signal: AbortSignal }>,
  ): Promise<ToolResult>
}
```

This is an interface sketch, not a complete TypeScript module. `ToolDefinition`
has the fields above. `ToolResult` denotes the tool's returned content or
structured value and any declared operation error; its exact payload encoding
is still open. Control adds authoritative call correlation and terminal state.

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
outcome; do not reclaim capacity solely because local waiting ended. Narrow
interfaces and AbortSignal do not sandbox arbitrary in-process code. The initial
implementation runs trusted code; untrusted extensions require isolation before
claiming enforceable restrictions on their direct IO.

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

The internal record needs these meanings; exact property names, ID allocation,
and value-reference encoding remain to be finalized with [History](HISTORY.md):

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
The initial Tool sketch covers finite completion. Add explicit streaming ports
when implemented; information that authorizes actions or affects continuation
must enter the recording boundary, even if display-only deltas are transient.
Bidirectional session lifecycle is a separate design requirement.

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

Before code, finalize the definition defaults and schema subset, ToolResult's
payload/error form, persisted call/result fields, binding identity, the durable
dispatch protocol, and the narrow ports needed by the first implementations.
This document specifies responsibility and intended behavior; these witnesses
have not yet been implemented or run for the new machine.
