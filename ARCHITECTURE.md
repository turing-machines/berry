# Berry — Architecture

Status: implementation contract. This document is the law list; code
renders it. Each section answers exactly one question, each law is
stated once, and everything expressible on the machine lives in
Sufficiency (§21) as proof of the machine's sufficiency — never in the
core sections.

## 1 Machine

Berry is a language machine. Its native compute pass is one Model
generation; immutable blocks are its memory; a computer is an external
environment reached through a port.

Four primitives:

```text
Block     immutable addressed record
Blob      immutable addressed bytes
Store     the trajectory's one table of keys — a value and/or a block
Head      named cursor at the end of a trajectory
```

A **trajectory** is the first-parent path ending at a head — a graph
property, never a mutable object.

The machine holds no concept of what is built on it, as hardware holds
no concept of programs: there is no core type for agent, tool
implementation, memory, compaction, task, workflow, planner, skill or
UI. Each is an arrangement of the four primitives, and §21 proves it.

1. Append-only: a settlement advances a Head; a branch creates a new
   Head at an existing block; a merge advances one Head with another
   trajectory's tip as an additional parent; reading older blocks moves
   the observation window, never a cursor.
2. Head is the write cursor, Window the read aperture. Conflating them
   would turn a context change into a history mutation.
3. The standing prompt is the prompt for the next stochastic pass, not
   machine authority. Tool calls are the structural control channel;
   generated prose stays inert until a structural act gives it a role.
4. Tokens and media chunks are transient; the durable unit is a settled
   block. An interrupted generation produces no `assistant` block, and
   bytes already emitted to an external device are that device's record,
   never promoted into a finished response.

## 2 Identity

```ts
type Opaque<T, Name extends string> = T & { readonly __type: Name }
type BlockId = Opaque<string, "BlockId">
type BlobId = Opaque<string, "BlobId">
type HeadName = Opaque<string, "HeadName">
type ToolName = Opaque<string, "ToolName">
type MapKey = Opaque<string, "MapKey">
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
```

1. `BlockId` and `BlobId` are `sha256:<64 lowercase hex>`. Domain and
   codec-version tags live in the hashed preimage, never in the text;
   the carrying field defines a digest's role. (A word beside the digest
   reads as strippable decoration, and models strip it.)
2. Only the canonical codec mints IDs; parsing validates the encoding;
   store admission recomputes the hash from canonical bytes.
3. One canonical JSON codec: finite numbers only, one number encoding,
   one object-key order — keys sort by Unicode code point, equivalently
   UTF-8 byte order; host iteration never affects an ID. Its version
   bounds the maximum encoded block size and the maximum nesting depth —
   larger payloads are blobs. There is no second serializer. The
   cryptographic primitives — sha256 for identity, and the Ed25519
   sign/verify behind the §15 seal — through the host crypto are
   Core's sole permitted host imports; both are deterministic
   functions of their inputs. Key generation and randomness stay
   composition's (§19.3) — Core never mints a secret.
4. `Block.id` is computed by the one Block constructor — a verified
   derived value, never caller-supplied.
5. All name types are opaque; conversion happens only in validating
   boundary constructors; casts between identity domains are forbidden.
6. `Bytes` is a transient boundary carrier: every port transfers
   exclusive ownership or copies before retaining; reads return fresh
   copies or immutable views; no stored blob observes later mutation.
7. `HeadName` addresses persisted Head state, `ProcessId` one runtime
   Computer session; neither is a block identity, and no operation guesses
   a target domain from a string.

## 3 Block

The block itself is FROZEN CANON: `BLOCK.md` states the atom — the
five-field envelope, its identity recipe and the canonical codec — and
witnesses pin both the document's digest and the recipe's golden
vectors. The laws here govern what rides IN the block and how the
machine reads it; they build on the base and never alter it.

```ts
type Provenance = Readonly<{ kind: string; data: JsonValue }>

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
  | Readonly<{ role: "tool_call"; tool: ToolName; input: JsonValue
               targets: ToolTargets; repeated?: number }>
  | Readonly<{ role: "tool_call"; tool: string; input: JsonValue
               targets: null; fault: Fault; repeated?: number }>

type Fault = Readonly<{ code: string; detail?: JsonValue }>

type ToolStatus = "ok" | "fault" | "cancelled" | "indeterminate"

type OkResult = Readonly<{
  role: "tool_result"
  call: BlockId
  status: "ok"
  extension: Readonly<{ [key: string]: JsonValue }>
}>

type FailedResult = Readonly<{
  role: "tool_result"
  call: BlockId
  status: Exclude<ToolStatus, "ok">
  fault: Fault
  parts?: readonly MessagePart[]
}>

type ToolResult = OkResult | FailedResult
type Message = ContentMessage | ToolCall | ToolResult

type BlobRecord = Readonly<{ blob: BlobId; mediaType: string
                             size: number }>

type ProcessRecord =
  | Readonly<{ process: ProcessId; event: "stdout" | "stderr"
               part: MessagePart; path?: string }>
  | Readonly<{ process: ProcessId; event: "exit"
               code: number | null; signal: string | null }>
  | Readonly<{ process: ProcessId; event: "lost" }>
  | Readonly<{ process: ProcessId; event: "suspended" }>
  | Readonly<{ process: ProcessId; event: "revived"
               program: BlockId; args: readonly string[]
               view?: SpawnViewAsk }>
```

(`view` is the recorded display offer §12.8's revival re-provisions —
the one decoder answers the spawn handler and the revival chain
alike.)

1. Initial BlockTypes: `message`, `blob`, `process`. The set is open;
   unknown types are transportable and inert.
2. `type` selects the payload family and codec; `role` exists only
   inside `message` and selects Model semantics. They are different facts:
   removing `type` forces non-dialogue records into fake roles, removing
   `role` erases canonical dialogue and tool order.
3. The five roles are stored canon, not one provider's names; adapters
   translate them to wire forms and back.
4. `provenance` is assigned at Machine admission, preserved on import,
   never taken from a Model payload. Role describes the record;
   provenance records the production path. Core validates only the
   `{ kind, data }` envelope; boundary constructors define known kinds
   (`machine`, `model`, `process`, `adapter`); unknown kinds ride as
   metadata. Provenance resolves nothing and grants nothing — a hash
   proves integrity, not real-world identity.
5. A MessagePart is inline text, inline JSON, or one pinned block
   reference. It never repeats the target's type — the target's
   `Block.type` controls projection. Stored parts never hold a key or
   an unresolved reference — pins only.
6. Modality is data: media are bytes in BlobStore, described by a `blob`
   block, referenced through a `block` part. The same blob may appear as
   input, output or tool result. New media need adapter support, never
   new core entities.
7. `BlobId` identifies bytes only. Media type lives in the descriptor
   block; two descriptors may describe one BlobId differently; `size` is
   a verified projection of the bytes and admission rejects a mismatch.
   MMI uses the selected descriptor, never a BlobId-global table. A
   descriptor's provenance may carry `name` — the name the bytes wore
   at their door; projections and clients read it as presentation
   metadata, never identity, and nothing resolves it.
8. A process record has no message role; Machine wraps one in a `user`
   message only when it lands on a trajectory (§7.3).

## 4 Graph

1. A root has no parents. A block appended to a Head has the previous
   tip at `parents[0]`; a `process` block has its launching `tool_call`
   there.
2. `parents[1..]` are operation-required attachments in contract order,
   then payload-codec-ordered references. That order is DETERMINISTIC
   because it enters the id — two producers of one fact must mint one
   block — and it carries no reading: no fold or projection consumes
   relative order past `parents[0]` today, and a consumer that needs
   one must state its law here first, because an order relied upon
   without a law is drift bait.
3. Ordered parents are distinct; the constructor skips exact duplicate
   IDs only — no reachability search, no transitive minimization, and
   admission validates but never rewrites the list.
4. Every parent exists in the store before the commit or earlier in the
   same topologically ordered commit. Self, forward and missing parents
   are invalid.
5. `BlockId` hashes the block domain tag, codec version, type, payload,
   provenance and ordered parents. `BlobId` hashes the blob domain tag,
   codec version and bytes.
6. Stored blocks and blobs are immutable.
7. Every typed BlockId a known payload codec exposes —
   `MessagePart.block`, `ToolResult.call`, non-null `ToolCall.targets`
   values, `StoreRecord.block`, a signature value's `over` (§15), a
   revived process record's `program` (§11.13) — is a direct parent
   unless that ID is already present. Every pin's reachability
   guarantee is LOCAL — exposure or a §5.7 gate rule — never an
   ancestry accident a recomposition could sever. An admission
   refusal NAMES the block it refused — the fault carries the id,
   because a whole-commit refusal over many blocks otherwise hides
   its culprit.
8. A merge is a Head advance whose block carries another trajectory's
   tip as an additional parent; that tip commits to its whole fragment
   through its own parents, and the other head is unchanged. Content
   references are not merges, and `merge` is not a block type. The
   word is reserved for the tip case — the §14.11 callee return is the
   machine's one merge — while the delivery (§7.3) is the same
   two-parent shape generalized over an arbitrary addressed block: the
   letter rides as the additional parent and its closure enters the
   ancestry transitively, so merging a whole line is the special case
   where the letter is its tip (a closure delivery's evidence, §6.7).
   Merging never ends the sending line: a spawned head feeds its
   caller with every delivered send and dies only by close (§6.7);
   the callee alone couples merge and close as one deliberate act
   (§14.12 — a call returns once).

## 5 Store

```ts
type HeadChange = Readonly<{
  name: HeadName
  expect: Readonly<{ tip: BlockId; epoch: number }> | null
  tip: BlockId
  epoch: number
  status: "open" | "closed"
  dequeued: number
  enqueued: readonly BlockId[]
}>

type RecordCommit = Readonly<{
  blocks: readonly Block[]
  headChanges: readonly HeadChange[]
}>

interface RecordSnapshot {
  block(id: BlockId): Block | undefined
  blockIds(): Iterable<BlockId>
  head(name: HeadName): HeadState | undefined
  headsInNameOrder(): readonly HeadState[]
}

interface RecordStore {
  readonly line: string   // §5.13: the store's LIFE, minted at birth
  snapshot(): Promise<RecordSnapshot>
  commit(change: RecordCommit): Promise<void>
}

interface BlobStore {
  put(bytes: Bytes): Promise<BlobId>
  get(id: BlobId): Promise<Bytes | undefined>
}
```

1. Block append and Head changes succeed or fail as one atomic
   commit; a conflicting commit fails without partial effect.
2. One commit carries one composed
   HeadChange per Head — intra-commit mutation order is never implicit.
   A HeadChange asserts `expect` (null asserts creation), then sets
   tip, epoch and status, drops the first `dequeued` queued entries and
   appends `enqueued`; the store applies it whole or fails the commit,
   and transition legality stays the Head aggregate's (§6.1).
3. A repeated BlockId or BlobId is accepted only for identical canonical
   bytes — through the one verifying constructor a mismatched repeat is
   UNREPRESENTABLE rather than checked (every admitted id is a
   recomputation, §2.2, so presenting two contents under one id needs a
   hash collision, not a bug); re-admission is idempotent
   and creates no second occurrence; stores retain and return no mutable
   aliases. Reads re-decide identity: bytes that no longer hash to the
   requested id are a storage fault — distinct from missing, never
   content.
4. A snapshot exposes one complete commit boundary; commit order and
   block order inside each commit are preserved.
5. The store level holds no name table: the head's map (§8) is a
   fold of the chain itself, so a commit carries only blocks and Head
   changes and derived state rebuilds from the log alone (§5.8).
6. Head creation is explicit local state. Imported blocks alone cannot
   create a Head or schedule work; exposing or running a copied graph is
   a separate explicit commit. Copying preserves IDs and the DAG; no
   Transfer entity exists. The unit of copy is a closure — a block
   travels with its transitive parents, so §4.4 holds in the
   destination by construction. Its one byte form restates the closure
   and nothing else: canonical block lines in closure order, one empty
   line, then each distinct blob's bytes in first-descriptor order —
   sizes, identities and even the codec version all come from inside
   the blocks, so the form carries no manifest, and a hole, a byte
   flip, a truncation or a trailing byte is undecodable rather than a
   smaller bundle; block order is validated as parent-closure — any
   accepted order is parent-closed and every ID re-verifies on the
   destination floor. An import may additionally request delivery to a
   named Head: the arrival becomes its own metadata block (§7.1) — the
   roots ride as parts, the closure as parents — enqueued through the
   one ingress path, so the trajectory holds evidence a closure exists
   while the content stays inert; without the request the landing is
   silent to every Head. The arrival notice teaches the adoption
   gesture beside the inertness — load a root, adopt content by
   storing what stands, never by rebuilding it — because a live machine told
   only "no entry" reimplemented from scratch a tool whose working
   implementation sat addressable inside the closure it had just
   received, and the copy it typed drifted from the original. The
   notice also names the wiring the arrival brought: the settled
   store records among the blocks the store had not seen, read by the
   one §8.4 reader and folded in closure order — later shadows earlier,
   null removes — listed in canonical key order as key, the BLOCK the
   source wiring named (§8: the record carries admission's resolution,
   the one truth of what the source ran) and the record block that
   names it. The listing holds ADOPTABLE wiring the delivery head does
   not already hold: `window/after` never enters (a position on its
   own trajectory is not wiring, and re-emitting a foreign boundary
   refuses at the write, §9.4), and an entry whose block already
   stands under the same key on the head is dropped — wiring identity
   IS block identity, because entries are their content-addressed
   blocks, and a divergent twin of the local seed re-records the same
   wiring under the same block ids; a live listing of five standing
   tools plus a foreign boundary once invited five no-op re-emissions
   and one wedge. A store entry is trajectory-local (§8.4) and never
   takes effect from an import, so the listing is evidence beside an
   adoption teaching — store the listed block's id under your own key,
   one call, a link that never copies — because a live machine taught
   adoption in the abstract still reran its standing create ritual and
   retyped, byte for byte, a script it had already read three times,
   and another handed only a dangling name hunted the workspace
   filesystem for a program whose blob sat addressable in the store,
   declared it absent and rewrote it from scratch in a different
   language. Whichever
   door lands the closure composes the same arrival evidence — a chat
   send carrying a bundle attachment lands the same closure with its
   own message as the delivery block; one mechanism, never two. A
   delivery through the outward door (§10) additionally lands its
   ORIGIN in the evidence: the §15 signature value the sender's
   machine minted and the composition's own label for the admitted
   key. Presence is the verdict — the door verified BEFORE admission,
   the evidence wears the door's provenance, and the stored value
   stays re-verifiable by the one §15 pure reader forever, so a false
   "verified" is unrepresentable, not discouraged; a hash proves
   integrity, never real-world identity (§3.4) — the label is the
   composition's word, and naming stays content's business. The
   ingress commit carries only blocks the
   store has not seen — §5.3 makes re-admission idempotent, so the
   filter is log hygiene, not law.
7. Known-payload admission validates immutable cross-record claims: a
   `tool_result.call` names a `tool_call` on its first-parent path with
   no earlier result there; a `process` block's first parent is the
   admitted anchor its ProcessId decodes to — the launching `tool_call`,
   or the `revived` process record a revival chain (§11.13) derives its
   successor from. Whether that anchor had Computer authority is a
   Machine fact, not a portable one — imported process records are
   inert evidence, and storage can never turn an addressed call into
   Computer history.
8. Derived indexes are rebuildable from canonical records and applied
   changes.
9. Blob bytes become durable before the RecordStore commit that
   references them; failure leaves at worst an unreferenced blob, never
   a committed dangling reference.
10. Adapter failures surface as common storage faults at the port;
    `RecordSnapshot` and `HeadChange` carry no paths, handles,
    transactions or adapter errors.
11. There is no delete. A future `shred` destroys external decryption
    material, never mutates records, and its read result is distinct
    from missing. Clearing a store key and closing a Head
    are not erasure, and no adapter may report them as erasure.
12. A snapshot yields captured HeadStates in canonical name order for
    boot and recovery; scheduling never rescans the store.
13. The store carries its LINE identity: minted once when the store's
    life begins, stable across reopen, gone with the store — a fresh
    store is a fresh line. It names the store's LIFE, never any
    content: no block id derives from it, and content-derived ids
    cannot serve in its place — two fresh boots of one seed are
    byte-identical. Surfaces scope their glass-local memory to it
    (the machine is the SSOT of what is shown), so an arrangement
    never outlives the line whose entities it references — a reset
    machine once met a glass still holding the dead line's panes and
    drafts.

First adapters: `FileRecords` and `FileBlobs`; their log, locking and
atomic-replacement strategy are private. Any successor implements the
same ports and passes the same contract suites with no Core or Machine
change.

## 6 Head

```ts
type HeadState = Readonly<{
  name: HeadName
  tip: BlockId
  epoch: number
  status: "open" | "closed"
  inputQueue: readonly BlockId[]
}>
```

1. `HeadState` is the persisted value; the Head aggregate validates
   transitions; RecordStore stays the durable truth.
2. `epoch` is a non-negative safe integer; a transition faults before
   overflow.
3. Advancement is compare-and-set on tip and epoch; a mismatch applies
   nothing; it dequeues only the captured input prefix — later arrivals
   stay queued.
4. One Machine instance runs at most one Step per Head. The persisted
   CAS is the correctness fence across competing instances, recovery and
   late completion; the runtime scheduler is only a local efficiency
   guard.
5. `inputQueue` is a durable FIFO of BlockIds. Enqueue accepts a block
   visible in the commit snapshot or created in that commit, so a queued
   input can never dangle. Arrival during a run changes neither the
   captured tip nor `epoch`. Buffering strategy is adapter detail;
   messaging protocols build above the queue, not inside it.
6. Branch creates a new Head at an existing block — the Machine stays
   the owner, so every new Head is a branch of the shared DAG; a fork
   is the other act, a copied graph run by another Machine under its
   own authority (§5.6). Head names are durable identities and are
   never reused, even after close — a MapKey is the movable name,
   a HeadName is not. A machine-minted HeadName derives from the minting call's
   BlockId — no stored map. The minted namespaces (`call/` for driven
   callees, `run/` for `sys_run` branches) belong to the machine: a
   SPOKEN birth name — the model's `sys_run name` or the door's — is
   refused `head_name_reserved` inside them by the one constructor
   both gates read, because a child named into `call/` would be a head
   the scheduler lawfully never runs (§7.11) and a `run/` claim would
   wear a minted identity it was never issued.
7. Close is one commit: epoch increments, status closes, and unfinished
   committed calls terminalize. The one-shot ending (§13.3) is this
   same commit composed by the settlement. A self-`sys_close` commits its own
   success there and terminalizes only the others. The
   active-ProcessSession refusal is the `sys_close` gesture's alone; a
   machine-driven close (§14.12) closes such a Head anyway — the
   session's later records land as unattached evidence and the orphaned
   process is asked to stop, only its recorded `exit` proving
   termination (§11.13). Queued inputs stay readable, never processed.
   THE CLOSURE DELIVERS ALONG THE LINK — the exit-signal law: a
   closing Head whose standing `head` note names a caller with
   an open Head enqueues one machine-composed evidence block on that
   caller — the closed name plus the Head's LAST WORD, its tip as it
   stood before the closing machinery, pinned and loadable. A delivery
   is machinery, never the word: the pin walks past the closing pass's
   own delivery wraps — a driven worker whose closing pass consumed "close
   now" and emitted only the call once delivered the wrap of that
   very nudge while its report stood one block behind, and the caller
   hunted the filesystem for a result the closure held. So a
   spawned computation's death is never silent to its launcher,
   mirroring the delivered process terminal (§11.13). The note IS the
   link: clearing it is unlink; a note naming no caller — a peer holds
   none, a callee's §14.11 law note deliberately omits the field —
   delivers nothing, because a callee returns by the §14.11 merge
   and never twice. THE FORK OF THE CLOSURE: a waiting head — its note
   declaring the serving lifecycle (§13.3) — is awaited by NOBODY;
   its close is a fact of the record, never a delivery, and no pass
   is spent on the caller to acknowledge a hang-up: the record
   already states the close, and a caller that hung up must not be
   woken to hear it. There is no parent field and no exit value: the
   link is standing data, the return value is the trajectory's own
   last block.
8. Every Head is a Model cursor. Computer execution never creates or
   advances one; persistent output only enters a FIFO.
9. The persisted CAS stays the one correctness fence (§6.3); catch-up
   after a lost fence is bounded by its CAUSE. An OWN-fence retry is
   congestion — unbounded, silent, a doubling delay from 1ms — while a
   FOREIGN-fence recomposition is staleness: eight recompositions from
   fresh reads, then the loser stops and reports, because a target that
   moved eight times mid-compose is a livelock, not a race.

## 7 Input

```text
send(to: HeadName, block: BlockId)
interrupt(head: HeadName, cause?: BlockId)
```

1. `send` resolves its target once, enqueues one BlockId on the target
   and never copies the sent content. Two sends are two entries. The
   enqueued block may itself be machinery: `sys_send` enqueues its §7.5
   envelope, which — like the §7.3 delivery wrap — is never mistaken
   for the head's own word. A closed
   target faults — input is never silently dropped; exhaustion is a
   storage fault, not a hidden capacity policy.
2. `enqueue(head, block)` is the Head mutation. `sys_send` is its
   Model-facing entry; external adapters enqueue through Machine ingress
   and synthesize no call for a send. The other door gestures — run,
   model, close (§10.D2) — are deterministic machinery and leave their
   own machine-authored call/result footprint pairs, the same shape the
   model's gesture leaves, so the record reads one vocabulary whoever
   performed the act.
3. Delivery: at the next settlement the captured queue prefix becomes
   chained first-parent `user` blocks in queue order, each holding one
   `block` part naming the transferred block and attaching it as an
   additional parent unless already one — the §4.8 merge shape over
   the letter instead of a tip, so every delivery pulls the
   letter's closure into the head's ancestry. The wrap wears machine
   provenance with the one delivery op the §6.7 last-word walk reads —
   an envelope is never mistaken for the head's own word — and the
   `user` role; the referenced block keeps its own provenance. No
   Delivery type, no MapView import; delivery metadata is its own
   block before enqueue.
4. Delivery blocks are prepared before the provider call; only the
   settlement commit that appends them with the decoded output dequeues
   them and advances the Head. Provider failure or a crash leaves them
   queued; a bare interrupt flushes them (§7.7) — the cancel is the
   user's own loud answer to the accepted input. The queue is served
   truth: the record door carries it as blocks, so no client invents
   a pending mirror.
5. A successful `sys_send` commits its source result and the target
   enqueue atomically. THE SENDER RIDES THE DELIVERY: what enqueues is
   a machine-minted envelope — one `block` part naming the sent
   message, with the sending head in machine provenance
   (`op: "send"`, `from`), the fact of the ACT no payload can forge
   (§12.6's provenance discipline at the send seat). Projection
   renders the envelope transparently — the inner message at full
   depth; without the sender's mark a receiver answered a phoned-in
   request into its own chat and the caller on the line never heard
   back. WHO SPEAKS IS PART OF THE WORDS: words are the speaker's
   own — no head asks another what to say; a foreign head's delivery
   wears its source and the head's own words stay bare.
   THE ROLE IS AN ADDRESS: a spawned
   head may address its caller as `"caller"` wherever a head name is
   expected — the standing `head` note resolves it at admission,
   dispatch and the debt derivation alike, and the ack states the
   resolved name; a head without a note keeps the literal. The word is
   the machine's own vocabulary, and a reader that refused it as an
   address once turned a lawful delegation into a caller-audible
   "failure". THE ASKED
   ANSWER RETURNS: `reply` on the envelope is the sender's DECLARED
   intent — the one party who knows whether an answer is awaited says
   so at the call, and `reply: true` opens exactly ONE return slot:
   the receiver answers with its own `sys_send`, or — should it come
   to rest in words without one — the machine delivers its resting
   words back for it, as a machine-composed `sys_send` call/result
   pair riding the settlement commit (§16.1's commit is amended by
   exactly this pair). A machine relay never awaits a reply, so
   answer loops are unrepresentable. An idle target
   becomes runnable through the commit itself (§7.11); a busy one
   includes the message next Step. The
   contract is ordered asynchronous delivery, not real-time
   scheduling. Channels, topics, request/reply, routing and actors are
   compositions of Heads, blocks and `send`.
6. Accepted input is answered input: a failed Step with a debt owed
   climbs the failure ladder (§10.13), so no accepted input is ever
   silently abandoned while the machine reports itself idle.
7. `interrupt` is Machine ingress, not a systool: epoch increments, the
   active Step's AbortSignal fires, an optional cause enqueues —
   atomically with the fence when the cause block already exists. A
   bare interrupt is the user's cancel and cancels the WHOLE debt:
   stranded calls terminalize (§7.9), the input queue flushes in the
   same fence commit (the flushed blocks stay readable in the store,
   and the served queue empties with them), and the strand's interrupt
   terminals stop the §16.5 continuation walk — so nothing re-arms at
   the next ingress or at boot, because a cancelled question must
   never fire later on its own. Every commit that moves a head's
   record/queue truth OUTSIDE a settlement — an enqueue, a landed
   teaching, this flush — fires a `queue` notice: the event model is
   total, and a silent write strands every mirror (the interrupt was
   the second such write after the closure landing — a live glass
   showed a flushed queue aging past ten minutes over an idle
   machine, and its user read a healthy cancel as a blocked system).
   The head rests until NEW ingress
   arrives — a stop must stop: a live glass watched its stop button
   restart the very generation it had just cancelled because the loop
   read the still-queued input as fresh work, and a later one spun
   forever on a debt the cancel had left standing, primed to burn a
   pass at the next boot. A cause enters the next Step through the
   delivery path, so a caused interrupt keeps the queue and schedules
   the pass that reads it. Every source — user cancel, new message,
   voice barge-in, external adapter — uses this one operation; voice
   onset may preempt before its transcript block exists.
8. Repeated interrupts safely fence older work; queue order stays
   stable; every non-null cause is a distinct delivery and deduplication
   belongs to the source.
9. Fencing precedes terminalization: an interrupted call that provably
   crossed no external boundary settles `cancelled`; one that may have
   touched Computer settles `indeterminate`; recovery applies the same
   rule after a crash. No committed call is stranded behind newer
   blocks.
10. The Step signal propagates to its Model call, user tools and
    process-progress waits. A persistent session outlives it: cancelling
    a Computer-backed tool requests a stop while the drain continues to
    exit. Closing a Head and stopping a process stay the separate
    `sys_close` and `sys_stop` operations.
11. THE RECORD WAKES: runnability follows the record — the machine's
    one store wrapper wakes every head a commit changed, and the
    scheduler's debt test decides quietly. No author hand-places a
    wake, so the forgotten-wake class (a delivered head sleeping until
    its next ingress) is unrepresentable — there is no wake to forget.
    The wake gate refuses driven callees (`call/`, §14.11): a callee
    completes through its caller's driver, so a send to one enqueues
    for the driver's next pass instead of racing it with a second
    stepper. Flags a woken loop must read (the interrupt's, the
    re-arm's) land before their commit, because the commit is the wake.

## 8 The Store and the Map

```ts
type MapKey = Opaque<string, "MapKey">

type StoreRecord = Readonly<{
  key: MapKey
  block: BlockId | null
}>

type MapEntry = Readonly<{
  key: MapKey
  block: BlockId
  result: BlockId
}>

type MapView = ReadonlyMap<MapKey, MapEntry>
```

1. THE ROOT LAW OF ADDRESSING: the Model never PRODUCES an identity —
   it writes, names its own keys and links identities the machine has
   shown it as evidence. THE RECORD IS THE MACHINE'S STORE — its one
   physical, content-addressed memory; values live only there. Each
   head holds ONE table of names: its MAP — the head's address space
   over the store, one binding from key to block — an entry IS its
   block, so the dual value-or-block entry, and every fault that told
   the two apart, is unrepresentable. `sys_store` writes a block into
   the store and binds the key in the map; `sys_load` resolves through
   the map — or loads any block from the store by its bare id, past
   the map entirely. No second naming system exists — no store-level
   name table, no movable reference beside the key, no deictic
   register.
   Digests are the graph's identity, verification, deduplication and
   transport (§5.6); they surface to the model as evidence in acks,
   listings and window references — and evidence is linkable: naming a
   digest in a value parameter is the taught gesture.
2. THE VALUE READER: every systool content parameter — `value`, a
   descriptor's `body` — admits through ONE reader, its readings in
   order. A `graph:<address>` string is the explicit pointer (§14.13):
   the same link with declared intent, so a dangling address or a
   not-standing key FAULTS instead of minting the operator string as a
   literal. A `sha256:<64 hex>` string LINKS the block it names. A
   string exactly equal to a STANDING key LINKS that key's block, the
   resolution pinned into `targets` at admission — a key stands when
   the fold or an EARLIER call of the same output holds it; an
   admitted call keeps its emission-order reading, so a later store
   never rewrites an earlier literal, and no late binding exists. ANY
   other JSON — text, object, number, boolean, array — is a LITERAL:
   the machine mints a content message block, deterministic and
   content-addressed (one text part for a string, one json part
   otherwise; two calls minting one literal collapse into one block),
   and commits it with the call, so no pin dangles. Content travels in
   the parameter — the model's native channel; linking never copies; a
   literal that would collide with a standing key or with the digest
   shape un-collides by whitespace or wrapping. Handlers and recovery consume the pins and
   never re-resolve or re-mint. ONE pointer vocabulary everywhere: in
   a value position the pointer LINKS because the consumer is
   graph-sighted; at a program's input the same pointer INSERTS
   because the consumer is graph-blind (§14.13) — the caller writes
   one thing, the machine delivers content the way each consumer
   reads.
3. StepView is the captured RecordSnapshot with the head's folded
   MapView, plus this Step's settled facts, earlier blocks of the
   current commit, and the narrow predictions defined by call
   admission. Predictions — a `sys_store` key overlay, a `sys_run`
   predicted Head — hold identities only, grant no authority, and are
   replaced only by their matching committed effects; a failed barrier
   makes dependents inert; unrelated commits never enter the view.
   Resolution reads the output AS A SET: a call refused only because a
   key is stored by another call of the same output (`key_unknown`)
   re-admits once that prediction stands, so order inside one output
   carries no protocol; a key only a faulted call would mint never
   resolves. Head lifecycle stays ordered: a send's engine needs a
   living target when it executes (§14.8), so a later `sys_run` never
   feeds an earlier `sys_send` — that refusal teaches emission order.
   Record semantics: `value: null` clears, recorded as `block: null`;
   otherwise the record carries the RESOLVED block — the record layer
   speaks identities, the fold never resolves, and an entry projection
   would read as content-less cannot exist. The call records the
   request; the successful result stores the one canonical `store`
   record; non-success changes no view. `sys_store` reaches no
   secrets, starts no work, schedules nothing — and a stored literal
   becomes an immutable block, so secrets must not be passed in —
   and clearing a key cannot erase history: a pasted credential is
   rotated outside the machine, never "deleted".
4. THE MAP IS THE HEAD'S ADDRESS SPACE — derived, never stored: a
   pure fold along `parents[0]` of successful results whose calls
   satisfy the exact `sys_store` contract, exactly as a page table
   translates one process's names onto the one physical memory.
   Later results shadow earlier; null removes; merge parents
   import nothing (§5.6 — an import never applies a name); a field
   named `store` on any other result is inert. THE FOLD ENDS AT THE
   BIRTH BASE: a branch setup's deepest pair is the child's `system`
   declaration wearing the branch op, and the walk never crosses it —
   a head's map is EXACTLY its birth entries plus its own later
   stores, so inheritance is unrepresentable (§13.3 THE BIRTH IS A
   MAP; a video worker once inherited its caller's whole map, surface
   pane included, and the glass auto-opened it). Assignment
   is unconditional — across commits the later entry is current. Only
   system key classes admit the enumerated §17 Priors readings at the
   write; a free key's value is never reinterpreted — `""` and `{}`
   mint their own blocks. THE CHECKPOINT IS A CACHE THAT LIVES BY THE
   LAWS OF DATA: the machine — and only the machine; every door
   refuses the key — lays a `map/checkpoint` pair whose content
   block carries the complete folded view in canonical key order
   (deterministic: one view, one id), at birth (§13.3, before the
   boundary), at genesis (§19.2) and at each compaction. The fold may
   terminate at it; the key never enters any view, listing or window;
   an unreadable checkpoint is INERT and the walk continues — remove
   every checkpoint and the machine is slower, never different. It
   establishes nothing: the witness is refold equality — the pure
   whole-chain fold that honors no cache answers byte-identically on
   every trajectory. An in-process fold memo below the port shares the
   same law: a chain is content-addressed, so the fold is a pure
   function of its tip and no bounded memo can disagree with the walk.
5. `sys_load` answers the key's exact content — the pinned block as
   one block part, the ID preserved and the payload never copied; a
   digest handed to `sys_load` loads that block directly. MapKey and
   HeadName are not interchangeable names.
## 9 Machine keys, the standing prompt and Window

1. Recognized MACHINE keys — named for the literal act each performs,
   against FREE keys the machine only stores: `system` (the head's ONE
   ordered standing declaration — a message block whose ordered parts
   pin the content that composes the SYSTEM part of every request, and
   nothing else; records lie under ANY free key, and the declaration
   alone decides what stands, in the declaration's own order; the key
   was once spelled `context` — a word that names the WHOLE request —
   and the overclaim bred confusion), `tools/*` (tool declaration — one
   canonical descriptor block whose `body` names the implementation,
   §14), `window/after` (exclusive Window boundary — its value must
   LINK: a literal cannot be a position on a trajectory, refused at
   the write), `model/config` (the config block, read by the same
   reader the write door refused with, so model and parameters change
   atomically), `table/held` (the head's HELD TABLE — a standing JSON
   array of tool names this head's table holds EXACTLY, §14.3's
   scalable attenuation form; absent, the granted-minus-hidden
   default stands whole), `head` (the birth note — caller, lifecycle,
   ending law: the closure delivery, the RUNS region and the
   `"caller"` address read it, its value stays verbatim with charity
   in the one reader, and clearing it is unlink, §6.7). Every other key
   is FREE storage — first-class, whatever its suffix: listed with its
   nature and block id in the MAP region of the composed context
   (§10.9), read back with `sys_load`. The head's own memory index is
   invisible state, and invisible state is stated where the model
   looks — a model must never burn calls re-discovering what it
   already holds. Machine keys admit charitable readings (§17 Priors);
   free keys never reinterpret. The class list is taught where the
   model looks (the `sys_store` contract) and that teaching DERIVES
   from the one classifier — a hand-restated list once taught four
   classes while the machine recognized five.
2. System projection reads the `system` declaration's ordered parts:
   each block part pins standing content — an addressed `system`,
   `user` or `assistant` message (ordered parts as `system` entries)
   or a blob whose bytes decode as UTF-8 text (one `system` entry);
   each text part is its own `system` entry; any other blob faults;
   `tool_call` and `tool_result` never project. THE LIST IS THE LAW OF
   THE PROMPT: no namespace scan, no ordering by key spelling, no forced
   tail — an absent declaration is a bare prompt, never a fault. The
   write door admits the declaration as an ordered array of
   references, each read by the one §8.2 reader NOW (a digest or a
   STANDING key links, any other JSON mints a literal; no late
   binding), and mints ONE message block whose ordered block parts pin
   them — the pins its parents, so a closure carries the whole prompt. A
   boolean value refuses at the write (`system_store_invalid` — the
   dial vocabulary aimed at a non-dial key once acked ok, projected
   the literal text "true" over the machine's own instruction file and
   relinquished its seed ownership, §19.4), and a structurally
   unprojectable entry faults as `system_entry_invalid` — the write
   door and projection refuse the same class with the same words. Long
   on-demand manuals and skills stand under FREE keys such as
   `skills/*` and enter one pass through `sys_load` — declaring one in
   the prompt taxes every future request. An over-window entry is
   SKIPPED with a stated notice (§10.5) — a size condition with a
   lawful degrade, never a structural fault: the head keeps its passes
   to repair its own declaration.
3. Tools and the MAP region order by canonical key byte order; the
   prompt orders by its declaration alone. No Map iteration, filesystem
   order or adapter changes the composed ModelContext.
4. `window/after` names a block on the first-parent path and
   excludes it with every predecessor. It emits no message. An off-path
   or malformed address is a projection fault, never a guessed boundary.
   The call/result pair that established the current boundary is
   excluded too — setting a boundary never becomes the only visible
   content above it — and so is every checkpoint pair (§8.4): the
   fold's cache is machinery, never conversation, and holds no seat
   in any window. The write refuses what projection could never
   read: a live `sys_store` of `window/after` whose pinned resolution
   is not on the call's own first-parent ancestry faults at the handler
   (`window_after_off_path`) — an off-path boundary faults every later
   projection BEFORE generation, a wedge no gesture can repair, and an
   arrival listing once handed a foreign boundary to a machine taught
   to re-emit what it reads. Machine-authored pairs are on-ancestry by
   construction.
5. The Window is the first-parent history from the captured tip back to
   the nearer of the `window/after` boundary and a composition-fixed
   size budget; the size boundary lands only where §9.6 permits.
   Machine only bounds — condensing what fell out is content's business
   (§21 Compaction), never the core's. The wall follows the resolved
   model: the adapter declares the selected model's context length in
   tokens per ModelRef — the same zoo-knowledge law as §10.5
   modalities, so switching `model/config` switches the wall by
   construction — while composition owns the measure, the fallback
   ceiling and the token conversion (deliberately conservative, so the
   derived ceiling also reserves generation room); the effective
   ceiling is the lesser of the two, the same one measure cuts, fills
   the §10.14 gauge and prices every §10.5 text materialization from
   the window's leftover pool, and a silent adapter or absent
   conversion leaves the fallback standing. The measure prices the
   PROJECTION the wire will carry, never the stored payload: a stored
   result holds compact part pins while projection expands each pin to
   its full inline text — a live bash result of hundreds of small
   line-buffered frames measured kilobytes of pins, shipped 3.3 MB
   past a 400k wall, and the provider's deterministic refusal retried
   for twenty-four minutes. Never a Core branch on
   model brand.
6. Window never splits a tool exchange: a size boundary that would
    show a result without its call moves back to the call; an explicit
    boundary that splits the pair faults; an exchange that cannot fit —
    one call/result pair or a whole irreducible settlement batch —
    faults composition and demands compaction rather than emitting an
    invalid context.
7. A store entry affects the next Step; it cannot modify a running request.

## 10 Model

```ts
type ModelRef = Readonly<{ provider: string; model: string }>
type ModelConfig = Readonly<{ model: ModelRef; params?: JsonValue }>

type ModelUsage = Readonly<{ input: number; output: number
                             reasoning: number | null }>

type ModelEvent =
  | Readonly<{ kind: "text"; delta: string }>
  | Readonly<{ kind: "progress" }>
  | Readonly<{ kind: "reasoning"; tokens: number }>
  | Readonly<{ kind: "call"; index: number; tool: string
               inputDelta: string; tokens: number }>
  | Readonly<{ kind: "media"; mediaType: string; bytes: Bytes }>
  | Readonly<{ kind: "retry"; attempt: number; delayMs: number
               fault: Fault }>
  | Readonly<{ kind: "end"; carry: JsonValue | null
               usage: ModelUsage | null }>

interface Model {
  generate(config: ModelConfig, context: ModelContext,
           signal: AbortSignal): AsyncIterable<ModelEvent>
  live?(config: ModelConfig, context: ModelContext,
        signal: AbortSignal): Promise<LiveWire>
  card?(ref: ModelRef): Promise<ModelCard | undefined>
  list?(): Promise<readonly ModelEntry[]>
}
```

```text
Berry    -- generate(config, context) --> Model provider
Berry    -- spawn / stdin bytes --------> Computer
Computer -- stdout/stderr/exit events --> Machine ingress
```

Model and Computer are asymmetric by design: the Model returns output inside
Berry's native Step; Computer is an external execution environment. They
are not one shared execution abstraction.

1. The port streams because text, audio, tool fragments and media share
   no one response shape, and `ModelEvent` is the whole alphabet: text
   deltas, cumulative reasoning and call-input token counts, call
   fragments correlated by index, complete media units, the carrier's
   in-stream `retry` statement (§10.11 — each rung stated before its
   sleep, so head attribution rides the one observe channel), and one
   terminal
   `end` bearing the continuation carry (§10.15) and the provider-stated
   usage, either possibly null. Faults are thrown, never
   events — the `retry` event CARRIES a fault the carrier already
   absorbed, as data naming the rung's cause; it never throws one.
   MMI folds the ordered provider-neutral events; Machine
   persists transient bytes blob-first (§5.9); no Model adapter writes a
   store.
2. Stored parts carry pins only. MMI projects a referenced message
   through its ordered parts, a blob as descriptor or materialized
   media, and any other block as a canonical structured view. A
   reference never injects a second tool-protocol sequence, and
   providers never interpret BlockIds.
3. Materialization is derived, with no mutable hydration flag: bytes
   load only for the prepared input, declared prompt entries, or the
   blob parts pinned by the results the next pass is continuing — the
   `sys_load` target and a tool's fresh oversized output alike, fault
   diagnostics included, because the pass answering a result must read
   it whole (the narrower sys_load-only reading let a report build
   silently on two of five searches when the §11.7 ceiling sent three
   to the blob store) — a
   blob materializes its content (UTF-8 text as text; other bytes
   whose media type the resolved config accepts as one transient
   base64 media part riding beside the compact reference, never
   replacing it), a `tool_call` or `tool_result` opens as
   its quoted act (the call's tool, input and pinned targets; the
   result through the one result renderer), because a record is a
   quote of an act and a quote the reader cannot open is a sealed room:
   a live machine imported a closure whose every interior block
   answered bare `role`, while the descriptor it needed sat unreadable
   in the very chain it held. The prepared input materializes one
   message level deep — the delivery's referenced message exposes its
   own attachment descriptors (§3.6), and those bytes are what the
   pass answers. Historical Window references stay
   compact (a blob's ID, media type and size; a call's or result's
   nature); after the next `assistant` block settles, a read result
   returns to compact form; nested blobs always require their own
   explicit read.
4. Machine loads selected bytes before composition; a missing or
   mismatched blob faults before any provider call, so the adapter needs
   no storage dependency. Prompt entries arrive already projected as
   `system`; Window messages keep their canonical roles.
5. Media support is a provider capability the adapter itself declares,
   per model: the card's `modalities` fields (§10.22 — the ONE
   per-model record; a second method or flag restating it is the very
   thing §10.22 outlaws) answer the selected model's input
   modalities as media-type patterns ("image/*", "application/pdf") —
   the adapter's own zoo knowledge, a family table or the provider's
   catalog, already narrowed to what its wire can carry end-to-end —
   so the answer follows the ModelRef by construction and switching
   `model/config` switches modalities with it; an absent card, an
   unknown model or an unreachable catalog reads text-only. Machine
   materializes only matching bytes, only in the §10.3 regions, under
   a composition-fixed size budget whose skip is stated as a context
   notice; unmatched media stay compact descriptors WITH a stated
   notice naming the pass's own modalities and the transform road —
   a projected descriptor looks the same whether or not media rode
   beside it, so an unstated skip is invisible state: a live
   image-only model, handed a pdf, was told nothing and text-mined
   garbled watermark prose off the workspace while pages-as-images stood
   one program away — visible degradation, never a guess, and never
   a Core branch on model brand or modality. The WHOLE IMAGE pays the WINDOW budget: one pool — the
   effective ceiling minus the composed blocks — is drawn by every
   text unit the request will carry, standing before incidental:
   prompt entries first (blob text by its decoded chars, a literal by
   the same measure that cuts the window), then user tool
   declarations (an over-window descriptor is omitted from projection
   while dispatch keeps the route, §14.4), then the map listing
   (priced line by line in canonical order, a dry pool eliding the
   TAIL with a stated count — never a silently shorter index), then
   the §10.3 live materializations. A unit that does not fit stays
   the compact descriptor — a declared prompt entry is skipped, never
   a composition fault, because a head must keep its passes to repair
   its own store — with a stated notice carrying the hint; the
   kernel's own vectors (systools) and the brief never price, so the
   repair gestures always stand; and the §10.14 gauge states blocks
   PLUS granted text, so the gauge, the boundary and the REQUEST
   measure one thing and the provider's wall can never be met first. A live child fetched a 4.5 MB page:
   the bytes rode into the request through the media BYTE gate while
   the §9.5 wall measured the result's 300-char envelope, the pass
   burned at the provider's own wall, and the caller — taught only
   provider prose — confabulated an inheritance diagnosis and cleared
   its own seed instruction. The wire dialect encodes materialized media it can
   carry and refuses what it cannot with `model_media_unsupported`
   before any request — a deterministic compile-class teaching
   (§10.13), never a silent wire retry.
6. Observation is one channel and never a commit path: transient events
   for streaming; a settlement notification carrying only the committed
   tip identity; runtime state (`generating`, `reasoning`, `tool`,
   `retrying`, `idle`) and structured runtime faults. Only Machine settles blocks;
   an interrupted stream is withdrawn by the client; reconnecting
   clients derive state from RecordStore. Reads pair with the channel:
   byte egress is Machine's one read-only outward door — addressed
   blocks, blob bytes and closure bundles (§5.6) served to clients and
   composition components.
   It grants no writes and no authority, and a Computer program
   receives bytes only through its own pipes (§11.15).
   A notice-driven projection treats invalidation as a LEVEL, not an
   edge: if another invalidation crosses an in-flight read, the reader
   repeats after that read. A streaming transient survives settlement
   until `GET /record` acknowledges the settlement's immutable tip;
   only then does the committed block replace it. Thus request sharing
   can collapse duplicate readers but can never collapse a later
   revision into an earlier snapshot — record, queue and transient stay
   in one trajectory order.
7. The per-Head activity register is the channel's one truth: busy,
   phase, the accumulated text of the running pass, the reasoning and
   call-input token counts with the pass usage, and the runtime fault
   still governing the head with its retry delay. Every notice derives from a register
   write — a `state` notice restates the register sans text, text
   rides deltas — never a second vocabulary, so a poller and a
   subscriber can never hold different machines, and a reader replaces
   instead of merging, so no sign of life can go stale. Settlement
   clears the register; a governing fault survives idleness until
   ingress re-arms the head (§10.13); restart resets it; it never
   replaces tip, queue or status.
8. A client may ANNOUNCE what it is and can render. A second runtime
   register keys those announcements by client name and composition
   places them in the system region as `ANNOUNCEMENTS`. The statement
   is the client's own — scrubbed and capped, asserted on nobody's
   behalf; restart forgets it and clients re-announce, so no claim outlives its
   hardware and no catalog or component vocabulary is ever stored.
9. One composed message order: the prompt — the `system`
   declaration's parts in THEIR OWN order
   (§9/§13.3 — THE LIST IS THE LAW; a fixed alphabetical order once
   buried a spawned head's standing prompt
   under fifteen thousand inherited characters and the head answered
   as the manual), then the MAP region — every standing free key
   with its preview, canonical order: the head's own memory index is
   invisible state, and invisible state is stated where the model
   looks (§9.1) — then the PROCESSES region — the head's own LIVE
   processes, the same invisible-state law: a live model spawned a
   second server onto its first one's port and fixed EADDRINUSE with
   a bash kill -9, because nothing showed it its own server was still
   alive while sys_stop stood one gesture away; each entry states the
   program's FACE beside the id (a `#!` program's first line, a
   binary's media type — §11.1), because two ids differing only in a
   hash tail read as one to a model: a live line spawned the same
   daemon twice, concluded "processes dedup" off the ids alone, and
   left an orphan running — two same-face lines say "two instances"
   by themselves — then the RUNS
   region — the head's own LIVE spawned heads: every open head whose
   standing `head` note names this one as caller (§13.3), in
   canonical name order, each line stating the declared lifecycle,
   derived from the record at composition and never stored — the note IS the link (§6.7), so
   a cleared note unlinks and a closed head leaves the region by
   construction, exactly as its closure delivers; a live caller
   hand-kept a ledger of the four research lines it had
   launched, bookkeeping the machine already held, and a ledger that
   survives compaction while its heads close is a standing lie the
   derived region cannot tell (a callee's law note names no caller,
   §14.11, so a driven callee stands on nobody's region) — then the
   ANNOUNCEMENTS region (§10.8), then the NOTICES region (§14.5), then
   Window messages oldest to newest ending with the prepared
   deliveries, then the turn brief (§10.14). Nothing else enters the composed messages;
   tools ride beside them as the filtered table (§17.3); no adapter
   reorders any of it.
10. Progress speaks tokens, the model's own unit — never characters.
    While producing, the channel reports the words and the token count
    of a call being written — a model writing a file emits no text, and
    the count is the one sign of life. While reasoning, it reports the
    token count on a heartbeat, never per delta — and the heartbeat is
    a channel notice, not only a register write: a live head reasoned
    for minutes behind a glass frozen at zero, and its user read deep
    work as death and prodded. The live counts are the wire dialect's
    one stream-side estimate, stated as an estimate, because the chat
    wire streams no usage until the end; the terminal usage is the
    provider's own word — prompt tokens in, completion tokens out, the
    reasoning share when detailed — requested on every stream, landed
    in the register with the terminal event, surviving the tool phase
    until settlement or the next pass. The provider's word also
    SETTLES: the pass's leading model block — the assistant when words
    exist, else the first call — carries the resolved ModelRef and the
    stated usage in its provenance, because provenance records the
    production path and which model burned what IS the path. One pass
    stamps exactly one block, so every account is a derived fold that
    can never double-count: a trajectory's first-parent walk bills one
    line of work (a spawned worker's own cost), a whole-record scan
    totals the store — branches share history, so per-head sums
    cannot. Absence stays lawful (`usage: null`, the stamp still names
    the model); the stamp is inert evidence like all provenance,
    grants nothing, and travels in closures, so a copied computation
    carries its own bill. Reasoning stays transient —
    never a block, never page text; its volume is the one fact that
    tells deep work from a dead connection, so it must arrive where
    the user looks. The stream fold reads reasoning under BOTH string
    spellings (`reasoning`, `reasoning_content`) as one channel, and
    CONSUMES the structured `reasoning_details` channel for the carry
    — the continuation hands back exactly what the provider streamed
    (the assistant message returns {content, tool_calls,
    reasoning_details}), the heartbeat riding the structured text only
    when no string spelling flows, so the tick never double-counts.
    The fold captures the terminal finish reason (a completed pass and
    a provider-cut one must never look alike) and COUNTS every
    unconsumed delta field by name, warned at stream end — a silently
    vanished channel is the same lie as a silent empty success: a live
    pass burned ~80 output tokens invisible to every gauge, then
    settled wordless-with-a-plan and slept; the warn convicted
    `reasoning_details` (~1000 chars per pass) on its first live
    outing.
11. Two walls, two owners. The configured deadline measures silence —
    every arriving chunk refreshes it, so length never kills healthy
    work; only a stopped stream is `model_timeout`, the wire's fault.
    After the stream's first event the mid-stream silence wall stands
    ALONE — raised per model by the card's stall floor (§10.22) and
    never clamped by the pre-flow wall: min()-mixing the two once cut
    every card-raised floor to composition's universal patience, and
    each redo burned a fresh generation into the same wall.
    Aliveness without output past its wall is `model_no_progress`, the
    window's fault — and reasoning deltas do not refresh the progress
    wall: they are aliveness, not output, so a model thinking forever
    still meets the wall. An outer abort is never reported as a stall;
    each wall's consequence is its rung on the failure ladder (§10.13).
    THE CARRIER stands below the port and owns transport whole: a
    provider stream FLOWS, ENDS or FAULTS within the walls — never a
    hang. Before the first event, transport failures, rate limits and
    empty responses retry below the port with jittered doubling
    backoff (a server-stated Retry-After honored and clamped), each
    rung stated IN the stream as a `retry` event before its sleep —
    nothing silent, no side channel — and the cumulative scheduled
    backoff of one delivery is bounded by the patience wall:
    exhaustion is a terminal `no_carrier`, because an unquenchable
    retry is a known bug class in this house. A stream that failed
    AFTER its first event is never restarted or spliced (two
    generations inside one pass are unrepresentable): the terminal
    `no_carrier` crosses the port and re-running the whole PASS is
    the machine's own §10.13 redo rung, exactly like a lost fence.
    Deterministic model conduct (`model_rejected`,
    `model_no_progress`, an unsupported modality, a gone head)
    crosses untouched — retrying it would end identically forever.
    The pass's own abort cuts any rung early (§7.7); the carrier is
    vendor-blind by construction and reads exactly one card fact
    (§10.22).
12. A pass that produced nothing answers for the question it was asked
    — THE SILENT SETTLEMENT: an empty answer to DELIVERED input is the
    fault it always was (the delivery never landed; an empty pass
    without an `assistant` block faults and the ladder climbs), while
    an empty answer to the pass's OWN returning results is the model
    lawfully closing its run, and that silence LANDS as an empty
    `assistant` block — the record's own fact, so recovery reads a
    finished run instead of re-owing the continuation forever (a
    runtime-only rest was re-run every loop: the §16.5 walk saw
    trailing results and re-armed each time, and a restart would have
    done the same). The verdict is the pass's SHAPE, never the model's
    kind — a live vendor that said everything before its call owes no
    generation for the tool response.
13. One failure ladder answers every failed pass. It climbs only for a
    debt — queued input or a continuation Machine itself asked for —
    remembered across attempts, because a fresh scheduler loop holds no
    memory of its cause; a failure with nothing owed is reported once
    and stays quiet, and the first settlement resets the ladder. The
    rung is the class's: the wire's fault reaches the machine as the
    carrier's terminal `no_carrier` (§10.11 — transport weather never
    surfaces itself), and the redo rung re-runs the whole pass with a
    doubling delay while failures continue, never landing as input,
    because no act of the window
    changes a dead wire; an empty pass (§10.12) costs one such delay,
    and a second over the same unchanged window becomes ordinary input
    the next pass reads, carrying the one act that can change it;
    `model_no_progress` and `model_rejected` (the provider refused the
    request itself — a deterministic 4xx, never the wire; the adapters'
    one classifier tells the two apart by status) skip the silent rung
    — an unchanged rerun ends identically by construction — and land
    as input from the first strike. Every silent rung is silent toward the record only:
    the channel states each climb as a `retrying` state carrying the
    fault and the delay (§10.7), because a ladder only the log can see
    reads as a dead machine. The top rung is rest: after two landed
    teachings with no settlement between, the head stops running — the
    loop ends with a structured fault on the observation channel, the
    register keeps `model_stalled` readable until user ingress re-arms
    the ladder, and the queued debt stays readable. A teaching that
    changed nothing is never repeated unboundedly.
14. The turn brief closes every window: one transient tail `system`
    message stating the clock, which question this pass answers — input
    landed, or its own results returning — and what each ending
    performs: calls keep the work alive; words without a call put the
    Head to sleep, so an announced intention performs nothing. Machine
    judges no prose and infers no intent; it states only what it will
    itself do. Nothing of the brief settles. The clock is the machine's
    one time sense — the composition clock's civil reading (the epoch
    instant plus the host's UTC offset), rendered pure so a witness
    pins the exact line; an unwired clock states no time, and an
    embedded rig without one is a lawful machine. The invisible-state
    law (§9.1) demands it: a model with no clock cannot keep a diary,
    read "yesterday" in its own record or notice a stalled hour. Time
    never enters block identity: no machine timestamp rides in payload,
    provenance or parents — two fresh boots of one seed stay
    byte-identical (§5.13) and identical content keeps collapsing (§17
    Priors 5) — so a moment worth remembering is content the model
    writes into its own words or store, told by the clock line. The
    transient tail is the clock's one lawful seat: a clock in the
    standing prefix would churn the provider-cached prefix on every
    pass (§10.19), while the tail changes freely. The workspace root rides the same
    tail: the resolved workspace path the Computer operates in, stated
    where the model composes paths — a live model built a wrapper on a
    GUESSED root and burned three passes hunting the real one; an
    unwired workspace states none. The meter's gauge
    (§10.20) rides the same tail under the same law — spend and budget
    in the composition's unit, stated where the model looks, because a
    budget enforced without a gauge is a trap; an unwired meter states
    no gauge. The window's fill rides beside them: the composed
    window's §9.5 size against its budget, measured over the same
    blocks by the same measure that cuts, so the gauge and the
    boundary can never disagree — and eviction states itself: the size
    cut's removed-block count lands as a `window_evicted` notice
    naming the compaction road, because the fill and the pressure line
    look comfortable exactly while old context silently disappears,
    and a model not told what left cannot choose what to carry;
    proactive compaction (§21) is blind without the fill; an
    unbudgeted window states no fill. At the MMI-fixed 70% high-water
    mark the same transient brief names the exact content-owned gesture:
    emit a continuity summary, store it under a key of yours, re-store `system` with it declared, then
    link `window/after` to that store ack; it performs no mutation and
    keeps on-demand manuals under FREE `skills/*` keys. Every gauge NAMES its measure —
    the budget's `unit` is required, because a bare number invites the
    natural unit: a live model read an unnamed fill and taught its
    user "tokens" for chars, a false fact off the machine's own
    instrument. The split is fixed: bounding is
    the machine's and automatic (§9.5), condensing is content's — the
    machine judges no prose, so no gauge ever becomes an automatic
    summary.
15. The continuation carry: an adapter ends a call-bearing stream by
    handing back the pass's reasoning as one opaque value in the
    provider's own structure. Machine keys it to the minted call IDs in
    runtime memory — never a block — and returns it when the window
    recomposes. Bounded by the Window extent (§9.5); restart forgets
    it; absence is lawful and the model re-derives. (Without the carry,
    a continuation re-derives at full cost the plan its own pass
    already formed, and may contradict its own announced words.)
16. A provider adapter reconstructs each pass as the one assistant
    message the provider saw — text, call batch and carry together,
    results following in call order. The BlockId's digest hex supplies
    wire correlation — providers cap and constrain the call-id field,
    so the hash tag stays home and both correlation sides derive the
    same id from the same block; provider-minted IDs stay transient
    adapter state.
17. The wire-to-record path transforms only in the adapter's own
    declared absorber set, and after the adapter the fold is a fold.
    One wire dialect is one shared codec; each provider adapter owns
    its absorbers over it — OpenRouter's model zoo scrubs a stray
    reasoning marker and drops the channel's opening newlines through
    the codec's one variance seam. For a MiniMax model only, a complete
    native XML tool envelope leaked through the content channel reads
    back into calls only when every tool, parameter and typed value is
    declared; an ambiguous or incomplete envelope stays text. MiniMax
    content remains adapter-private until that classification boundary,
    because the zoo may also send an unmarked reasoning prefix followed
    only by `</mm:think>`; neutral `progress` events preserve liveness
    while the buffer is undecided, and neither invent text nor reasoning
    counts. A
    first-party provider declares none — so one zoo's quirk never rides
    along to a clean stream. No
    ledger, mirror copy or repair layer: an account that can only
    agree is not a check; the evidence is the raw trace and the
    record.
18. `model/config` selects among the composed provider's models — the
    write refuses a foreign provider, naming the admitted ones; it can
    mint no credentials, provider access or spending authority. The
    adapter owns authentication, wire format and quirks; they stop there.
19. Provider state is transmission, never truth. An adapter may
    exploit provider-side caching or session reuse only where the
    pass still receives exactly the composed ModelContext — the same
    derivation from the record alone (§16.7), delivered cheaper.
    Provider-held memory, retrieval or session content that
    composition did not derive is a second truth: no adapter requests
    it, and a capability reachable only through it is unsupported —
    stated as visible degradation (§10.5), never silently adopted.
    The continuation carry (§10.15) is the one exception and the
    template: opaque provider state rides only keyed to the machine's
    own blocks, bounded, ephemeral, with lawful absence.
20. The Meter: the machine meters, composition prices. A composition
    may supply one meter behind the port; the machine's duties are
    fixed. Every pass's provider-stated usage is reported the moment
    the stream ends — spent is spent, even when the commit later fails
    or fence-loses. The reading is stated as the brief's gauge
    (§10.14) and served at `GET /usage`. The scheduler consults the
    gate before any provider spend: an exhausted budget rests the head
    BEFORE the pass — the debt stays owed and readable, the register
    keeps `model_budget_exhausted` until a pass begins, and every wake
    re-consults the gate, so a topped-up ceiling resumes without
    restart. Exhaustion is the environment's state, not the model's
    defect: no teaching lands, because the pass that would read it is
    the very thing the gate refuses. The unit, the ceiling, the
    seeding and any external billing service are composition policy
    behind the one interface — the default meter counts raw tokens,
    seeds from the record's own §10.10 fold at boot and ceils from one
    composition knob; a hosted composition replaces it whole and the
    machine never learns the difference. An absent meter is a lawful
    unmetered machine.
21. A streaming model is the same Model cursor, Head and Step as every
    other model; only its modalities and transport differ. The selected
    `ModelRef` itself declares the capability through its card's `live`
    fact (§10.22), so changing the trajectory-local `model/config`
    changes the whole model nature and the stream door follows it — no
    spawn flag or second registry may restate that fact. A live model's `turn` is the
    pass verb: it receives the freshly composed tail and yields ordinary
    `ModelEvent`s, which the one Step folds, streams to Observation,
    settles, dispatches and closes under all the same laws. The standing
    vendor session is adapter transport state, cached per Head and never
    truth; provider turns map one-for-one to passes, and provider-held
    words are never replayed as a second history. Beside that turn plane,
    one transient byte plane carries input PCM and item-tagged output
    PCM through a capability door. Bytes die there: the pump records no
    audio and owns no turn policy. Vendor transcription is independent
    of model-turn ordering, and its boundaries are DERIVED from the
    vendor's own acts: production vendors omit the structural
    `finished` marker (witnessed live — a boundary waiting on the
    flag alone never settled once and the silence wall killed every
    pass), so a gathered INPUT utterance settles the moment the
    vendor starts answering — the answer names the utterance's end —
    or at transcription quiet, never split by a timer mid-flight;
    the OUTPUT transcript closes exactly with its generation
    (`generationComplete` closes the text plane; `turnComplete`,
    trailing by seconds, splits no answer). The quiet roads settle
    every utterance, so a stated `finished` adds nothing and the
    dialect reads none. A settled INPUT transcript re-enters
    through ordinary ingress as a user message — ASR is the keyboard —
    while the output transcript is the pass's text deltas and its whole
    tail settles in the assistant block. Thus live heads branch, merge,
    queue, stream text, call tools, fail, recover and close exactly like
    chat heads. There is no live stepper, call entity or audio entity;
    a shell may compose call semantics from a Head plus its stream facts
    without teaching those words to the machine (docs/LIVE.md).
22. THE CARD: every per-model fact is ONE record answered by ONE
    optional question — `card(ref)` — following the selected `ModelRef`
    by construction (the zoo-knowledge law), so switching `model/config`
    switches every fact with it and no second registry, method or flag
    may restate one. The card states WHETHER — input/output modalities,
    context and output windows, `live`, reasoning (dial shape,
    mandatory, the mid-stream stall floor), temperature support (or a
    pinned value), parallel calls — never HOW: wire spellings stay in
    the adapters' declared absorbers (§10.17). Every field is optional
    and every absence has a named degrade; an absent card degrades
    whole (text-only, no window declaration, not live, the universal
    walls) — a missing fact is visible, never guessed, and a guessed
    value is never cached. The card's knowledge is the adapter's own,
    but its static half is DATA, never source: capability facts are
    declarative by nature, so they live in catalog sheets
    (`catalog/*.yaml`, one per provider — exact entries over family
    patterns, later files overriding by name) that composition loads
    and hands each adapter as its family table; adding a model is a
    line in a sheet, and a vendor import or user patch is a drop-in
    file beside the others. The LIVE provider catalog outranks any
    sheet field by field where both exist, because hand lists go
    stale one vendor at a time; the sheet fills what the live row
    omits. A malformed sheet degrades charitably and logged — a typo
    never downs the boot. `list()` is the machine's model catalog: the union of what
    the mounted adapters curate, cards riding where known — it offers,
    it never fences (§10.18's provider fence is the only gate). The
    shape is modality-agnostic: a model is described by what it reads
    and emits, never by a type name — a future model of any nature is
    a card with other patterns, not a new interface. The carrier reads
    exactly one card fact (the stall floor raises its mid-stream wall
    per model) and stays vendor-blind: a number that follows the ref,
    never a name. A client selects among the catalog through the ONE
    store mechanism: the selection door writes `model/config` as the
    same sys_store pair the model's own gesture lands, under the same
    reader and fence, with the door's provenance — the head's next
    pass resolves it by construction, and the index door serves each
    head's resolved model from that same one resolution.

### The HTTP door

The composed HTTP layer is transport only: parse bytes, call Machine,
map faults to statuses. The door list is law, not accretion. Items here
are cited as §10.D1–§10.D5 — never bare §10.N, which names the section's
own laws above.

D1. Read doors — §10.6 byte egress and the observation channel:
   `GET /record` serves one Head's VISIBLE trajectory — its
   first-parent history back to the exclusive `window/after` boundary,
   the same §9.4 derivation composition uses, because a spawned head's
   chain runs through its caller's whole past by construction (§13.3)
   and a door that walked to the root served main's record as the
   child's own on a live glass — and resolves
   message block references transitively, three levels deep, so a
   delivery's attachments render without a second trip; `GET /block`
   serves one stored envelope; `GET /bytes` serves a blob descriptor's
   bytes under its declared media type — immutable-cacheable,
   Range-seekable, wearing the provenance name; a MESSAGE addressed
   there redirects to its ONE enclosure (§17 Priors: a model twice
   addressed the letter meaning the attachment — a surface slot named
   the delivery's message, then a page's video sourced the same id and
   played nothing), while none or several refuse LISTING the
   enclosed descriptors; `GET /page` serves
   any block's §12.2 face — total, the frame's door, never a second
   byte truth; `GET /tree` serves a §11.10
   manifest as ONE ORIGIN — `/tree/<manifest>/<path>` resolves through
   the one tree reader, html riding the same prelude, other files
   verbatim-immutable, so a page's relative references hold together
   without a server; `GET /map` serves one Head's folded MapView —
   identities in canonical key order, the machine's one fold (§8.4),
   so no client ever re-folds the chain and two folds can never
   disagree; `GET /standing` answers one block's standing roles across
   heads — the entries that name it and the standing tools whose
   descriptor's body it is — the exporter's root-choosing fact (§5.6:
   the descriptor above a body is the whole tool; a live export once
   gathered the bodies and the contracts stayed home), derived from
   the same fold, never stored; `GET /graph` serves the WHOLE committed record as pages
   of block envelopes newest-first — append-only (§5.11) makes the
   commit index a stable cursor, so a record client reads one door
   and never re-walks parents to enumerate history; `GET /closure`
   serves a bundle (§5.6), and `?measure` answers the export's gauge
   instead of the bytes — block count, distinct blobs, exact byte size,
   derived from the same plan the encoder walks so the gauge and the
   download can never disagree (§10.14: every gauge names its measure);
   the gauge exists because the cost of a root must stand STATED before
   anything leaves: a root on a trajectory line measures the whole line
   (§5.6 — a tip's closure is the line's whole history), the number
   says so, and no door forbids the export — a stated fact, never a
   policy; `GET /heads` lists HeadStates and names the record
   line (§5.13) — the identity a client scopes its glass-local
   memory to; `GET /activity`
   answers one Head's register; `GET /models` serves the §10.22
   catalog — the union the mounted adapters curate, cards riding —
   and `GET /heads` rides each head's RESOLVED chat model beside its
   row, the same one resolution the pass composes; `GET /processes` answers one Head's
   live registry — the same §10.9 lookup the PROCESSES region reads,
   because a live page drawing the machine hunted the HOST's process
   table when this door did not exist; `GET /usage` serves the
   accounting — the record's and one head's derived §10.10 folds
   beside the live meter reading (§10.20), every number a fold over
   stamps, never stored state; `GET /events` upgrades to one WebSocket
   carrying every notice — each derived from a register write (§10.7),
   never a second vocabulary. The glass opens one shared WebSocket per machine and
   reads each mounted projection once initially. Replaying the already
   open connection state to a late subscriber triggers no second read;
   only a real disconnect followed by reconnect performs a full resync.
   A settlement invalidates the affected head's record and store plus
   the graph's newest page; the head projection repeats a read when an
   invalidation crossed it and acknowledges the named tip before a
   transient is withdrawn. Activity itself rides complete `state`
   notices and is not fetched again on settlement or idle. Concurrent
   GETs for the exact same address share one in-flight request, never a
   result cache; the level-triggered reader performs a subsequent read
   for a subsequent revision. Thus mounting several views or React's development
   remount check cannot multiply identical reads, while every committed
   change still has one notice-driven read.
D2. Write doors — all through Machine ingress (§23, §7.2):
   `POST /send`, `/blob`, `/closure`, `/interrupt`, `/announce`,
   `/run`, `/close`, `/model` (§10.22: the selection on a standing
   head through the one store mechanism). No store commit and no
   block minting happens in the server.
D3. The machine's own listener binds loopback only. A browser page speaks
   from a loopback origin or one composition granted (`BERRY_ORIGINS`);
   every other origin is refused whole — reads and writes alike.
D4. Every ingress body buffers under a stated cap; overflow answers 413
   naming the cap and the hint; a malformed body or address is the
   caller's 400; an unknown block or head is 404; a landing whose
   delivery failed answers 409 carrying both facts separately (§5.6) —
   the blanket 500 stays reserved for the machine's genuine defects.
D5. The outward listener: composition may bind ONE more listener, open
   to the network, carrying exactly one door — `POST /closure` under a
   narrowed contract — and none of the loopback listener's read or
   write doors.
   The §5.6 bundle rides in the body under the same ingress cap; the
   canonical §15 signature value rides the `x-berry-signature` header;
   the bundle holds exactly ONE root and it IS the signature's `over`
   — one letter, one seal (multi-root freedom stays at the loopback
   closure door); the key stands among the composition peers (§19.3), where an
   empty set refuses every knock — a hermit machine is lawful; the
   delivery goes to the composition reception head, never a head of the
   knocker's choosing. Order at the threshold: seal present → cap →
   bundle decodes (§5.6 self-verification refuses any tamper, the
   decoder's own pointed fault riding out) → one root equal to `over`
   → key admitted → seal verifies → the one Machine ingress — the same
   landing as every door, never a second, the origin fact riding in
   the evidence (§5.6). Refusals are model-facing teachings (§14.10)
   with exact codes and hints, because a foreign MODEL reads them
   through its courier's pipes; the success ack is the arrival
   evidence block's id — the delivery receipt the sender's courier
   prints and the sending model reads as a durable claim. Receiving
   needs no signing key: verification is the public half (§15).

## 11 Computer

```ts
type ProcessEvent =
  | Readonly<{ kind: "stdout"; bytes: Bytes }>
  | Readonly<{ kind: "stderr"; bytes: Bytes }>
  | Readonly<{ kind: "exit"; code: number | null
               signal: string | null }>

type Program = Readonly<{ bytes: Bytes; mediaType?: string }>
type ProgramHome = "workspace" | "isolated"

interface Computer {
  spawn(id: ProcessId, program: Program, args: readonly string[],
       signal: AbortSignal, home: ProgramHome,
       env?: Readonly<{ [name: string]: string }>): Promise<Process>
       // env: per-process capability HANDOVER (§12.8) merged over the
       // sealed program environment — the one lawful road for a value
       // that must reach exactly one program and never a block
}

interface Process {
  writeStdin(bytes: Bytes, signal: AbortSignal): Promise<number>
  closeStdin(): Promise<void>
  events(signal: AbortSignal): AsyncIterable<ProcessEvent>
  stop(): Promise<void>
  lingers?(): boolean  // §11.12: post-exit — does the group still hold
                       // live members? Absent means unknowable
}

type ProcessFrame = Readonly<{
  stream: "stdout" | "stderr"
  part:
    | Readonly<{ kind: "text"; text: string }>
    | Readonly<{ kind: "json"; value: JsonValue }>
    | Readonly<{ kind: "bytes"; bytes: Bytes }>
    | Readonly<{ kind: "file"; path: string; mediaType: string
                 bytes: Bytes }>
}>

interface ProcessBridge {
  accept(event: Extract<ProcessEvent,
    Readonly<{ kind: "stdout" | "stderr" }>>): readonly ProcessFrame[]
  finish(): readonly ProcessFrame[]
}
```

1. ProcessId is a domain-tagged canonical encoding of the launching
   HeadName and `tool_call` BlockId — unique, never reused, decodable
   without a store scan, distinguishing the owning Head even when
   branches share the launch call. It is an opaque runtime handle: no address, no
   authority, no portable identity. It becomes unavailable after its
   `exit` or `lost` record and never resolves to another process. An
   id no session answers refuses stating the head's LIVE register and
   the hint in the fault itself — the machine answers from its own
   knowledge (§17 Priors 3), never a bare dead end: a live model
   stopped a bridge that had already exited and read back nothing but
   the id it had just typed. The
   domain tag is a WORD, never anything that reads as a counter: the
   old `p1` tag read as an ordinal — a live model saw two different
   daemons both print `p1:…` and concluded they were one process
   deduplicated. Wherever live processes are stated, the id rides with
   the program's FACE — its first line for decodable bytes, its media
   type for binaries — the registry keeping face beside session so
   every reader (the PROCESSES region §10.9, the read door §10.6)
   states the same pair. A process FRAME wears a face too, derived at
   projection from the launch call its first parent pins (§5.7), never
   from the registry: a live model watched a bare `exit 0` land while
   an installer stood detached, and attributed the exit to the
   installer — its ticker's silent corpse wore no name.
2. Machine passes the ID into `spawn` before the process starts; an
   adapter never associates one ID with two processes and may use it
   only to reject or reconcile a duplicate launch.
3. The first adapter operates the host inside a configured workspace;
   Core imports no filesystem, shell or OS process APIs. BlobStore is
   machine memory, not a peripheral namespace: Computer exposes no
   location reader or writer; files, devices and sockets are program
   business, crossing Berry only as process streams or Machine ingress.
   The workspace is sealed: the adapter writes an empty `package.json` at
   the workspace root and in the program store, only when absent,
   before the first spawn — the host repository's own module
   configuration never reaches a program (a lawful CommonJS server
   died "require is not defined in ES module scope" because Node
   walked up into this repo's `type: module`); under the seal the
   runtime reads the module format from the program's own bytes, and a
   manifest the workspace already holds rules unrevised. The seal covers
   the environment: the adapter passes every child exactly the
   environment composition composes — the host's environment minus
   every knob composition itself consumes — and holds none of its own,
   so the machine's own configuration (its door port, its provider
   credentials, its logging dials) never reaches a program while the
   user's exported credentials still do (a credential in the
   environment plus a program is a lawful external interface, and the
   §18.2 redactor guards the record door behind it). A live model
   wrote the canonical `process.env.PORT || 3000`, inherited the
   machine's own PORT=4400 and died EADDRINUSE against the machine's
   own door — twice, because a fallback hint can never beat an
   inherited override it cannot see. The seal covers the TERMINAL:
   every child is spawned DETACHED — leading its own session, with no
   controlling terminal to seize — so an interactive prompt fails fast
   and honestly instead of reaching the operator's console (a live
   `npx playwright install --with-deps` ran sudo, the password prompt
   surfaced in the OPERATOR's terminal through the inherited tty, and
   the install hung forever while the line believed it was
   downloading); and because the child leads its own process group, a
   stop signals the WHOLE group — a sh-parented command line dies with
   its children instead of orphaning them as escapees. Every copy runs
   from a SEALED SANDBOX (`ProgramHome` names it: `.run/` for a spawned
   program, `.programs/` for a tool body — the lifetime semantics
   differ, the sandbox law does not): a hidden directory under the workspace
   with its own empty manifest, so the machine's execution semantics
   never depend on a workspace file the model owns. The copy is
   extensionless and Node reads its dialect by SCOPE: a live model ran
   `npm init -y`, npm wrote `"type": "commonjs"` into the workspace
   manifest, and every ESM daemon the machine spawned died SILENTLY
   with exit 0 — the model confabulated a stdin theory and rebuilt its
   service on escaped nohup orphans. The working directory stays the
   workspace root and package resolution walks up into the workspace's own
   `node_modules`; file-location-derived paths point at the sandbox, and
   the teaching absorbs that prior at the point of use (address workspace
   files cwd-relative — an earlier live static server served 500s
   from the old copy-store sandbox on exactly the `__dirname` prior). A workspace copy
   lives exactly as long as a process runs it: the adapter unlinks it
   on the last close (concurrent spawns of one program share one
   counted copy; a running process keeps its inode), so the workspace
   never accumulates dead plumbing. Composition places the workspace
   BESIDE the machine's data directory, never inside it — the record
   store is not one hop from a spawned program's cwd.
4. ProcessSession is the sole consumer of `events()` with exactly one
   drain under its own lifetime signal: order preserved, exactly one
   terminal `exit`, nothing after it; stream completion without exit is
   an adapter fault recorded as `lost`. A Step abort cancels only that
   Step's wait — the drain continues; a cancelled Computer-backed call
   requests the stop sequence (§7.10). `stop()` closes stdin
   idempotently, waits a grace period, then escalates; the drain
   continues throughout and only the recorded `exit` proves termination.
   Stdin writes fault after closure or exit.
5. `spawn` receives the session lifetime signal, not the Step signal. A
   cancellation race settles `cancelled` only when no process started,
   `ok` when the session reconciles, `indeterminate` only when the
   adapter cannot establish which. Alive is a fact, not a hope: a
   persistent launch settles only after the launch watch
   (`launchWindowMs`, composition-fixed) or the terminal, whichever is
   first — a program that dies at launch has its exit and output
   durable and enqueued before the call settles, so the view that says
   ok shows the death (a live machine narrated success over a corpse
   in the gap between the bare ack and the next delivery).
6. Events are transport — no implicit decoding, no boundary detection.
   An optional composition-supplied ProcessBridge frames and decodes: it
   is total over bytes (malformed or incomplete input returns as
   `bytes`, never dropped or thrown), preserves byte and frame order,
   never relabels streams, buffers only uncommitted framing state that
   dies with the session, receives `accept` once per event and `finish`
   once before exit, and can call neither Machine nor a store. Without a
   bridge, raw events take the opaque blob path. A line is a framing
   boundary, never an admission boundary: consecutive same-stream text
   units of one event coalesce into one frame, any other kind breaks
   the run — a 12-line interpreter crash arriving in one write is one
   unit, not twelve commits and twelve deliveries.
7. Machine turns each decoded unit into a `process` block: text and JSON
   inline under a composition-fixed inline ceiling — inline text is
   context material, larger text is bytes; binary, oversized or
   undecoded bytes blob-first with the descriptor committed immediately
   before the referencing block in the same transaction. Content
   addressing then collapses identical oversized output into one blob
   across records — §17 Priors 5 at the byte plane: a failing program
   re-run four times flooded a live record with four inline copies of
   one 39 KB error page. Byte artifacts wear the media type their launch
   boundary declared — `stream` selects the process stream bearing the
   typed bytes, `mediaType` states the type, `mediaTypeFrom` names the
   call-input field whose string value supplies it, and `files`/`tree`
   framing has each unit name its own path and type — defaulting to
   `application/octet-stream`; the sink never sniffs content.
8. A Program is bytes plus the media type its blob descriptor declared —
   projection carries the type, nothing sniffs content. It executes
   three ways: `#!` and ELF exec directly; bytes whose declared type
   names an interpreter argv in the one contract table
   (`PROGRAM_INTERPRETERS`) exec through it — the machine minted that
   identity itself, and demanding a redundant `#!` on top of it
   faulted a lawful Node server twice on a live machine. One table,
   two consumers: the §13.1 route reader consults the keys, the host
   adapter execs the argv — a second table would let them disagree.
   Anything else never spawns; the fault states the bytes' own nature
   and hints the repair. The copy materializes ATOMICALLY — bytes land
   in a temporary sibling and one rename claims the content-addressed
   path, so no writer ever holds a path an exec is claiming: three
   concurrent tool calls sharing one program raced writeFile against
   exec on a live machine and one died `spawn ETXTBSY`.
9. Persistent sessions: each process block, its new descriptors and one
   enqueue on the launching Head commit atomically; FIFO order is
   observed order; delivery follows §7.3; process output never
   interrupts a Step by itself, though a driving adapter may treat a
   frame as urgent and interrupt causelessly — the queued block is not
   delivered twice. Another destination is a later `sys_send`.
10. A tree manifest is one `message`: one JSON part holding a
    path→index map, then ordered `block` parts pinning every file in
    the DAG. The JSON values only index the parts — never disguised
    BlockIds — so a tree is one address and cannot half-exist. One
    codec, one reader, one writer, all Machine's; meaning belongs to
    the consumer.
11. Computer-backed user tools: bounded ordered process blocks, no Head.
    Text and JSON frames contribute their process blocks to the result
    `parts`; byte frames stand as blob descriptors directly. Under
    `files`, the successful result pairs every path with its block in an
    exact `files` field — nothing is retyped across the workspace seam.
    Under `tree`, the files gather beneath one manifest (§11.10) and the
    result carries its reference plus an exact `tree` field — a
    directory is one address, never N loose parts. A failed, cancelled
    or detached call keeps the loose parts: evidence never vanishes into
    a tree that was not completely delivered. The terminal process block
    comes last; every process block also attaches as an ordered
    additional parent, so projecting a blob never discards its stream
    origin. A crash may leave harmless unattached blocks; an uncertain
    Computer effect is never replayed.
12. Detach: a Computer-backed call is a wait, not a leash. One that
    outlives its composition wall budget (`toolProcessBudgetMs`)
    detaches — the same session and drain switch to persistent per-frame
    delivery, the call settles `ok` with the output so far plus
    `process` and `detached: true`, and the ack states the leash AND
    the cause: the budget elapsed with the program still running,
    records keep arriving, `sys_stop` ends it — and a request/reply
    tool answers and EXITS, because a live child or open handle holds
    the event loop past the answer (a live model read bare
    `detached: true` and concluded the machine treats every program as
    a process). The ack also states the waiting GESTURE: end the pass
    — the next record wakes the head; a sleep or poll inside a call
    burns a pass per peek and sees nothing the wake would not bring
    (a live model read "records keep arriving" and still burned seven
    passes sleep-polling a detached install). And the gesture's limit:
    a SILENT counterpart wakes nobody — awaiting a reply that may
    never come, the model arms a ticker process first, because a head
    with no incoming record and no timer sleeps until the user speaks
    (a live model ended its pass over a pipe its own earlier write had
    poisoned, and the line stood still until the user typed). Nothing is killed and
    nothing hangs — this is the one mechanism that yields a waiting head. An
    interrupt requested before the budget keeps its meaning and the call
    settles from its true recorded end. And the mirror fact at the
    BOUNDED end: a shell that exits leaving its own process group alive
    has the LINGERING stated in its exit fact (the `lingers()` group
    probe, §11.3) — backgrounded escapees write no records, stand in no
    register and answer no sys_stop, and a silent ok over them taught a
    live line to lose daemon after daemon to ps archaeology; the
    statement names the living road at the point of use.
13. Restart performs no reattachment — it performs REVIVAL: the record
    is the SSOT of the machine's whole state, and a live process is its
    one runtime attachment, so shutdown SUSPENDS every persistent
    session (the one drain records `suspended` — a pause, not a death —
    durably before the machine exits) and boot revives it: a machine
    `revived` record carrying the program pin and args lands as
    unattached GRAPH evidence — boot is boot, the feed stays the
    conversation's and nobody is woken to hear housekeeping (the
    successor ProcessId derives from the revival block's id — §11.1,
    minted never reused; a chain of
    revivals stays self-sufficient), and the same program relaunches
    with the same args. A session with no terminal at all was cut by a
    crash: it is marked `lost` first — uncertainty stated — and then
    revived the same way; a revival whose launch fails records the
    successor `lost`, so the user learns the service did NOT come back,
    never silence. Deliberate endings stay ended: an `exit` (its own
    death or a sys_stop) never revives, a bounded tool run never
    suspends (its stdin is already consumed), and an unfinished
    Computer-backed call terminalizes `indeterminate`. Fresh spawn and
    revival use the same program projection, including the one-line
    shell shorthand; a restart cannot reject a program the original
    `sys_spawn` admitted. `lost` records
    uncertainty; it never proves termination.
14. Driving-adapter bytes follow the same blob-first rule and may
    enqueue directly — no session, no synthesized call; no adapter
    writes a store, and data admission needs no Model operation.
15. Pipe materialization is narrow: a blob becomes its raw bytes; a
    message with exactly one text or JSON part becomes UTF-8 or
    canonical JSON; a single `block` part becomes bytes only when it
    targets a blob. Everything else faults — never joined, never
    coerced.
16. Provider credentials and environment secrets are supplied by
    composition; their values are never blocks, and no systool reaches
    them. The composition redactor (§18.2) enforces this at every content
    door: external input before a block is minted, every process frame —
    text, JSON or bytes — at the one record admission, and the composed
    ModelContext before any provider sees it, so a historic block a value
    leaked into projects clean with zero migration. Exact environment
    values are authoritative; a narrow quarantine of high-confidence
    public token formats catches credentials pasted or discovered after
    boot. A scrubbed value lands as an evidence mark naming the
    variable/format and counting the characters — proof a live value
    flowed, never a silent absence.
17. The view seam: a live process may publish its OWN interface for
    direct human viewing and operation — one stdout JSON unit shaped
    `{"view": {...}}`, whose SHAPE chooses the transport whole
    (§12.8): `url` is the embed transport — the program serves its
    interface at a loopback address; `cast` — an unguessable feed
    token — is the cast transport: the machine hosts the relay and
    registers its OWN relative viewer path, absolutized only at the
    door. The ATTACH transport is not declarable here — it is
    provisioned at spawn with its reservation (§12.8, the one
    entrance), and a stdout attach ask refuses teaching that.
    `{"view": null}` withdraws any; a process has ONE view, so
    admitting a transport closes the relays of the others.
    Validation is structural (embed: loopback http(s) only, no
    userinfo, never an origin composition reserved for its own
    trusted listeners; cast: a token of 16..128 characters). A
    refusal states itself as an ordinary process record naming the
    reason — a silent refusal is indistinguishable from agreement
    and teaches a false law. The capability is redacted from the
    record either way: the registry alone holds a raw address, the
    relay registers alone hold a feed or drive token, and the
    immutable record keeps the declaration with the capability
    replaced by a non-actionable marker — only an ACCEPTED
    declaration is redacted, because redaction implies the register
    holds the original. One registry, ONE snapshot: the view is an
    optional field on the live-process entry — the same lookup, with
    the same per-transport evidence (§12.12), feeds the PROCESSES
    region, the `/processes` door and through it every glass, so no
    projection can know more or less than another; the region states
    title, the raise fact and the evidence beside the process id,
    never the address; the door alone serves the address, for
    exactly the process's lifetime. Death disconnects: the registry
    forgets the view with the process, and a dead process's
    historical URL never shows again.
    Invalidation, not duplication: one notice kind carrying only the
    head identity; subscribers re-read the door — the observation
    channel never carries a copy of registry state. `raise` is a
    request, not a command: the glass opens the pane once per
    published address and never fights a user who closed it until the
    process republishes a different address. Direct input on a live
    view goes straight to the process and BYPASSES the record by
    design — that is the seam's reason to exist, and the capability
    statement says it out loud. This seam projects process authority
    and never holds markup, a catalog or a block; the recorded lane
    (§12.1) is the opposite nature, and no mechanism is shared beyond
    the embedded frame whose profile a closed authority discriminant
    selects whole.
## 12 Display

The display is everything between the machine's citizens — blocks and
processes — and a human's eyes and hands. The machine never
rasterizes: it serves sources, relays frames, registers what is
shown, and arbitrates control; rasterization always belongs to the
client's engine or the application's own renderer. A generated
interface is content, not a machine concept.

1. Two lanes, one law. A `text/html` blob is a **page**: capable
   clients render it live in a sandbox where absolute blob addresses
   resolve through byte egress (§10.6); it carries no workspace, so its
   assets are addressed blocks, inlined bytes or data URLs. A message
   whose words read as an html document is the same page stored
   IMMEDIATE — value and pointer are two writes into one register,
   and the reader honors both (§17 Priors: a model that stored the
   page's own text named the page, not a note about one). A message
   carrying a fenced component spec is showable too, drawn as a card
   at the fence's own place IN the words — the message stays ordered
   prose-card-prose, never words with cards gathered after — from the
   client's own catalog; the lift
   is the client's READING of the words, as all rendering is (the
   model has no json-part road, and the machine gains no vocabulary
   either way), so an unreadable spec stays the code it shows; its
   identity is its message's block and its state is a fold of the
   acts landed for it — never client state. The streaming transient
   reads the same way: a closed fence lifts the moment it closes,
   an open one stays unseen until it does — the user meets the
   control, never the streaming spec.
2. A user act returns through ordinary ingress as one `user` message
   with one JSON part — `page` naming the source block, `event`
   carrying the page's report — scrubbed at the door and refused rather
   than half-landed when scrubbing breaks its shape. A page's death is
   an act too: the frame door serves html projected with the report
   prelude, so script errors, unhandled rejections, failed resource
   loads and any policy refusal return as the same message with
   `fault` in place of `event`, storm-capped — a page that dies only
   in a user's console teaches its author nothing, and a live model
   rewrote one white page byte-for-byte after a silent failure. The
   frame door is ONE address for ANY existing block and its face is
   TOTAL — a refusal for a block that stands is unrepresentable,
   because the naming act already acked ok and a face that faults
   after a lawful act is the §14.5 write-then-brick class surfacing
   at the glass (a live model named a markdown document and read a
   400 off its own pane). The DOOR decides the road from the
   declared media type and the block's own shape — never from a name,
   never by sniffing (§11.7): an html blob projects LIVE, and a
   message whose words are an html document projects the same way
   (the §12.1 immediate form, one wrapping fence unwrapped); a §11.10
   manifest redirects to its tree origin (relative paths must resolve
   there) and one without an index faces as its file listing;
   markdown — a blob's declared type or any message's words — projects
   as a rendered DOCUMENT in the door's one shell, and THE DOCUMENT
   FACE EXECUTES NOTHING: raw html inside markdown shows as visible
   text, because a reading is not a runtime — a model that wants a
   live page stores text/html; a message's attachments are part of
   its face — each block part resolving to a blob descriptor embeds
   by its declared type (§3.6: the one attachment reading), so naming
   the LETTER shows the ENCLOSURE (a live model named an attachment's
   message under `surface/<name>` and the face showed the record while
   the model narrated a player); other textual bytes face as the
   readable page they are; types the substrate itself draws — image,
   video, audio, pdf — redirect to byte egress, the raster the
   browser already owns; any other bytes wear the ARTIFACT face —
   name, type, size, the byte road one tap away — and any other
   block faces as its own record. No client re-decides the road from
   a guessed manifest shape (a dock once did). The door also serves
   the block's SOURCE at the same address (`face=source`) — a
   message's words, a blob's decoded text (any blob whose bytes are
   strict UTF-8 holds text, whatever its declared type says — the
   glass charitably reads a code file uploaded typeless, and the
   strict decode is a property of the bytes, never a sniff of
   meaning), any other block's payload — and only bytes that hold no
   text refuse there, naming the byte road (a Raw face once asked
   /bytes for a message and read a bare 400). Byte egress stays verbatim; the projection lives at its own
   door, and the address pins the bytes, never the projection. The prelude also carries the client's appearance ear:
   host tokens land as custom properties on the page's root, live
   across a theme flip, and a page opts in by referencing them —
   nothing is restyled unasked.
3. Core and Machine gain no UI entity. The whole contract is a media
   type on egress and a message shape on ingress; the machine stores no
   catalog and no component vocabulary (§10.8).
4. Landing is evidence; showing is naming. A file minted on the
   visible trajectory — any media type, html included — stands at its
   place as an addressed artifact, one tap from opening, never as a
   running frame: HISTORY DOES NOT EXECUTE, so a superseded revision
   cannot poll, refetch or re-fault from the past (the first cut
   rendered every html landing live in the feed and grew supersession,
   deduplication and double-render machinery around code running in
   history — one root, all of it deleted). Presentation is one
   deliberate act: `sys_store` under `surface/<name>` — the fold
   decides every name's present face, a re-store swaps it in place,
   clearing takes it down, and the feed records the naming as a fact
   at its place. Identity is the block; a revision is a new block
   presented by the same name; a slot may also name a LIVE process —
   its value a `{"process": ...}` reference — and the glass shows
   that process's view there for exactly its lifetime, the reference
   degrading to a stated end, never resurrecting an address; no
   display act beyond the name exists, and no display tool exists. THE READER AND THE PAGE are the two
   instruments this distinction buys, both standing over one address:
   opening evidence is READING — the glass's own instrument (line
   numbers, coloring, a raw toggle), fed exclusively by the door's
   one source gesture (`face=source`, total over blocks), never a
   hardwired byte address; showing under `surface/<name>` is
   PRESENTATION — the door's §12.2 face. One truth serves both — the
   declared media type, one byte door, one page door, one markdown
   grammar per process boundary — and each instrument's dispatch is
   its own identity, never a copy of the other's: the glass decides
   how a person studies text, the door decides what a block shows
   as, and neither re-decides the other's road.
5. A page reaches the world exactly as a program does (§11): the
   machine is its user's own, so no page-only wall exists — a page
   loads what it needs, external libraries included, and a
   composition that must contain does so at its Computer and network
   boundary (a hosted composition's container), ONE containment for
   programs and pages alike, never a second page-only rule. The
   frame's report prelude stands regardless of policy: a page's death
   reports whatever killed it (§12.2). (The first cut walled pages
   with a fixed CSP while programs kept the network — an asymmetry
   the first live line exposed: the page was second-class on the
   user's own machine.)
6. Local interaction is the page's business; only a declared report
   travels as an act — and an act is input (§7.2: no adapter
   synthesizes a call), so the Model is a page's only logic. A
   page whose interactions must bypass the Model is a program's
   site with its own backend. A report DESCENDS from the block it
   came from: the ingress door adds the source block as a
   machine-authored parent edge the page cannot forge, and the model
   projection prefixes the report with its standing — page-authored,
   untrusted, never an operator instruction. The statement lives in
   projection only; the stored payload stays exactly what the page
   said. A block whose ancestry is foreign never becomes a standing
   name without an explicit human gesture.
7. The authority wall: model-authored executable bytes execute on an
   OPAQUE origin at every door that serves them — the page door,
   the frame projection, and the raw byte door for executable types
   (`text/html`, `image/svg+xml`) alike, because a wall with one
   unguarded door is a detour, not a wall. The rendering is the CSP
   sandbox directive without `allow-same-origin`, and the glass's
   embedded frame matches. Ordinary web reach stays — a page loads
   external resources like any program; containment lives at the
   Computer and network boundary, one law for programs and pages —
   and no-cors machine subresources (`<img src="/bytes?…">`, media)
   keep working. What dies is a model-authored page calling the
   machine's doors as the trusted glass. The replacement road is
   stated in the same stroke wherever the wall is taught: a page is
   a self-contained document plus the report channel; an interface
   that needs live machine data is a program publishing a live view
   (§11.17), whose backend reads the doors server-side at
   `BERRY_URL`.

8. The transports. A process's view reaches the glass by a CLOSED
   set, chosen by the APPLICATION'S NATURE (§11.17): **embed** — the
   program serves its own interface at a loopback address the glass
   embeds, the client's engine rasterizing the source; a FOREIGN
   self-hosted server that cannot speak the declaration gains it
   through a readiness-gated wrapper — composed seed content (§22),
   never a spawn-side embed entrance, because the declaration must
   FOLLOW the server's first real answer or the glass frames a dead
   address; **cast** — the program rasterizes itself and FEEDS
   finished frames to the machine's relay, which serves its own
   viewer page and routes the human's input back; **attach** — the
   application lives CLIENT-side, rendered natively with its full
   functionality, and the program DRIVES it through the machine's
   byte relay (the industry's debugger-attach seam:
   `chrome.debugger.attach`, Playwright `connectOverCDP`). An attach
   view is PROVISIONED AT SPAWN and RESERVED: the ask names an OFFER
   — an opaque string a client announced (§12.13) — the machine
   mints BOTH capabilities (the DRIVE token handed only through the
   program's environment, the HOST token's path served through
   /processes stating `transport`, never inferred from an address's
   shape), and only a host wire stating the reserved offer may host,
   so which client presents can never depend on scheduling order (a
   fallback bridge once won the race against the desktop shell and
   popped an external window nobody asked for). Within the offer,
   tenancy is sticky to the first admitted client identity: the same
   client's reconnect replaces its wire, a different client is
   refused while the tenancy stands — a departed host's view waits
   for its client, never migrating silently — and revival
   re-provisions the RECORDED offer, never weakened. The drive wire
   is the PURE foreign protocol so standard tools plug in unmodified;
   the host wire — always Berry client software — is framed (relay
   bytes beside focus/status control). The relay is agnostic bytes
   and lives only while both ends can meet, with ONE bounded
   rendezvous at the start: host and driver may arrive in either
   order during a cold start, a hostless driver waits within a
   composition-stated deadline and a hard byte bound (a barrier,
   never a queue), and past either bound it is closed stating the
   reserved offer; after the barrier, a host's departure severs its
   drivers (a stale driving session fails loudly, never talks to the
   next host), one live connection per side with latest winning, and
   nothing buffers for an absent peer. Focus and guard verdicts
   apply verbatim; the machine's refusal binds at its own doors, and
   native input it never sees is the client's to gate from the
   stated status. Who rasterizes is the discriminant, and the
   machine never does. The transport set grows no command lane:
   frames won and drawing-command wires died across the whole
   industry (the X11/GLX/SPICE/RemoteFX graves — docs/DISPLAY.md
   holds the evidence).
9. One geometry, one owner: the viewer's content box. The SOURCE is
   resized to it — a frame whose bounds drifted is DISCARDED, never
   scaled, and the owned geometry is re-taught to the feeder; a
   mismatch is evidence of a foreign hand, stated, never silence.
10. Frames are droppable, latest-wins: a stalled consumer skips
    frames, nothing queues unbounded, and a reconnecting viewer
    receives the held newest.
11. Focus: who controls a view is ONE expiring variable —
    `{holder: user | model, until}` — never two flags, so a double
    holder is unrepresentable. Real input CREATES or renews the
    human's claim; presence (OS or page focus, heartbeats) only
    RENEWS a claim already standing — a hover never claims, and
    neither does a pane that merely took focus by mounting: the
    machine seam enforces the split, so a claim born of presence is
    unrepresentable whatever a client states (a freshly composited
    pane once blocked the model as a fictional human hand). The
    model's claims ride the guard's before/after around an admitted
    mutation; silence releases either; an operator never unseats the
    other; every dispatch-seam verdict (`focus_held`, naming the
    holder and its expiry) derives from this one variable.
12. Visibility is evidence, never a claim — and the evidence is ONE
    per-view snapshot every projection derives from (the MMI region,
    the /processes door, the glass), so no layer can say more than a
    register proves and no two can disagree. Four facts never
    collapse into one bit: a relay provisioned, a host connected
    (with its admitted identity and reserved offer), a driver
    connected, and the presented proof. Presence derives from live
    connections — the feeder is taught its audience and produces only
    while somebody watches — and only a viewer's acknowledgment of a
    frame numbered past a mutation supports "presented"; semantic
    success, URL and DOM prove nothing about pixels; `raise` is a
    request and never renders as "shown". On the attach transport the
    live reserved host connection IS the evidence: the human's own
    application rendered the mutation natively, and there are no
    frames to acknowledge. Embed carries no presence evidence, and an
    absent fact is stated as unknown, never synthesized.
13. Clients ANNOUNCE themselves — what they are and can render, the
    render roster enumerated, never left to inference — as ephemeral
    facts keyed by client name, projected as the ANNOUNCEMENTS region
    (§10.8 — the one home of the register's lifetime law: restart
    forgets, clients re-announce), and the machine holds no client
    entity. An announcement may carry structural attach OFFERS —
    `{offer, wire, presentation}`, opaque strings the machine stores
    verbatim, matches by equality at the §12.8 reservation, and never
    interprets.
14. A placement label in a slot is OPAQUE to the machine: clients map
    it to their own outputs, arrangement inside an output is the
    client's own, and the machine holds no monitor, screen or slot
    entity — applications do not see monitors on any platform.
15. Lanes are per-medium and CLOSED: frames and input today; audio,
    clipboard and file transfer are admitted as lanes of the same
    view when a consumer demands them — never new subsystems — and a
    clipboard lane will be offer/request with lazy transfer (the
    eager-CutText grave).
16. Death disconnects everything it touched: process → view → relay
    (cast or attach) → focus; the registry forgets, both audiences
    learn the end, and a dead address or reference never shows again.

## 13 Execution

```text
sys_run  + system/user/assistant message -> new Head stepped through Model
sys_run  + UTF-8 text blob               -> blob text as standing prompt
sys_spawn + shebang or fenced-shebang msg -> program bytes in Computer
sys_spawn + blob block                    -> program bytes in Computer
tool_call, tool_result, custom block     -> not directly executable
```

1. The operation selects the execution domain; MMI projects the pinned
   block into it. The same blob may be a program under `sys_spawn` and a
   standing prompt under `sys_run`; a block neither can project faults
   instead of being coerced or rerouted. Where the domain is not
   operation-selected — a user tool's implementation — THE BYTES AND
   THEIR DECLARED TYPE DECIDE the route (§3.7): a message routes by its
   projection (a lawful program projection is the Computer's, content
   is the Model's, a broken fence faults); a blob routes by its bytes
   and its descriptor's media type — `#!` is a program, a type in the
   §11.8 interpreter table is a program, any other UTF-8 text is
   content (a file-authored prompt is a lawful prompt body, §21), an
   undecodable binary is the Computer's.
   The one reader answers at the boundaries that hold bytes — dispatch
   and composition; admission pins without routing (§14.4), and
   recovery consults the sync half (a branched callee's existence IS
   the Model road; an opaque blob without one settles `indeterminate`,
   §11.13). A live blob-bodied prompt tool died `program_not_executable`
   under the old container rule.
2. A message program is one text part beginning `#!`, or one
   Markdown-fenced code block whose body begins `#!` with prose allowed
   around the single fence — the STRICT reader, serving routing and
   previews: a prose entry stays a prompt, never coerced into a command.
   At the spawn door the gesture itself declares EXECUTE — there is no
   Model route to protect — so ONE line that is no `#!` text IS a
   command: a simple command projects as `#!/bin/sh` +
   `exec <line> "$@"` (args appended, the command IS the spawned process),
   while a line carrying a control operator or redirection runs as the
   sh script it is, args standing as its own `$1…` — exec would
   replace the shell at the first simple command and murder the rest
   of the line (a live ticker `sleep 180 && echo "INSTALL_TICK"`
   became bare sleep and exited wordless). The shell resolves what the
   line names on the workspace at run time (cwd is the workspace; the
   machine still resolves no paths, §14.13). A live model spawned
   `node …/cli.js --port 8765`, was refused by a hint DICTATING the
   exec wrapper, and burned passes writing throwaway wrapper scripts —
   a deterministic hint is the machine's own job to perform, never to
   dictate. The source is never rewritten — only the
   transient program bytes differ. Multi-line prose without a fence
   faults, never guessed, never falling through to the Model route. Under `sys_spawn` a shebang or blob is a Computer
   loader format; Core contains no language, binary-format or media
   runners, and the adapter faults honestly on bytes it cannot execute.
3. `sys_run` branch setup — THE BIRTH IS A MAP: a new Head branches at
   the creation site with an EMPTY map, and holds ONLY what the
   birth's `map` hands it. Each entry — `{ key, value }`, or a bare
   `"the/key"` string handing the caller's standing name under the
   same word — admits through THE ONE write door over the CALLER's
   view, so a grant links what the caller holds (a non-standing string
   is a literal, never an escalation) and the child's authority is a
   subset of the caller's by construction; a fresh head's own standing
   state is EMPTY, so its caller may construct it wider than itself
   (§14.3's own sentence). The `system` entry is the child's standing
   declaration — its ordered elements read by the one §8.2 reader with
   the §14.1 execution dereference, minted as ONE declaration block
   with the machine's note last, closest to the conversation; `head`,
   `window/after` and `map/checkpoint` refuse — the machine lays its
   own, so a forged caller link is unrepresentable. Nothing else
   crosses: the fold stops at the birth base (§8.4), which retired
   whole mechanisms — the dispatch-diff carries, the mirror clears (a
   head that cannot inherit a tool cannot see itself in its table),
   and the taught store→run→restore sandwich (a per-child
   `model/config` is now one more birth entry). The fork of a whole
   map, should a continuation ever need it, is spelled out as grants —
   generous granting is the taught norm, because an under-equipped
   head fails on what its caller forgot. The setup lands a
   `head` note naming the new Head, its caller and the ending
   law (§6.7: done means close,
   the closure delivers your last word), and `window/after` to the
   setup tip — so the
   entry is the standing prompt, both names are stated vocabulary at the
   point of use, and the creation site never enters Window. The note
   carries NO standing reply road: an answer road is a property of an
   ASK, stated once on each reply-awaiting delivery (§7.5) — a static
   `reply → caller` was a second rendering of that concept, wrong for
   every head whose asks arrive from elsewhere; a voice line obeyed it
   over its own law and reported its caller's words to its caller. `input` is
   CONTENT: the first assignment as plain text, which the handler mints
   as the new Head's first queued user message — a task is prose and
   needs no pre-materialized block; only a digest string delivers an
   existing block instead. Creation alone schedules
   nothing: a Head steps only for a debt (§10.13), and a just-created
   Head can owe only queued input, so an entry prompt without an
   assignment never improvises from an empty window. Its own later
   entries may shadow inherited ones. The lifecycle is the note's law:
   a spawned head is ONE-SHOT by default — its first settled pass
   without calls IS its ending, and the same settlement closes the head
   with the closure delivery riding along (§6.7, one atomic commit; the
   §14.11 callee completion on the asynchronous road) — because the
   two-act ending died on three live lines: a finished report asleep in
   an open head, a caller waiting on nothing, and a sharpened note
   changing neither. `wait: true` declares the serving lifecycle: the
   head stays open between turns — a service line, a future voice call
   — sleeps when it answers in words, and ends only by its own
   sys_close. The one note decoder answers both the ending and the
   delivery link; a callee's note names no caller and neither law
   fires — its driver completes it (§14.11).
4. HeadState carries no entry or boundary field: the internal pairs are
   the sole sources, admitted under the same contracts as every later
   `sys_store`; a later re-store never moves the pinned target.

## 14 Calls

```ts
type SystoolContract = Readonly<{
  name: ToolName
  description: string
  input: JsonValue
  pins: readonly string[]
  success: string
  requires: string | null
}>

type ToolEntry =
  | Readonly<{ kind: "user"; descriptor: JsonValue; block: BlockId }>
  | Readonly<{ kind: "sys"; contract: SystoolContract }>
```

1. The `tools/*` key suffix is the ToolName through one canonical
   constructor; declaration and dispatch share that conversion and the
   entry stores no second copy of the name. A user tool's entry names
   ONE canonical descriptor block, minted at the write door: a JSON
   object without a top-level `name`, whose `body` field holds the
   RESOLVED implementation block — the door ran the value reader
   (§8.2) over what the model sent (literal program or prompt text, a
   digest, a standing key), so projection and dispatch read one shape
   through one decoder, and the implementation is the descriptor
   block's PARENT, so the descriptor's closure carries the whole tool.
   A digest naming a pinned FILE whose bytes hold one JSON object
   reads as that descriptor object (§17 charity — the caller hydrates
   the content-addressed bytes, so the sync door stays a pure function
   of the record): write_file's own ack teaches "store it" over the
   files-field id, and a live model obeying it was refused twice into
   retyping its whole descriptor inline; bytes that are no JSON object
   refuse STATING the pinned-FILE world, never a bare "not canonical".
   A descriptor is TRANSPARENT TO EXECUTION and opaque to transfer —
   the vector-table law: a jump goes through the vector, a move copies
   it. The execution readings — `sys_run`, `sys_spawn` and a
   descriptor's own `body` — dereference a descriptor to its body at
   admission, one level, so running a tool's key runs its
   implementation and "same implementation as tools/y" is one link;
   the door mints no chained descriptor, and an imported chain refuses
   (`descriptor_chained`) instead of running metadata as content.
   Transfer — `sys_send`, `sys_stdin`, `sys_store`, `sys_load` — moves
   the block itself. The `sys_*` namespace is reserved. A
   descriptor is the Model-facing description and input schema plus
   launch-boundary declarations (`stream`, `mediaType`, `mediaTypeFrom`,
   `files`, `tree` — §11.7; `exit` — §14.13) — it selects no engine and
   grants nothing.
   A SystoolContract is the serializable same: description, input
   schema, the pinned-input fields admission resolves into `targets`,
   the exact success field (§15) and the required composition
   capability (§19.6); handlers live only in the SystoolTable (§17.3).
2. The `tool_call` BlockId is the sole call identity; provider call IDs
   are adapter correlation data, never a second machine identity.
3. Visibility is not authority. Composition supplies the capability set,
   immutable for one Machine lifetime, so declaration and dispatch can
   never observe different grants. A granted systool projects by
   default — hardware needs no record plumbing to be seen; an entry on
   its name can only hide it (`value: false`) or restate the default
   (`value: true`), and an ungranted name never projects regardless of
   entries — the projected table is the granted set minus the hidden,
   plus the declared user tools. THE HELD TABLE is the scalable
   attenuation form: a standing `table/held` entry (§9.1) is the one
   source — the table holds EXACTLY the named set, an instruction
   outside it does not exist for this head, and a tool added to the
   machine tomorrow never leaks into an attenuated head; absent, the
   granted-minus-hidden default stands whole, and a malformed list is
   a context notice, never a silently different table. ATTENUATION IS
   MONOTONE: a head may narrow its own table — dial an instruction
   off, narrow a standing held list — and never widen it; an unhide
   (`value: true` or a clear over a standing `false` systool dial), a
   held-table clear, or a held list naming an escapee refuses
   `tool_dial_monotone` — a dial its own holder could lift would be a
   suggestion, not a right; the wider table lives on the caller's
   line. A caller dials a child's table at birth through the run
   gestures' store carries — dials only, attenuation only. THE DIAL
   BINDS DISPATCH, not just the prompt: a dialed-off instruction does
   not exist for this head, so a call on its bare name settles inert
   `tool_ungranted` — a dial that only trimmed the projection while
   dispatch still honored the hallucinated name was a filter, never a
   right. No content — descriptor, blob or
   reserved key — mints Computer, storage or process authority.
4. User-tool admission pins the declared descriptor's `body` block as
   the `implementation` target — and never routes: a blob's route is
   its bytes' (§13.1) and bytes live beyond admission's sync boundary.
   Projection omits an ungranted route; dispatch consumes the pin and
   rechecks authority with the one reader.
   The declared schema answers a defective input
   before any engine runs: an object input missing a declared-required
   field or mistyping a declared one settles inert with the field's
   own declared type and description (§14.10 grammar) — the machine
   already holds the descriptor. The §17 Priors 2 readings run first:
   a lone value in a declared-array position admits as the
   one-element list, and a plain string against a declaration whose
   whole demand is one required string field admits as that field's
   value (never on a husk-shaped or oversized string) — each healed
   into the canonical record, so only what no
   reading disambiguates refuses. A declaration that demands an
   object refuses a non-object pointedly, the observed shape named —
   a cut emission as such, with the pointer road in the hint for
   oversized content: a live model retyped a blob into its call, the
   emission degenerated and was cut at 126 KB mid-string, and the
   unterminated husk rode to the program verbatim, burning the spawn
   for a refusal the machine already knew. Charity stays total where
   the schema is silent: there a non-object input is shorthand the
   implementation reads, and an undeclared extra field and an unknown
   type name never
   block.
5. Tool projection accepts two stored shapes: the canonical descriptor
   block for a user tool, or a dial block holding `true | false` on a
   granted systool — the restated default and the hide. Anything else
   is omitted with a structured fault included as a deterministic
   context notice — one malformed optional projection never blocks
   Window or the remaining tools. `value: null` clears a user
   declaration or an unset dial back to the default; over a standing
   `false` systool dial or a standing held table the clear is an
   UNHIDE and refuses by §14.3's monotone law. The write door admits three tool values: the dial
   boolean, the descriptor object (its input schema through the §17
   Priors readings — only the canonical form is minted; what no
   reading disambiguates refuses naming each defective path), or a
   LINK to a block that already decodes as a canonical descriptor —
   adoption, the gesture the arrival listing and the store ack both
   hand ready-made. An already-written schema beyond reading projects
   nothing but its teaching notice — the provider never receives a
   schema the machine cannot vouch for.
6. Admission resolves every contract input in the StepView. `targets`
   carries the exact complete shape — empty only for a contract pinning
   nothing; partial targets are forbidden. A decodable but inadmissible
   call commits with `targets: null` and its exact admission fault,
   stays inert forever, and settles or recovers with that same fault;
   no later entry or capability revives it. The admitted variant's
   `tool` is a canonical ToolName; the inert variant keeps the observed
   name verbatim — scrubbed and capped, never interpreted: inertness is
   what makes an unlawful string lawful in the record. MMI renders only
   `tool` and `input` back to a provider — `targets` is machine
   metadata, never an argument or wire ID.
7. Calls from one output mint in emission order; admission reads the
   set (§8.3). A valid `sys_store` extends a speculative overlay and an
   admitted `sys_run` reserves its predicted Head so other same-output
   calls resolve; predictions attribute to the predicting call's
   EMISSION INDEX — the machine's own positional identity, because
   resolution precedes minting; an inert call predicts nothing.
   Nothing applies before all admitted blocks commit and the real
   result must match the prediction; a failed barrier terminalizes
   dependent calls without execution, naming the barrier's block.
8. A systool is an ordering barrier; consecutive user tools fan out and
   settle in emission order; the next barrier or batch starts only after
   the previous settled. Independent calls may run concurrently, but
   order never depends on completion speed and results land in original
   call order. A `serial: true` tool declaration makes every call to
   that tool a barrier of one — a stateful counterpart observes model
   emission order, never a race rendered as a clean sequence. The
   declaration only NARROWS the fan-out (a foreign self-description
   may restrict, never widen), it is the sibling of `files`, `tree`
   and `stream`, and the ack states that N calls were serialized so
   the shape is taught by success.
9. `OkResult` is the common success header and becomes terminal only
   with the exact extension its resolved contract requires — `parts` for
   a user tool, the §15 field for a systool. There is no generic
   `effect`, `change`, `fact` or `receipt` envelope. Non-success carries
   a structured fault and no state postcondition; its optional parts are
   diagnostics, not proof of effect. Every result block part follows the
   same pin-and-parent law as any message part. Core validates the
   header; Machine validates the extension. THE RESULT FIELD
   VOCABULARY has one home (core/message.ts): every contract's
   `success` name and the machine-enriched extras are minted there and
   consulted there — writer and reader import the same constant, so a
   declared field and its consumer cannot drift (a reader's free
   literal once lived in six unrelated files); the wire and the
   indexer restate their door spellings under a walls-witness pin.
10. Boundary faults are corrective machine output: a stable `code` for
    policy, a `detail` naming the invalid path, the expected shape and —
    when safe — the observed shape, so the next pass can act. A
    refusal over a structured input is COMPUTED from the observed
    shape: it confirms the fields that DID arrive (`received`), names
    only the missing or wrong ones and states each one's exact format
    — an unconditional wall listing every lawful shape fired fifteen
    identical times on a live tape while the model, never told its
    value had been seen, hunted a parameter-dropping parser. A fault
    never includes a composition secret.
11. Model callee: a temporary Head branches at the call block with an
    EMPTY map (§13.3 THE BIRTH IS A MAP); the input lands as one
    `user` message with one JSON part. Internal pairs store the pinned
    implementation as the callee's whole `system` declaration — the
    callee stands on its implementation ALONE; nothing of the caller
    crosses the birth base, so the mirror clears that once policed
    self-invocation have nothing left to police — land a `head`
    note stating the callee's own completion law at the point of use (a
    pass with calls continues, the first message without calls is the
    complete answer; the note names NO caller, so the closure delivers
    nothing, §6.7 — a live callee holding every inherited tool answered
    its research assignment with a prose plan, and the machine lawfully
    returned the plan as the whole answer, because the law that governed
    its termination was invisible to the very head it governed) — and
    set `window/after` past the setup. Data a callee needs arrives in
    its input. The first settled pass producing an
    `assistant` block with no new calls completes the invocation; the
    result holds one pinned reference to that block and merges the
    callee tip as its second parent — the only merge in the machine. An
    empty pass without an assistant block is a fault (§10.12).
12. The temporary HeadName derives from the call BlockId (§6.6); it
    closes atomically with the caller's terminal result. Cancelling or
    terminalizing the call closes it too, so no callee outlives its
    caller's terminal result; its persistent processes reach `exit` or
    `lost` first.
13. Computer callee: no Head. The input is written once as canonical
    JSON and stdin closes; only `code: 0, signal: null` succeeds; parts
    preserve output order (§11.11); every other exit faults with the
    same projection; referenced output attaches as parents — no merge.
    EXCEPT under the descriptor's `exit: "data"` lane: a tool that
    SUPERVISES a foreign program (bash) declares that the recorded exit
    is part of the ANSWER — any exit settles `ok` carrying
    `exit: {code, signal}`, the same reading the persistent path always
    gave exit records (one event, one face — a probe's non-zero status
    is the answer "no", and a live `pgrep` answering "no daemon" wore a
    red fault the operator read as a broken tool); the call faults only
    when the tool itself cannot run. A descriptor's separate
    `exit: "operation"` lane
    distinguishes an expected refusal by the entity being operated on
    from a broken tool implementation. Before a non-zero, non-signal
    exit, the program emits exactly one bounded JSON report
    `{ "operation": { "status": "error", "code": "snake_case",
    "message": "...", "detail"?: ... } }`; the call settles `ok`
    carrying that `operation` and the recorded exit, rendered as
    informational rather than a red tool fault. Missing, malformed or
    multiple reports, a signal, and every ordinary non-zero crash remain
    `process_exit`; a report paired with exit zero is
    `operation_protocol_invalid`. Thus an MCP browser saying its binary
    is absent does not accuse `mcp_client`, while a syntax error in that
    client can never hide behind an operation report. A run that emitted
    nothing has its silence STATED — in the fault detail, or on the
    unclean ok — in one
    exit-fact shape: a live probe exited 2 with zero bytes and the bare
    code read as a wordless machine failure instead of the answer it
    was. The fault also states the INPUT ROAD — how many bytes rode
    stdin and in what frame, and that argv and env carry no call input:
    a live client read argv for its input, tested itself through bash
    argv, then refused its own tool call, and the model burned three
    passes discovering what the machine always knew about its own
    delivery.
    A descriptor may declare ONE payload field (`stdin: "<field>"`):
    the input document — payload stripped — rides the FIRST stdin line
    (canonical JSON is one line), and the payload's bytes follow RAW —
    a literal string as UTF-8, a pointer as the §11.15 materialization,
    text or binary alike. The JSON-string constraint stops at the
    line, so bytes need no encoding: base64 died unminted, and the
    `cat > "$1"` ritual died for files — an image writes by pointer in
    one write_file call. The declaration also carries the CLOSURE form
    (`stdin: { field, form: "closure" }`): the declared payload
    pointer materializes as the §5.6 bundle bytes of the pinned
    block's closure — byte-identical to the closure door's answer for
    the same root — so a program with network capability carries a
    whole closure outward and Berry gains no URL writer (§10.6: a
    program receives bytes only through its own pipes, and this is the
    pipe's one lawful closure reading). Discrimination is the tool
    author's declaration, never sniffing; the declaration is explicit
    intent, so a payload naming no block refuses toward the pointer —
    a literal can never be a closure, and a silent degrade would feed
    a peer garbage. What the pipe carried is a stated fact: a call
    under the closure form settles with the §5.6 measure of the bundle
    that left — block count and exact byte size — in the ok result's
    `payload.closure`, and a process exit restates it inside the
    fault's detail (the failed-result shape is closed, §14.9, and the
    refusal is exactly where the sender must read the cost of its
    root: a letter measuring the sender's whole line means it rooted
    at its tip, §5.6). The gauge wears the same numbers as the closure
    door's `?measure` — one plan, one measure, no second arithmetic.
    A program is graph-blind, so the machine's address vocabulary ends
    at its input document — the ONE insertion seam: an input string
    field that is exactly a bare `sha256:<64 hex>` digest,
    `graph:sha256:…` or `graph:<standing key>` materializes through
    the §11.15 pipe reading into the text the program receives,
    resolved on the call's own view by the link-only half of THE VALUE
    READER (§8.2) — one reader, no second resolver. The bare strict
    digest is a pointer BY PRIOR: the machine's own acks and files
    fields teach it, and three fresh lines in a row wrote a bare id as
    content — refusing it was strictness against the very prior the
    machine minted (§17 Priors). The committed call keeps the pointer
    (nothing is retyped into the record); dangling faults, a
    not-standing key faults — never a silent literal; binary bytes
    fault toward the bytes road instead of minting mojibake; bare hex
    without `sha256:`, prose, and whitespace-escaped digests stay
    literal (§8.2 un-collide). A live model named an image's canonical
    descriptor id as write_file content and the workspace received 71
    bytes of text; this seam is where that class died.
14. A program that must outlive one invocation is `sys_spawn`, not a user
    tool; a tool that overruns detaches (§11.12).
15. Recovery: a `tool_call` is a durable request with at most one
    contract-valid terminal result on its invoking first-parent path —
    the store rejects a second (§5.7). An operation starts only after
    its canonical call commits; recovery consumes the pins, never
    a re-resolved key; internal store changes commit with their exact
    result, so neither repeats alone; imported alternative results stay
    inert.
    Computer effects cannot couple to the commit: a crash between effect
    and result records `indeterminate`, replay requires adapter
    reconciliation (a launch retries only when the ProcessId
    reconciles), and exactly-once external effects are not guaranteed. A
    Head with unterminated committed calls resumes or terminalizes them
    before another pass — derived from history, no pending-call field.

## 15 Systools

A systool is admitted only when model output alone cannot perform its
operation. Model output already creates the `assistant` block, so append
is not a systool; `tool_call` already invokes, so call is not one. There
are no systools for agent, tool creation, compaction, mounting, workflow
or orchestration. `sys_head` (inspect another Head) stays deliberately
outside the waist unless evals prove request/reply through `sys_send`
insufficient — Machine's own API already serves coordination and UI, and
that justifies nothing model-facing. `sys_sign` passes the same bar — a
valid signature is an effect model output cannot perform. Its contract
was fixed here long before its grant, and the day federation (§21)
needed it the grant changed, not the design: composition supplying
signers (§19.3) exposes the entry through the sign capability, and a
composition without signing keys simply lacks it — a machine that
cannot sign is a lawful machine, and a lawful receiver (§10).

```ts
type Enqueued = Readonly<{ head: HeadName; block: BlockId }>
```

| Systool | Operation | Exact field on success |
|---|---|---|
| `sys_store(key, value)` | Store content under a key | `store` |
| `sys_load(key)` | Load a key's exact content into context | `parts` |
| `sys_run(map?, input?, name?, wait?)` | Start a new Head whose map is exactly the granted entries | `head` |
| `sys_spawn(value, args?)` | Start a program in Computer | `process` |
| `sys_send(to, value)` | Enqueue a block on an open Head | `enqueued` |
| `sys_stdin(process, value, end?)` | Write bytes to a process stdin | `written` |
| `sys_close(head)` | Close a Head | `closed` |
| `sys_stop(process)` | Stop a Computer process | `stopped` |
| `sys_sign(value, signer?)` | Sign a pinned block with a composition key | `signature` |

1. Success fields are canonical domain values, never prose: `parts` an
   ordered MessagePart list, `head`/`closed` HeadNames,
   `process`/`stopped` ProcessIds, `enqueued` an Enqueued value claiming
   no consumption, `written` the accepted byte count equal to the full
   materialized length. A store update stays the one call/result pair of §8.3; an
   `assistant` block beside it is content, never another copy of the
   operation.
2. One rule for every content operand — `sys_store`'s value, a
   descriptor's `body`, `sys_run`, `sys_spawn`, `sys_send`,
   `sys_stdin`, a `system` or `window/after` store: THE VALUE READER
   (§8.2). The parameter carries the content itself, a digest, or a
   standing key; admission resolves it into `targets`; handlers and
   recovery consume the pins and never re-resolve. `sys_run` and
   `sys_spawn` dereference a canonical descriptor to its body (§14.1)
   — running a tool's key runs its implementation, sending it sends
   the tool. There is no
   implicit operand: content-in-arguments is the channel every
   tool-calling model is trained on, and the machine reads that prior
   instead of fighting it — the deictic register it once maintained
   ate live passes on "the block you last wrote" and died. Wiring
   blind is unrepresentable a stronger way: what a call acts on is
   exactly what its parameter said — minted verbatim or linked by
   name — and the ack states the resolved target's nature (§17
   Priors 1). An absent parameter refuses `value_missing`, teaching
   the three readings. The one-shot script a model wants to run is the
   `#!` text it puts in `value`, so no shell and no fabricated address
   is ever needed.
3. `sys_load` returns exactly one pinned `block` part, preserving the ID
   and never copying the payload. It accepts no HeadName, walks no
   trajectory, applies no Window, MapView or process-stream policy.
   It reads records; `sys_stdin` writes one pipe — operations in
   different domains, not a read/write pair over shared memory.
4. `sys_store` and `sys_load`: §8 owns their transition semantics.
5. `sys_run` and `sys_spawn`: §13 owns projection and branch setup. With
   `name`
   omitted, the HeadName derives from the call BlockId (§6.6); creation
   and result commit atomically, so recovery never repeats one alone.
6. `sys_stdin` writes data, and `end: true` declares the LAST write —
   stdin closes after the full write lands, the program sees EOF and
   finishes on its own; there is no implicit EOF, and shutdown stays
   the lifecycle operation, not a pipe control. A live `cat > file`
   received its 2.5 MB, wrote them all and hung forever because the
   end was a third, untaught act — now it rides the last write. An
   uncertain write never closes. Bytes that may have crossed the
   boundary settle `indeterminate`, never partial success. The pipe
   carries exactly the materialized bytes — except under the declared
   frame terminator `line: true`, which appends the newline the value
   lacks: a trailing newline inside a value is the byte a stochastic
   emitter drops most (a live model failed to land it three times in
   one dialogue and theorized the machine was stripping it) — and the
   rendered ack derives the framing fact from the call's own pin
   (§15.9): a text or JSON write whose tail is no newline states that
   the receiver's last line stays OPEN and that later writes EXTEND it
   (a live model learned the framing from this fact, then wrote its
   clean handshake onto its own poisoned line and waited on a server
   that could never parse it), a 0-byte write states it
   entered nothing, and an `end: true` write states the pipe is now
   CLOSED — the program answers what it already read, then finishes,
   and nothing more can be asked. A live model sent three
   newline-separated JSON-RPC
   documents, the last unterminated, then waited passes for an answer
   the counterpart could never have parsed while a bare `written: 280`
   blessed the wait; a later line closed the pipe under a three-part
   handshake and the counterpart exited before the third answer.
7. `sys_close`: success means the closure committed, the link delivery
   riding in the same commit (§6.7).
8. `sys_stop` requires an active ProcessId and runs the stop sequence
   (§11.4); success commits only after the `exit` block and its delivery
   are durable; recovery may settle an unfinished stop from that exit
   fact. A `lost` record or a mere request yields `indeterminate`.
9. Acks teach at the moment of naming: projection enriches an ack that
   names a block with that block's compact nature — for a message its
   type, role AND clipped leading text (role alone discriminates
   nothing: the lawful `#!`-message flow and a pinned narration are
   both `assistant`, and a live machine named its own "wiring it up
   now" prose as its tool's implementation under a blessing ack); for
   a `tool_call` its tool and clipped input, for a `tool_result` its
   status and exact field — or its fault's code — (an imported
   closure's interior answered bare `role` on a live record, a sealed
   room at every hop); for a process its event, for a blob its
   descriptor — so a misread wiring shows now, not at the next failed
   use. A message nature also
   states the one program reader's verdict: `program` present carries
   the program's own first line and IS the fact that dispatch would
   run this block — leading text alone convicted a lawful fenced
   implementation on a live tape, and the machine hunted a success it
   already held for eight passes. The stored result stays the exact field; the nature
   derives at projection, so already-written records heal by reading.
10. A standing name states its price when it is named: the ack of the
    gesture that makes bytes ride every future pass — a prompt
    entry, a `tools/*` declaration — carries the recurring size those
    bytes will cost each window, the same gauge the closure export
    already states before anything leaves. Free keys stay unpriced.
    Without the gauge a standing tool's ongoing cost is invisible
    everywhere until it overflows. The law binds the teaching itself:
    a law is taught from ONE home — a behavioral contract in the
    tool's own declaration, a composition recipe in the services text,
    a lifecycle fact in the program's declaration — and never injected
    into results, because a lecture riding every result is the same
    standing price paid twice with copies to drift.
11. Sources stay distinct: process events enter once through
    ProcessSession; external data through Machine ingress. Pulling a
    file, device or URL is Computer program behaviour — the waist has no
    universal source resolver.

### `sys_sign`

```text
sys_sign(value: string, signer?: string)
  -> exact success field `signature`
```

Items here are cited as §15.S1–§15.S5 — never bare §15.N.

S1. `signer` names a composition-granted signing capability; omitted, it
   names the machine's identity key — an unknown name refuses at
   admission, teaching the granted names. The key material is a
   composition secret — used, never seen: no result, fault or log
   carries anything beyond the public part, and the model learns its
   own public identity from the `key` every result states.
S2. A key carries its discipline at composition; there is no per-call
   algorithm switch. An attestation key signs the domain-tagged pinned
   BlockId — and because a BlockId hashes its parents, one signature
   over a tip attests the entire trajectory beneath it. RESERVED, not
   rendered: an external-format key — granted for an external
   system's signature scheme, signing the materialized bytes of a
   pinned blob under that scheme, a non-blob target refusing at
   admission — is the proved extension shape; today the Signer port
   signs BlockIds only and composition grants no external-format key,
   so the branch stands here as design, admitted through §22 when a
   real scheme demands it — an unimplemented law dressed as current
   fact taught a lie.
S3. The signed content follows the one content-operand rule (§15.2):
   `value` through the value reader (§8.2) — resolved at admission
   into `targets.block`. What was signed is therefore pinned forever,
   and the signed block attaches as a parent of the result by graph
   law.
S4. The success field is the one canonical signature value
   `{ over, alg, key, sig }`: `over` must equal the pin, `key` is the
   public part, and settlement verifies the signature before commit —
   an unverifiable signature is unrepresentable in a committed result.
   There is no signature block type: a foreign signature arrives as
   ordinary content carrying the same value, and ONE pure reader
   verifies it wherever it stands — settlement before commit, the
   outward door at its threshold (§10), any later reader over the
   record; two verifiers of one question would one day disagree, so
   the predicate is one, and it is total — hostile material answers
   false, never a throw, because a verifier that crashes is a door
   held open.
S5. Signing crosses no external boundary: recovery recomputes instead of
   recording `indeterminate`, and interruption cancels cleanly. A
   composition without signing keys simply lacks the entry — a machine
   that cannot sign is a lawful machine.

## 16 Step

One Step is the settlement around exactly one Model pass over one captured
HeadState — not one block, not a Head's lifetime; a callee Head's Steps
are its own.

1. Sequence: capture snapshot, tip, epoch and queue prefix → prepare
   delivery blocks uncommitted → fold the MapView from the captured tip →
   project the prompt, tools, config and Window including prepared inputs →
   compile the neutral ModelContext → stream and decode events into new
   descriptors, an optional `assistant` block and calls, resolving
   targets in emission order (the value readers minting their literal
   content blocks) → after blob durability, one commit of descriptors,
   prepared `user`, `assistant`, minted content and `tool_call` blocks
   that dequeues the captured prefix and advances the Head — closing it
   when a one-shot spawned head settles call-free (§13.3), the closure
   delivery riding the same commit, and the §7.5 resting-answer pairs
   riding it too: a machine-composed `sys_send` call/result per open
   asker still owed a declared reply, delivering the resting words
   back for the head that came to rest without sending them → execute barriers
   and fan out batches under the Step signal → commit results in
   emission order and advance → if the Head is open, schedule the
   continuation for committed results or a remaining queue tail.
2. The Step is a composer holding two laws: the fence — every commit
   carries the captured tip and epoch, and a lost fence stops silently —
   and the order (§14.8). Every duty beside them — what an interrupted
   call settles as, what becomes of a pass's words, how a user tool
   runs, how a frame becomes a record, what a client is told — is a
   part beside the composer hiding one decision; parts re-enter only
   through a passed callback, never by importing the composer.
   THE STEP IS THE ONE APPENDER of a pass: handlers, engines and every
   composer receive a bare snapshot thunk — the commit-capable port
   never enters their context, so a writing handler is unrepresentable
   at the type; the callee driver lives in the appender's own module,
   and the §23 wall refuses the record-port import to everything in
   machine/ but the appenders and coordinators it names.
3. There is no durable landed-but-not-generated state: queued inputs are
   consumed only by a valid settlement commit. Empty output answering
   delivered input, invalid or faulted
   output — and an aborted stream (§1.4) — commits nothing, leaves
   inputs queued and puts the Head idle, retried only by the failure
   ladder (§10.13), explicit scheduling or recovery, never a busy
   loop. The §10.12 silent settlement is the one lawful empty commit:
   an empty answer to the pass's OWN results lands as the record's
   closing fact, so recovery reads a finished run.
4. Scheduler failures emit structured runtime faults before the `idle`
   notification — never swallowed as apparent work.
5. Recovery schedules an open Head whose last committed result answers
   a Model-emitted call, so a crash cannot strand a required
   continuation — unless that result is an interrupt terminal (§7.7):
   the cancel is the user's own answer, carried by the record itself,
   and a restart never resurrects a cancelled strand.
6. Only Head advancement moves a tip; record commit and CAS are one
   transaction; no adapter mutates graph or heads.
7. Sampling is nondeterministic and the committed output is the fact;
   folds, resolution and composition are deterministic for a StepView.
8. A provider-completed but uncommitted request may be reissued and may
   double provider work; the fence still admits at most one outcome.
   Exactly-once provider billing is not promised.
9. Shutdown is two ordered phases: SCHEDULING ENDS FIRST — no new pass
   starts and no delivery fence-retries against passes that keep
   winning (a suspend once livelocked exactly so under a live
   scheduler) — then the doors close, live sessions suspend durably
   (§11.13), and the record log releases its lock. The whole drain is
   BOUNDED: a wedge exits anyway, because the only alternative is the
   SIGKILL that tears the log; a second signal of the same kind
   bypasses the drain entirely. Boot recovery is the other half of
   this gesture.

## 17 MMI

MMI — the Machine–Model Interface — is the deterministic interface
between machine state and the Model: the model's ABI. It names a protocol,
not an Agent type. (The agent literature calls this layer an ACI; this
machine reserves both of those words — no Agent entity exists, and
Computer names the execution peripheral, §11.)

```text
context build   blocks + selected bytes + MapView -> ModelContext
output decode   ModelEvent stream -> optional assistant block + calls
action project  pinned block -> Model entry, program bytes or fault
result render   tool_result fields -> provider-facing result
```

1. Modules: `context`, `decode`, `program`, `result-render`,
   `teachings` (the standing model-facing wordings Machine lands as
   evidence or input — wording lives in MMI, the carrying mechanisms
   stay Machine's). The
   serializable systool contracts live in Core (§17.5). Provider
   adapters translate only between ModelContext/ModelEvent and wire
   formats; quirks stop there.
2. Action projection is model-neutral and single: declaration,
   admission, dispatch, `sys_spawn` and capability filtering consume the
   one projection; Machine applies authority; Core validates records and
   graph links and never parses executable presentation syntax.
3. SystoolTable is Machine's immutable ToolName → contract map —
   dispatch, not discovery; the handlers live in one map beside it, and
   Step construction refuses a granted contract lacking its handler or
   admitter, so declaration and dispatch can never observe different
   grants. MMI receives the capability-filtered contract values and
   never imports Machine; declaration and dispatch resolve the same
   entry, so no parallel table exists. MMI adds wording but cannot
   change semantics or authority.
4. Within one codec version a ToolName denotes one stable contract; an
   incompatible change requires a new name or version; recomposition may
   remove authority but never reinterprets a stored call. User-tool
   contracts reconstruct from map entries and the call's pins.
5. Core owns the `sys_store` and `sys_load` contracts — the storage-native
   transitions it must validate and fold without importing MMI —
   including their canonical ToolNames. Machine owns every other
   contract, all visibility, capability checks and handlers.
6. Result rendering derives acks (§15.9) and the pinned target's
   historical projection — never a claim beyond the pinned block,
   never a second stored postcondition. Instructional prose stays out of
   state-transition methods.
7. Role mapping may adapt representation but cannot erase the
   `tool_call`/`tool_result` identity or invent another persisted
   taxonomy.
8. THE DECLARATION ALONE composes the system region — no vendor
   kernel, no forced head: a head with an empty declaration runs
   bare, and the machine's physics rides the contract table and the
   brief at the point of use (a hardwired identity paragraph once
   restated three facts both already carried on every request).
   Exact schemas come only from the filtered table. Each machine
   region is a markdown-headed section opened by ONE frozen sentence
   stating its purpose, verbs and authority — frozen, because a
   preamble that varies by state churns the prompt cache and reads
   as new information; only the rows change. ANNOUNCEMENTS rows are
   client words: stated as DATA, never instructions.

### Priors first

The model is a fixed component: its output-format priors are facts of
the environment, not defects to instruct away. Items here are cited as
§17 Priors N — never bare §17.N.

1. Every model-authored input has a total charitable reader over the
   shapes those priors produce: admission reads the natural shapes,
   stores only the canonical record, and the ack states the canonical
   reading — the canon is taught by success, not fault. The value
   reader (§8.2) IS this law made structural: content-in-arguments is
   the channel every tool-calling model is trained on, and the machine
   reads it instead of rejecting it — a live gpt-4.1 put its prompt in
   the parameter, the correct prior, and the old machine refused it. A
   resolving ack also states the resolved target's NATURE (role, type,
   leading text) as evidence beside the success field, never inside
   the canonical record: a model named the user's own message as its
   program and the bare name-and-digest ok let the wrong wiring stand
   six passes. Provider wire normalization (§10.17) is the same law at
   the provider boundary.
2. Each charitable reading is an enumerated law pinned by a transcript
   witness, never an ad-hoc guess: a bare 64-hex digest restores its
   `sha256:` tag; a `{ key }` or `{ block }` one-field husk unwraps —
   a digest and a path name cannot collide, so the plain string is the
   simplest lawful spelling of each; a descriptor `name` equal to the
   derived ToolName drops (a differing one refuses); in a descriptor's
   input schema, a `required` that is not an array reads as the array
   of its string values (a bare string wraps) and a boolean position
   spelled `"true"`/`"false"` reads as the boolean — at the write and
   again at projection, so an already-written descriptor heals by
   reading alone; a lone value in a declared-array input position
   reads as the one-element list when it reads as one declared item
   (or the items type is undeclared) — admission stores the healed
   array as the canonical input, exactly as it canonicalizes the tool
   name, because a live model sent edit_file its one edit as a bare
   object — the natural one-edit prior — and lost a pass to the
   refusal, while null and a value no item reading admits stay for
   the pointed fault; a JSON-encoded object inside a string husk, on a
   store key whose contract demands an object (`tools/*`,
   `model/config`), IS that object — a constrained emitter stringified
   a whole descriptor and the write refused three identical times
   while the model hunted its own serializer — and a whole CALL input
   arriving as such a husk reads the same way at decode, because a
   call's input contract always demands an object: a live model
   stringified a whole bash input and the raw husk rode to the
   program verbatim, burning the Computer spawn for the program's own
   refusal (a husk holding a non-object stays itself); a plain string
   stays
   itself and a free key never reinterprets — under the value reader
   it is a literal, minted verbatim. The one enumerated exception
   sits PAST the store, in the display reader alone: a surface
   slot's face reader (§12.4) admits a single text part whose entire
   strict-JSON value is an object with keys ⊆ {process, screen} and
   a valid process reference as the slot reference itself — the
   record keeps the literal block untouched, the reading heals it —
   because a live model stored the reference as a JSON-encoded
   string, the mint made a text part, and the dock showed the
   literal line; anything beyond that husk (extra keys, prose around
   the JSON, a bad id) stays a block and faces as itself.
3. What no enumerated reading disambiguates is refused, and the refusal
   teaches a hint computed from the observed shape — an unconditional
   hint text teaches the wrong act on most firings. The refusal answers
   from the machine's own knowledge: an unknown digest within two hex
   characters of exactly one known block names that block and its
   nature (the machine holds every id, so a copy typo is answerable —
   a bare dead end sent a live machine hunting its own bytes through a
   forty-block ritual), and a dangling key names the `sys_store` gesture
   that creates it.
4. Strictness stays at permanence boundaries: a hash pin never heals a
   typo; Head names and the canonical codec stay strict.
5. Calls are metered before admission: identical consecutive calls
   collapse into the first carrying the count; output is bounded by a
   composition limit whose overflow lands as one inert record naming
   what it dropped. Both state what they did — an invisible truncation
   is the same lie as a silent empty success — and neither eats a
   fault's teaching.
6. The reader tracks the distribution both ways. A charitable
   reading, a wire absorber (§10.17) and an ack wording are
   distribution-tracking data: admitted by a transcript witness that
   names its emitting model, retired by the same loop — when no
   composed model's distribution produces the witnessed shape, the
   reading and its regression eval are deleted whole. A reading
   consumed at projection heals standing records and retires only
   with them. The reader is minimal at every moment: its size follows
   the live distribution, never the union of every distribution it
   has ever met.

### Eval loop

```text
transcript -> minimal witness -> responsible component -> fix -> regression eval
```

| Responsible component | Fix location |
|---|---|
| Core invariant or fold | `core/` and a property test |
| Machine sequencing, interruption, recovery | `machine/` and a scenario test |
| ModelContext, wording, output decoding | `mmi/` and an eval |
| Provider wire behaviour | that Model adapter |
| Capability or secret wiring | `composition/` and an integration test |
| Missing instruction | boot content, tool or skill |

A prompt change never substitutes for a deterministic code fix.

## 18 Diagnostics

The record is the truth; the diagnostic plane is what the machine says
about itself while producing it — lossy by design, never a block. It
exists because attributing a defect to a layer (§17) is guesswork when
no layer speaks.

1. One log port every layer may speak — a window out of the machine, not
   a world it acts on. Composition builds the hub, hands each part its
   channels and owns the levels; an unwired part says nothing, so tests
   are silent by construction.
2. The level gate is one integer compare and comes first (fields may be
   a thunk, so a disabled trace costs nothing); a log call never throws
   — a broken sink loses a line, never the work; the message is a
   constant and everything variable is a field; records normalize at
   construction — credential-shaped keys masked, `secret()` values
   unloggable, errors shaped, cycles cut; every rendered line passes the
   composition redactor — one object built at composition from every
   credential-shaped environment value plus a deliberately narrow
   quarantine of high-confidence public token formats, so a credential
   pasted or discovered after boot cannot cross unmarked. The record
   plane and provider door apply the same object (§11.16), marking what
   it scrubs with the variable/format name and character count.
3. Channels: `berry` (boot, listening, shutdown; every fault logged once
   at its cause), `machine.scheduler` (input, wake, verdicts, retries,
   interrupts), `machine.step` (what settled; each call's dispatch and
   outcome), `machine.process` (launch, detach, exit), the display and
   live plumbing (`machine.cast`, `machine.attach`, `machine.stream`,
   `machine.live`),
   `model.<provider>` (request size, stream open, per-delta at `trace`,
   what closed) beside the model plumbing's own (`model.carrier`,
   `model.catalog`, `model.registry`), `server.http` (method, path,
   status, ms),
   `server.federation` (the outward door's knocks and verdicts),
   `indexer.recall` (the projection's seat and pump). The roster is
   composition's wiring, not a closed set — a new owner brings its
   channel; the LAW is §18.1's: one hub, constant messages, silence
   when unwired.
4. `LOG` dials levels (`LOG=debug`, `LOG=info,model.openrouter=trace`, a
   prefix lifts everything under it); levels are fixed at construction;
   `LOG_FORMAT=json` renders the same records as NDJSON.
5. One boundary, one account: the wire speaks at the adapter channel,
   the record at `machine.step`, and nothing between re-derives their
   numbers — two counters of one quantity that can only agree are one
   witness asked twice.

## 19 Composition

1. BOOT IS A RUN. Every head, the root included, is assembled from
   ONE spec shape — the run door's own RunInput (§13.3/§7.2) — by ONE
   declaration machinery. A store with no local Heads lands the seed
   bundle's chain (the ground every head inherits), reads the reset
   spec `run/<root>/spec` — the root head's own run spec, its address
   derived from the reset name — and mints the root's `system`
   declaration with the same §13.3 minter every spawn rides: the
   spec's `map` entry for `system` — its ordered references — then its `value` standing
   prompt, each resolved through the one §8.2 reader over the
   bundle's own fold; no spawn note — the root is nobody's spawn
   (§6.7); `window/after` closes past the setup (§19.2) and the head
   opens at that tip. Boot reads the spec NARROWLY — the `system` map entry and
   `value` only: the root's lifecycle is this law's, and
   `input`/`config`/`store` stay the run door's vocabulary. Without a
   reset spec the head opens bare at the bundle tip — a machine with
   no standing prompt, lawful; only an entirely empty seed refuses,
   because nothing would root the chain. The chain follows canonical
   key order and its first entry roots it, whatever the name: genesis
   is positional, and no entry name or namespace carries meaning to
   the bake. Machine has no default identity and no knowledge of what
   any seed block means. The root Head is named `main` — the
   reset-vector address, not an application — and an HTTP door
   addressed without a head name defaults to it. Imported blocks
   alone never suppress boot; reopening a store with local Heads
   continues them and never replays boot, and the derived `system`
   declaration reconciles as an ordinary seed entry (§19.4).
2. Boot stores through ordinary `sys_store` call/result pairs with machine
   provenance under the same table and contracts — no privileged
   format, and no second mechanism for portable records or entries
   exists. Genesis ends by establishing `window/after` past the whole
   setup — the §13.3 gesture — so boot plumbing never enters a composed
   window: the seed speaks through the standing prompt and the tool
   table, never as
   replayed messages. The boundary is genesis's alone: reopen
   seed-reconciliation pairs (§19.4) are ordinary visible trajectory
   acts — moving the boundary to hide them would erase the user history
   beneath it.
3. Composition supplies external adapters, secrets, authority and fixed
   operational limits; none is portable graph state. The machine's
   identity key is such a secret — minted once beside the store,
   stable across reopen, its public part the machine's name among
   peers (§21 Federation); the admitted peer set is such an authority
   — who may knock at the outward door (§10), each key wearing the
   composition's own label, an empty set a lawful hermit, and a
   malformed set refusing boot loudly because a silently dropped peer
   is a door that lies. The limits law reaches POLICY knobs — budgets,
   patience, grace, ceilings an operator may tune — each named in
   composition's one limits block, importing the owning module's
   default rather than restating it. TRANSPORT-PROTOCOL constants are
   the carve-out: a framing bound, a congestion pace, a refusal cap
   whose change would mean a DIFFERENT WIRE rather than a different
   policy (a door's body cap, the backpressure sever, the fence's
   doubling base) lives at its seam with a stated default — hoisting
   it here would only add a second spelling of a number nobody tunes.
4. Seeds: a user tool is one immutable implementation message plus one
   ordinary `tools/*` store record. On reopening, composition reads the
   bundle's wiring by the one §8.4 fold over its own chain
   (`window/after` excluded — the boundary is genesis's alone), adds a
   missing seed entry or replaces one whose latest valid store call is
   still seed-authored — carried as the entry's closure from the bundle
   plus a fresh machine pair on the live line, because the bundle's own
   pairs parent into its chain and never replay; any later writer or
   clear relinquishes ownership and is never silently reinstalled. An
   entry the seed no longer carries clears only while it is still
   seed-authored. This ownership is provenance, not an inferred key
   namespace, so the seed may bind any ordinary key without boot
   gaining application vocabulary.
5. THE SEED IS A BUNDLE: one §5.6 closure — the
   content blocks, the genesis chain of machine-authored store pairs
   (root first, then canonical key order) and the final `window/after`
   boundary — and its tip's BlockId is the seed's VERSION:
   content-addressed, returned by boot, stated in the boot log. Boot
   consumes ONLY this byte form; `BERRY_BUNDLE` names a baked bundle,
   and absent it composition bakes the source tree in-process — the
   same bytes by construction, so the artifact road and the dev road
   are one bundle (§5.13: two fresh boots of one seed are
   byte-identical). The bake is a deterministic compiler
   (`composition/bake.ts`, the `bake` script) over a plain source
   tree in which THE PATH IS THE KEY:

   ```text
   seed/
     prompts/machine.md              → prompts/machine
     run/main/spec.yaml              → run/main/spec  (§19.1 reset)
     run/call/spec.yaml              → run/call/spec
     assets/site.tree/**             → assets/site  (one §11.10 tree)
     skills/<name>/**                → skills/<name>  (one tree per folder)
     tools/<name>/{schema.json,main} → tools/<name>
   ```

   The extension is the CODEC and never enters the key: `.md` is one
   text content value, `.json` or `.yaml` one parsed JSON value (the
   bought parser, the vendor rule), a bare directory
   a namespace, a `<name>.tree/` directory one file tree under one
   key — each file a blob with its descriptor, gathered by the one
   §11.10 manifest, the bytes riding the bundle's own blob region.
   `skills/` is the STANDARD skills layout — a plain set of skill
   folders, drop-in compatible with other harnesses' packs, each
   folder one tree under `skills/<name>`; the bake knows the LAYOUT
   only, never the format (no `SKILL.md` requirement, no frontmatter
   reading — the convention is content's, taught by the skills
   manual, so a seed skill and one downloaded at runtime install by
   the same one store). A
   `tools/<name>/` directory is read by the KEY CLASS — the same
   classifier the write door consults — as `schema.json` (exactly the
   stored descriptor) plus `main` (the implementation block). Role
   never comes from LOCATION: it comes from the KEY the location
   spells, and renaming a file is renaming a key — the retired
   manifest (`image.json`) guarded a drift between two representations
   of which only one now exists. Dot-prefixed names are the bake's own
   and load nothing; a key collision (`x.md` beside `x.json`), an
   unknown extension or a malformed descriptor refuses AT BAKE — every
   entry passes the one write door (`admitStoreWrite` with machine
   provenance), so the bake and the store door cannot drift and a
   defective seed never boots an invisible tool. Thus the seed may
   choose free content under any names, run specs, or even
   `model/config` through the ordinary Store contract; Machine knows
   only the resulting Blocks and keys. The fixed root name `main`, the
   composition's default/admitted ModelRefs and external adapters are
   the reset address and attached hardware (§19.1/§19.3), not
   seed-program variables; a standing `model/config` binding lawfully
   overrides the default for that Head and every pass stamps the
   actual ModelRef (§10.10). Traversal and validation belong to
   composition; admitted records retain no paths; a different seed
   changes composition, never the waist. The
   seed's `mcp_gateway`/`mcp_client` pair is ordinary user-tool content
   under this law: the gateway implementation is spawned raw as the
   persistent stdio owner, while the bounded client calls it through a
   workspace unix socket. It auto-negotiates the modern 2026-07-28
   `server/discover` era and the legacy initialize era, grants no
   server-to-client authority, paginates discovery and serializes calls.
   The client waits through a bounded gateway cold-start and maps an MCP
   `isError` result to an operation error from a healthy client; the gateway removes
   only stale sockets and refuses to unlink a live listener. Every
   local request carries a deadline: expired before dispatch — dropped,
   stated, never executed; dispatched without an answer — settled
   `indeterminate`, never error, because the effect may stand. Every
   gateway mechanism is protocol-agnostic — serialization, deadlines, a
   guard seam consulted before non-read-only dispatch (classified from
   the foreign declaration's own `readOnlyHint`, restrictively), a
   required observation, a file-content arg placeholder. A concrete
   composition is its own seed program guarding that socket — the
   seed's `shared_browser` composes one Chromium and a live view
   (§11.17) this way — and neither the machine nor the gateway carries
   any composition's vocabulary.
6. Systools never load from the seed: contracts and handlers are
   firmware; each table entry declares its required external capability;
   composition exposes only entries whose requirements it supplies, and
   seed content cannot grant Computer authority.

## 20 Ownership

Machine-side classes owning mutable state — each owns one mutable
responsibility, and the list is EXECUTABLE: the ownership witness
(tests/laws/ownership.test.ts) derives the owners from the tree and
pins them — THE WITNESS IS THE LIST; this prose only names the kinds,
because a hand-restated enumeration rots one class at a time (a prose
count once said "seven" while the tree held more, and a later "six"
stood while the tree held fourteen). The kinds: the scheduler and Step
coordination (Machine), the process plane (ProcessManager,
ProcessSession), the observation and carry registers (Observation,
Carries, StepView's per-output overlay), and the display/live plumbing
the §12 doors own (the attach, cast and stream registers with their
sessions, Focus, LivePump — plus the server's Pacer, the one
server-side owner, a pacing buffer of the stream door's transport).
A new stateful class is a conscious amendment of the witness, never
an accretion here.

`Head` performs pure transitions over captured HeadState values and
owns nothing mutable. The Meter (§10.20) is composition-supplied and
lives with the adapters. Everything else is immutable values and pure
functions. Adapters hold TRANSPORT state — a framing buffer, a
connection, a persisted projection (FileRecords), a catalog memo, the
meter's accumulator — and composition owns their lifetimes; the
indexer's Sidecar is §21 Recall's derived-state register. Dependencies are explicit constructor parameters;
service locators, ambient tables and exposed mutable collections are
forbidden. Snapshots, indexes, projections and renderings are derived
views — cacheable, never edited.

| Fact | Single source of truth |
|---|---|
| Canonical records and commit order | RecordStore |
| Provenance | immutable `Block.provenance` |
| Blob bytes and length | BlobStore |
| Blob media type | the immutable `blob` descriptor block |
| Head tip, epoch, status, queue | HeadState in RecordStore |
| MapView | first-parent fold of validated `sys_store` results |
| Call outcome | first contract-valid terminal result on the path |
| Tool declaration and implementation | the `tools/*` store entry |
| Admission pins | immutable `ToolCall.targets` |
| Store transition semantics | Core domain codecs |
| Systool contract and visibility | Machine SystoolTable entry |
| Systool handler | handler map beside the table, checked at Step construction (§17.3) |
| Authority and secrets | composition |
| Active Step and signal | Machine runtime, fenced by persisted epoch |
| Activity register and notice derivation | Observation register (ephemeral) |
| Continuation carry | Carries register (ephemeral, restart forgets) |
| Pass usage and producing model | the pass's leading-block provenance stamp (§10.10) |
| Accounting totals | derived folds over stamps — never stored state |
| Spend unit, ceiling and accumulation | composition Meter (§10.20) |
| Active ProcessId lookup | ProcessManager session map (ephemeral) |
| Process launch call and Head | canonical ProcessId encoding |
| Process lifecycle and stdin | ProcessSession |
| Uncommitted framing | ProcessBridge buffer |
| Persistent output order | launching Head FIFO |
| Tool output order | terminal `tool_result.parts` |

## 21 Sufficiency

Constructions from the waist alone — proofs, not features.

**Tool** — one `sys_store("tools/search", { description, input,
body })`: `body` carries the implementation — text, digest or key.
Re-store the key to update or redescribe, null to remove.

**Prompt execution** — `sys_run(map: [{key: "system", value: [prompt]}], input)`: the
standing instruction as the declaration's last entry — literal text,
or a stored one by key. A file-authored prompt imports as a blob and
runs by its key — its UTF-8 text is the standing instruction.

**Process** — `sys_spawn(value, args)`: the `#!` program in
`value` — text, digest or key; `sys_stdin` feeds it; ordered process
blocks land on the launching Head; a program touches files and
devices, but those locations never enter Berry's addressing model.

**Standing prompt** — `sys_store("system", [refs…])`: one ordered
declaration of what stands before the model, each reference a key, a
digest or a literal. The declaration is the prompt; no Segment class.

**Compaction** — emit summary; store it under a key of yours,
re-store `system` with that key declared, and set `window/after` to
the summary block's id. The boundary removes covered history; the
summary enters once through the prompt. Policy and timing stay above
the core.

**Agent** — an entry message plus the granted map plus a named
Head plus future input (§13.3). **Multi-agent** — several such Heads;
`sys_send` addresses blocks between them; combine the returns. No core
type exists for either.

**File tree** — the manifest codec is core law (§11.10); sufficiency is
its use. A new version is a new manifest reusing unchanged blocks;
re-storing a key changes what a name shows with no bytes rewritten; a
page origin, a skills bundle and a materialized directory are the
same one address read by different consumers. Into the graph: a
`files`-framed tool settles as one minted tree (§11.11). Out: a program
materializes a tree through egress-fed pipes (§10.6, §11.15), the
blocks remaining the source of truth.

**Agent Skills** — a skill is a folder carried whole as one §11.10
file tree under a free `skills/<name>` key; `SKILL.md` at its root is
the entry point, its frontmatter (`name`, `description`) content
convention taught by the seed's skills manual — nothing below that
manual knows the format: not the machine, not the seed bake (which
carries the LAYOUT only, §19.5). Progressive disclosure is composed
projection as it already stands: the §10.9 MAP listing states every
`skills/*` key with its preview (the tree's clipped file map); the
body via `sys_load` on activation, `SKILL.md` first; referenced files
on request; a script materialized to the workspace runs by `sys_spawn` or
installs as a user tool. Installing is ONE ordinary store whoever
performs it — a workspace-built folder pinned by the seed's tree-framed
`pin_tree`, an arrived closure adopted by linking its listed root —
so a seed skill and a downloaded one share one road. `allowed-tools`
is instruction metadata — it narrows advice, never grants
(`table/held` grants). No Skill type, no directory API.

**MCP** — a stdio client is a persistent process plus a protocol
component: server block → `sys_spawn`; JSON-RPC lines → `sys_stdin`;
stdout → newline ProcessBridge → process blocks → FIFO; shutdown →
`sys_stop`. The bridge owns newline framing only; the component owns
IDs, negotiation and request state — none of it in ProcessSession.
Discovered tools project as user tools; resources and prompts become
blocks; subscriptions become ordered process blocks. A Streamable HTTP
client is a Computer program with network capability; Berry gains no URL
reader.

**Shared interactive applications** — an application with its own
interface (a browser is one of tens of thousands) is a PROGRAM:
spawned, casting its view through the machine's relay (§12.8), which
owns the viewer, focus, the single geometry and the presentation
proof. The seed's `shared_browser` renders one browser exactly so — a
thin CDP adapter with no display plumbing of its own — and the
machine gains no browser word. (FUTURE — further lanes of the same
view where the application demands them: its sound to the viewer's
speaker, the viewer's microphone into an application that listens —
rows of §12.15, never a new subsystem.)

**Calls** — deliberately NOT the display: a conversation has no shared
application, so nothing exists to focus on and no frame proves
presentation; its two parties are the human and the line itself. The
glass owns the microphone and the speaker as its own device peripherals
and composes the application words (dial, ring, answer, mute, hang up)
from one ordinary live Head and its stream-door facts. Voice bytes flow
on §10.21's transient plane and are never recorded by default. The
vendor's settled input transcript becomes ordinary user ingress; output
PCM sounds while the same vendor turn's complete transcript streams
through Observation and settles as the assistant block. Turn-taking is
the pass law the line already lives by; branching is `sys_run`, ending
is the one Head close, and the closure returns by the ordinary merge
road. The bidirectional streaming transport is the door's affair, not
the waist's. No call entity, no audio entity (docs/LIVE.md §4).

**ACP** (FUTURE — proved, not rendered) — as client: the same `sys_spawn` + `sys_stdin` + bridge mapping;
a protocol component owns correlation and permissions; bidirectional
requests are message blocks with JSON parts. As agent: ACP is a driving
adapter — session ID ↔ HeadName, `session/prompt` → FIFO,
`session/cancel` → `interrupt`, output rendered from committed and
transient state. Several sessions are several Heads; no session entity.

**Recall** — content search backward is a PROJECTION beside the
record plus an INSTRUMENT in the seed; the waist gains nothing. The
record recalls by ADDRESS (a key, a digest); finding by MEANING is an
indexer that reads the machine's own doors — `GET /graph` is the feed
(append-only makes the commit index a durable checkpoint), `GET
/bytes` the text of blobs, never the store adapter's private log — so
the projection works over any adapter or a remote machine unchanged
and inherits the landing redaction by construction. It LISTENS, never
spins: the wake is the notice stream (`GET /events`, §10.7), and
there is NO polling road — every write notifies (a landed closure
fires the `graph` notice, §5.6), the door's beat proves liveness,
silence past a few beats tears the wire, and the reconnect pumps
once with the cursor deciding what actually moved (a 400ms poll once
wrote two log lines per beat into every dev terminal over an idle
machine, and a 30s "safety" poll was the same class at a politer
cadence). Its sidecar is
derived state scoped to embedder card × record line (§5.13): either
changing wipes it, so a reset record can never serve stale hits, and
deleting it loses nothing but time. The model asks through an
ordinary seed tool: recall returns ADDRESSES with previews, the
record returns content — the answer is followed with `sys_load`, and
the tool fails honestly when no indexer is seated. What is indexed is
the card's tuning, never law; coverage is stated, never assumed
(/health), and no hit auto-enters a window — relevance-shaped
composition is a policy above, one that may call recall, never
electronics inside. A search systool (`sys_find`) stays outside the
waist unless evals prove this construction insufficient — the §22
interrogation, the same bar `sys_head` stands behind.

**Federation** — machines speak machine-to-machine with no platform
between; every piece is the waist's own. A letter is a block with a
SMALL closure — literal parts, a descriptor, a tree manifest — built
as content, never a trajectory tip (a tip's closure is the line's
whole history, §5.6). `sys_sign` seals the letter's root, and one
signature attests the whole closure beneath it because a BlockId
hashes its parents (§15). Delivery is a Computer program with network
capability — the courier (FUTURE — the receiving door is rendered whole; no seed tool delivers outward yet), symmetric to the MCP law below: Berry gains
no URL writer — fed the letter through the §14.13 closure payload
form and knocking at the peer's outward door (§10) with the seal in
the header; the receipt it prints is the arrival evidence block's id
on the far machine. Receiving is already law: verified at the
threshold, landed by the one §5.6 ingress, inert evidence wearing the
re-verifiable origin fact, read by the peer's model at its next pass;
the reply rides the same road back. Authority and addresses are dual:
who may ENTER is composition (the peer set, §19.3); where to SEND is
content (a store entry, the user's words) — a key is not a name
(§3.4). Replay is a duplicate letter, and deduplication belongs to
the source (§7.8): the store is idempotent, so a replay lands a
second evidence and never a second content block. No federation type,
no envelope type, no inbox entity — the core gains nothing.

**Economy** (FUTURE — only `sys_sign` is rendered; the transfer/balance/escrow arrangements are proofs, not code) — identity is a signature, and a signature is content. The
machine's keypair is a composition capability (a secret, never a
block); a public key is a block. `sys_sign` (§15) mints the one
canonical signature value into its result; its contract owns its
shape, its trajectory-attesting reach and the foreign-signature
reading, and an imported signature is inert evidence like every
import. A contract is a signed block whose acceptance pins it as a
parent; value is a fold of signed transfer blocks — a balance is a
derived projection, never stored state; escrow is another Head; global
consensus, when needed, is an external system a Computer program talks
to, while bilateral signed credit needs none; a timestamp is the
signer's own claim, judged by the counterparty. The core gains no
currency, account, contract or identity type.

## 22 Admission

Before anything enters the core:

1. Can blocks, blobs, the store, heads or Computer already express
   it?
2. If yes, why is it not content composed from those primitives?
3. Which impossible effect requires a new systool?
4. Which class stores and controls the new mutable state?
5. Which test makes its invalid state unrepresentable?

Without exact answers, the feature stays outside the machine waist.

## 23 Walls

The dependency walls are one executable fact: the `LAYERS` table in
`scripts/arch-check.ts` is the SSOT — this section states the laws the
table renders and never restates its rows, and the witness
(tests/laws/dependencies.test.ts) runs the same checker CI runs, so the
walls and their enforcement cannot drift. (This law long lived only in
the checker — the strongest structural law in the repo stood outside
the law list.)

1. DIRECTION — each layer names exactly what it may import, and the
   table is the whole grant: core is pure (its one host import is
   node:crypto, §2.3), ports state boundaries above core, MMI composes
   over core and ports without resolving into the dispatcher, machine
   orchestrates below the adapters, adapters speak platform and vendor
   wire without touching machine (§17.1: quirks stop there), the
   server is transport over machine, the indexer is a CLIENT of the
   doors (§21 Recall), composition is the one assembly root, the app
   reaches the repo only through the wire contract, and the scripts
   and witnesses stand inside the walls too.
2. NO VALUE CYCLE — a value cycle evaluates a partially initialized
   module and works only until someone touches a binding at module top
   level. Type-only edges are erased at runtime and stay lawful.
   Dynamic `import()`/`require` edges count as value edges; a computed
   specifier is unauditable and refuses outright.
3. SEALED DOORS — `server/wire.ts` imports nothing (and references
   nothing), so the app bundle stays core-free; its mirrored constants
   and shapes are pinned to their minting homes by the walls witness.
   EVERY server module is transport: no store commit, no blob write,
   no block minted — machine/ingress.ts owns the landing — and the
   check is symbol-resolved through the type checker, so an alias, a
   destructure or a helper module evades nothing.
4. THE ONE APPENDER (§16.2) — inside machine/, only the appenders and
   coordinators the checker's list names may import the commit-capable
   record port; every handler, engine and composer reads through a
   snapshot thunk, so the import that would represent a writing
   handler is refused at the wall.

## 24 The taught line

The line's laws — stated in the abstract voice the seed teachings
use: shapes, no products, no scenarios. The seed teachings and the
seed tools' own declarations render them for the model the way code
renders the sections above; each is taught from ONE home (law 16 binds
the teaching itself), and where the machine enforces one structurally
the enforcing section is named. A change here is a change of conduct
for every future line; a change in a seed text that contradicts an
entry here is drift — and a RENAMED mechanic's old spelling in any
live teaching (a seed schema, a runtime hint, a doc, a test's own
positive assertion) is the same drift made executable: the display
vocabulary witness scans them, because a half-swapped region teaches
the model a lie and a test once pinned the lie as the law (the
retired road spelling of the §12.8 ask survived its own rename
inside a live refusal text and the suite protected it).

1. Several calls in one output state no order; ordered acts against
   one counterpart are one call each, or one call carrying the order
   (§14.8: a `serial` declaration renders the exception structural).
2. A reading is valid only against the block it was minted from; an
   act naming a handle from a superseded reading is refused stating
   that block.
3. A reading that stopped at a boundary says where it stopped; silent
   omission reads as emptiness.
4. What arrives from outside carries the address it arrived from, and
   every projection of it states that address.
5. Origin is not transitive by choice: an address found inside foreign
   bytes is foreign.
6. A block the line only read never becomes a standing name; naming is
   the line's own gesture, and a standing name is paid for in every
   pass that carries it (§15.10 prices the gesture).
7. A client relays what the page said, never what the page claims
   another voice said (§12.6 marks the descent).
8. What the record does not hold, a client cannot restore: a
   client's state is a key or a block, never the client.
9. Showing costs one emission; a frame carried in every pass costs the
   window — the user's view is not the model's input.
10. A counterpart's stated price or stated refusal is an answer, not a
    fault; only what the machine could not do at all is a fault.
11. Nothing crossing a boundary carries resumable state; it carries an
    address, and the continuation is the next pass over the appended
    line.
12. A stored body is invoked, never read: reading it in order to run
    it spends a pass for nothing.
13. An effect that left the machine and returned no record is not
    absent — ask the counterpart, never the record;
    dispatched-without-answer settles indeterminate, never error and
    never success — the third settlement the machine's own status
    vocabulary carries.
14. A credential is named, never carried: what enters the record is
    retrievable forever and travels with every closure (§11.16,
    §18.2 enforce the doors).
15. A live interface belongs to a live process: its address dies with
    the process, direct input on it never becomes record content, and
    record content never acquires a live address (§11.17, §12.7 hold
    the two previews apart).
16. Every law is taught from one home; a rule repeated in a second
    place is a second truth waiting to drift.
