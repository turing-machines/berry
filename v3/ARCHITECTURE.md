# Berry v3 — Architecture

Status: implementation contract.

Berry is a language machine. Its native compute pass is an LLM generation.
Immutable blocks are its memory. A computer is an external environment Berry
accesses through a port.

The architecture is deliberately small. Anything expressible through blocks,
blobs, refs, bindings and heads stays above the core. `tool_call` is a message
role, not a sixth primitive.

## 1. Machine model

The core has five primitives:

```text
Block      immutable addressed record
Blob       immutable addressed bytes
Ref        durable name pointing to a block
Binding    trajectory-local key holding a value and/or block address
Head       named cursor at the end of a trajectory
```

A **trajectory** is the first-parent path ending at a head. It is a graph
property, not a mutable object.

There is no core type for agent, multi-agent, tool implementation, memory,
compaction, task, workflow, planner or skill. These are arrangements of the
five primitives.

## 2. The printer view

The printer analogy is useful if its limits are explicit. Every Head is an
LLM-driven cursor.

```text
Core + ACI                  firmware and job interpreter
BindingView                 per-Head binding environment
LlmContext                  one fully assembled print job
Machine                     spooler and job controller
Head.inputQueue             per-Head input FIFO
LLM call                    one printing pass
generated tokens            characters being printed
committed block             one immutable page
Step boundary               carriage return for the next pass
Head                        the active print head at the trajectory tip
```

Berry prints blocks. A block is the atomic page of machine history. A
`message` block has one canonical role: `system`, `user`, `assistant`,
`tool_call` or `tool_result`. A `blob` block addresses immutable bytes. One LLM
pass may emit one `assistant` block and zero or more `tool_call` blocks; Machine
then appends their `tool_result` blocks. A whole Step may therefore print
several pages while every page remains one block. `Page` is an analogy only;
there is no Page type beside Block.

In printer terminology the host submits a print job, commonly expressed in a
page-description language such as PostScript, PCL or PDF. Berry is closest to a
programmable PostScript printer, with one important boundary: Core, ACI and
systool semantics are the shared firmware. Steps on a Head may append binding
updates that change its next BindingView, but cannot change the machine
contract.
Several Heads are independent virtual print contexts over the same machine,
not separate copies of the firmware.

The head never moves backwards. Berry is append-only:

- each successful settlement advances its Head;
- a fork creates another head at an existing block;
- both heads then advance independently;
- a merge block advances its own first-parent head and attaches another
  trajectory through an additional parent;
- reading older blocks moves the observation window, never the head.

A merge therefore works like attaching a page produced under another print
head to the common document. It does not copy or rewrite that page. The merge
block names the other head's tip as an additional parent; that tip commits to
the whole attached trajectory fragment through its own parents. The other
head remains unchanged.

The carriage return is therefore logical, not physical. Each LLM call rebuilds
context and begins a new pass, but history remains where it was.

`Head` is the write cursor. `Window` is the read aperture. The aperture may
look backward over older blocks while the write cursor continues forward.
Conflating them would turn a context change into a history mutation.

Prefix is the standing prompt for the next stochastic pass, not executable
machine authority. Tool calls are a separate structural control channel, not
special ink parsed back out of generated text. Plain generated text remains inert
until an explicit structural act gives it a role.

Tokens and media chunks are transient while streaming. The durable unit is a
settled block. An interrupted generation produces no `assistant` block; output
already emitted to an external device is recorded by that device path, never
silently promoted into a finished model response.

## 3. Blocks and graph

```ts
type Opaque<T, Name extends string> = T & { readonly __type: Name }
type BlockId = Opaque<string, "BlockId">
type BlobId = Opaque<string, "BlobId">
type RefName = Opaque<string, "RefName">
type HeadName = Opaque<string, "HeadName">
type ToolName = Opaque<string, "ToolName">
type BindingKey = Opaque<string, "BindingKey">
type BlockType = Opaque<string, "BlockType">
type ProcessId = Opaque<string, "ProcessId">
type Bytes = Uint8Array

type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | Readonly<{ [key: string]: JsonValue }>

type Provenance = Readonly<{
  kind: string
  data: JsonValue
}>

type Block = Readonly<{
  id: BlockId
  type: BlockType
  payload: JsonValue
  provenance: Provenance
  parents: readonly BlockId[]
}>

type MessagePart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "json"; value: JsonValue }>
  | Readonly<{ kind: "block"; block: BlockId }>

type ContentMessage = Readonly<{
  role: "system" | "user" | "assistant"
  parts: readonly MessagePart[]
}>

type ToolTargets = Readonly<{ [field: string]: BlockId }>

type ToolCall =
  | Readonly<{
      role: "tool_call"
      tool: ToolName
      input: JsonValue
      targets: ToolTargets
    }>
  | Readonly<{
      role: "tool_call"
      tool: ToolName
      input: JsonValue
      targets: null
      fault: Fault
    }>

type ToolStatus = "ok" | "fault" | "cancelled" | "indeterminate"

type OkResult = Readonly<{
  role: "tool_result"
  call: BlockId
  status: "ok"
}>

type Fault = Readonly<{
  code: string
  detail?: JsonValue
}>

type FailedResult = Readonly<{
  role: "tool_result"
  call: BlockId
  status: Exclude<ToolStatus, "ok">
  fault: Fault
  parts?: readonly MessagePart[]
}>

type ToolResult = OkResult | FailedResult

type Message =
  | ContentMessage
  | ToolCall
  | ToolResult

type BlobRecord = Readonly<{
  blob: BlobId
  mediaType: string
  size: number
}>

type ProcessRecord =
  | Readonly<{
      process: ProcessId
      event: "stdout" | "stderr"
      part: MessagePart
    }>
  | Readonly<{
      process: ProcessId
      event: "exit"
      code: number | null
      signal: string | null
    }>
  | Readonly<{
      process: ProcessId
      event: "lost"
    }>
```

`BlockId` and `BlobId` are hashes. Their canonical text form is
`sha256:<64 lowercase hex>` — the digest notation models already hold as a
prior, with nothing beside the hex that reads as strippable decoration. The
block/blob domain split and the codec version live in the hashed preimage's
domain tags, never in the text, so one digest can never denote both a block
and a blob; the field carrying a digest defines its role — a `parents` entry
or `targets` value is a block address, `BlobRecord.blob` is a blob key.
An arbitrary string is still not an ID: only the canonical codec creates
them, parsing validates the digest encoding, and store admission recomputes
the hash from canonical bytes. Readers of model-authored addresses
additionally accept a bare 64-hex digest by restoring the `sha256:` tag.
A carrier that repeats a word beside the digest is forbidden by witness: the
earlier `block:v1:` form collided with the address field name `block`, and
models predictably stripped the "redundant" tag.

`Bytes` is a transient boundary carrier, not permission to share a mutable
`Uint8Array`. Every port either transfers exclusive ownership or copies before
retaining; reads return a fresh copy or an immutable view. No stored BlobId may
observe later mutation through an aliased buffer.

`RefName`, `HeadName`, `ToolName` and `BindingKey` are also opaque in
implementation. Conversion from strings occurs only in validating boundary
constructors; casts between identity domains are forbidden. A Block caller
never supplies `id` independently: the canonical Block constructor computes
it. The co-located `Block.id` is a verified derived value, not a second source
of truth.
The canonical JSON codec accepts only finite numbers and defines one number
encoding and one object-key order; host-language iteration never affects an ID.
`BlobRecord.size` is likewise a verified projection of the immutable byte
length, retained so descriptors do not fetch the blob. BlobStore bytes remain
the source of truth; admission rejects a mismatched size.

`provenance` is assigned at the Machine admission boundary for a new block,
preserved on import and never taken directly from an LLM payload. A message
role describes the record and its default Window placement; provenance records
the production path admitted with that record. They are not the same field.
Provenance tags never resolve addresses or grant authority. A Merkle hash
proves record integrity, not the real-world identity behind its provenance;
authentication or signatures are separate envelopes.

Core validates only the canonical `{ kind, data }` envelope. Machine and
adapter boundary constructors define known kinds such as `machine`, `llm`,
`process` and `adapter`; unknown kinds remain transportable metadata.
This keeps Block independent of LLM and Computer types.

Initial `BlockType` values are `message`, `blob` and `process`. The set is open;
custom canonical strings remain valid block types.

Their meanings are minimal:

| Type | Meaning |
|---|---|
| `message` | A canonical system, user, assistant, tool-call or tool-result record |
| `blob` | BlobId and metadata for immutable bytes in BlobStore |
| `process` | A stdout, stderr, exit or lost record from Computer |

`Block.type` selects the payload family and codec. `payload.role` exists only
inside `message` and selects its LLM semantics. These fields do not encode the
same fact: removing `type` would force blob, process and custom records into
fake message roles; removing `role` would erase canonical dialogue and tool
order.
Process records have no message role. Machine wraps one in a `user` message
only when it enters a Head input queue.

`tool_call` and `tool_result` are stored canonical roles, not names copied from
one provider API. ACI preserves those roles; each LLM adapter translates them
to its provider's wire representation.

ACI decodes model output and Machine creates `ToolCall` during admission. It
resolves every graph input required by the selected contract. `targets` uses
exact field names such as `at`, `input`, `implementation` or `tip`; a contract
with no pinned graph input requires an empty object. The input remains the
requested value, while each entry contains one BlockId observed in the
StepView. Machine, never the model or provider adapter, supplies this field.

ACI renders only `tool` and `input` back to an LLM provider. `targets` is
machine execution metadata, never an added tool argument or provider call ID.

An admitted call has the exact complete target shape required by its contract;
partial targets are forbidden. A syntactically decodable call whose tool,
input, authority or target cannot be admitted commits with `targets: null` and
the exact admission `fault`. An empty map is valid only for an admitted contract
that requires no graph target. Dispatch and recovery derive the terminal result
from that immutable fault; they never replace it with a generic error. A later
binding or capability change can never make the rejected call executable.

Boundary faults are corrective machine output. When the failure concerns a
structured value, `detail` identifies the invalid path, the expected shape and,
when safe, the observed shape. Codes remain stable for policy while details
make the next LLM pass actionable. A fault never includes a composition secret.

Known-payload admission also validates immutable cross-record claims. A
`tool_result.call` must name a `tool_call` on its first-parent path, and no
earlier result for that call may occur on the same path. A `process` block must
name an admitted `tool_call` as its first parent and its ProcessId must decode
to that call. Whether the call had local Computer authority and whether its
pinned target projects as a program are Machine and ACI facts, not portable
graph facts. Imported process records remain inert evidence. Thus storage
cannot turn a generic addressed call into Computer history merely because it
points at program-shaped content.

Calls from one output are prepared in emission order. Valid `sys_ref` calls
extend a speculative Ref overlay used only to resolve later calls. An admitted
`sys_run` likewise reserves its deterministic HeadName as an open predicted
Head, so a later `sys_send` can be admitted in the same output. Neither overlay
performs the operation: no Ref or Head changes before all admitted call blocks
commit, and the real result must match the prediction. If an earlier barrier
does not settle successfully, dependent later calls are terminalized without
execution.
Every target is attached in canonical field order. Recovery and dispatch use
these pins and never re-resolve a movable Ref from newer state.

`OkResult` is the common success header. It becomes terminal only with the exact
extension required by the resolved call contract. A successful user tool has
the exact `parts` field. A successful systool has the exact field defined by its
resolved `SystoolContract`. Non-success variants carry a structured fault but
no state postcondition. Their optional parts are diagnostics, not evidence that
an effect completed. Every `MessagePart.block` in a result follows the same
pin-and-parent law as any other message part. Core validates the common header;
Machine validates the operation-specific extension against the resolved call
contract.

Successful systools put the exact postcondition field from Section 10 directly
in their `tool_result`. There is no generic `effect`, `change`, `fact` or
`receipt` envelope. Fault,
cancellation and indeterminate variants carry no state postcondition. The
referenced `tool_call` is the sole source of the tool name and requested input.

Thus a Ref update has exactly two blocks on the calling trajectory:

```text
... -> tool_call(sys_ref) -> ... -> tool_result { status: "ok", ref: ... }
```

There is no third Ref block. The ellipsis may contain other calls from the same
model output; it contains no additional representation of this Ref update.
`sys_bind` has the same two-block shape with an exact `binding` field. An
`assistant` block exists beside them only when the LLM actually emitted
assistant content; it is content, not another copy of the operation.

Graph laws:

1. A root has no parents. A block appended to a Head has the previous tip at
   `parents[0]`. A `process` block has its launching `tool_call` there.
2. `parents[1..]` contain operation-required attachments and payload
   references. They never change inherited bindings.
3. Ordered parents are distinct; the same BlockId never appears twice.
4. Every parent already exists in the StepView or earlier in the same
   topologically ordered commit. Self, forward and missing parents are invalid.
5. BlockId is the hash of one canonical encoding of the block domain tag,
   codec version, type, payload, provenance and ordered parents. BlobId hashes
   the blob domain tag, codec version and bytes.
6. The same canonical codec performs validation, hashing, size admission,
   storage, import and export. Its version defines the maximum encoded block
   size; larger payloads belong in BlobStore. There is no second serializer.
7. Stored blocks and blobs are immutable.
8. Binary bytes are stored in BlobStore; `blob` blocks contain their BlobId and
   metadata.
9. The generic envelope accepts any canonical BlockType and JSON payload.
   Initial codecs interpret only `message`, `blob` and `process`; unknown types
   are transportable but inert.

Machine sets the primary parent required by law 1, then constructs the remaining
parents deterministically. Operation-required attachments, such as an LLM
callee tip, come first in contract order. Referenced BlockIds follow payload
codec order. The constructor skips only exact duplicate IDs; it performs no
reachability search or transitive minimization. Store admission validates the
resulting parent list but never rewrites it; unknown block types carry their
declared parents unchanged.

`MessagePart.kind` distinguishes inline text, inline JSON and one pinned block
reference. It never repeats the referenced block's type. A `block` part may
therefore point to a message, blob or custom block; the target's `Block.type`
controls its projection. The target is attached as an additional parent in
payload order unless the same ID is already a parent. Stored parts never contain
a movable Ref or an unresolved BlockAddress.

Modality is data, not a message role or part kind. Images, audio, video and
files are bytes in BlobStore, described by a `blob` block with media type and
size, and referenced through a `block` part. The same blob may
therefore appear as user input, assistant output or tool result. New media
types require adapter support, not new Core entities or systools.

BlobId identifies bytes only; it has no intrinsic media type. Two immutable
`blob` blocks may intentionally describe the same BlobId with different media
types, while size admission must agree with the same byte source of truth. ACI
uses the selected descriptor block and never a BlobId-global metadata table.

RecordStore preserves logical commit order independently of its physical
layout. `Block.parents` form the DAG, and a first-parent path ending at a Head
is a Trajectory. A merge advances one Head with another trajectory tip as an
operation-required additional parent. Content-reference parents are not
merges, and `merge` is not a block type.

### Storage boundary

Core defines the immutable values and laws but depends on no storage technology.
The machine persists block records, current Refs and current Head state through
one `RecordStore` port. They are not split into independently committed stores:
appending blocks and changing affected Refs and Heads must be one atomic commit.

```ts
type RecordCommit = Readonly<{
  blocks: readonly Block[]
  applyRefs: readonly BlockId[]
  headChanges: readonly HeadChange[]
}>

interface RecordStore {
  snapshot(): Promise<RecordSnapshot>
  getBlock(at: RecordSnapshot, id: BlockId): Promise<Block | undefined>
  getRef(at: RecordSnapshot, name: RefName): Promise<RefState | undefined>
  getHead(at: RecordSnapshot, name: HeadName): Promise<HeadState | undefined>
  listHeads(at: RecordSnapshot): AsyncIterable<HeadState>
  commit(change: RecordCommit): Promise<void>
}

interface BlobStore {
  put(bytes: Bytes): Promise<BlobId>
  get(id: BlobId): Promise<Bytes | undefined>
}
```

`listHeads(snapshot)` yields the captured HeadStates in canonical HeadName byte
order. It exists for boot and recovery; Step scheduling does not rescan the
store.

`RecordSnapshot` identifies one logical commit boundary and is the base of a
StepView. Only facts causally committed by that Step extend the view; unrelated
blocks, Refs and Heads that commit later are not accidentally visible to it.
`RecordSnapshot` and `HeadChange` contain no paths, file handles, SQL
transactions or adapter-specific errors. Head changes have operation-specific
preconditions:
advancement compares the tip and epoch, while input enqueue appends to the
queue without invalidating a running Step. A conflicting commit fails without
partially appending blocks or changing any Ref or Head.

Storage laws:

1. Block append, Ref changes and Head changes succeed or fail together.
2. One commit contains at most one applied `tool_result.ref` per decoded name
   and one composed HeadChange per Head, so intra-commit mutation order is
   never implicit.
3. A repeated BlockId or BlobId is accepted only for identical canonical
   bytes; a mismatch is a collision fault. Re-admitting an identical BlockId is
   idempotent and creates no second committed occurrence. Stores retain and
   return no mutable byte aliases.
4. A snapshot exposes one complete commit boundary.
5. RecordStore preserves commit order and block order inside each commit.
6. Current Refs are rebuilt from the ordered successful `tool_result` BlockIds
   explicitly listed in `applyRefs`, not from every stored result. Importing
   blocks alone never mutates local Refs.
7. Every `applyRefs` entry must name a valid `tool_result` with status `ok` and
   an exact `ref` field whose referenced call satisfies the `sys_ref` contract.
   That field is the sole source of the applied name and target and must match
   the call's pins.
8. An applied result ID occurs at most once in the local application sequence;
   a new assignment has a new call and result ID.
9. A Head-create change is explicit local state. Imported blocks alone cannot
   create a Head or schedule work.
10. Derived indexes are rebuildable from canonical records and applied changes.
11. Machine commits a `blob` block only after BlobStore durably accepts bytes
   whose ID and length match its payload. The BlobStore write precedes the
   RecordStore commit, so failure can leave only a harmless unreferenced blob,
   never a newly committed dangling one.
12. Adapter failures become common storage faults at the port boundary.

The first adapters are `FileRecords` and `FileBlobs`. Their append log,
locking, recovery and atomic replacement strategy are private details. A
future `DatabaseRecords` and `DatabaseBlobs` implement the corresponding ports
and must pass the same contract suites; no Machine or Core code changes with
them.

Copying blocks and blobs preserves their IDs and DAG. Creating local Refs and
Heads that expose or run the copied graph is a separate explicit commit; an
import never starts work, moves a local cursor or grants capabilities. No
Transfer entity is required for this rule.

`RecordStore` has no delete operation. Cryptographic erasure is not part of the
initial store contract. If admitted later, `shred` destroys external
decryption material rather than mutating records; its read result must be
distinct from missing. Clearing a Binding, moving a Ref and closing a Head are
not erasure, and no adapter may report them as erasure.

## 4. Heads

A head is the minimal cursor state:

```ts
type HeadState = Readonly<{
  name: HeadName
  tip: BlockId
  epoch: number
  status: "open" | "closed"
  inputQueue: readonly BlockId[]
}>
```

`HeadState` is the persisted value. The `Head` aggregate defines its valid
state transitions; RecordStore remains the durable source of truth.
`epoch` is a non-negative safe integer; a transition faults before overflow.
Advancement is compare-and-set:

```text
advance(head, expectedTip, expectedEpoch, nextTip, dequeueCount)
```

If the expected tip or epoch no longer matches, the commit does not partially
apply. Advancement removes only the captured input-queue prefix; inputs that
arrived later remain queued.

Input arriving while an LLM call is running is stored in the Head's
`inputQueue`. It does not move the captured tip or change `epoch`. After
the Step settles, queued inputs cause scheduling of the next Step in
RecordStore commit order.

One Machine instance runs at most one Step per Head at a time. The persisted
tip-and-epoch compare-and-set remains the correctness fence across competing
Machine instances, recovery and late adapter completion; the runtime scheduler
is only the local efficiency guard.

`inputQueue` is a durable FIFO of inputs waiting to be landed on the Head's
trajectory. A buffer, ring or database queue is an adapter implementation
detail. Higher-level messaging protocols can be built over the queue but are
not machine primitives.

Enqueue accepts a block visible in the commit snapshot or created in that same
commit. A Head can therefore never persist a dangling queued input.

Forking creates a new head at an existing block. Closing a head prevents
further advancement but never removes its trajectory. Every close increments
`epoch`, sets status to `closed` and appends terminal `tool_result` blocks for
unfinished committed `tool_call` blocks atomically.
When the closing operation is a `sys_close` invoked on that same Head, its own
successful result commits in the closing transaction and only the other
unfinished calls are terminalized.
Late work then fails its epoch or status precondition. Queued inputs remain
readable in a closed HeadState but are never processed implicitly. A Head with
an active persistent ProcessSession cannot close; its processes must stop
first.
Head names are durable identities: creating an already used name faults, even
if that Head is closed. A Ref is the movable naming primitive; a Head is not.

Every Head is an LLM cursor. Machine advances it while settling LLM inputs,
outputs, tool results or closure. Computer execution uses ProcessSession and
never creates or advances a Head directly; persistent output only enters its
FIFO.

### Head IPC

`send` is Berry's inter-process communication atom:

```text
send(from: HeadName, to: HeadName, address: BlockAddress)
```

It resolves a BlockAddress once, enqueues the resulting BlockId on the target
and never copies the block. Sending the same block twice creates two queue
entries intentionally. A closed target returns a fault and inputs are never
silently dropped. Storage exhaustion is a storage fault, not a hidden
queue-capacity policy.

The Head mutation is `enqueue(head, block)`. `sys_send` is its
LLM-facing entry for an explicit Head-to-Head transfer. External input
adapters may enqueue through Machine directly and do not synthesize a systool
call.

Sending does not merge trajectories immediately. During the next successful
Step settlement, Machine lands the captured input-queue prefix as `user`
message blocks on the target Head's first-parent path. Each input block
contains a `block` part naming the transferred block, keeps the target tip as
`parents[0]`, and attaches the transferred block as an additional parent unless
the same ID is already a parent. Chaining these input blocks in queue
order makes messages visible to that LLM pass and every later Window without
copying content or importing the source Head's BindingView. No Delivery block
type exists.

Landing blocks are prepared in memory before the provider call. Queued inputs
are removed only by the settlement commit that appends those input blocks plus
the valid decoded output blocks, then advances the Head. Provider failure,
interruption or a crash before settlement leaves the inputs queued.

The target-side wrapper has role `user` and Machine provenance because Machine
creates it during settlement. Its `block` part preserves the referenced block,
including that block's provenance. The FIFO stores no parallel metadata. A
protocol that requires delivery metadata represents it in a separate block
before enqueue.

A successful `sys_send` commits its result on the source Head and the target
`inputQueue` change atomically. An idle target becomes runnable; a busy target
continues its captured Step and includes the message in the next one. Messages
can therefore move between concurrently open Heads. The contract provides
ordered asynchronous delivery, not hard real-time scheduling.

Channels, topics, request/reply, routing, actors, agents and multi-agent
protocols are compositions of Heads, blocks and `send`.

Accepted input is answered input. A Step that dies on a transient error — a
provider failure, a broken composition — settles nothing while the input it
was woken for still stands in the FIFO, so the scheduler retries that Head
instead of ending its loop: the delay doubles while failures continue and
resets on the first Step that settles. Only a non-empty queue arms the
retry; a failure with nothing queued is reported and stays quiet until the
next input. Without this the machine reports itself idle and healthy while
an accepted input is never answered.

### Interruption

Interruption is a Machine ingress operation, not a systool:

```text
interrupt(head: HeadName, cause?: BlockId)
```

It increments `epoch`, optionally enqueues a cause and triggers the active
Step's AbortSignal. The old Step can no longer advance the Head even if an LLM,
tool or process wait completes late. An interrupt without a cause cancels
current work but does not schedule another Step. With a cause, it enters the
next Step through the input-queue settlement path.

Only runtime adapters and Machine coordination invoke `interrupt` on a Head;
it is a software ingress fence, not an LLM operation or hardware
interrupt. An explicit Head-to-Head transfer uses `sys_send` and waits for a
Step boundary.

All interrupt sources use this one operation:

```text
user cancel         -> interrupt(head)
new user message    -> message BlockId -> interrupt(head, block)
voice barge-in      -> interrupt(head), then enqueue(audio/transcript BlockId)
external adapter    -> admitted BlockId -> enqueue; may interrupt
```

Creating a source block and interrupting its target may be one RecordStore
commit. Voice onset is the exception: it can preempt immediately, before a
complete transcript block exists; that block is enqueued when ready. The next
successful settlement creates the first-parent input block without rewriting
the source.

If the cause block already exists, interrupt and enqueue may be one atomic
Head change. Repeated interrupts safely fence older work, while input-queue
order remains stable. Every non-null cause is a distinct delivery; source-side
deduplication is outside the interrupt operation. Aborted streaming output is
discarded and can never appear later as a completed answer.

If `tool_call` blocks had already settled before the interrupt, fencing happens
first and Machine terminalizes every unfinished call before another LLM Step.
A call that provably crossed no external-effect boundary is terminalized with
status `cancelled`; one that may have changed Computer is terminalized with
`indeterminate`. Recovery performs the same terminalization if a crash
occurs between fencing and those results. No committed `tool_call` is silently
stranded behind newer message blocks.

The Step AbortSignal propagates through its LLM call, user tool calls and waits
for process progress. A persistent `sys_exec` session outlives that signal. A
Computer-backed user tool is scoped to its call, so cancellation requests its
process to stop while ProcessSession continues draining through exit. Closing
a Head and stopping a persistent process remain the separate `sys_close` and
`sys_stop` operations.

## 5. Block addresses and refs

Block addresses are explicit:

```ts
type BlockAddress =
  | Readonly<{ block: BlockId }>
  | Readonly<{ ref: RefName }>
```

- a block ID pins an exact block;
- a ref follows its current committed RefState;
- a head name is never accepted as a BlockAddress.

The APIs stay separate:

```text
resolveBlock(StepView, BlockAddress) -> BlockId
readHead(StepView, HeadName) -> HeadState | undefined
```

There is no universal string resolver.

`StepView` is the captured RecordSnapshot plus facts committed by that Step,
earlier prepared blocks in its current atomic commit, and the narrow Ref and
Head predictions defined by call admission. It lets later calls use an
assistant block, Ref or deterministically named Head from earlier in the same
output. Predictions hold identities only, grant no authority and are replaced
only by their matching committed effects. Unrelated commits never enter the
view; a failed barrier makes dependent predictions inert.

A Ref is a store-wide movable name for a block:

```ts
type RefRecord = Readonly<{
  name: RefName
  block: BlockId | null
}>

type RefState = Readonly<{
  name: RefName
  block: BlockId
  result: BlockId
}>
```

`sys_ref` settles by appending one successful `tool_result` whose exact `ref`
field contains `{ name, block }`, and listing that result BlockId in
`applyRefs` in the same commit. The call input is the requested assignment; the
result's `ref` field is the sole source of the applied name and resolved target.
RefState is a materialized lookup derived from the locally applied result
sequence. Imported results are inert until an explicit local commit applies
one. This matches Git's separation between immutable objects and mutable refs
and keeps transfer from silently rebinding names.

Ref application validates the complete pair: the result must name a
`tool_call` for `sys_ref`, satisfy that call's exact contract and contain the
postcondition produced from its request and pinned targets. A non-null
`ref.block` must equal the call's `at` target. The result attaches that BlockId
by the same payload-order rule as every other known block. Matching a field
named `ref` is never sufficient to mutate RefState.

An address sets the Ref, `null` clears it, and omitted `at` selects the
`assistant` block emitted earlier in the same Step. Clearing removes RefState
but never a block.

Ref assignment is unconditional and minimal: if concurrent changes target the
same name, the later RecordStore commit is current. Each Step still resolves
from its isolated StepView.

A Binding is trajectory-local derived state. Ref, Binding and Head are not
interchangeable names.

Each Step captures one store snapshot. Context composition and emitted acts
start from its StepView, so a concurrent update cannot change an in-flight LLM
request. Calls then settle in emission order and extend only that derived view.
No later external commit enters it. This is what makes `sys_ref(name)` followed
by `sys_bind(..., at: {ref: name})`, or `sys_run(...)` followed by
`sys_send(...)`, well-defined without a second model pass.

## 6. Bindings and BindingView

A successful `sys_bind` result contains exactly one canonical binding record:

```ts
type BindingValue = Exclude<JsonValue, null>

type BindingRecord = Readonly<{
  key: BindingKey
  value?: BindingValue | null
  at?: BlockAddress
}>
```

`sys_bind` has direct semantics:

- `value: null` clears the key; `at` beside null is invalid;
- any other explicit value sets the inline value;
- `at` sets a block address;
- value and `at` may stand together;
- neither value nor `at` is invalid;
- strings are not reparsed as JSON;
- `""` and `{}` are valid inline values.

Reserved keys read the producer's prior charitably. On `prefix/*` and
`window/after`, an address arriving inside `value` — `{at: …}`, `{block: …}`
or `{ref: …}`, optionally beside descriptive prose — is lifted to the
top-level `at` during admission; the prose is not stored and the ack states
the lifted reading. A `tools/*` descriptor carrying a `name` equal to its
key-derived ToolName is accepted with the copy dropped; a differing name is
refused. Inert keys never reinterpret: their `value` is arbitrary stored
state. A reserved-key refusal carries the same teaching detail as tool
projection faults — expected shape, observed shape and the mending act,
including the Ref/Binding split: `prefix/*` changes this trajectory's
standing prompt, while naming a block for a later `sys_run` is `sys_ref`.

The `tool_call` records the requested input. A successful `tool_result` stores
the canonical `binding`; a fault, cancellation or indeterminate result has no
`binding` field and changes no BindingView. `sys_bind` has no access to
composition secrets, starts no work, schedules no Head and performs no Computer
I/O. Caller-supplied values are stored verbatim and therefore must not contain
secrets that should stay outside the graph.

When `at` is present, the referenced call must contain the exact admitted `at`
target. BindingRecord preserves the requested address but has no second
`resolved` field. `ToolCall.targets.at` is the historical admission pin. For
`{ block }`, the address and pin contain the same verified BlockId; for
`{ ref }`, the address stays movable while the pin records what admission saw.
Binding projection resolves the address against that Step's captured Ref state.
The folded `Binding` retains the result BlockId; audits recover the admission
pin from the linked immutable call.

`BindingView` is the derived effective binding map at one trajectory tip. It is
a pure fold of successful `tool_result.binding` records along `parents[0]`
whose referenced calls satisfy the exact `sys_bind` contract:

```ts
type Binding = Readonly<{
  key: BindingKey
  value?: BindingValue
  at?: BlockAddress
  result: BlockId
}>

type BindingView = ReadonlyMap<BindingKey, Binding>
```

Later binding results shadow earlier ones. Null removes a key. Merge parents
never import bindings. A field named `binding` on any other result is inert.

Machine recognizes these bindings:

| Binding | Projection |
|---|---|
| `prefix/*` | Ordered standing system content |
| `tools/*` | Tool descriptor and block address to invoke |
| `window/after` | Exclusive lower boundary of Window; emits no content |
| `llm/config` | ModelRef and inference parameters |

All other keys are inert stored state. `prefix/notes`, `prefix/task/foo` and
similar suffixes receive no meaning beyond the `prefix/*` projection.

Prefix projection accepts addressed `system`, `user` or `assistant` message
blocks and projects their ordered parts as `system` entries in LlmContext.
It also accepts a blob block whose bytes decode as UTF-8 text and projects
that text as one `system` entry; any other blob is a projection fault. This is
an explicit consequence of binding a block under `prefix/*`, not a
rewrite of the source block or its stored role. `tool_call` and `tool_result`
records cannot be Prefix entries. This one rule lets generated assistant
content — or a file imported as a blob — become future control text without a
second block format.

Each projection validates its known bindings. Prefix and tool entries are
ordered by canonical binding-key byte order; no Map iteration, filesystem order
or provider adapter may change the resulting LlmContext. `llm/config` accepts
one inline LlmConfig and no address, so model and inference parameters change
atomically.

BindingView is not stored. Prefix is the ordered LLM-facing projection of its
`prefix/*` bindings. Window is the bounded suffix of the first-parent trajectory
ending at Head.tip. Machine walks backward from the tip until the context bound
or `window/after`, then restores trajectory order. `window/after` addresses a
block on that path and excludes the block and every predecessor. It emits no
message and has no role. Without it, the path has no explicit cutoff; an
off-path or malformed address is a projection fault, never a guessed boundary.
The `sys_bind` call and result pair whose applied binding establishes the
current `window/after` boundary is boundary machinery, not conversation:
Window projection excludes those two blocks as well, so the act of setting a
boundary never becomes the only visible content above it.

Window always preserves complete tool exchanges. If its size boundary would
include a `tool_result` without its `tool_call`, Machine moves the boundary back
to that call. An explicit `window/after` that splits such an exchange is a
projection fault. If one complete exchange cannot fit, context composition
faults and requires compaction instead of emitting an invalid provider context.

```text
blocks + selected blob bytes -> BindingView + Window -> LlmContext -> LLM request
```

Changing a binding affects the next Step. It cannot modify a request already
running.

## 7. LLM and Computer

LLM and Computer are intentionally asymmetric:

```text
Berry    -- generate(config, context) --> LLM provider
Berry    -- exec / stdin bytes ---------> Computer
Computer -- stdout/stderr/exit events --> Machine ingress
```

The LLM returns output inside Berry's native Step. Computer is an external
execution environment. They are not implementations of one shared execution
abstraction.

### LLM

```ts
type ModelRef = Readonly<{
  provider: string
  model: string
}>

type LlmConfig = Readonly<{
  model: ModelRef
  params?: JsonValue
}>

interface Llm {
  generate(
    config: LlmConfig,
    context: LlmContext,
    signal: AbortSignal,
  ): AsyncIterable<LlmEvent>
}
```

The port is streaming because text tokens, audio chunks, tool-call fragments
and generated media do not share one response shape. ACI folds the ordered
provider-neutral event stream into LlmOutput. Transient bytes are persisted by
Machine through BlobStore before their blob and message blocks commit; an LLM
adapter never writes RecordStore or BlobStore directly.

Stored message parts keep only pinned BlockIds. ACI projects a referenced
`system`, `user` or `assistant` message through its ordered parts, a referenced
blob as either its descriptor or materialized media, and a `tool_call`,
`tool_result`, `process` or custom block as a canonical structured view. A block
reference never injects a second tool-protocol sequence into LlmContext.
Providers never interpret Berry BlockIds themselves.

Blob bytes are materialized only when the reference is selected by the current
prepared input, an explicit Prefix entry, or as the direct resolved blob target
of a successful `sys_read` that the next LLM pass is continuing. Reading a
message, process record or trajectory history leaves nested blobs as
descriptors; each required blob must be read explicitly. Historical Window
references are compact descriptors
containing BlockId, media type and size. After the next `assistant` block
settles, that `sys_read` result is historical and returns to descriptor form.
This rule is derived from the captured trajectory and Step; no mutable
hydration flag exists and provider adapters cannot override it.

Machine loads only selected bytes from BlobStore before ACI composition; a
missing or mismatched selected blob faults before any provider call. The LLM
adapter therefore needs no storage dependency. Prefix entries have already
been explicitly projected as `system` by Prefix projection, while remaining
Window messages preserve their canonical roles.

Supported input and output media remain a model/provider capability. The LLM
adapter validates them and returns a common fault before sending an unsupported
request; Core never branches on a model brand or modality.

Driving adapters may observe transient LlmEvents for token, audio or UI
streaming. Observation never becomes a second commit path: only Machine may
settle blocks, and an interrupted stream is withdrawn or stopped by the
surface. Machine may also signal that settlement committed so a surface can
discard its transient projection. This notification contains only the committed
tip identity; RecordStore remains the source of truth and reconnecting surfaces
derive state from it. Runtime `generating`, `tool` and `idle` status plus a
structured runtime fault use the same observation channel. They report Machine
activity but never become durable state or replace Head tip, queue and status.
Machine also holds these reports as a runtime activity register readable per
Head through its API — busy from its own scheduler, phase from the engine's
last report, and the accumulated text of the pass streaming right now — so a
surface that just connected or reloaded mirrors the same truth a subscribed
one accumulated, instead of reconstructing it from event history. The streamed
text is the same transient the deltas carry, never a second commit path: the
durable unit stays the settled block, and settlement clears the register. The
register is runtime state only: a restart resets it, recovery re-schedules,
and live Steps fill it again.

A driving surface may also state what it IS and what it can render. Machine
holds those statements in a second runtime register, keyed by surface name,
and every composition places them in the system region as `SURFACES`. The
statement is the surface's own: the door scrubs and caps it and asserts
nothing on the surface's behalf, so a surface that draws nothing teaches
the model nothing. This is the same family as the capability set and the
model config — composition-supplied facts about the world this machine is
wired into, never portable graph state. A restart forgets them and each
surface re-announces when it attaches, so the record never carries a claim
about hardware that has since gone away, and no catalog or component
vocabulary is ever stored by Core, Machine or the seed.

Machine's Step is a COMPOSER: the two laws it keeps are the fence (every
commit carries the tip and epoch the Step captured, and a lost fence stops
it silently) and the order (a systool is a barrier, consecutive user tools
fan out and settle in emission order). Everything a Step must DO is a part
beside it, each hiding one decision and stating its own law: what an
interrupted call settles as, what becomes of a pass's words, how a user
tool runs, how a process frame becomes a record, and what a watching
surface is told. The parts never import the composer — the road back into
a Step is a callback the composer passes in, so the LLM-backed tool drives
its temporary Head without closing a cycle.

THE PATH FROM WIRE TO RECORD IS SHORT AND WITNESSED. The adapter is the
boundary that owns the provider's output: it transforms exactly twice (a
stray reasoning marker scrubbed, the channel's opening newlines dropped),
and after it the fold is a fold and nothing else. There was briefly more —
a ledger counting what came in against what went out, an adapter copy the
fold checked itself against, a repair that put a missing prefix back — and
a live tape still settled a greeting with its first word gone: every layer
only re-derived what the previous one said, so five accounts agreed while
the truth stayed unfalsifiable. What actually named the wire was one trace
line printing the raw chunk. The evidence is the trace and the tape; a
third account that can only agree is not a check.

A pass that produced NOTHING is not a lawful ending on any Head. The
callee's law — a quiescent pass without an assistant block is a fault —
is the root's law too: the work that woke the Head still stands, so the
attempt is reported and the machine comes back for it on the retry ladder.
The ladder climbs for a DEBT and remembers it across attempts (queued
input, or a continuation Machine itself asked for), because a retry starts
a fresh scheduler loop and the reason cannot live in that loop's own
variables; a Head woken with nothing owed stays quiet, whatever fails on
it. Nothing empty ever reaches the record: the tape holds acts, not
silences. The first failure costs a silent delay — a wire hiccup passes; a
SECOND failure over the same window is a repetition, and the fault becomes
ordinary input the next pass reads, with the one act that can change it.
One failure skips the silent rung: `llm_no_progress` is determined by the
window itself — the stream was alive, the window kept it settling nothing —
so an unchanged rerun ends the same way by construction, and the machine
teaches from the first. A live tape paid a second 135-second attempt to
name that rung.

While a pass PRODUCES, the same channel reports how much it has produced —
its words, and the bytes of a call it is writing. A model writing a file
into a tool call emits no text at all, so a surface watching only text
sees the same frozen label a dead connection gives it; the count is the
one sign of life there. While a pass REASONS, the channel reports how much
it has thought — characters, on a heartbeat, never one report per token — and the
activity register mirrors that number for a surface that just reconnected.
Reasoning itself stays transient and never becomes a word on any screen;
its VOLUME is the one fact that tells a pass deep in thought from a
connection that died mid-thought, and a spinner without a number tells
them apart for nobody. The silence wall (no chunk at all) and the thinking
wall (aliveness with no output) remain the two faults; the heartbeat is
what stands between them and a user watching a frozen spinner.

Every composition also closes the window with the TURN BRIEF: one transient
system message at the tail stating which question this pass answers — input
that just landed, or the model's own results returning — and what each ending
MEANS. Calls keep the work alive: Machine runs them and brings their results
back in the next window. Words with no call put the Head to sleep until
something speaks to it again, so an announced intention performs nothing and
nobody comes back to perform it. Machine judges no prose and infers no intent;
it states only what it will itself do, which is the one fact the model cannot
observe. The brief is transient like the window it closes: no block carries it,
and nothing of it settles.

The adapter contains authentication, provider wire format and provider-specific
quirks. The `llm/config` binding may select only a model admitted by composition; it
cannot create credentials, provider access or spending authority. Core and
Machine remain independent of provider wire formats. A provider adapter
reconstructs each PASS as the one assistant message the provider saw the
model produce — its text, its call batch and its continuation carry
together, with the corresponding results following in call order. Berry
BlockIds supply reconstructed wire correlation; provider-minted IDs remain
transient adapter state.

THE CONTINUATION CARRY. A pass that emits calls is continued after they
settle, and the wire contract for interleaved models is that the
continuation hands back what the model reasoned, with the batch it
reasoned it for, unmodified — or the next pass starts from the model's
visible words alone. A live tape paid for the omission: the model
reasoned a plan, announced an ask, emitted a probe call, and the
continuation re-derived everything from scratch (26k reasoning tokens)
before contradicting its own announced words. So the adapter ends a
call-bearing stream by handing over the pass's reasoning in the
provider's own structure as one opaque carry value; Machine keys it to
the minted `tool_call` block ids in runtime memory — never a block, the
tape holds acts and not one reasoning byte — and returns it on each
call's message when the window is recomposed. The store is bounded by
the window horizon; a restart forgets it, and absence is lawful: the
model re-derives, which is exactly the pre-carry world. A configured adapter deadline measures SILENCE, not
duration: every arriving chunk refreshes it, so a generation that keeps
producing is never cut for its length, and only a provider that stops
sending reports `llm_timeout`. A second wall bounds aliveness WITHOUT
output — a model that reasons past it without producing a word reports its
OWN fault, `llm_no_progress` — because a stream can hold a connection open
forever while settling nothing, and because the two failures are not one
concept: silence is the wire's and may pass with a bare retry; aliveness
without output is the window's, and the scheduler must know it will repeat
on an unchanged window.

The reasoning channel is a transient LlmEvent of its own. It never becomes
a block and never enters the streamed preview: it moves the reported phase
to `thinking`, once per stretch rather than per token, so a pass that
reasons for minutes before writing is distinguishable from one that hung.
A surface showing the same face for both is why this exists. A whole-call deadline in its place kills
healthy work — a live tape lost a long answer that way and read it as a
provider failure. The deadline does not commit partial output, does not
replace Machine interruption, and an outer abort is never reported as a
stall.

### Computer

```ts
type ProcessEvent =
  | Readonly<{ kind: "stdout"; bytes: Bytes }>
  | Readonly<{ kind: "stderr"; bytes: Bytes }>
  | Readonly<{
      kind: "exit"
      code: number | null
      signal: string | null
    }>

interface Computer {
  exec(
    id: ProcessId,
    program: Bytes,
    args: readonly string[],
    signal: AbortSignal,
  ): Promise<Process>
}

interface Process {
  writeStdin(bytes: Bytes, signal: AbortSignal): Promise<number>
  closeStdin(): Promise<void>
  events(signal: AbortSignal): AsyncIterable<ProcessEvent>
  stop(): Promise<void>
}

type ByteEvent = Extract<
  ProcessEvent,
  Readonly<{ kind: "stdout" | "stderr" }>
>

type ProcessFrame = Readonly<{
  stream: "stdout" | "stderr"
  part:
    | Readonly<{ kind: "text"; text: string }>
    | Readonly<{ kind: "json"; value: JsonValue }>
    | Readonly<{ kind: "bytes"; bytes: Bytes }>
    | Readonly<{ kind: "file"; path: string; mediaType: string; bytes: Bytes }>
}>

interface ProcessBridge {
  accept(event: ByteEvent): readonly ProcessFrame[]
  finish(): readonly ProcessFrame[]
}
```

Machine derives a unique, non-reused ProcessId as a domain-tagged canonical
encoding of the launching HeadName and `tool_call` BlockId. The ProcessId codec
validates and recovers both without a store scan. This distinguishes the Head
that owns persistent delivery even when later forks share the launch call in
their history. ProcessId is an opaque runtime handle, not a BlockAddress,
authority token or portable process identity. A persisted ProcessId becomes
unavailable when its session is lost; it never resolves to a different process.

Machine passes that ProcessId into `Computer.exec` before any process starts.
An adapter must never associate the same ID with two processes; it may use the
ID to reject a duplicate launch or reconcile one when its environment supports
that guarantee. The ID alone still grants no authority and does not imply that
the initial host adapter can reattach after Machine restart.

The first adapter operates the user's host computer inside an explicitly
configured workspace. Core never imports filesystem, shell or OS process APIs.

BlobStore is machine memory, not a peripheral namespace. Computer exposes no
generic location reader or writer. Files, `/dev`, sockets, screens and other
devices are accessed by programs running in Computer under capabilities granted
to the Computer adapter; their bytes cross Berry only through process streams
or Machine ingress.

ProcessSession is the sole consumer of `Process.events()` and starts exactly
one drain under its own lifetime signal. Events preserve their observed order,
contain exactly one terminal `exit`, and contain nothing after it. A Step abort
cancels only that Step's wait for process progress; it never cancels the event
drain or stops the process. Only `stop()` requests termination. It closes stdin
idempotently, waits for a configured grace period and then escalates through
the Computer adapter if the process has not exited. ProcessSession keeps draining
through that sequence; only its recorded `exit` proves termination. After
`closeStdin` or `exit`, stdin writes fault. Stream completion without an `exit`
is an adapter fault.
`Computer.exec` receives the ProcessSession lifetime signal, not the invoking
Step signal. If Step cancellation races with process creation, the call settles
as `cancelled` only when no process started, as `ok` when the session and
ProcessId are reconciled, and as `indeterminate` only when the adapter cannot
establish which state occurred.

Process events are transport, not automatically blobs or messages.
ProcessSession performs no implicit text-encoding or frame-boundary detection.
Composition may supply a `ProcessBridge` port for a launched session.
ProcessSession remains the sole stream consumer and passes each observed byte
event to that port in order. The bridge may frame and decode the stream but
cannot call Machine or either store. It returns decoded units to Machine;
admitted text and JSON stay inline as MessageParts, while binary, oversized or
undecoded bytes go to BlobStore and are referenced through a `block` part. With
no bridge, raw stdout/stderr events use the opaque blob path.

The bridge is total over bytes: malformed or incomplete input is returned as
`bytes`, not dropped or raised as a protocol exception. ProcessSession calls
`accept` exactly once per stdout/stderr event and `finish` exactly once before
recording exit. A bridge preserves input byte order and frame order; it may
not relabel stdout as stderr or the reverse, and may buffer only uncommitted
framing state. That buffer is transport state and is lost with the
ProcessSession and never becomes durable machine state.

Machine converts each decoded unit into a `process` block. Stdout and stderr
records contain one MessagePart; exit is one terminal record. Text and JSON
stay inline. For binary, oversized or undecoded output, Machine first stores
the bytes, then commits the blob descriptor immediately before the referencing
process block in the same RecordStore transaction. Byte artifacts wear the
media type their launch boundary declared — `mediaType` beside `stream` in
the `sys_exec` input or in a user tool's descriptor, or `mediaTypeFrom`
naming the input field each call carries it in — and default to
`application/octet-stream`; the sink never sniffs content. A `files`- or
`tree`-framed launch declares that each unit NAMES its own path and type:
the frame's declaration comes from the launch boundary's own program, and
the sink still sniffs nothing. A blob whose
bytes are not a program (no `#!`, not ELF) never spawns: the target fault
states the bytes' own nature and the mending act. The process block's required
launching `tool_call` parent must match the call encoded in its ProcessId and
that call must select an admitted Computer route. ProcessSession never writes
either store directly.

For persistent `sys_exec`, Machine atomically commits each process block, any
new descriptor it references and one enqueue on the launching Head. FIFO order
is the observed process order. The next Step lands the record through the
`user` wrapper. Process output never receives a `system` role and never
interrupts a running Step by itself. A driving adapter may treat a delivered
frame as urgent and invoke `interrupt(head)` without a cause; the already queued
block is not delivered twice. Another destination is expressed later with
`sys_send`.

For a Computer-backed user tool, Machine stores bounded ordered process blocks
without creating a Head. Each text or JSON frame contributes its process block
to `tool_result.parts`; each byte frame contributes its immutable blob
descriptor directly. File frames settle per the launch declaration.
Under `files`, each file's bytes become a blob standing as its own part, and
the successful result carries an exact `files` field pairing every path with
its block — what a tool wrote is already addressable, so nothing is ever
retyped across the workspace seam. Under `tree`, the files gather beneath one
manifest minted by the one tree codec, and the result carries the manifest
reference at the first file's place plus an exact `tree` field — a directory
is one address, never N loose parts. A failed, cancelled or detached call
keeps the loose file parts either way: evidence never vanishes into a tree
that was not completely delivered. The terminal process block follows them. The result also
attaches every process block as ordered audit provenance, so projecting a blob
directly never discards its stream or ProcessId origin. A fault result may carry
the same diagnostic output. A crash may leave harmless unattached process
blocks, but recovery never replays an uncertain Computer effect.

A Computer-backed user tool call is a wait, not a leash: composition gives it
a wall budget (`toolProcessBudgetMs`), and a call outliving that budget
DETACHES. Detachment is the one mechanism a daemon is born from: the same
ProcessSession and drain switch to the persistent per-frame delivery path,
the call settles `ok` with the output recorded so far plus `process` and
`detached: true`, and the derived ack states the leash — output keeps landing
as process records, `sys_stop` ends it. Nothing is killed and nothing hangs:
a program that backgrounded a server, or simply outlives its wait, becomes a
leashed daemon of the calling Head instead of an eternally open call. An
interrupt requested before the budget elapses keeps its meaning: the stop is
in flight and the call settles from its true recorded end. A detached
session's ProcessId, delivery, `sys_stop` and Head-close refusal follow the
persistent-session laws above.

The ProcessId becomes unavailable after its `exit` or `lost` record commits.
Stream completion without an exit is an adapter fault and produces `lost`. On
restart, an unrecoverable active ProcessId receives the same record instead of
being rebound to another process. `lost` records uncertainty; it never proves
termination.

Driving-adapter bytes use the same BlobStore-before-RecordStore rule and may be
enqueued directly on a Head because they have no ProcessSession. No adapter
writes either store directly, and data admission does not require an LLM
operation.

A generated interface is content, not a machine concept (design note:
`docs/screen.md`). Two lanes, one law. A `text/html` blob
is a SCREEN, rendered live by capable surfaces inside a sandbox where
absolute blob addresses resolve through byte egress; a screen carries no
workspace, so its assets are addressed blocks, inlined bytes or data URLs.
A message whose JSON part is a component spec is a screen too, drawn as a
card at that message's place by the surface's own catalog; its identity is
its block, and its state is a fold of the acts landed for it — never
surface state. Attached surfaces state what they can draw through the
environment channel below; the machine stores no catalog and no vocabulary. A user act on a screen enters
through ordinary driving-adapter ingress as one user message with one JSON
part — `screen` naming the blob block it came from, `event` carrying the
page's report — scrubbed at the door and refused rather than half-landed
when scrubbing breaks its shape. Core and Machine gain no UI entity; the
screen's whole contract is a media type on egress and a message shape on
ingress.

Provider credentials and Computer environment secrets are supplied by
composition. Their literal values are not blocks and `sys_bind` has no secret
side channel.

Pipe byte materialization is deliberately narrow: a blob block becomes its raw
bytes; a message block containing exactly one text or JSON part becomes UTF-8
or canonical JSON; one `block` part becomes raw bytes only when it targets a
blob block. Multi-part messages and references to message or custom blocks
fault instead of being joined or coerced. The byte stream must be represented
by a single text, JSON or blob block.

## 8. Block execution

Block storage is shared, but LLM and Computer execution are separate:

```text
sys_run  + system/user/assistant message       -> new Head stepped through LLM
sys_run  + UTF-8 text blob              -> blob text as the new Head's standing prompt
sys_exec + shebang message              -> program bytes in Computer
sys_exec + fenced shebang message       -> projected program bytes in Computer
sys_exec + blob block                   -> program bytes in Computer
tool_call, tool_result or custom block  -> not directly executable
```

The operation selects the execution domain; ACI projects the pinned block into
that domain. A message program is either one text part beginning with `#!` or
one Markdown-fenced code block whose body begins with `#!`; ordinary prose may
surround that single program fence. The stored message is never rewritten:
only the transient program bytes omit the prose and outer fence. Multiple
program fences, stray closing fences and unterminated program fences are never
guessed. A malformed program faults instead of
falling through to the LLM route. Under `sys_exec` a shebang or blob is a
Computer loader format, not another Berry execution engine. The Computer adapter attempts to
execute the supplied bytes and returns a fault when it cannot. Core contains no
Markdown, programming-language, binary-format or media-specific runners.

When `sys_run` starts an LLM message:

1. a new head forks from the creation site;
2. it inherits BindingView through the first-parent chain;
3. Machine records one internal `sys_bind` `tool_call`/`tool_result` pair binding
   `prefix/task/entry` to the pinned `targets.at` entry;
4. it records a machine note naming the new Head, its spawning Head and the
   `sys_send` reply path, bound under `prefix/head`, so both names are stated
   vocabulary at the point of use and nothing implies automatic delivery;
5. it records another pair binding `window/after` to the preceding setup tip,
   so the creation site and earlier setup do not enter Window;
6. a supplied input becomes the first queued input;
7. Head creation alone schedules no Step: a Head steps only while input is
   queued, so an entry prompt without a question never improvises from an
   empty window;
8. its own successful binding results may shadow inherited bindings.

HeadState has no duplicate entry or Window boundary field. These internal
Machine calls use the same `tool_call`/`tool_result.binding` convention as
every later `sys_bind`; their results are the sole sources of the standing
prompt and Window boundary. The entry address follows a Ref only during call
admission; its target is the pinned message and never changes because that Ref
is rebound later.

The new Head's Window begins after the creation site because `window/after`
points there. The invoking trajectory is not copied into that Window.
Inherited BindingView and visible conversation are separate walks.

When `sys_exec` starts a shebang or blob program, the Computer adapter controls
the process and pipes. ProcessId is its runtime address for input and stop;
durable output is made of process blocks delivered to a Head, never a second
Head owned by Computer.

An agent abstraction maps to existing primitives without a special core type:

```text
entry message + inherited BindingView + named Head + future input
```

Multi-agent systems map to multiple Heads plus addressed `sys_send` operations.

## 9. Calls, forks and merges

Invocation is already represented by `tool_call` and is not a systool.

A tool call is admitted against one entry from `tools/*`. There are
two categories: user tools and system tools, shortened to systools.

```ts
type ToolEntry =
  | Readonly<{ kind: "user"; descriptor: JsonValue; at: BlockAddress }>
  | Readonly<{ kind: "sys"; contract: SystoolContract }>
```

Tool projection validates the `tools/*` BindingKey suffix as ToolName through one
canonical constructor; declaration and dispatch use that same conversion. The
entry never stores a second copy of the name. A user descriptor must be a JSON
object without a top-level `name`; projection inserts the ToolName derived from
the key and rejects a descriptor that tries to provide another one. The
`sys_*` namespace is reserved for systools; a user-tool binding cannot use it.

The `tool_call` block's BlockId is the sole call identity. Its `tool_result`
names that BlockId; provider-side call IDs are adapter correlation data and
never become a second machine identity.

- a user tool requires one stored descriptor and one block address;
- a systool binding contains only visibility state; its descriptor and
  validation come from the SystoolTable;
- LLM declaration and call admission derive from the same projected entry;
  dispatch uses the admitted call contract and pins.

Systool visibility is not authority. Composition supplies the machine's
capability set; bindings may hide or expose only granted systools. A
block cannot mint Computer, storage or process authority merely by writing a
reserved `tools/*` key. Portable content carries requested operations and
descriptors, while composition determines the available effects. The capability set is
immutable for one Machine lifetime; changing it requires recomposition, so
declaration and dispatch cannot observe different grants mid-Step.

User tools pass the same rule. After resolving their address against the
StepView during call admission, Machine records the BlockId as the exact
`implementation` target and derives its Section 8 execution route. Projection
omits an ungranted route; dispatch uses that pin and rechecks permission for
the derived LLM or Computer route. A descriptor or executable blob never
grants its own authority.

Tool projection accepts only two stored shapes: `descriptor + at` for a user
tool, or `value: true` without `at` to expose a granted systool from the table.
Every other `tools/*` binding is invalid and omitted with a structured fault.
The fault is included as a deterministic context notice so the next pass can
clear or replace the binding; one malformed optional projection never prevents
Window and the remaining valid tools from composing.
`value: null` remains the Binding clear operation.

A user tool descriptor is only the LLM-facing description and input schema.
It does not select an execution engine, configure a process bridge or grant
authority. The `tools/*` Binding selects the implementation during admission;
its validated block shape determines one Section 8 route for the pinned
`implementation` target. This content-based derivation belongs to polymorphic
user-tool invocation; systools select their domain explicitly.

A user tool backed by an LLM forks a temporary Head at its `tool_call` block.
Its final `tool_result` merges that LLM trajectory back:

```text
caller -- tool_call -------- tool_result -->
                  \           /
                   callee ----
```

The `tool_result` first parent continues the caller. Its second parent attaches
the callee tip. This merge exists only for an LLM callee.

For an LLM message target, Machine lands the call input as one `user` message
with one JSON part on the temporary Head. Internal `sys_bind` records bind its
pinned implementation under `prefix/task/entry`, clear the caller's inherited
`prefix/*` bindings plus the invoked
`tools/<name>` binding on the callee trajectory. The implementation is therefore
the callee's complete standing prompt: unrelated caller instructions cannot
re-enter its workflow, while non-Prefix state and other declared tools remain
available for intentional nested calls. A final internal pair binds
`window/after` to the preceding setup tip, keeping those setup transactions out
of the callee Window. The first Step that has settled all nested calls
and produces an `assistant` block without new calls completes the invocation;
the result `parts` contains one pinned reference to that block. A quiescent pass
without an assistant block is a fault.

For a shebang or blob target, Machine creates no Head. It starts a process with
no arguments, writes the call input once as canonical JSON bytes and closes
stdin after the full write. Only an exit with `code: 0` and `signal: null`
completes the invocation successfully. The result `parts` preserve output
occurrences in order: text and JSON point to their process records, while byte
output points directly to immutable blob descriptors; the terminal process
record comes last. Every process record is also an ordered result attachment
for audit provenance. Every other exit is a fault whose optional diagnostic
parts follow the same projection. The result first parent continues the caller,
while referenced output and audit blocks are additional parents rather than a
callee-tip merge.

A program that must outlive one invocation is started with `sys_exec` instead
of being declared as a user tool. Cancelling a Computer-backed user tool
requests termination, but ProcessSession continues draining until exit; the
call is `indeterminate` whenever Machine cannot prove whether Computer effects
occurred.

An LLM temporary Head name is derived from the `tool_call` BlockId, so recovery
needs no stored call-to-Head map. It closes atomically when the caller's
terminal `tool_result` attaches its tip; that result remains on the caller
trajectory and the temporary name is never reused. Cancelling or terminalizing
the call also closes that temporary Head, so no callee continues after its
caller has a terminal result. Any persistent processes launched by the callee
must reach `exit` or `lost` before that closure.

Independent calls may execute concurrently. Their `tool_result` blocks are
appended in original call order, not completion order.

### Call recovery

A `tool_call` block is a durable invocation request. Its terminal recorded
outcome is its sole `tool_result` on the invoking first-parent trajectory;
Machine validates that result against the resolved contract before commit.
RecordStore rejects a second result for the same call on that path. Machine
starts an operation only after its canonical `tool_call`, including all
required targets, commits.
Recovery uses those targets rather than current Refs. Internal RecordStore
changes commit together with their exact successful `tool_result`, so recovery
does not repeat one without the other. Imported alternative results remain
inert graph data and do not trigger or rewrite a local operation.

Computer effects cannot be transactionally coupled to RecordStore. If Machine
crashes after an external effect but before its `tool_result` commits, recovery
records status `indeterminate` and never replays it without reconciliation. An
adapter may retry a launch only when it can reconcile the derived ProcessId.
Other external effects require their own adapter-specific reconciliation;
ProcessId alone does not make a stdin write or stop request idempotent.
Exactly-once external side effects are not guaranteed.

A Head with committed `tool_call` blocks lacking terminal results resumes call
execution or terminalization before starting another LLM pass. This state is
derived from its first-parent history; HeadState needs no pending-call field.

ProcessSession is runtime state. Its addressed program, recorded `sys_stdin`
calls and committed process blocks are portable; the active ProcessId, OS
process and unrecorded runtime state are not. The initial contract performs no
process reattachment after restart, and an old ProcessId is never rebound.
Recovery emits one terminal `lost` process block for every unrecoverable
persistent session and terminalizes an unfinished Computer-backed tool call as
`indeterminate`.

## 10. Systools

A systool is admitted only when model output alone cannot perform its
operation.

`HeadName` addresses persisted Head state. `ProcessId` addresses one runtime
Computer session and is accepted only by process operations. Neither is a
BlockAddress.

```ts
type Enqueued = Readonly<{
  head: HeadName
  block: BlockId
}>
```

The initial waist is:

| Systool | Operation | Exact field on success |
|---|---|---|
| `sys_read(at: BlockAddress)` | Read one addressed block | `parts` |
| `sys_ref(name: RefName, at?: BlockAddress \| null)` | Set or clear a durable block name | `ref` |
| `sys_bind(key: BindingKey, value?: BindingValue \| null, at?: BlockAddress)` | Bind or clear one trajectory-local key | `binding` |
| `sys_run(at: BlockAddress, input?: BlockAddress, name?: HeadName)` | Start an addressed LLM entry on a new Head | `head` |
| `sys_exec(at: BlockAddress, args?: readonly string[])` | Start an addressed program in Computer | `process` |
| `sys_send(to: HeadName, at?: BlockAddress)` | Enqueue an addressed block on an open Head | `enqueued` |
| `sys_stdin(process: ProcessId, at?: BlockAddress)` | Write materialized bytes to an active process stdin | `written` |
| `sys_close(head: HeadName)` | Close a Head | `closed` |
| `sys_stop(process: ProcessId)` | Stop a Computer process | `stopped` |

`enqueued` is an Enqueued value; it does not claim the input was already
consumed. `written` is the byte count accepted by the process input stream and
equals the full materialized length on success. If a
failure occurs after bytes may have crossed the pipe boundary, the result is
`indeterminate`, not a successful partial write. The remaining field shapes
are their canonical domain values, not prose acknowledgements.

`parts` is an ordered MessagePart list, `head` and `closed` are HeadNames, and
`process` and `stopped` are ProcessIds. These result fields reuse domain values
rather than defining alternate address shapes.

Projection enriches an ack that names a block with that block's compact
nature (type, message role, process event, or blob descriptor): an `ok` over
a wiring the caller misread must show the mismatch at the moment of naming,
not at the next failed use. The stored result stays the exact contract
field; the nature is derived at projection from the immutable graph, so an
already-written tape heals by reading alone.

Every BlockAddress accepted by a systool is resolved during call admission and
named in `ToolCall.targets` by that contract. Handlers consume those
pins; they never resolve the requested address again at execution or recovery.
Omitted-address defaults that select the same-output `assistant` block are
pinned by the same rule.

`sys_read` resolves its BlockAddress once and returns exactly one pinned
`block` part. Admission stores that BlockId in `ToolCall.targets.at`; execution
and recovery render the same block rather than resolving a newer Ref state.
The result preserves the ID and never copies the payload. `sys_read` does not
accept HeadName, traverse a trajectory, apply Window policy or read a process
stream.

A successful `sys_close` means the Head closure committed. When a Head
closes itself, its successful result and closure are one commit; other
unfinished calls are terminalized in that commit and the closing call is not
terminalized a second time. Closing faults while the Head owns an active
persistent ProcessSession.

At admission, `sys_stop` requires an active ProcessId and invokes the Computer
stop sequence: close stdin, wait, then escalate if needed. Success commits only
after the `exit` process block and its delivery to the launching Head are
durable. Recovery may settle an unfinished stop from that exit fact without
reissuing it. A `lost` record or a mere termination request yields
`indeterminate`, not a successful `stopped` postcondition.
`sys_stdin` writes data and never signals EOF; shutdown remains one lifecycle
operation rather than a second pipe-control systool.

HeadName and ProcessId remain distinct. No operation guesses a target domain
from a string and the types do not share a runtime base class.

`sys_read` returns Berry records only and never reads a Computer pipe.
`sys_stdin` writes one process stdin only and never writes RecordStore.
They are operations in different domains, not a read/write pair over shared
memory.

Model output already creates an `assistant` block; append is not a systool. A
`tool_call` already invokes a named entry; call is not a systool.

`sys_ref(name)` without `at` binds the `assistant` block emitted earlier in the
same Step. With no such block it faults. This lets an LLM produce content, name
it and use the name without a hash available before commit.

`sys_send(to)` without `at` sends the `assistant` block emitted earlier in the
same Step. `sys_stdin(process)` uses the same default but accepts only a
currently active ProcessId and writes only its stdin. Head IPC belongs to
`sys_send`, so a Head queue and a Computer pipe cannot be confused.

Process events arrive through ProcessSession, become process blocks and enter
the launching Head queue once. External adapter data arrive through Machine
ingress and may enter a Head queue directly. Pulling a file, device or URL is
Computer program behaviour, never a universal source resolver in the machine
waist.

`sys_run` accepts a `system`, `user` or `assistant` message, or a blob whose
bytes decode as UTF-8 text — a file-authored prompt imported as a blob runs
directly. Its optional
input is one addressed block queued on the new Head. `sys_exec` accepts only a
blob or a message program recognized by the ACI rule in Section 8; its optional
arguments are passed to Computer. The chosen systool selects the execution
domain: the same blob may be a Computer program under `sys_exec` and a standing
prompt under `sys_run`, and a block neither operation can project faults
instead of being coerced or routed elsewhere.

When `sys_run` omits `name`, Machine derives a non-reused HeadName from the
launching `tool_call` BlockId. Head creation and the successful result commit
atomically, so recovery never repeats one without the other.

Each systool is an ordering barrier. Consecutive user tool calls between
barriers may fan out and their results settle in emission order; the next
systool or user tool batch starts only after the preceding barrier or batch has
settled. Operation order therefore never depends on completion speed.

There are no systools for agent, tool creation, compaction, segment mounting,
workflow or multi-agent orchestration.

### Potential systool

`sys_head` is deliberately outside the initial waist. It may be admitted if
evals show that model-driven inspection of another Head is necessary and
request/reply through `sys_send` is insufficient.

```ts
type HeadRecord = Readonly<{
  name: HeadName
  tip: BlockId
  status: "open" | "closed"
}>
```

```text
sys_head(name: HeadName) -> exact success field `head: HeadRecord`
```

The operation captures one Head from the call's StepView. Its result reports
only the durable name, current tip and status observed at admission. The tip is
pinned in `ToolCall.targets` and attached as a parent of the result, so later
execution or recovery cannot observe a newer Head state. A later
`sys_read({ block: head.tip })` reads that exact block.

`sys_head` does not return `epoch` or `inputQueue`, wait for state changes,
walk the trajectory, apply Window or BindingView, or expose ProcessSession
state. Machine coordination, recovery and UI may already inspect HeadState
through the Machine API; that fact alone does not justify exposing `sys_head`
to an LLM.

### Boot

A store with no local Heads boots by creating one root Head from an identity
message supplied by composition. Machine has no default identity text.
Composition may add separate instruction messages under `prefix/*`; these
remain ordinary replaceable content rather than part of the identity or
systool contracts. Pre-existing imported blocks alone do not suppress boot.
Initial bindings use `sys_bind` `tool_call`/`tool_result` pairs with machine
provenance and the same SystoolTable entries and contracts as runtime calls;
boot has no privileged binding block format. Reopening a store with local Heads
continues them and never replays boot. There is no second mechanism for
portable message records or bindings. Composition supplies only
external adapters, secrets, authority and fixed operational limits; none is
portable graph state. The projected systool table is always intersected with
those capabilities, including after a machine moves to a different computer.

Composition may seed user tools. Each is still one immutable implementation
message plus one ordinary `tools/*` Binding produced through the same
`sys_bind` record pair. The normal loader selects its LLM or Computer route;
boot gains no second dispatcher or tool type. On reopening, composition reconciles
its instruction and user-tool seeds through new ordinary binding records. It
may add a missing seed or replace one whose latest valid binding call is still
Machine-authored. An LLM-authored change or clear relinquishes composition
ownership and is never silently reinstalled or overwritten. This idempotent
policy is a compatibility migration through the same records, not a second
source of truth.

The initial composition reads one filesystem seed image:

```text
seed/
  identity.md
  instructions/**/*.md
  skills/<name>/SKILL.md
  tools/<name>/schema.json
  tools/<name>/main
```

Paths deterministically derive binding and tool names, so descriptor files do
not repeat them. Instructions map to `prefix/<relative path>`; a base skill
maps to `prefix/skills/<name>` and is deliberately active standing content.
Each `schema.json` is exactly the user-tool descriptor a `tools/*` binding
holds — `description` and `input`, plus the optional launch-boundary
declarations (`stream`, `mediaType`, `mediaTypeFrom`, `visibility`) — read by
the same one descriptor reader as a live binding, so the seed door and the
binding door cannot drift. Its `main` sibling
becomes the addressed message behind `tools/<name>`; the directory name is the
ToolName, so neither name nor entry point is repeated inside the descriptor.
Directory traversal, decoding and validation belong to composition, not Core
or Machine. Once admitted, filesystem paths disappear and only the canonical
blocks and bindings remain. A different seed directory changes composition,
not the machine waist.

Systools are not loaded from this directory. Their contracts and handlers are
firmware, while each table entry declares any required external capability.
Composition can expose only entries whose requirements it supplies; seed
content cannot grant Computer authority.

## 11. Sufficiency

### Tool

```text
emit implementation
sys_ref("code/search")
sys_bind("tools/search", descriptor, at: { ref: "code/search" })
```

Rebinding `code/search` updates the implementation. Replacing the tools
binding changes its descriptor. Setting it to null removes it.

### LLM prompt execution

```text
emit standing prompt
sys_ref("prompt/researcher")
sys_run({ ref: "prompt/researcher" }, input, "researcher")
```

A file-authored prompt takes the import route instead: capture the file as a
blob, then `sys_run` that blob directly — its UTF-8 text is the standing
prompt.

### Computer process or daemon

```text
emit #! program
sys_ref("program/indexer")
sys_exec({ ref: "program/indexer" }, args)
```

The successful result contains `process: ProcessId`. Further
`sys_stdin(ProcessId, at)` writes materialized bytes into stdin. ProcessSession
turns ordered stdout, stderr and exit events into process blocks and Machine
enqueues them on the launching Head. A program may access files, `/dev` or
sockets, but those locations never enter Berry's addressing model.

### Prefix segment

```text
emit task context
sys_ref("task/current")
sys_bind("prefix/task", at: { ref: "task/current" })
```

The binding is the segment. No Segment class exists.

### Compaction

```text
emit summary
sys_ref("memory/current")
sys_bind("prefix/memory", at: { ref: "memory/current" })
sys_bind("window/after", at: { ref: "memory/current" })
```

The exclusive boundary removes the summary and everything it covers from Window;
the same summary enters context once through Prefix. Summary policy and timing
are higher-level policy. Core only provides prefix bindings and a Window
boundary.

### Multi-agent workflow

```text
run several prose entries -> several heads
sys_send block addresses between heads
return results through sys_send
combine or summarize the received blocks
```

No additional core entity is required.

### File tree

Many files standing as one block — the machine's git tree, and portable
content rather than a machine primitive. One manifest message contains a JSON
path-to-index map followed by ordered `block` parts. The parts pin every file
in the DAG; the JSON values only index those parts and are not disguised
BlockIds, so a tree is one address and cannot half-exist. A new version is a
new manifest reusing the unchanged file blocks; moving a Ref to it changes
what a name shows with no bytes rewritten. What a tree MEANS belongs to its
consumer: the screen door serves one as a page's virtual origin, a skills
bundle carries its files in one, and a Computer program may materialize the
graph as a standard directory when filesystem compatibility is needed. The
manifest codec is one reader and one writer; a second reader of the shape
would be the drift this section exists to forbid.

Two Computer roads close the circle without a new primitive. INTO the graph:
a `files`-framed tool streams a workspace directory as named files and the
call settles as one minted tree (§7). OUT of the graph: a workspace program
materializes a tree through the machine's own doors — the tree listing and
the one byte egress — writing a working copy whose source of truth stays the
tree block.

### Agent Skills format

An Agent Skills bundle is a file tree. Its required `SKILL.md` is a message
block with one text part; optional scripts, references and assets are message
or blob blocks pinned by the manifest above.

Progressive disclosure is composition of existing projections:

```text
name + description message -> prefix/skills/<name>
full SKILL.md               -> sys_read({ ref }) only on activation
referenced files            -> sys_read when requested
script                      -> user tool or sys_exec
```

The optional `allowed-tools` field is instruction metadata. It may narrow what
the model should use but can never grant a systool or Computer capability.
Discovery, activation policy and bundle validation belong to content or a user
tool; Core needs no Skill type or directory API.

### MCP

An MCP stdio client is a persistent Computer process plus an MCP protocol
component. It may use a newline `ProcessBridge` for transport framing:

```text
server block  -> sys_exec -> ProcessId
JSON-RPC line -> one-text-part message block -> sys_stdin
stdout bytes  -> newline framer -> process blocks -> launching Head FIFO
notification -> queued input
shutdown -> sys_stop
```

The ProcessBridge owns newline framing only. The MCP component owns JSON-RPC
IDs, protocol-version fields, capability negotiation and any request table.
None belongs in ProcessSession.
Discovered MCP tools can be projected as user tools whose addressed
implementations talk through that component. Resources and prompts become
blocks; subscriptions become ordered process blocks or queued inputs.
Sampling, elicitation and roots are request/response policy implemented by the
MCP component, Heads and Computer programs. A Streamable HTTP MCP client is
likewise a Computer program using its network capability; Berry gains no URL
reader.

Closing stdin, waiting for exit and escalating is already `sys_stop(ProcessId)`,
so the stdio shutdown contract requires no EOF systool. MCP task and application
handles remain JSON data in blocks or runtime state owned by the MCP
implementation, never Head or Core fields.

### ACP

ACP is another JSON-RPC protocol over a long-lived stdio process. When Berry is
an ACP client, the mapping is the same `sys_exec` + `sys_stdin` + ProcessSession
and optional ProcessBridge used for MCP. An ACP protocol component owns request
correlation, permissions and protocol state. Bidirectional requests, streaming
notifications and terminal updates are message blocks with JSON parts; they do
not require bidirectional Head mutation.

When Berry is exposed as an ACP agent, ACP is a driving adapter. It maps a
protocol session ID to a HeadName, admits `session/prompt` content into that
Head's FIFO, maps `session/cancel` to `interrupt`, and renders committed or
transient output as ACP notifications. Several ACP sessions are therefore
several Heads, while connection capabilities and JSON-RPC correlation remain
adapter state. Filesystem and terminal requests remain protocol messages; the
ACP client or a Computer program fulfills them under its configured
capabilities. Core needs no ACP session or Agent entity.

## 12. Step

One Step is the machine settlement around exactly one LLM pass over one
captured HeadState. It is not one block and not the lifetime of a Head. An
LLM-backed tool's temporary Head runs its own Steps; those are not extra LLM
passes of the caller Step.

```text
1. capture one snapshot, the Head tip, epoch and input-queue prefix
2. prepare first-parent `user` message blocks without committing them
3. fold BindingView from the captured tip
4. project prefix, tools, LLM config and Window including prepared inputs
5. compose neutral LlmContext
6. stream and decode LlmEvents into new blob descriptors, an optional
   `assistant` block and tool calls; resolve their exact targets in emission
   order
7. after storing new blob bytes, atomically commit their descriptor blocks,
   the prepared `user`, optional `assistant` and canonical `tool_call` blocks,
   dequeue the captured prefix and advance the Head
8. execute systool barriers in order and fan out each consecutive user-tool
   batch under the same AbortSignal
9. commit exact `tool_result` blocks in emission order and advance the Head
10. if the Head remains open, schedule another Step after committed
    `tool_result` blocks or when an unconsumed queue tail remains
```

There is no durable "landed but not generated" state. Queued inputs are
consumed only by a valid settlement commit. Empty, invalid, aborted or
provider-faulted output commits nothing, leaves the inputs queued and puts the
Head idle; it is retried only by explicit scheduling or recovery policy, never
by an immediate busy loop. Scheduler failures are emitted as structured runtime
faults before the corresponding `idle` notification and are never swallowed as
apparent ongoing work. Recovery schedules an open Head whose last committed
result belongs to an LLM-emitted call, so a crash or restart cannot strand the
required continuation.

Only Head advances its tip. RecordStore commit and head compare-and-set are
one transaction. An adapter cannot mutate graph or heads directly.

LLM sampling is nondeterministic; the committed output is the fact. Pure folds,
address resolution and context composition are deterministic for the StepView.

An LLM request that completed at the provider but did not commit before a
crash may be issued again and may incur duplicate provider work. Tip and epoch
fencing still ensure that at most one generated outcome becomes Head history;
the contract does not guarantee exactly-once provider billing.

## 13. ACI

ACI is the deterministic interface between machine state and the LLM:

```text
context build    blocks + selected blob bytes + BindingView -> LlmContext
output decode    LlmEvent stream       -> optional assistant block + tool calls
action project   pinned content block  -> LLM entry, program bytes or fault
result render    tool_result fields    -> provider-facing result
```

ACI names this LLM-facing machine protocol. It does not add an Agent type to
the machine model.

It contains:

```text
contract.ts      serializable systool contract values
context.ts       pure context composition
decode.ts        provider-neutral output decoding
program.ts       pure executable-content projection
result-render.ts derived provider-facing results and faults
```

Provider adapters only translate between LlmContext/LlmEvent and provider wire
formats. Provider quirks stop there.

Action projection is model-neutral ACI policy. It may recognize one Markdown
program fence inside ordinary model prose, but it never edits
the immutable source block. Declaration, admission, dispatch, `sys_exec` and
composition capability filtering use this one projection. Machine applies its
result and authority checks; Core validates only canonical records and graph
links and never parses model-facing executable syntax.

`SystoolTable` is Machine's immutable map from ToolName to one contract-handler
pair. It is a dispatch table, not a discovery collection. `aci/contract.ts`
defines the serializable `SystoolContract` value used by each table entry.
Machine passes the capability-filtered contracts into ACI context composition;
ACI never imports Machine. Dispatch resolves the same table entry, so there
is no parallel name-to-handler table. ACI adds wording but cannot change
semantics or authority.

Within one block-codec version, a systool ToolName denotes one stable contract.
An incompatible input, target or postcondition change requires a new ToolName
or codec version; recomposition may remove authority but may not reinterpret a
stored call. User-tool contracts remain reconstructible from their trajectory
Bindings and the call's pinned implementation.

The `sys_ref` and `sys_bind` table entries reuse Core's domain input codecs and
its RefRecord and BindingRecord postcondition codecs; they do not restate those
schemas. Because Ref and Binding are core primitives, Core owns these two
storage-native transition contracts, including their canonical ToolNames, and
can validate and fold their linked call/result records without importing ACI.
Core owns no other systool contract. Machine remains the sole source of table
visibility, capability checks and handlers for the complete set.

A successful systool result contains the exact low-level field defined by its
table entry and the Section 10 table. There is no generic `effect`, `change`,
`fact` or `receipt` envelope. Any short acknowledgement shown to an LLM is
derived from that field and is not a second stored statement of the same
outcome. Result rendering may also derive the admitted target's ACI projection,
such as whether that pinned block was an LLM entry or a Computer program. This
is historical observation of the call pin, never a claim about a later movable
Ref and never another
stored postcondition. A fault is structured and says what was invalid and how
to form a valid call. Long instructional prose is not stored in state-transition
methods.

ACI maps the five canonical message roles to each provider's wire roles. It
may adapt representation, but it cannot erase the `tool_call`/`tool_result`
identity or invent another persisted role taxonomy.

The identity prefix stays minimal. Operational guidance is stored in separate
message blocks under `prefix/*`; exact tool schemas still come only from the
capability-filtered SystoolTable. Skills and workflows use the same content
mechanism.

### Priors first

The model is a fixed component: its output-format priors are facts of the
machine's environment, not defects to instruct away. Every model-authored
input therefore has a total reader over the shapes those priors produce.
Admission reads charitably, stores only the canonical record, and the ack
states the canonical reading, so the canon is taught by success instead of
by fault. Provider-adapter wire normalization is this same law applied at
the provider boundary.

Charitable readings are enumerated laws, each pinned by a tape witness,
never ad-hoc guesses: value-embedded addresses on reserved binding keys lift
to `at`; an `{at: …}` husk around a BlockAddress unwraps; a bare 64-hex
digest restores its `sha256:` tag; a descriptor `name` equal to the derived
ToolName is dropped; a tool's own sibling fields folded into its `at` object
unfold to their canonical place beside it, a field already standing beside
the address winning over the folded copy. An input no enumerated reading can
disambiguate is refused, and the refusal teaches the mending act with a mend
computed from the observed shape — an unconditional mend text teaches the
wrong act on most firings. Strict writing remains at
permanence boundaries: a hash pin never heals a typo, and `applyRefs`,
Head-name reuse and the canonical codec stay strict.

A pass's calls are metered before admission. A degenerate completion repeats
one call without end, and each repeat would mint a call block and a fault
block that stand in every later window: identical consecutive calls collapse
into their first, which carries the count, and the output is bounded by a
composition limit whose overflow lands as one inert record naming what it
dropped. Both state what they did — a truncation the model cannot see is the
same lie as a silent empty success — and neither eats the fault's own
teaching.

### Eval loop

```text
transcript -> minimal witness -> responsible component -> fix -> regression eval
```

Failure responsibility:

| Responsible component | Fix location |
|---|---|
| Core invariant or fold | `core/` and a property test |
| Machine sequencing, interruption or recovery | `machine/` and a scenario test |
| LlmContext, wording or output decoding | `aci/` and an eval |
| Provider wire behaviour | that LLM adapter |
| Capability or secret wiring | `composition/` and an integration test |
| Missing instruction | boot content, tool or skill |

A prompt change never substitutes for a deterministic code fix.

### The diagnostic plane

The record is the truth; the diagnostic plane is what the machine SAYS
about itself while producing it. It is lossy by design, nothing on it
ever becomes a block, and it exists because attributing a defect to a
layer (§13) is guesswork when no layer speaks.

`ports/log.ts` holds the contract — the one port every layer may speak,
because it is not a world the machine acts on but a window out of it.
Composition builds the hub (`adapters/log/hub.ts`), hands each part its
`Channels`, and owns the levels; a part wired without one says nothing,
so tests are silent by construction.

The laws: the gate is one integer compare and it comes FIRST (fields may
be a thunk, so a disabled trace call costs nothing); a log call never
throws — a broken sink loses a line, never the work; the message is a
constant and everything variable is a field; records normalize at
construction (credential-shaped keys masked, `secret()` values
unloggable, errors shaped, cycles cut); and every rendered line passes
composition's redactor, the same one the record plane uses — this is the
one door where a live key would otherwise reach a terminal.

| Channel | What it accounts for |
|---|---|
| `berry` | boot, listening, shutdown; every fault is logged at its CAUSE, once |
| `machine.scheduler` | input arriving, wake, each Step's verdict, retries armed, interrupts |
| `machine.step` | what a pass settled on the tape, and each call's dispatch and outcome |
| `machine.process` | launch, detach at the budget wall, exit |
| `llm.openrouter` | the request's size, stream open, per-delta text at `trace`, what closed |
| `server.http` | every door: method, path, status, ms |

`LOG` dials it in the shape operators know: `LOG=debug`,
`LOG=info,llm.openrouter=trace`, and a prefix lifts everything under it
(`LOG=machine=debug`); levels are fixed at construction, because logging
is composition policy. `LOG_FORMAT=json` renders the same records as
NDJSON. `npm run dev` runs at `debug` unless the caller says otherwise.

One boundary, one account: the wire speaks at `llm.openrouter` (the
request, the stream, the raw chunk at `trace`), the tape speaks at
`machine.step settled` — and nothing between them re-derives their
numbers, because two counters of one quantity that can only agree are one
witness asked twice.

## 14. OOP boundaries

OOP makes mutable-state responsibility explicit; immutable values stay values.

Machine-domain stateful classes:

```text
Machine        controls scheduling and coordinates Steps
Head           validates transitions over one captured HeadState
ProcessManager owns the active ProcessId registry and admits process records
ProcessSession controls one active Computer process and its ordered event drain
```

Adapters may encapsulate transport state but never machine state. For example,
a ProcessBridge implementation owns only its uncommitted framing buffer, and an
LLM adapter may own one provider connection. Composition owns their lifetimes.

Immutable values and pure transformations:

```text
Block, Provenance, Message, MessagePart, Fault, BindingRecord,
BindingView, BlockAddress, Enqueued, ProcessId, ProcessRecord, ProcessEvent,
SystoolContract, LlmConfig, LlmContext, LlmEvent, LlmOutput
hash, resolveBlock, foldBindings, projectPrefix, composeContext
```

Dependencies are explicit constructor parameters. Service locators, ambient
lookup tables and mutable collection exposure are forbidden.

### Responsibilities and sources of truth

| Fact | Single source of truth | Responsible component |
|---|---|---|
| Canonical block record and commit order | RecordStore | Core codec and graph laws |
| Block provenance | immutable `Block.provenance` | Machine admission and Core schema |
| Blob bytes | BlobStore | Core BlobId law |
| Blob byte length | BlobStore bytes | Core size-admission law |
| Blob descriptor media type | immutable `blob` block | Core blob codec |
| Ref name and target | exact `ref` field of a validated `sys_ref` result | Ref transition |
| Current Ref and local application order | applied result IDs in RecordStore | Ref transition |
| Head tip, epoch, status and input queue | HeadState in RecordStore | Head aggregate |
| BindingView | first-parent fold of validated `sys_bind` results | Core binding fold |
| Tool-call outcome | first contract-valid terminal result on the invoking path | Machine call coordinator |
| User tool declaration and movable address | `tools/*` Binding | tool projection |
| Call admission and graph pins | immutable `ToolCall.targets` | Machine call admission |
| Ref and Binding transition semantics | Core domain codecs | Core Ref and Binding modules |
| Systool dispatch entry, visible contract and handler | Machine SystoolTable entry | Machine command boundary |
| Systool authority and secrets | composition | host configuration |
| Active Step and AbortSignal | Machine runtime | Machine scheduler, fenced by persisted epoch |
| Active ProcessId lookup | ProcessManager active-session map | ProcessManager |
| Process launch call and Head | canonical `ProcessId` | Core process codec |
| Active process lifecycle and stdin | ProcessSession | ProcessSession |
| Process record admission | ProcessManager | ProcessManager |
| Uncommitted process framing | ProcessBridge buffer | ProcessBridge |
| Persistent process output order | launching Head FIFO | Machine process coordination |
| Tool process output order | terminal `tool_result.parts` | Machine call coordinator |

Snapshots, indexes, projections and provider renderings are derived views. They
may be cached but never edited as independent state. StepView is one such
projection over a snapshot and the Step's own committed facts. ProcessManager's
private active-session map is ephemeral owned state, not an ambient lookup
table; its entries follow ProcessSession creation and closure. An adapter
translates or persists; it does not define domain policy.

## 15. Laws to implement first

1. One versioned canonical codec validates, hashes, stores and transfers blocks.
2. Roots, parents and topological commit order always form a valid Merkle DAG.
3. Blocks and blobs are immutable after their IDs are accepted.
4. `RecordCommit.applyRefs` contains only IDs of successful `tool_result`
   blocks validated against their referenced `sys_ref` calls; the exact `ref`
   field is the sole source of the applied name and target and must match the
   call's pins. Each result ID is applied at most once, and importing the block
   changes no current Ref.
5. First-parent folding recognizes only results validated against their
   referenced `sys_bind` calls and pinned targets, and gives deterministic shadow
   and null-clear semantics; matching a field name alone changes no BindingView.
6. Every typed BlockId exposed by a known payload codec, including
   `MessagePart.block`, `ToolResult.call`, non-null `ToolCall.targets`,
   `RefRecord.block` and `BindingRecord.at.block`, is a direct parent unless
   that ID is already present. Required attachments come first, followed by
   codec-ordered references; additional parents never import bindings.
7. Block IDs pin; graph, Ref and Head resolution uses one StepView: the captured
   RecordSnapshot plus only same-Step settlement facts and earlier blocks in the
   current topologically ordered commit.
8. RecordStore atomically commits blocks, Ref applications and Head changes,
   and every adapter passes the same contract suite.
9. Head advancement compares both tip and epoch. Every Head is an LLM cursor;
   `sys_run` and LLM-backed tools may create one, while Computer execution
   never does.
10. A Head input queue contains only BlockIds. Enqueue rejects dangling blocks,
    preserves RecordStore commit order and never changes the running Step's
    captured state.
11. Interrupt fences stale completion before a later Step; Head close
    atomically fences work, terminalizes its committed `tool_call` blocks and
    preserves queued inputs. A self-targeted `sys_close` commits its own result
    once and terminalizes only the other unfinished calls. Close rejects a Head
    that owns an active persistent ProcessSession. Terminalizing an LLM-backed
    user call first brings that Head's persistent sessions to `exit` or `lost`,
    then closes the temporary Head.
12. After any newly generated blob bytes are durable, input-queue settlement
    atomically writes their descriptor blocks, first-parent `user`, optional
    `assistant` and `tool_call` blocks, dequeues exactly the captured prefix and
    imports no bindings.
13. User tool declaration and dispatch derive from the same `tools/*` Binding
    and key. Its descriptor only declares the tool. An LLM implementation uses
    one temporary Head; a Computer implementation uses none. Admission pins the
    selected implementation in the call before dispatch. Composition seeds a
    user tool through that same representation. It may revise a still
    Machine-owned seed, but never overwrites a key whose latest valid binding
    call is LLM-authored.
14. Each SystoolTable entry pairs one contract with one handler; ACI consumes
    the filtered contract values, and each entry declares any required
    external capability. Bindings cannot grant authority. A call dispatches
    only with non-null, contract-complete targets and current authority. A call
    admitted with `targets: null` stores its exact admission fault, remains inert
    forever and settles or recovers with that same fault. Dispatch never
    re-resolves a movable address.
15. Prefix, tools, `window/after`, `llm/config` and LlmContext composition are
    deterministic for a StepView. Window never exposes a `tool_result` without
    its `tool_call`; an explicit boundary that splits the pair faults, and the
    pair recording the applied `window/after` binding never enters Window. A
    filesystem seed is loaded in canonical path order, Machine requires its
    identity explicitly, and admitted records retain no filesystem paths.
16. Message parts round-trip in order; prepared input, explicit Prefix and the
    direct blob target of the current `sys_read` continuation may materialize
    bytes, while nested and historical Window references remain descriptors.
    LlmEvents preserve provider stream order. Provider projection groups each
    emitted call batch before its ordered results and bounds a stalled stream
    with a structured timeout fault. Raw and singly-fenced shebang messages
    project to the same program bytes without rewriting their source blocks;
    malformed program wrappers fault and never fall through to an LLM tool
    Head. Core does not parse executable presentation syntax.
17. ProcessSession alone consumes each ordered ProcessEvent stream; each active
    stream contains exactly one final `exit` and no later event. ProcessSession
    rejects stdin writes after stdin closure or exit. Every process block carries
    a ProcessId whose decoded call is its admitted `tool_call` at `parents[0]`;
    its decoded Head identifies the claimed launch context. Local process
    creation additionally requires Machine authority and ACI program projection,
    while imported records trigger neither. Persistent output commits with
    one enqueue on that Head. Computer-backed tool result parts preserve output
    order and expose byte frames as blob descriptors; its ordered audit parents
    retain all process records. Equal BlockIds never collapse repeated stream
    occurrences in either sequence.
18. Decoded, admitted text and JSON stay inline. Machine persists binary,
    oversized or undecoded stdout/stderr bytes first, then atomically commits
    their descriptor before the referencing process block. A Computer-backed
    user-tool result may reference that same descriptor directly while attaching
    the process record that proves its origin. Process stop closes stdin, waits
    and escalates while the same drain remains active.
    `Computer.exec` never associates one ProcessId with two processes. New
    `sys_stdin` and `sys_stop` calls require an active ProcessId; recovery may
    reconcile an already admitted call. Adapters never commit records directly,
    and recovery emits `lost` rather than fabricating `exit`.
19. A durable `tool_call` has at most one `tool_result` on its invoking
    first-parent trajectory. That result must satisfy the resolved contract;
    indeterminate Computer operations require reconciliation before replay.
20. A committed `tool_result` on an open Head schedules the continuation
    that includes it; a Step does not stop with an unprojected tool outcome.
    ACI renders exact faults and derived consequences of successful
    postconditions from their immutable call pins.
21. Parallel results land in original call order.
22. When their required capabilities are granted, tool, long-lived Head,
    Computer process, prefix segment and compaction are constructible using
    only the initial systools.
23. `sys_read` accepts only BlockAddress, pins it at admission and returns
    exactly one `block` part. It never accepts HeadName, walks a trajectory or
    applies Window, BindingView or process-stream policy.
24. ProcessSession preserves bytes and event order but never owns protocol
    framing, request correlation or session semantics. An optional
    ProcessBridge port owns framing without calling Machine or stores. It is
    total over bytes, preserves order and returns malformed residual input as
    bytes; MCP, ACP and similar protocols implement their remaining state above
    the Computer port.
25. Every model-authored input has a total charitable reader over its
    producer's format priors: admission reads the enumerated natural shapes,
    stores only canonical records, and the ack states the canonical reading;
    a refusal teaches the mending act. Each charitable reading is an
    enumerated law pinned by a tape witness. Strictness remains at permanence
    boundaries: hash pins, `applyRefs`, Head names and the canonical codec.

Feature implementation starts only after these laws have executable tests.

## 16. Admission rule

Before adding anything to core, ask:

1. Can blocks, blobs, refs, bindings, heads or Computer already express it?
2. If yes, why is it not content composed from those primitives?
3. Which impossible effect requires a new systool?
4. Which class stores and controls the new mutable state?
5. Which test makes its invalid state unrepresentable?

Without exact answers, the feature stays outside the machine waist.
