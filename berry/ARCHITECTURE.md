# Berry architecture

This file is the implementation contract. The core is rebuilt from these laws,
not from former APIs or their names.

## 1. Machine boundary

Berry crosses these boundaries:

```text
source --compile--> RelocatableGraph --link(Memory)--> root ContextDescriptor
Memory + root --exportBundle--> Bundle
Bundle --import--> Memory + root
Memory + Bundle + HeadStorage --Machine.start--> computation
Memory + head --Processor.compile--> Context
Context + Model --generate--> Generation
head --Processor.state--> terminal | waiting(children) | ready(Compiled)
ready(Compiled) + Generation --Processor.step--> head
```

Compilation and linking happen before execution. The Processor never reads a source tree,
resolves a source symbol, parses a path, discovers an entry file, or applies a
source convention. The same Bundle is independent of the Model that later
executes it.

`seed/`, file names, directories, frontmatter, manifests, namespaces, tool
declarations, and entry-file conventions are possible source-language layers.
None of them is a Memory or Processor concept.

## 2. Address

An `Address` is exactly 32 bytes:

```text
Address = SHA-256(canonical Block bytes)
```

Its external spelling is exactly 64 lowercase hexadecimal digits. The text is
boundary notation, not a second address form. Addresses are compared by their
32 unsigned bytes.

## 3. Block

A Block is the sole unit written to Memory:

```text
Block = Data × finite-set(Address)
```

`Data` is an uninterpreted finite byte string. `edges` is a mathematical set:
it has no names, order, roles, or repeated members. Any such meaning belongs in
`Data` and may refer to an edge by its index in the canonical serialization.

The one canonical Block encoding is:

```text
u32be edge-count
edge addresses sorted by their 32-byte value
data bytes
```

Sorting is only the unique byte representation of a set. It does not give the
edges semantic order. A decoder rejects duplicates and any other order.

A Block is immutable. Its address is derived from its complete canonical
encoding and reverified on every read.

## 4. Memory and graph

Memory is a verified partial function:

```text
Memory : Address ⇀ Block
```

Its complete primitive interface is:

```text
append(data, edges) -> Address
get(address) -> Block | absent
```

Before a Block may stand, every member of its edge set must already stand.
Therefore the standing relation is a DAG by construction. Repeating an append
of the same value is idempotent. Memory never interprets `Data`, enumerates its
storage, resolves a name, or performs execution.

Physical persistence is the two-operation `ByteStorage` port `read/write`. Memory
does not choose or construct a storage adapter.

Memory may emit structured diagnostic observations for `get`, `append`, and
faults through an explicitly supplied observer. Observation creates no Block,
cannot change an Address, and is not another Memory operation or state channel.

Graph operations are derived solely from `get` and Block edges. The current
primitive derived operation is:

```text
closure(root) = the finite down-set reachable through edges
```

The returned target-before-referrer array is a deterministic traversal used for
exchange. The graph value itself is a set; traversal order adds no graph
semantics.

## 5. Bundle

A closure is a mathematical graph value. A `Bundle` is the canonical byte
form of one rooted closure. It is transport, not runtime state and not a
Block.

```text
Bundle = encode(root, closure(root))
```

The Bundle contains every closure Block exactly once in target-before-referrer
order. It is a nonempty sequence of byte-length followed by canonical Block
bytes; EOF terminates the sequence. The address of each Block is derived from
those bytes, and the root is derived as the final Block. Decode verifies standing order, uniqueness, full
reachability from that root, and the absence of trailing bytes. Blocks outside
the root closure are invalid. The calling operation already supplies the
format, so no count, magic, repeated address, root field, or version prefix
remains.

`exportBundle(memory, root)` produces those bytes. `importBundle(memory,
bundle)` appends the verified Blocks and returns `root`. Once imported, the
Processor receives only that address. There is no runtime Bundle object,
`Image` object, or image registry.

## 6. Compiler and linker

Source syntax is a frontend concern. A compiler erases that syntax into a
`RelocatableGraph`: named blocks of bytes whose dependencies are still source
symbols. The linker knows only those blocks, dependency symbols, and one root
symbol. Each relocatable Block contains byte parts, edge symbols, and optional
relocations that emit either the resolved 32-byte Address or its `u32be` index
in the canonical edge set. The linker writes dependencies before referrers and
erases every symbol. A symbolic dependency
cycle is rejected because a direct content-addressed cycle has no finite
construction under the standing-parent law.

The linker returns only the Address of the linked root. Its source name is
absent from Memory. `exportBundle` is the separate composition that serializes
its closure.

Berry's first source frontend reads Markdown definitions with exactly `name`,
`description`, `parameters`, and `tools` in YAML frontmatter and a text body.
The root name is supplied explicitly to the compiler. `tools` names direct
ContextDescriptor dependencies. Files and directories are merely source containers: no
file name or entry-file convention has runtime meaning. The compiler emits one
text Block and one ContextDescriptor Block per definition. Frontmatter, source locations,
and source symbols are erased. Another source grammar may compile to the same
RelocatableGraph; it does not require another linker.

## 7. Text

Memory does not know text Blocks. Where the Processor requires text, it decodes
the Block data as UTF-8. There is no embedded structure, type tag, magic, or
version prefix. Edges remain the Block's independent graph relation; source
linking merely writes their full hexadecimal spelling into the text where a
symbolic reference occurred.

Text is arbitrary textual data. It is not intrinsically code or executable.
`system` is only the role of an Address in Processor state. Any Block whose
data is valid UTF-8 can occupy that role. A Model consumes compiled Context and
produces a Generation outside the deterministic step; model identity is not
embedded in the text or origin record.

Binary data requires no second memory species. Its bytes are the `Data` of an
ordinary Block, normally a leaf. A media type is not a property of those bytes:
it belongs to the particular event that uses their Address. Thus the same
Block may be used under different interpretations without changing identity.

## 8. Context descriptor

A ContextDescriptor is not a Memory species. It is the Processor's contextual decoding
of an ordinary Block selected as an execution target:

```text
ContextDescriptor = ToolDefinition x system-edge x finite-set(tool ContextDescriptor Address)
ToolDefinition = { name, description, parameters }
```

ContextDescriptor data is `u32be system-edge-index` followed by the canonical JSON form
of its ToolDefinition. No tag, magic, or version is present: selection as an
execution target supplies the decoder. The indexed edge must stand as UTF-8
text. Every other
edge is an available tool ContextDescriptor. Their ToolDefinitions supply their names,
descriptions, and JSON Schemas. Direct tool names are unique and cannot equal
a Processor instruction name. There is no separate Program, Scope,
Environment, Namespace, Gate, function table, or named edge in Memory.

The program denoted by a root ContextDescriptor is exactly its graph closure. Sharing is
ordinary DAG sharing. Lexical visibility is the finite direct tool set of the
currently selected ContextDescriptor; a called descriptor sees only its own direct tools. Recursion
requires a dependency cycle and is therefore rejected by the linker.

## 9. Execution record

Processor state is itself appended as ordinary Blocks. Their data uses the
Processor event codec; their address dependencies use the same unnamed Block
edge set as every other value. Event fields that distinguish `predecessor`, `target`,
`request`, and other operands contain indices into that set. Those roles are
Processor semantics in data, never edge kinds in Memory.
Event data is its canonical record directly. Selection through an execution
line supplies the decoder, so events carry no magic or version prefix.

The event algebra is:

```text
origin(target, argument)
frame(request, slot)
selection(predecessor, head)
input(predecessor, content)
output(predecessor, items, finishReason)
result(predecessor, request, slot, value)
```

An invocation is exactly two standing graph values:

```text
Invocation = Target Address x Argument Address
```

The Address is held by an event edge and becomes visible to the callee without
copying or recursively expanding its graph. A native direct-tool JSON object is
first encoded canonically as an ordinary leaf Block; naming an existing visible
Block passes that same Address. The execution record therefore retains no
inline/reference provenance distinction. The same law applies to an origin
argument at machine start, except that origin is a host transition and therefore
has no calling Model whose visibility must be checked. There is no absent
argument in Processor semantics. A source frontend that exposes a zero-argument
entry supplies the Address of its ordinary unit value.

Input content and non-instruction output items use this algebra:

```text
text(value) | reference(address) | data(address, mediaType)
```

`reference` records an edge and exposes its Address as text. A Model may output
only a reference already visible in its compiled Context. A closed-call result
therefore transfers both reachability and addressability of that Block to its
caller without copying it. `data` projects the addressed Block's
bytes as a native model content part under a canonical lowercase IANA media
type. On outside input, and on binary Model output, Processor first appends the
bytes as a leaf and records only `data(address, mediaType)` in the event. The
event edge makes the bytes part of the execution closure. There is no Blob,
Attachment, Media Block, registry, URL, filename, or encoding in Memory.

There is no mutable event. A later fact is another Block whose `predecessor`
names the earlier head. Several successors of one head form a cactus stack
over the DAG.

Only the selected `head` is mutable outside Memory. All registers are a pure
fold of its predecessor line:

```text
Registers = { head, base, tag, frame? }
```

- `head` is the selected newest event.
- `base` is the exclusive lower bound of the projected event line.
- `tag` identifies the computation space, analogous to a processor ASID. At
  initial origin it names that space's origin event; closed-call frames inherit it.
- `frame`, when present, is its most recent closed-call frame. The current
  computation segment begins after `frame`, or after `tag` at the root.
  Selections and results in a shared ancestral prefix are history, never runnable
  work of the current computation.
- `target`, `base`, and `argument` of a frame are derived from the call at its
  request and slot; they are not repeated in the frame.

Machine start appends `origin(target=root, argument)`. Both operands must stand,
and the target must decode as a ContextDescriptor. Origin has no predecessor and is the zero of its line.
Its address becomes `head`, `base`, and `tag`, so the initial event window is
empty. The Model that produces the next Generation can be replaced without
changing the imported Bundle.

## 10. Context compilation and addressability

Before a Model step, the Processor deterministically compiles the selected line
into a context:

```text
request  = origin Address, or the exact frame request:slot
system   = rendered text at the current ContextDescriptor's system edge
argument = Address and, when its Block is canonical JSON, that derived JSON value
messages = input | output | result after base through head, compiled to model roles
tools    = load, store, call + direct tool definitions
```

The execution line is an event stream; the Model boundary is a message stream.
Compilation maps each event after `base` to exactly one message: input becomes
its user content, output becomes an assistant message with optional calls, and
result becomes a tool message. A call identifier is exactly `request:slot`; a
result's `value` is its sole returned Address and is never duplicated in its
content. These fields are the model message algebra, not provider identifiers.
Text and addressed data remain ordered content parts. Compilation reads the
addressed Block into a transient `{address, data, mediaType}` part; clients omit
the bytes and providers encode them in their native multimodal wire shape.
Base64, data URLs, image/audio/video/file discriminators, and previews exist
only in transports and adapters. A closed-call result projects the terminal
child output as the same ordered parts. A provider protocol that restricts tool
results to text may render data parts as `data ADDRESS MEDIA-TYPE`, but that
wire limitation does not erase them from Context or Memory.

Every generation carries the normalized provider finish reason `stop`, `tool`,
or `limit`, and the output event records it. `tool` requires at least one
instruction. `limit` records an incomplete call-free generation. A computation
is terminal exactly when its selected head is a `stop` output and its line has
no open frame. Thus `stop` while children remain is a recorded wait state, not
a return.

Context compilation is not Memory and creates no Blocks. Recompiling the same head
yields the same context.

For execution, `Processor.state(head)` folds the line once. It returns terminal,
waiting with the exact open `{frame, head}` children, or ready with the registers and one compiled
Context plus its transient direct-tool bindings. `Processor.step` consumes that
ready state and one Generation. The binding used to validate a Generation is
therefore the same binding that produced its Context; Machine does not repeat the
line fold or Context compilation around a Model call.

ContextDescriptor tools are a model projection, not another instruction family. A native
model call named for a direct tool lowers to the one canonical Processor
instruction `call(target=tool, base=head, argument=Address(canonical Json(args)))`. When history is
projected again, that canonical call is rendered under the direct tool name
whenever it has the local-call shape; otherwise it is rendered as raw `call`.
The transient name-to-Address binding is derived afresh from the current
ContextDescriptor and is never stored in Memory.

An Address is accepted from a Model only when its exact 64-hex spelling was
made visible in that context. There are no relative names, paths, aliases, or
implicit namespace lookup. A Block load renders its data and complete edge
set; those addresses become available for later instructions. The projection
does not recursively expand a closure. An edge of the system Block becomes
addressable only when its exact spelling occurs in the rendered system text;
an unprinted edge conveys no authority. ContextDescriptor and direct-tool Addresses are
not made addressable merely because their ToolDefinitions became model tools.
The visible set crosses the Model boundary as a canonically sorted frozen array,
so the Context used to validate a Generation cannot be widened by the Model.

## 11. Instructions

The closed Processor instruction set is:

```text
load(from)
store(data, edges)
call(target, argument, base? = head)
```

`load` observes exactly one visible Block. `store` appends lowercase
hexadecimal bytes with an explicit finite set of visible edges. Both operands
are mandatory, including the empty set. `call` accepts the direct visible
Address of a ContextDescriptor. An omitted base is `head`, selecting an empty child message window.
An explicit base is `head`, `base`, or a visible Address on the current primary
line. The argument is mandatory. A raw Model call supplies only the exact visible Address of an argument
Block. No instruction accepts a path, retains inline/reference provenance, or
infers an Address from a JSON string.

## 12. Closed call

Every `call` follows one mechanism:

1. The Model output records the request on the caller line.
2. The Processor appends a frame containing only the request and slot. Its
   predecessor, target, base, and argument are derived from that call.
3. A non-projected selection advances the caller line and names its selected
   child head. Its first value is the frame itself.
4. The frame Address is the initial child head. Folding it selects the child
   target, its ContextDescriptor system edge, and base while inheriting the caller's `tag`.
5. Every child advance appends another selection to the caller. A nested advance
   copies this path once per ancestor until the new child head is reachable from
   the selected root. Folding the caller segment retains only the latest selection
   for each request and slot.
6. A terminal child head becomes the result value matching the original
   request and slot, appended exactly once to the caller's current head as that
   child arrives. Slots identify calls but impose no join order. Context
   compilation reads the child's terminal output; the result does not copy it.
7. Every join advances the caller immediately even while sibling frames remain
   open. The next Model step waits until every call from that assistant output
   has a result, preserving the native assistant-tool message protocol. Only
   `stop` with no open frame terminates the caller.

Frame folding requires its request and slot to name a recorded call. Syntax
alone cannot open a frame.

## 13. Ownership

Memory owns immutable values and hash verification. Processor owns event
meaning, register derivation, context compilation, and transitions. Model
supplies one proposed generation to one step. Machine owns the selected head,
model scheduling, frame scheduling, and Bundle import. World owns outside input
serialization and cancellation. None may move linking, name resolution, or
source conventions into Processor.

Processor may likewise emit structured observations of registers, compiled context,
output, instruction results, fork, join, and faults through an explicitly
supplied observer. These observations are derived from transitions and never
participate in register restoration or execution semantics.

There are intentionally no compatibility aliases. New structure is admitted
only when it cannot be expressed as a finite composition of these laws.

## 14. Machine

`HeadStorage` is the sole mutable persistence port above Memory:

```text
read() -> Address | absent
compareExchange(expected, replacement) -> boolean
```

A fresh `Machine.start` requires a Bundle, imports it, and creates an origin from its derived
root. A restored start takes neither Bundle nor argument and verifies the
standing stored head. Every root input, step, child selection, and join replaces
the selected root with compare-and-swap. A stale owner cannot overwrite a newer
head. Each durable child selection makes all preceding work in that child
recoverable solely from the root head; no task journal or mutable child registry
exists.

Machine chooses a Model for every step from the derived ContextDescriptor target and
registers. The choice is scheduling state, not an instruction, register,
Block, or Bundle field. A closed call inherits `tag`, while the scheduler
remains free to execute its frame with another Model. A host capability may
therefore be a Model selected for one exact ContextDescriptor Address: it enters through
the same call, frame, terminal output, and join laws as an LLM-driven target.

Machine drives open frames concurrently. Each child is joined when it reaches
terminal `stop`, so arrival order is recorded and observers see every new head.
The caller's next Model step occurs after all calls in the assistant output are
resolved: Chat Completions requires one tool result for every tool call before
another assistant message. A provider `stop` cannot terminate a caller while
an open frame remains. A run has an explicit positive step bound and optional
caller cancellation. One Machine admits only one run at a time.

Provider chat protocols do not define Processor history. The Processor compiles
its event line to model messages; a provider adapter forwards those messages
and offers the three current instructions as native provider tools. Assistant
calls and tool results remain native calls and tool messages in provider
history; the adapter only relocates their deterministic `request:slot`
identifier into the provider's identifier spelling.

The vendor OpenAI SDK owns the Chat Completions transport, timeout, cancellation,
standard error decoding, and retries. The shared OpenAI-compatible codec only
maps the common provider message and completion values. OpenAI and OpenRouter
are separate Model adapters. Endpoint parameters, router host selection, schema
completion, HTTP-200 embedded-error handling, and an empty-history carrier
belong to the adapter whose provider requires them; no provider quirk enters
Processor or the common message algebra.

## 15. World

World is the single outside door around a started Machine. It commits operator
`input` only after a superseded generation has drained, serializes competing
inputs, and owns the active cancellation signal. `resume` drives standing open
work without fabricating an input event.

World may expose read-only context, Block, Bundle, head, and activity
projections. It does not interpret Block data, mutate registers, choose Models,
link source symbols, or maintain a second head. Host capabilities such as a
Computer remain explicit graph-blind ports. Computer has exactly one launch
operation over stable `request`, `command`, optional `cwd`, and optional `environment`; the
returned process exposes only output events and `stop`. A capability enters
execution only as a Model explicitly selected for one exact ContextDescriptor Address. It
receives the frame Context and returns a Generation; Processor records the
ordinary closed call and knows neither the capability nor another instruction
family.

For a closed call, `request` is exactly the canonical `request-address:slot`
already used by its tool message. Replaying a frame therefore supplies the same
identifier to an external effect. Delivery across a crash is at least once;
idempotency follows when the Computer implementation or the addressed external
system honors equal requests as one effect. Berry cannot manufacture exactly-once
semantics for an arbitrary outside system that does not accept such an identity.

## 16. Transport

Server is a stateless transport over World. Its complete current read surface
is the selected head and activity, the exact compiled Context, one Block by
Address in structured or raw-byte form, and the Bundle rooted at the selected
head. Its write surface is operator input, resume, interrupt, and optional
model selection. Address text and input base64 are parsed only at this
boundary. WebSocket notifications are wakeups for head or activity changes;
they are never another state channel. Requests admit absent origins, loopback,
`file:`, the exact privileged Desktop origin `berry://app`, and explicitly
configured origins; no other `berry:` authority is admitted.

The public wire contains plain JSON and imports no runtime type. It exposes no
source symbols, paths, namespace, payload type, process registry, or mutable
copy of a register.
