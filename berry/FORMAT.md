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
`model`, which names its class. Its remaining text is the model's instructions.
One file may contain several definitions. A subsequent top-level `---` followed
by `model:` starts another definition; fenced examples remain literal text.
CRLF and LF are equivalent. One terminal newline belongs to the source container.

```markdown
---
model: generation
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
| `model` | Required model class, alone or as a mapping with an optional catalog role and the class's parameters; provider credentials and transport stay outside source. |
| `name` | Required callable name, 1–64 ASCII letters, digits, `_` or `-`. |
| `description` | Required nonempty description of when to call the routine. |
| `parameters` | Input object JSON Schema. Omission means an empty-object argument with no additional properties. |
| `returns` | Optional JSON Schema for the returned value. Omission permits free-form output. |
| `tools` | Optional direct callable dependencies, including world tools offered by the host. Omission means an empty list. |
| `effects: memory` | Restricts execution to Memory operations, including addressed calls and subsequently loaded interfaces. |
| `effects: none` | Forbids model and continuation calls, including Memory operations; input and return remain recorded and validated. |
| `wait: true` | Makes the caller wait for this invocation; new input can release the wait. Other calls are asynchronous. |
| `session: true` | Opens an independent session when invoked. |
| `on_stop` | Optional declared continuation after the model produces a complete result. |
| `questions` | Required classifier question definitions; forbidden for other model classes. |

Unknown fields and explicit invalid values are errors. There are no aliases for
these fields. Writing an omitted field's default adds no behavior.

The model classes are `generation`, `live` and `classifier`. `model: generation` is
the class alone, the short way to write `model: {class: generation}`; a routine that
names a `role` or a parameter writes the mapping, which names its `class` itself. Only
a string is a class. The shorthand is source syntax: a compiled descriptor holds the
mapping, whichever way it was written. `role` defaults to
the class name and selects a host catalog binding. Generation admits
`modalities`, `effort` and `window`; live admits `voice`. `modalities` names what
the row must read and write, spelled as a catalog row spells its own (`{input:
[text, image], output: [text]}`): the role's row runs the routine when it covers
them, else the first generation row in catalog order that does, and with none the
routine is withheld. Classifiers declare questions. Their inference protocol has no native tool calls;
their declared continuations can invoke routines and tools like any other continuation. `session: true` is independent of the model protocol.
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
candidate receives a concrete field error and the expected schema in the same
invocation, which can generate a corrected candidate within its execution bounds.
Validation proves structure, not truth, task completion, or artifact correctness.
Catalog `structured_output: true` enables the provider's native JSON Schema mode
when `returns` is present; omission means false. Responses uses `text.format`;
Messages uses `output_config.format`. The schema is sent unchanged, and unsupported
native schemas fail explicitly rather than changing the routine's contract.
Without native support, schema instructions and runtime validation still apply.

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

The runtime supports addressed recursion and declarative pipelines. The source
linker still rejects cyclic descriptor dependencies; static mutual recursion
requires a separate linking design and is not implied by the execution loop.

A routine starts with its declared model. Without `on_stop`, its complete result
returns through the invocation. With `on_stop`, the runtime freezes the stop
snapshot and evaluates the continuation before returning. Every routine still
has a model; there is no second entrypoint or list of named instruction nodes.

```yaml
on_stop:
  if:
    call: ./completion.md
    args:
      request: json($argument.data()).request
      returned: json($($head.edges[json($head.data()).content]).data())
      history: history(head)
  matches:
    type: object
    required: [complete]
    properties:
      complete: {const: true}
  then:
    return: $($head.edges[json($head.data()).content])
  else: {resume: true}
```

Here the called routine accepts the three explicitly mapped parameters and
returns an object with `complete`. The task seed uses its classifier's declared
probability fields and thresholds instead.

A continuation has exactly one of three forms:

| Form | Behavior |
| --- | --- |
| `if, matches, then, else` | Evaluate a value, validate it against the supported JSON Schema, and execute the selected branch. |
| `return` | Return the expression's value through this invocation. |
| `resume: true` | Resume the same model invocation with its history and call receipts. |

A call is an expression whose value is its result. The following pipeline
passes execution history to review and its result to publish:

```yaml
on_stop:
  return:
    call: ./publish.md
    args:
      call: ./review.md
      args:
        history: history(head)
```

Dependencies determine execution order: the inner call settles before the outer
call starts. Reusing a target at two expression positions makes two calls.
Targets use the same relative-path and unique-name rules as model tools. A target
bound by `on_stop` is not automatically offered to the model. Declared calls use
the ordinary invocation mechanism, including the independent launch receipt of
a `session: true` target. They introduce no separate call stack or scheduler.
For such an independent call, the immediate result is the launch receipt.
After that session's own continuation finishes, its final Content is delivered
once as input to its initiating session's current head and wakes its model.
A nested call instead joins its final result directly to the waiting expression.
UI requests use the same invocation path as model requests.

In expression positions, an unquoted YAML string is an expression. Quoted and
block strings are literal data. Map keys, call targets and JSON Schemas are not
expressions. Numeric, Boolean and null values remain ordinary YAML values.

```yaml
args:
  at: head
  block: $head
  data: $head.data()
  edges: $head.edges
  record: json($head.data())
  literal: "head"
  literal_read: "$head"
```

The address language has these operations:

| Expression | Value |
| --- | --- |
| `head` | The register's address, without reading the block. |
| `$head` | The physical Block returned by Memory.get at that address. |
| `$head.edges` | The Block's existing array of edge addresses. |
| `$head.data()` | Its data bytes; `bytes()` includes the physical header and edges. |
| `$head.address` / `$head.dataSize` | Its existing address and data-size getters. |
| `json($head.data())` | Explicitly decode the data bytes as JSON. |
| `json($argument.data())["a/b"]` | An own field of the decoded argument. |
| `$($head.edges[0])` | Dereference an address selected from the edge array. |
| `history(head)` | Read the current invocation's inclusive predecessor range. |
| `history(start, end)` | Read an explicit inclusive range between two address expressions. |

The syntax is Berry's address language, not CEL, JSONPath or JavaScript.
It has no string interpolation, implicit address reads, arithmetic or external
function calls. Unknown names and missing own fields are errors; prototype
properties and array pseudo-properties are unavailable. Expressions are limited
to 8192 characters and 64 levels. Data obtained by reading a block or settling
a call is never evaluated as source.

Registers are `head`, `base`, `sessid`, and optional `frame` and `context`.
The original invocation supplies the derived address `argument`. There is no
`value`, `output` or `result` register. All these addresses are frozen for one
execution of `on_stop`; nested calls do not replace them with their registers.

A physical Memory block contains bytes and a canonical edge table. Dereference
does not interpret it as an Event, Content, ContextDescriptor or JSON value.
Only the Block's existing members are exposed. `json()` explicitly decodes bytes
or JSON text and fails on invalid input. Decoded JSON supports own-field and
array selection; it does not resolve numeric edge indices automatically.

For example, an output event's JSON `content` field is an index in that event
Block's `edges`. Its Content Block is therefore:

```text
$($head.edges[json($head.data()).content])
```

The Content data is a JSON array of parts. A text part stores its `text` inline;
a data part's `data` field indexes the Content Block's edges. These are fields
of the stored JSON, not additional properties of Block. There is no
`$head.contentAddress` or `$head.items`.

At a JSON argument boundary a Block is represented as
`{data: number[], edges: string[]}`, preserving its data bytes and edge addresses.
Byte arrays become arrays of numbers. This transport representation does not
change the immutable Block or decode its contents. Pass the address alone when
the callee should receive a reference.

Use YAML block mappings for expressions containing brackets: YAML flow mappings
also use brackets as syntax. Quoting an expression would make it literal data.

The compiler preserves the quoted/unquoted distinction with internal `$expr`
nodes; source use of that key is rejected. Calls retain the same `call` key
in source and in the linked continuation.
`{call: target, args: value}` invokes a routine or
connected tool and evaluates to its result. `{$literal: value}` preserves an
entire JSON value without evaluating or linking anything inside it. It is only
needed for literal objects containing reserved `call` or dollar-prefixed keys; ordinary
literal text uses YAML quotes. Arrays and other objects are argument templates.

History defaults to the current invocation's `frame` or `origin`, includes both
endpoints, and returns events in chronological order. An explicit start must
lie on that same predecessor line. `base` is a movable context-window boundary
and is never substituted for the start of the invocation. The range is not a
graph closure: child execution, descriptors, media and other referenced blocks
are not recursively traversed.

History preserves event kinds, addresses, source/wake attribution, model content,
model-call arguments and result payloads. JSON data parts are decoded; other
media remains addressed. Arguments of machine-generated invocations remain
addresses: they can contain snapshots of this same history and must not be
recursively copied into every subsequent snapshot. This applies to all
deterministic calls, without recognizing classifier or summary names.
Operational observations likewise keep their value addresses. Arbitrary binary
tool results keep their addresses and media types rather than being decoded as text.
The existing inspection block/byte bounds apply. Exceeding them fails the read;
there is no silently clipped history or successful partial check.

Call results use the existing invocation result contract: text stays text,
including `true` or `42`; results governed by `returns` or classifier questions
are decoded as JSON. A single JSON data part is JSON; mixed Content preserves
addressed media. Forwarding a call result retains its original Content envelope.
A Block-valued `return` must be a valid Content Block and forwards that existing
content. An arbitrary Event Block is not an answer. Other return expressions
produce ordinary JSON or text. None of these rules changes what `$address` reads.

`returns` is the invocation's output schema, not a return destination. It
validates the model candidate before `on_stop` and the final returned value.
Invalid model output produces precise errors and the expected schema for
regeneration within the same invocation. Each deterministic call validates its
evaluated arguments against the callee's `parameters` before invoking it.
Schemas need not be identical: the callee may accept a broader value set.
This is deterministic validation of the actual value, not a compile-time proof
of inclusion between arbitrary JSON Schemas. Invalid declaration mappings fail;
repeating an already conforming model cannot fix them.

An invocation argument reaches the model whole, with its references unchanged.
History preview limits do not truncate this operand after validation. Provider
request limits remain explicit failures.

Arguments, stop snapshots, pending calls, receipts and continuation positions
stand in Memory. Compaction changes the model window, not the continuation.
Restart consumes settled receipts without repeating calls. Unsettled connected
handlers follow the ordinary recovery law; external effects still require
idempotency at their adapter boundary. Outside input arriving after the candidate
forces the model to resume before return. A call receipt is feedback in the
existing context; it does not replace the argument or fabricate user input.
Cancellation, unavailable callees and exhausted budgets never certify completion.

The previous `flow` graph, call statements with `then`, data `$ref`, `$register`,
`$read`, `$select`, `$history`, the derived `value` name and older control-event
encoding are not compatibility formats. Sources and
pending executions using them must be migrated before adoption of this format.
