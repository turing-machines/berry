# Berry routine format and execution contract

This document distinguishes the implemented source contract from the remaining
language work. It does not declare the current implementation a finished standard.
`ARCHITECTURE.md` governs execution and storage; this document describes the
author-facing boundary and its conformance requirements.

## Identities

A **routine** is the language entity: a model selection, input and output
contracts, instructions and references to other routines. An **invocation** is
one call with arguments and a continuation. A **frame** holds that call’s
execution within a computation space. A **session** (`sessid`) identifies an
independent, persistent computation space; it is neither one model generation
nor a provider connection. Generation, classification and live interaction are
model protocols, not session subclasses.

A source file is a container of routine definitions. A routine has a callable
`name`. Compilation gives each immutable version a content address. An invocation
has its own arguments, execution history and return destination. These four
identities are independent.

Two files may share a basename. Two containers may export the same routine name.
Two invocations of the same compiled routine never share execution state merely
because their code addresses are equal. A return completes its invocation;
delivery to an unrelated live session is a separate operation.

## Implemented source contract

Each Markdown definition starts with YAML frontmatter whose first field is
`model`, with an explicit `class`. Its remaining text is the model's instructions.
One file may contain several definitions. A subsequent top-level `---` followed
by `model:` starts another definition; fenced examples remain literal text.
CRLF and LF are equivalent. One terminal newline belongs to the source container.

```markdown
---
model:
  class: generation
name: summarize
description: Summarize one supplied text.
parameters:
  type: object
  required: [text]
  properties:
    text:
      type: string
  additionalProperties: false
returns:
  type: object
  required: [summary]
  properties:
    summary:
      type: string
  additionalProperties: false
---
Summarize argument.text accurately and concisely.
```

| Field | Meaning |
| --- | --- |
| `model` | Required model class and optional catalog role; provider credentials and transport stay outside source. |
| `name` | Required callable name, 1–64 ASCII letters, digits, `_` or `-`. |
| `description` | Required nonempty description of when to call the routine. |
| `parameters` | Input object JSON Schema. Omission means an empty-object argument with no additional properties. |
| `returns` | Optional JSON Schema for the returned value. Omission permits free-form output. |
| `tools` | Optional direct callable dependencies, including world tools offered by the host. Omission means an empty list. |
| `effects: memory` | Restricts execution to Memory operations, including addressed calls and subsequently loaded interfaces. |
| `wait: true` | Makes the caller wait for this invocation; new input can release the wait. Other calls are asynchronous. |
| `session: true` | Opens an independent session when invoked. |
| `questions` | Required classifier question definitions; forbidden for other model classes. |

Unknown fields and explicit invalid values are errors. There are no aliases for
these fields. Writing an omitted field's default adds no behavior.

The model classes are `generation`, `live` and `classifier`. `role` defaults to
the class name and selects a host catalog binding. Generation admits `effort`
and `window`; live admits `voice`. Classifiers declare questions and cannot call
tools. `session: true` is independent of the model protocol.
These are different inference protocols, not interchangeable
spellings of chat generation.

## Names and imports

Names are unique within a container. A bare name resolves in that container
first, otherwise to the library's unique definition of that name. Multiple
nonlocal matches are an error, not a choice based on directory traversal order.
Reusable libraries should use relative paths for dependencies outside the file.

These selectors work in `tools`, `[[...]]` and `{{...}}`:

| Selector | Meaning |
| --- | --- |
| `helper` | A local definition, otherwise the unique library definition named `helper`. |
| `./helper.md` | The only definition in that relative source file. Its name need not be `helper`. |
| `../library.md#helper` | The named definition in that relative source file. |
| `#helper` | The named definition in the current source file. |

The `.md` suffix is optional. Paths cannot be absolute or escape the source root.
`#` separates a container path from a name and is reserved in container paths.
Each routine's direct tool interface must have unique callable names, including
after resolving imports. Different interfaces may expose different `helper`
routines. Loading conflicting interfaces requires addressed calls in the runtime.

`[[selector]]` renders a routine's callable name, description and compiled address
for deferred reading. `{{selector}}` alone on a line includes its body at compile
time. They differ in when instructions enter a frame and are not aliases. Nested
references resolve relative to their own source container, including through
inclusions. Both forms ignore fenced code. Recursive inclusion is invalid.

Paths and compiler symbols disappear during linking. Moving a library and
adjusting its external imports preserves the compiled value when the definitions
and resolved dependencies are unchanged.

The in-memory `build` tool receives addressed source Blocks, not filesystem paths.
Those Blocks form one naming scope with exactly one `main` definition. It therefore
requires unique names across its supplied Blocks. This frontend does not currently
carry file-container metadata. Filesystem compilation selects its root explicitly
by name or path; a filename such as `main.md` is not an entrypoint convention.

## Input and output contracts

`parameters` and `returns` carry JSON Schema, not a second schema language.
An output schema already requests structured output; no additional
`structured_output`, `json`, or `strict` mode belongs in routine source.

Routine arguments are validated before a frame opens. Named and addressed calls
validate the same supplied JSON. `default` is an annotation; it does not satisfy
a missing required argument. Connected tools have a separate boundary adapter for
foreign defaults and malformed wrappers.

The runtime validates a structured result before accepting the return. A rejected
candidate is feedback to the same invocation. Validation proves structure, not
truth, task completion, or the correctness of an artifact. Current generation
adapters request the schema through instructions; native provider constrained
decoding is not yet wired. The runtime validation remains necessary either way.

The implemented schema profile supports boolean schemas; `type`, `enum`, `const`;
object `properties`, `required`, `additionalProperties`, property-count bounds;
array `items`, item-count bounds and `uniqueItems`; string length bounds and
`pattern`; numeric bounds; and `anyOf`, `oneOf`, `allOf`, `not`. Annotations are
`title`, `description`, `default`, `examples`, `$comment`. Unsupported keywords,
including `$ref` and `$defs`, fail explicitly. This is a declared subset, not full
JSON Schema support. JSON Schema's standard definition of annotations is at
<https://json-schema.org/understanding-json-schema/reference/annotations>.

Classifier questions currently use the TypeSafe/JEV vocabulary `noul`, `choice`,
and `score`, with the provider's option and level ceilings also in the shared
contract. This is remaining provider coupling. A binary probability is not a
boolean verdict: thresholding and routing belong to the routine’s caller. Renaming `noul`
alone would not establish model independence or calibrate different providers.

## Execution foundation

Storage dependencies, routine control flow, and execution history are different
graphs. Memory stores immutable content-addressed values. Routine control flow
may repeat an instruction. Each actual execution produces new historical events.
A control-flow cycle does not require a cycle of content hashes.

The current runtime already supports addressed self-recursion, isolated child
frames, and restoring a suspended invocation from its graph. The source linker
still rejects cyclic descriptor dependencies. Ordinary static mutual recursion
and general declarative pipelines are not implemented by the current frontend.

The following laws govern the control-flow extension; they are not new accepted
YAML fields:

1. A declaration determines sequential steps and branch predicates. The runtime
   executes them without asking a model which declared transition to take.
2. Inside an inference step, the model chooses among its offered tools. Completing
   one tool call does not advance the surrounding pipeline prematurely.
3. A provider `stop` ends the inference step's proposal. It is not automatically
   the enclosing routine's accepted `return`.
4. A completion rejection resumes the retained work invocation with feedback.
   Starting a fresh worker and copying its last answer is not equivalent.
5. A return belongs to the concrete invocation and its continuation. Routine
   source need not name `chat`, a caller filename, or a session to return to.
6. Arguments, retained candidates, branch outcomes, continuation positions and
   pending calls must be recoverable from the graph. A process-local callback
   cannot be the sole owner of any of them.
7. Cancellation and execution bounds apply to the whole invocation. A failed,
   unavailable or interrupted checker never selects the successful branch.
8. Replay consumes recorded inference and tool outcomes. Re-executing inference
   is a new computation and is not promised to reproduce the same result.

For task completion, the required behavior is:

| State | Observation | Transition |
| --- | --- | --- |
| Working | Model calls tools | Finish the call batch, continue working. |
| Working | Model proposes a final result | Retain the candidate and run the declared check. |
| Checking | Negative verdict | Resume the same work invocation with the check's feedback. |
| Checking | Positive verdict | Return the retained task result to its waiting continuation. |
| Checking | Failure or cancellation | Fail or cancel; do not return an unchecked success. |

At present this policy lives in `composition/completion.ts`, selected by explicit bindings
to the assistant’s task routine. The classifier's output fields, probability threshold and evidence
projection participate in that policy. Moving only a checker filename into YAML
would leave the meaningful application decisions in TypeScript.

A general compiled representation needs local instruction or entry identifiers
inside an immutable module value. Its external dependencies can remain DAG
edges. The existing assumption that every callable target is a standalone
descriptor Address needs a deliberate design for recursive groups: either a
module address plus entry identity, or a closure representation with explicit
bindings. Neither should be simulated by silently weakening hash verification or
by maintaining an unrecorded mutable routine registry.

## Runtime and assistant policy

`composition/execution.ts` exposes `IndependentExecution`, a disposable handle
to an existing independent computation. It reads the graph and uses World to
submit input, await a bounded result or request cancellation. It is not another
executor and does not represent nested frames. Machine and Processor retain
sole ownership of execution and call/return.

The assistant binds its conversation, delegated work, calls, summaries and
private decisions to compiled routine addresses. These bindings are retained in
the graph so source updates cannot reinterpret old results. A one-time upgrade
freezes the old interpretation of already standing histories from before those
bindings existed; it does not apply the old name rules to future launches. Names do not confer
a role. A model protocol does not decide visibility, cancellation or delivery.
Publication and call summaries are assistant policy, not session subclasses.
General declarative control flow remains separate language work as described above.

## Conformance before a stable format

Existing witnesses cover source-layout independence, scoped duplicate names,
input/output validation, cancellation, frame isolation and self-recursion across
Bundle restoration. A stable control-flow release additionally needs executable
witnesses for:

- Generation → classification → generation, with model-selected tool calls inside
  each generation and runtime-selected transitions between them.
- A rejected completion retaining the work invocation and all its observations.
- Static self-recursion and mutual recursion without user-written address plumbing.
- Two concurrent executions of the same routine taking different branches without
  sharing candidates, counters, pending calls or return destinations.
- Restart at every pending call and transition boundary without duplicate effects.
- Compaction preserving control state even after explanatory text leaves the window.
- Cancellation during checking, unknown branch data, schema mismatches and exhausted
  bounds, with no successful return on these paths.

The necessary language features are determined by these behaviors. Names for new
syntax should follow their execution semantics, not precede them.
