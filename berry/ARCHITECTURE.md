# Berry — The Language Machine

First Draft. Normative: implementations are written from this document. Everything
below is definition, not description — an organ is necessary, the organs together
are sufficient, and everything else is expressed as a program on top of them.

The machine's central property, from which the rest follows: **the trace is
derivable from one immutable, content-addressed journal, and the processor
holds nothing but its registers.** A mutable memory makes an agent
unreproducible after any interruption; a tape whose addresses are checksums
makes restoration a fold, replay a theorem, and audit a read. The register
file is the one deliberate exception: it is the processor's own volatile
state — written at power-on from the image (the seed's closure), lost at
power-off the way silicon loses its registers. Persistence of configuration
is the world's concern (the seed outside the machine), never the medium's.

## 0. Method

1. **Necessity and sufficiency.** Remove any organ and there is no machine; add
   nothing the organs already express.
2. **Names are literal.** Every name is the literal answer to "what does this
   entity do". No metaphors, no mascots, no abbreviations.
3. **Laws hold by construction, never by policy.** An illegal state is
   unrepresentable in a type, a format, or the physics of the medium — it is
   never merely forbidden.
4. **The contract freezes.** Section 11 lists what can never change after the
   first foreign implementation. Everything else stays free.

Vocabulary discipline (prose, not contract): "closure" always means *transitive*
closure — the bigram "block closure" is forbidden; where a bare API noun is
needed, use `reach`. The core knows no processes and no heads: those are the
monitor's words (§13), data over the tape, never atoms of the processor.

Two words carry the hardware split and never substitute: **the machine** is
the whole — tape, processor, monitor, endpoints — the thing a peer sees as
one identity; **the processor** is the core alone — the register file, the
sequencer, the trap dispatch, the write arbiter: the code under `processor/`,
the part §11 freezes. The machine restarts, idles, federates; the processor
steps, decodes, applies. ("Machine instructions" keeps its classical sense:
the instructions the processor decodes.)

## 1. The Five Organs

| Organ | What it is | The one assumption it corrects |
|---|---|---|
| **tape** | One memory for code and data. Bytes are inert until fetched. Append-only: overwriting does not exist as an operation; an address is the *output* of a write; the order of writes is the machine's time. | Classical memory is overwritten — the tape is assigned. The machine has no scratch space: everything ever written is the permanent record. |
| **step** | The one cycle: compile → complete → append. There is no program counter: `tip := hash(what was written)`. The step is the one writer of both the tape and the register file: it appends records and applies register writes. | The instruction pointer is not incremented — the address of the next instruction does not exist before its content does. |
| **model** | The computer: context → completion. Designed stochasticity lives only in the sampler, with temperature as an operand. | Nondeterminism is not excluded; it is localized in one organ and separated from substrate leakage (§2.3). |
| **input** | The world writing onto the tape through a port. It is also the only activation: THE TAPE ACTIVATES. | The interrupt controller dissolves into the memory organ. An interrupt and an input are one thing. |
| **output** | There is no output device: ports and clients *read* the tape. The world is an outside medium, connected only through ports. | The one truth is read, never duplicated. |

Beside the organs stands the **register file** — not an organ of memory but the
processor's own state: `tip` (the chain's tip), `system`, `model`, `base`,
`tools`, and the bindings. Registers are written, never derived; the tape is
derived, never written-at.

## 2. Four Corrections

**2.1 Memory is addressed by content, not overwritten.** The read port is self-verifying: an
address is the checksum of its content — wrong bytes cannot be served. The write
port is inverted: it takes data and returns the address. Consequences: references
point only into the past; the graph is acyclic by construction; identical records
collapse into one block (linking never copies, copying never forks); the closure
of a block carries everything the block points to. Deduplication is scoped by
identity on purpose: a record's identity includes its parents — a record is an
*event*, and an input leads with the predecessor it arrived after (the last
queued input, else the chain's tip), so the same words at two moments are two
events. An event has a second coordinate: the clock's reading, which the same hand
writes into the message's leading record (`{ at }`, §8) — the predecessor orders the
event, the timestamp dates it, both are content and neither is the processor's.
*Values* deduplicate as stored data and in the blob store, where
identity is the payload alone. The truth is the log; everything else is a cache
of a subset of the log.

**2.2 The instruction is the whole visible segment.** Every generation step
attends over all keys and values of the visible context. Caching changes the
price, never the semantics: nothing is recomputed, nothing is excluded.

**2.3 Stochasticity is a three-layer truth.** Mathematics: the forward pass is a
pure function. Fixed substrate: run-to-run deterministic. Production inference:
nondeterministic through batch-variant kernels — temperature zero does not
reproduce, hosted seeds range from best-effort to absent. The machine treats the
substrate leak as an environmental defect, not an architectural property: its
determinism laws are stated about compilation (which bytes went out), never about
sampling (which bytes came back).

**2.4 Time is the order of writing.** A total order consistent with causality is
a constructive choice; the machine makes it constructively: the single append
point is a degenerate sequencer. Causal edges (a block's parents) are always
consistent with the tape's clock, because an edge can only point at what is
already written. Two layers of time, each in its place.

## 3. The Tape: Record Format

An address is self-describing: `sha256:<64 hex>` — the algorithm notation is part
of the address, so the endpoint to a future algorithm stays open and deduplication
holds within one algorithm. Hex case is irrelevant to the reader of a
model-written address — wrong case restores. The record itself is canonical:
the one serializer writes lowercase, and a record notation an address any other
way is not a record. Large payloads live in a **blob store** beside the tape,
addressed by the same discipline; the tape holds their descriptors, so closures
stay light and bytes stay durable before the referencing write.

```ts
type Hash = string & { readonly __brand: "hash" }

interface Tape {
  append(bytes: Uint8Array): Hash      // the machine's one := ; the address is the OUTPUT
  read(hash: Hash): Uint8Array         // re-hashed and verified on the way out
  scan(): Iterable<Hash>               // tape order IS machine time
}
```

```ts
interface Block {
  id: Hash                  // derived from content; never an input
  parents: Hash[]           // parents[0] — the trace edge for chain blocks; the rest — data edges
  body: Body
  provenance: Provenance    // whose hand the record speaks for:
                            // model | processor | monitor | world | process
                            // (domains, never code drawers — an adapter is
                            // a conduit: fetched bytes are the world's,
                            // a daemon's frames are the process's)
}

type Body =
  | { kind: "input";  content: Content }                 // the world spoke — this is the activation
  | { kind: "data";   content: Content }                 // stored data — inert until fetched, queues nowhere
  | { kind: "output"; completion: Completion }           // the model spoke — NOT a trap result
  | { kind: "result"; call: Hash; content: Content }     // a trap's answer, paired through `call`
  | { kind: "bytes";  blob: Hash; mediaType: string; size: number } // byte-blob store descriptor
```

```ts
type Completion = Readonly<{
  stop: "halt" | "trap" | "watchdog" | "policy"  // the tape's canonical stop notations (§4)
  content: Content                               // Content = readonly Part[]; Part: text · json · block
  call?: Readonly<{ tool: Name; args: Json }>    // present when stop is "trap" — the service request
}>
```

**Exposure law.** Every typed address a block's body names is a direct parent.
The graph therefore carries both control flow (`parents[0]`) and data flow, and a
closure is a subgraph.

**Pairing law.** Every call that starts gets exactly one result. The invariant
lives on the *machine*, not the tape: recovery — reading the tape forward and
terminalizing unanswered calls — is the precondition of opening a tape, so a
running machine with a dangling call is unconstructible. A tape with one is not
a machine state; it is bytes awaiting recovery. A fault states; it closes
nothing and binds nothing — only a clean close pair is a terminal.

**Forward compatibility.** Extension has two lawful axes. Unknown body *kinds*
are inert: the tape reads them forward-compatibly. Unknown *envelope fields*
are ignored by readers: the four fields of §3 are the required minimum, and a
future additive field (a signature, an epoch) changes the identity of new
records only — it never carries load an old reader must understand. What
freezes is the framing and these extension rules, never the field count.

## 4. The Cycle and the Stop Vocabulary

```
compile   fold the chain from tip down to its genesis (or `base`), then apply
          the installed context-address projection → context
          (pure, byte-deterministic given those operands: this is microcode —
          the era's context engineering, mechanized)
complete  one pass of the model — the cycle's only designed stochasticity
append    the output goes onto the tape; memory assigns the address
tip:=hash the instruction pointer is the result of the write, not an increment;
          on a trap: the handler runs read-only, the step appends its pair
          and applies its register writes, same chain
```

The stop vocabulary is **conceptual**: the set of stop causes is fixed; vendor
dialects are absorbed by adapters, which map them into the tape's canonical
notations:

| Concept | Machine semantics | Tape notation | The era's wire, absorbed at adapters |
|---|---|---|---|
| halt | the stream itself said "no more work" — the machine goes idle; only a foreign write activates it | `halt` | `stop` · `end_turn` |
| trap | a synchronous service request from within the stream: the machine stops, the privileged layer executes by the table, resumption carries the result on the tape | `trap` | `tool_calls` · `tool_use` |
| watchdog | an external counter expired — the model knows nothing of it *at the cut*; the trace tells it after, on the next compile | `watchdog` | `length` · `max_tokens`; the supervisor's cut is the era's turn limit — there an exception that dies with the run, here a record |
| policy interrupt | a stop by policy — recorded like everything else | `policy` | `content_filter` · `refusal` |

The vocabulary is the minimal closure of the era's stop reasons: the four
concepts cover the wire's words exactly, and where the era cuts without a
record — its turn limit raises an exception and the run dies with it — the
tape records the cut and the model reads it on the next compile. The
compiled context speaks the same canonical tongue: its `result` role is the
era's `tool_result`, and the adapter renders the dialect.

Faults are precise: every fault names the violated law and the fix at the
point of failure, and is recorded. A faulted turn does not drain the pending work: the
inputs it would have drawn stay queued, and the truncated output stays readable
on the trace. A trap that names no instruction is itself a fault, paired
immediately — the pairing discipline is total against malformed completions.
Retry ladders are the loop's policy, never the step's mechanics. **History is
never executed:** a completion on the tape is data forever; the model is called
only at the tip of the tape; replay is a theorem, not an engine feature.

The step's ONE operand is the complete configuration — Turing's own
word: the instantaneous description — the chain's facts, the register
file the cycle runs with, the tag its records will wear, and the
selection it sees. The step chooses nothing; whoever composed the
configuration chose. The queue slice a settled turn draws is DERIVED
from the tag on the configuration's own snapshot — the computable is
never carried.

## 5. The Register File and the Chain

The machine's formal shape: one tape, one chain, one register file, one finite
control. The **chain** is the recorded trace: outputs and results linked along
`parents[0]`; the first output is its base. In the era's words the chain is
the transcript — a session is a growing transcript — and, exported across
harnesses, a trajectory. A bare processor's window is the walk from the tip
back to `base`; the monitor projects that walk onto the non-contiguous
segments attributed to the current context, while the global chain remains
the audit order. The **registers** are the
processor's own state — what a cycle is configured by, never a derivation of the
medium. There is no second carrier of chain state: the tip, the terminal and
the queue fold out of the tape; there is no persistent carrier of register
state: power-on writes the file from the image.

**Kinematics: the machine does not seek.** Positions do not exist before
writing (the address is the output of the write), so the chain cannot travel —
it stands at its tip and moves only by growth. Each cycle the machine draws
the visible trace through the model and grows the tip. The claim is about the
write position alone: *visibility* moves freely in both directions — `base` is
a projection choice over the past, not a seek, and moving it never moves the
tip. The classical PC decomposes here, and the split is a theorem of the
append-only medium, never a choice: the auto-increment stays on the
spine (`tip` — the fold's fact, advanced only by append; a writable tip
would be a reorg, unrepresentable by the record law), while the JUMP
moves into the visibility coordinates — a write of `base` and the
selection. Finality by construction, one CAS point for the arbiter and
the audit's total order fall out of the split for free — what
blockchains buy with consensus, the geometry gives.

| Register | Contents | Sole reader |
|---|---|---|
| `tip` | the chain's tip — a growth mark, not a cursor (derived, cached) | the step |
| `system` | the system declaration's address | the compiler; the control registers also answer name resolution — memory-mapped (`bind system` writes the register, so `load system` reads it) |
| `model` | the compute selection | the composition's model |
| `base` | visibility cursor — the window is the input being answered, then the range `base..tip` (git's own notation; base-and-bounds, the CDC 6600's RA): the argument of the run stands first wherever the cursor is, the rest of the context begins after this block (§9) | the compiler |
| `tools` | the mask: which trap-table entries project; narrows monotonically | enforcement's operand |
| bindings | name → address — the v1 register; DIED with the v2 core: the address is the one operand that reaches the tape, no name and no path resolve (a tree reads as its names beside their addresses; every hop is a load) | — |

```ts
type Chain = Readonly<{
  tip?: Hash                         // tip of the trace; absent until the first output
  status: "open" | "closed"          // does the trace accept writes
  inputQueue: readonly Hash[]        // inputs delivered, not yet drawn into the trace
}>

type Registers = {                   // volatile: written, never derived
  system?: Hash
  model?: Hash
  base?: Hash
  tools?: readonly Name[]
  bindings: Map<Name, Hash>
}
```

**The compute model is a register.** `bind model` pins a record whose
text names a catalog entry, and the NEXT cycle's completion runs through
that model: the switchboard — the composition's one reader of the register —
resolves name → model at each call, configures a name once and holds it, and
falls back to the operator's default whenever the register is unset,
unreadable or names nothing configurable — the machine always runs, and the
log says why the default ran. Power-on commits the catalog as a tree
bound `models`, so `load models` lists the models and `bind model
models/<name>` is the whole tool call: the expensive model plans and binds
a cheap one to execute, by register, never by feature. Selection is
sampling-side (§2.3): the same tip and registers compile to the same
bytes whoever answers.

**Refold law.** A chain fold from a snapshot equals a fold from scratch —
otherwise the snapshot lies. Erase every materialization and the chain's facts
are restored bit-for-bit from the surviving tape; a medium pruned behind the
watermark (§9) folds to the same facts, because the readers are total
against the holes. Registers are excluded by declaration: they are volatile,
and their restoration road is the image (§7), not the fold.

**Advancement law.** A step ends in exactly one outcome; the write arbiter
decides races — advancement is a compare-and-swap on the chain's tip, and the
loser re-reads the tape. CAS on the tip alone is sufficient; no version counter
is needed: a content address never repeats (the ABA problem is unrepresentable).
Delivering an input deliberately does *not* break a cycle in flight: an input is
not a chain block — the fold advances only on outputs and results — so its write
cannot move the tip, and the captured queue prefix stays immutable while the
new input goes honestly to the next cycle. The discriminator is structural: a
write breaks a cycle exactly when it extends the chain the cycle stands on.

**The write word and the translation table.** The register file is ONE
address space, and `bind` is its one write word — the PDP-11 road: where memory
and registers share an address space, the ISA gives one MOV and the address
discriminates. A reserved name sets a control register (LCTL's road);
any other name enters the **translation table** — the processor's own
virtual memory: a NAME follows re-bind, a sha256 ADDRESS pins forever
(virtual against physical), and a path resolves by walking manifests the
way a page walk descends tables. The table is processor-resident, not
memory-resident — it lives beside the control registers because it dies with them —
so writing it is lawfully an instruction (MIPS's software-managed TLB,
never Intel's store-into-memory). The mask alone is NOT this blob store: its
operand is a set, not an address, and its law is monotone narrowing
(S/370 STNSM: store-then-AND) — so `mask` is its own instruction, and an
overloaded slot is unrepresentable in the wire.

**The register file derives from nothing.** A fold that restored the
registers would have to read every register-writing tool's results
— the monitor's included — so derivation is walled off, not omitted: the
tape carries content, the registers carry configuration, and power-on
writes them from the image. Persistence of ASSOCIATIONS is never the
medium's concern: it is the world's (the seed, the operator's names) and the
monitor's (a stored-record convention, the way a process image already
persists a frame). The values a name points at are eternal on the tape;
only the pointing is volatile.

**The instruction set, with the store unrepresentable.** The set
reduces to movement, naming and privilege, each axis closed by exactly
one word — MOVEMENT: `load` (the one addressed read: tape into
context), `grep` (the read by CONTENT beside it — without it the tape
is a write-only diary: everything past the cursor or without a binding
is lost to a model that memorized no address; plain case-insensitive
text over every record's words, newest first, the whole tape including
behind the cursor, matches carrying addresses so `load` reads any of
them whole; deliberately not a regular expression — a pathological
pattern could wedge the step, and a hangable instruction is
unrepresentable: the machine always runs), `put` (the write of a
VALUE: a quiet stored record, model provenance, activating nothing —
the medium's own write, append-returning-address, at last in the
author's hand: every port and handler could write a value, the model
alone had no road; text, arbitrary json and typed references are
composable operands, and the frozen tree manifest is one json value, so
authoring any persistent structure is still this one write); NAMING:
`bind` (the register file's one write
word), `compact` (the cursor's one write bind cannot express — §9's
compaction-with-snapshot: the visibility cursor moves to the chain
block before the very call, so the turn that carries the model's
summary becomes the window's base; the cut lands on a chain block the
next compile meets BY CONSTRUCTION — the one safe cut point, which the
model itself could never name, because the compile shows it no chain
addresses; Wheeler's jump was a convention until the dropped ritual
hardened into call); PRIVILEGE: `mask` (the one monotone narrowing).
Computation is an organ, never an opcode: the ALU is the model's whole
forward pass, and control transfer is judgment, not a jump. The store
is not omitted from the table; it is UNREPRESENTABLE as an addressed
instruction: in a content-addressed medium the address is the checksum
of the content — the OUTPUT of a write, never its operand — so "store
at X" does not exist as an operation, for the model or for the machine
itself. What store becomes under this law is the append: the cycle's
own completion committing at the tip, the model's `put` of a value,
and the ports' writes from the world. Memory is read-by-address,
read-by-content and append-only — the homoiconic injection class
answered at the ISA: an instruction to rewrite history exists for no
one. The set is CLOSED: a new instruction enters only by proving
itself inexpressible as a composition of these six, as a tool of the
world, and as a program of the monitor — and the axes leave no room.
The table's seventh word is `close`, the terminal: the fold reads a
cleanly answered close pair as the chain's end, so the word must exist
in the table — but ending is the operator's act, never the model's, and
the composition masks it off the model's set: the fold's word, not the
model's.

## 6. Time, Activation, Debt

**THE TAPE ACTIVATES:** every write moves the fold the loop's next look derives
from; a hand-written "wake" call does not exist — there is nothing to forget.
A processor built over a watchable tape takes its look from every append by
construction (processor/processor.ts); the endpoint notifies its clients off
the same write and never steps. The loop is the processor's own
(processor/loop.ts — the LLM era's agent loop, von Neumann's sequencing role):
WHEN to step — separate from the step (mechanics: one cycle), both inside the
processor, the loop driving the datapath through its operations alone; the
per-instruction control of the textbook — which signal when, inside one cycle
— is hardwired in the step's order and microcoded in the compiler. What the
loop DECIDES at its points of choice is not its own: the supervisor's slice,
the idle act, the backoff are the POLICY (processor/policy.ts; Hydra 1975,
policy apart from mechanism), installed into the processor by the composition
the way OS/360 installed its vectors and timer values. The step never chooses;
the loop never steps; the policy chooses. The pending work is a
derivation, never state: each look refolds whether the machine has a runnable cycle —
queued inputs, or a trap result the model has not yet answered — so power-on
resumption is simply a fact the first look reads. A closed trace has nothing runnable:
its close pair is terminal, never a continuation. Idle is a declared state: a
machine with no pending work is inactive, and this is visible.

**The loop's two guards (§4 family).** The machine check: a carrier that
fails or hangs produces no completion, so nothing commits on the tape —
transport noise never pollutes the record; the loop retries with a
doubling backoff to a cap, a served cycle resets it, and the log hears
the why through the composition's telemetry. The page fault: a model that
refuses the compiled context as larger than its window raises the one
typed fault at the vendor boundary — only the model knows its tokenizer —
and the loop answers with the window truncation: `base` advances to the
middle of the window and a machine watchdog output records the act (the
window was the external counter that expired). The truncation consumes nothing,
the turn retries smaller, repeated overflows halve again, and an
irreducible overflow falls to the carrier backoff. The tape keeps
everything: a load by address reaches behind the cursor.

## 7. Power-On: the Image into Memory

**Power-on is a register write, not a record and not an instruction.** The
machine has no disk: its memory is the tape (a Merkle DAG), and the one unit
of exchange between that memory and the world — in and out — is the CLOSURE,
its byte form the BUNDLE. The start takes a closure, optionally, and the
start parameters — nothing else: the machine starts from the closure when
one was given (the tape takes it in by the import law — the IMAGE; identical
records collapse, so the same image again costs nothing) and from the BARE
genesis when none was. Where the closure comes from is the world's business:
`run dev` folds `seed/` — a directory outside the machine — into a bundle
with the shell utility and hands the machine the file; nothing of the seed
is copied into the machine, which knows no directory. Then the register file
writes from the boot block: what the image's root names `system.md` becomes
the declaration, the image's root stands beside it as the first address. Every power-on writes the
registers again, the way firmware loads a processor; the chain, meanwhile,
continues from the tape — **restart does not exist for the trace**: it
continues or it is closed. **Closing is the operator's act alone**: the
model's table holds no close — a program exits by idling (the monitor
returns it), and only the hand the machine belongs to seals the trace
with the terminal pair, through the port.

**Attenuation is monotone.** The mask may narrow and never widen; clearing a
current mask is refused; a mask that would remove `bind` itself refuses,
whoever writes it — the machine can always move its own bindings, lockout is
unrepresentable. Escalation is unrepresentable at every seam.

## 8. The World

The world is outside the device, connected only through ports. An input port
writes onto the tape in the same format the processor's own traps use — the record
reads in one vocabulary whoever the author was (authorship rides in provenance).
A client is a reader of the tape, never a second truth.

**The closure is the unit of exchange.** Nothing enters the machine except
as a committed record, and structured data enters as a committed closure: leaves
before roots (an edge can only point at what is written), and QUIET —
committing activates nothing; activation stays with the input that references
the root. A user message is a closure with one root; a routine or a document
tree is a closure whose root is a tree record — a json manifest naming child
addresses, each also referenced as a typed block part, so the referential closure law alone
carries the subtree. An edge points only at what is written is THE MEDIUM'S
law, not a writer's discipline: a commit refuses a record whose tape edge
neither stands nor commits earlier in that very commit, so the tape's order
is parents-first by construction. Egress is the same unit read back: the
reach of a root, in tape order — which is therefore commit order. Committing is idempotent by construction: identical records
collapse, so re-committing a tree costs exactly its changed path. The committing
endpoint admits STORED DATA only — `data` records with world provenance, every
parent already standing or committing earlier in the bundle, the whole bundle or
nothing; a trace record enters only through its own tool call, so a forged step
is unrepresentable at this endpoint. **The closure has ONE byte form — the
bundle** (tape/bundle.ts): record lines in commit order, each the
record's own canonical bytes so its address is the line's hash; one empty
line; then every payload the sender's blob store holds, in first-descriptor
order, led by its address line and running exactly the size its
descriptor claims. No header, no count, no manifest — identities from the
lines, sizes from the descriptors, presence from the blob store; a hole, a
reorder, a flipped byte, a truncation or a trailing byte is undecodable,
never a smaller bundle; a payload the blob store lost travels as its absence
and stands as a tombstone. The same bytes are the body of the committing
verb, the answer of the reading verb (roots last, so a closure read back
ends at its root), a file on a flash drive and a relay's forward (one
signed root put on top, the rest passing through) — and they stream: the
blob store streams each payload FIRST, hash-verified against its descriptor,
then the records commit whole, and a video never stands whole in memory on
either side.

**The blob store has an endpoint.** A payload enters as raw bytes with its
media type: the blob store writes FIRST and the descriptor (`bytes` — blob,
mediaType, size) commits after, so bytes are durable before the referencing
write (§3), and committing twice is one descriptor. Large payloads STREAM: the
intake streams chunks under the one address law (an incremental digest
assigns exactly what the whole-payload write would), the outlet streams
back with byte ranges, so a video crosses the endpoint in both directions
without ever standing whole in memory — and durability is real: data
flushes before the one rename claims the digest-named place, and the
directory entry fsyncs after it, because a durable tape line naming a
payload a power loss dropped would be a boot brick. The payload serves
back by its descriptor under its own media type, and content addressing
makes the answer immutable — cacheable forever. An input may carry the
descriptor as a typed block part: the referential closure law makes the image a
parent of the words that showed it. A model whose catalog entry reads
images unfolds such a part into the dialect's image at the wire (§4:
vendor encodings die at the adapter) — the bytes resolve through their
checksum address, so the rendered request is as deterministic as the
compile that named it; every other model sees the written address, the
skeleton readable to the blind. A result's typed part unfolds by the
same law — a loaded frame, a screenshot the model's own program took —
and since the dialect's tool message carries text alone, the pictures
ride one user message after the bundle's last pair, each captioned by
the address the tool message wrote: the model SEES what it loaded
(bought live: a vision model loaded six frames, met six addresses, and
described pictures it had never been shown). Vision is the LIVE
region's, derived and never a flag: bytes unfold only behind the last
assistant message — for the results of the bundle this completion
continues and the inputs it answers; everything older writes its
address and carries nothing, so a video answered three turns ago rides
no further request (a 2.6 MB clip once rode, base64, in every cycle of
its context), and `load` of the address is the look-again. One unit
unfolds up to a vision limit (20 MiB, roughly a provider's request
wall; the blob store admits a gibibyte). A media unit the model CANNOT take —
a modality its catalog entry never granted, a size past the ceiling —
is a STATED skip where the address stands: the reason and the transform
road beside it, never a bare descriptor the model cannot tell from one
whose bytes rode with it (the legacy's image-only model, handed a pdf in
silence, text-mined garbled watermark prose while pages-as-images stood
one program away). A descriptor whose payload's key died (§9) answers
as a tombstone, never as garbage.

**The computer is a device of the world.** A von Neumann host hangs off a
port the way a channel hung off a 1958 mainframe — and the polarity of
ninety years inverts: the language machine is the subject, the computer
its peripheral. The model's tool call is `run`, a user tool through the
privileged layer §4 already grants — zero new record kinds, zero new
machine tool calls; the port's verbs (spawn, pipes, the exit) belong to the
composition and the model never sees them. A program is bytes plus a
DECLARED media type — a `bytes` descriptor routed through one interpreter
table, a `#!` text, or ONE command line projected as the shell script it
is; nothing is sniffed, and prose is never guessed into a program. The
child runs sandboxed: a neutral manifest at the boundary, an environment
composed minus every handle the composition itself consumes, its own
session and process group — and a FILESYSTEM in which the machine's own
directory does not exist: the tape, the blob store, the private key and the
roster stand behind a mount namespace (bubblewrap), the partition bound
back in as the program's one window on the machine (a live model's
program ran `ls ../..`, copied a payload out of the blob store, and stood one
`cat` from the private half that signs for the machine); a host without
the sandbox runs programs unsandboxed and the log says so. The bounded tool call drains to exit under the
one wall-clock budget; large output goes to the blob store and the result
carries the descriptor. A non-zero exit is a fact, a failed launch is a
named fault, and group members alive after the exit are stated
(`orphans`), never settled over with a silent ok. The computer's working
directory is the WORKSPACE — `disk/workspace`, a mounted sub-partition of the
disk: one filesystem as the shared memory of both machines — a program
writes a file, the partition's closure rides the tool call's own outcome
(idempotent — an unchanged disk appends nothing), and the model loads it
by path next look; the operator's classical editors close the same workspace.
The partition ROOT stays the operator's: the declaration, the manual and
the routines never share a directory with a program's droppings (a live
one once wrote package.json into the boot partition), and a definition
that gates configuring never lives on the partition at all — control rides
the code, beside its handler. A binary file in the partition rides the
blob store and mounts as its descriptor; the tape and the blob store
themselves stay outside the workspace.

**The clock is a device of the world.** The processor is timeless — compile
is a function of the tape and the registers (§12.3), the register file is
configuration and never a clock (§5), and a reading in the constant prefix
would churn every cached cycle (§9) — so the time of day enters the machine
the one way the world enters: as content, and the device behind it stands
beside the tape, configured by the composition (the operator's SET CLOCK: time
is TOLD to a machine, never assigned by it; a test passes a fixed reading;
an unwired clock is a lawful machine with no time sense). One reading — the
epoch instant and the host's offset at that instant — and one statement, RFC
3339 with the offset, pure over the reading (world/clock.ts). Three roads,
none of them a register. THE TIMESTAMP — the event's second coordinate (§2.1): a
world's message leads with `{ at }`, written by the hand nearest the event
(the port for the local world's words; the sender for a peer's, once as the
word is composed, so it commits verbatim on every machine like a message's
Date:; the session manager for a program's frames), so every world event on
the tape is dated as a console log dates it, "yesterday" is readable, and
the newest word says now where the model looks for it; the monitor's own
words carry no clock (it stands over the tape alone) and stored data
never does (two fresh boots of one seed stay byte-identical). THE READ —
`date`, a world tool like any: STORE CLOCK's road, the reading
committing on the tape as the tool call's own result (`{ now, weekday }`); `run
date` is the same road through a computer. THE ALARM — a wake at an
ABSOLUTE moment, the clock comparator's road: today a spawned program that
sleeps to its target (respawn relaunches it with the same args, so an
absolute target holds where a relative sleep would drift by the downtime);
the alarm program beside the endpoint — armed alarms derived from the tape,
timers volatile, an overrun fire committing at once and timestamped late — is the
named organ waiting on a live tape that asks for it. The interval is
already the tape's: the supervisor's slice counts cycles (§13, CPU time,
never wall time) and the one wall clock belongs to the device (the run
budget).

**The transient — a pass watched in flight.** A stream is a write that
has not ended: the address is the output of the write (§2.1), so a
completion in flight has no record, no identity and no truth — it is
provisional by definition. The model STREAMS every pass (one road: the
adapter folds the dialect's chunks into the very payload the whole answer
would have been, and the step receives one completion — a stream torn
after its first event is the carrier's fault whole, never spliced or
restarted inside the pass), and a configured watch hears it form: the
start (the request on the wire and no token yet — the pre-flow window,
the one stretch the tape cannot tell from idle), words as they come, the
volume of reasoning while no words come, a call as it forms (the tool's
name and the volume of its arguments — the sign of life after the words,
before the record), the end, the cut (model/model.ts);
the loop's word on a pass that could not run — a carrier backoff, the
interrupt — rides the same channel (the composition fans the telemetry
into it). The endpoint forwards it (`GET /stream`, server-sent
events) tagged with the tip the cycle stands on, and a reader draws it
as a ghost and REPLACES it with the record the tape notification brings — the
tape is the one truth, the transient is what it cannot see, like the
log; the notification wire itself stays data-free. What the tape DOES see
is never repeated in the transient: the client reads the queue, a trap
standing under its running handlers (the tip, with the tools it named)
and the halt off the page, and folds page and transient into ONE activity
— idle · pending · request · reasoning · answer · call · trap · fault — that every
gauge draws (the feed's tail, the composer's stop, the status row). No bytes of it ride a
record: the client's ghost, the model's reasoning and a torn stream leave
nothing on the tape (research/streaming.md: streaming is one atom, a
write or read in progress — identity at the end, a frame is a record, the
transport is the endpoint's).

**The console interrupt.** The operator cuts the RUNNING turn: a
world-authored watchdog output commits consuming the queue — the cut is the
answer to those words, and they stand drawn on the tape — while the
in-flight completion aborts and its late commit loses the arbiter race.
An idle machine, a closed trace and an unanswered trap refuse: there is
nothing to cut, and a handler is bounded by its own clocks. Three hands
may cut a turn, and provenance tells them apart: the vendor's (model),
the supervisor's (processor), the operator's (world).

**Running processes and their respawn.** A program that must outlive one
invocation stands through `spawn`: the id the result states is the spawn
call's own address — an event assigned by the tape, never reused — its
words arrive as inputs wearing `process` provenance, and ONLY a recorded
exit input proves termination. Power-off ends every session's group so
no daemon outlives its machine as an orphan; the tape still says they
stand, and power-on reconciles the way recovery reconciles the pairing
law (init's respawn, 1971): the outstanding sessions derive from the tape —
spawn pairs, followed through their respawns, minus recorded exits —
each power death is recorded in the exit vocabulary (the power gave the
program no exit, and the record says so), and the program relaunches as
a NEW incarnation through the one road the tool call used. The respawn
record's own address is the new session's id; it names the original
spawn, so the chain of incarnations — a session's whole biography — is
a derivation off the tape.

**Machines federate by closure.** A peer is another machine, named by
its public key: identity assigns at first power-on and lives beside the
tape, never on it; the name IS the key, written like an address with
the algorithm first — `ed25519:<64 hex>`. A SIGNATURE is content, one
value wherever it stands: `{ over, key, sig }` — the address attested,
the signer's name, the signature (tape/sign.ts; the signed bytes carry a
domain tag so a key that attests addresses can never be made to sign
another scheme's bytes). There is no signature block type: the value
rides a data record's json part, the record naming `over` as a typed
block part, and ONE pure reader verifies it wherever it commits — the
endpoint at its threshold, a program over the record later, a tool's pair
before it commits. The endpoint has ONE committing verb — records in committing
order, leaves before roots, one closure — and a peer's bundle is SIGNED
AT THE ROOT: its top record carries the signature over the root's
ADDRESS, never a transport body — content addressing extends the proof
to every record beneath the root, so the signature travels with the
data through any hop: a relay, a file, a third machine. The endpoint
verifies at admission — a known key, a signature over exactly that
address, every record inside the signed reach — and commits the bundle
whole: stored data and descriptors verbatim, provenance and all (the
same bytes, the same address on every machine, so federation
deduplicates by construction and re-committing costs exactly the changed
path), and the peer's words as an input wearing `process` provenance,
so the trace says an external machine spoke. A message LEADS with the
predecessor its SENDER writes — the far tip it last saw, or its own prior
message: an edge points only at what stands, so order rides in the record,
a repeat is the same record, and the endpoint keeps no ledger (the local
world's words ride the port's own composer, led by the tape's tip —
its causal past). The signature is a record like any other — inert on
the tape, forwardable, verifiable by a program later — never authority:
admission is the whole proof-moment, and past the endpoint provenance stays
what the port knew. An attestation rides the same law: a statement over
a peer's key, signed by another key, is content on a data record,
verified by the same one reader — a trust ladder is data on the tape the
day a deployment wants one, while admission stays the roster's, the
operator's act, and no certificate machinery enters the core. What a peer may never commit is what nobody may — a
trace record enters only through its own tool call. A PEER'S MESSAGE NAMES
ITS SENDER: its content leads with `{ peer: <name> }`, written by the
sender (the bundle commits verbatim) and checked at the endpoint against the
very key that signed the root — the compile carries content, never
provenance, so a name that rode only in provenance would be a name
nobody could read; the model and the client read who spoke where the
words stand, as a running program's messages say `{ process }`. THE
ROSTER — the machines this one knows — is data beside the tape, never
on it (`peers.json`: name → place; the name is identity, the place a
separate fact, and a machine behind a wall has a name and no place):
knowing is the operator's act, because a roster the model could re-bind
would let one peer's message introduce another; the file is read LIVE — its
names are the endpoint's admission at every bundle, and it commits as the
`peers` partition for the model to read, refreshed with every tool call.
The model's road to a machine is `deliver { to: ed25519:…, input }` —
the port's own act (deliver: an input commits, the write is the
activation) performed on another machine's tape through its endpoint, a
world tool like run and never the monitor's (the post mails a
process image HERE; nothing of that mechanism is this one): the input
composed here, led by the far tip the sender reads off that endpoint,
wearing this machine's name, signed at the root, committed through the far
endpoint's one verb — one-way, the ack is the result, and the reply arrives as
an input naming its peer. What it CARRIES travels first, the way the
shell road commits a closure: the blocks it names (a file, a folder, a
record — by name, path or address; stored material only, a trace
record never travels) go as their reach in commit order, payloads
across the blob store before the descriptors, ONE bundle under the signed
root — the same records under the same addresses there, re-carrying
costing exactly the changed path — and the message names them as typed
parts, so THE ATTACHMENT LAW holds whichever endpoint an input came
through: a named payload stands in the far workspace at uploads/<name>,
a named tree as the folder uploads/<name>/, before the machine wakes. **A machine's message is answered by
construction — the return program over the federation edge** (§13's
pending work along the Wheeler edge, performed between machines): a turn that a
peer's message woke and that IDLES — a halt, no deliver to that peer — is
returned to it by the machine, its last words travelling as that peer's
input leading with `{ peer, inReplyTo: <the message it answers> }`, every
typed reference in those words attached by its full address (plus the
legacy tolerance for a full address written bare in text); a local
abbreviated address reference therefore crosses only as its canonical
edge and carries its stored closure; the
discriminator is structural and derived from the tape alone (the turn's
drawn inputs hold a peer's message that is not itself a return; its results
show no deliver to that peer), a RETURN WAKES NO RETURN, so an exchange
terminates — ask, answer, rest — and the courtesy loop is
unrepresentable; the act stands on the chain as the machine's own output
(`policy`, world provenance) naming what returned where, so a fire
cannot repeat through power-off. The class this kills was measured live
twice: a model answered a machine's question with a halt to its own
operator, and the asker waited forever — the very class the monitor's
return program kills for a called context. **The symmetric link — a machine behind a
wall**: it has a name and no place, so nobody writes its endpoint; it reads.
Its roster names a RELAY it trusts for availability (`via`: another
machine, reachable), and the relay's endpoint HOLDS MAIL (`POST /mail?to=`):
a bundle left for that name by a key the relay knows — the same signed
bundle that would have committed through the endpoint — kept as bytes on the
relay's blob store under a quiet mail record; the relay's machine never wakes,
reads nothing into a context, commits no word. The walled machine opens the
socket itself — a WebSocket to the relay's endpoint, the notifications that carry
no data — and on each notification pulls its mail (`GET /mail?to=`), streaming
every message into its OWN endpoint: the sender's signature is verified there,
admission is by its own roster, the message leads with nothing or with the
sender's own prior message (the relay sees no edge), order rides in the
records, a repeat is the same record, so a restart re-pulls everything
and commits nothing twice. `deliver` and the return program take the mail
road by themselves when the roster says `via`. The relay reads what it
holds — sealing a message to the recipient's key is a floor of its own.

**The port is the trust boundary.** Content addressing gives the tape integrity
— bytes match their address — and deliberately nothing more: `provenance` is a
record of what the admitting port knew, not a proof. Authenticity, where a
deployment needs it, is an endpoint concern — ports authenticate the world
(signatures, transport identity) at admission; inside the tape it is
unrepresentable by design, so no reader may treat provenance as authority.
The fold is written for exactly this world: it reads any tape as untrusted —
the first output is the base, the trajectory is the chain, a fault closes
nothing, a non-canonical notation is not a record. The register file projects
into the context as a mapped region: the model reads the device's registers by
ordinary fetch — data, never instructions. And the window itself is
ADDRESSED: every compiled message wears its record's short id — the
address column, the listing's left margin — so the model reads its
context as memory, not as a transcript: any id is an operand (load it,
bind it, hand it to any block-taking tool), and quoting is by reference,
never by copy — the pointer's precision where a copy would drift. The
machine stamps the column and only the machine: the dialect renders one
leading `[id]` line per message. A bare twelve-hex `[id]` at byte zero is
reserved for that column, and the adapter strips its echo even when a
provider drops the newline before the first output token. An inline
reference follows its text or uses the full `sha256:` form at byte zero.
Abbreviation restores at every resolver the way hex case does (§11);
the system region stays unstamped — the constant prefix is content alone.
The manual exposes the same mechanism as bracketed address notation.
Admission resolves `[id]` against the local tape and appends the full
address as a typed block part. The text token and the graph edge are one
relation in two representations: the client opens a token only when its
content also contains one unambiguous typed target, while the parent
derivation includes that target's closure. A token without that typed edge
remains text, so stale or ambiguous notation never becomes a dead link. A
compact summary containing bracketed addresses for its key records makes
the cut lossless-by-reference (the summary is an index page). The short
form never crosses federation — prefix uniqueness is one tape's fact, so
a peer receives the full address. Notation and displayed prefix length are
client policy; only the full address and typed edge are durable semantics.

The address space is therefore a Merkle GRAPH, never a numeric line.
There is no successor address, offset or pointer arithmetic to recover:
navigation follows typed block edges, and an address can only name the
value whose checksum it is. `load` returns `{ loaded, kind, parents }`
before the content, so the model reads those edges directly; `grep` of a
full address is the reverse walk without a second instruction (an index
may accelerate it, never change its answer). `put` authors edges
directly. A json tree value names resolved leaves and carries them as
parents; replacing that
root under a binding is a COMMIT — unchanged leaves and subtrees share
their old addresses by construction, while every former root remains
the history. Diff, ancestry and merge-base are graph programs over this
medium, not new instructions. The same graph backs inline address links
and the typed edges retained by an indexed compact summary. Thus the three
idioms — address-linked output, versioned library and
lossless-by-reference compaction — are one consequence of addressed
memory, not three features added beside it.

## 9. Economics

The price of context is prefix-shaped: providers cache the exact prefix, reads
cost a fraction of writes, and mutating the prefix costs an order of magnitude
more than appending to it. An append-only context is therefore price physics, not
taste — this document gives it a law. The second half: an advertised window is
capacity, not fidelity — recall degrades non-uniformly as the occupied window
grows. A bounded, curated working set — `base` plus compaction-with-snapshot at
the boundary — is the correct design under any window size, not a workaround;
the model performs it itself with `compact` (§5), and the loop's window
truncation stays the emergency it always was.

The tape grows, and every medium is finite — so erasure exists, with a law.
Content addressing makes the tape a logical entity over tiers: the reach of
the **watermark** — `base`, the control registers, the queue, plus an active
called context's spawn boundary until it returns — is the working set;
everything outside it can move to cold storage, and what the
machine can never see again a finite medium may EVICT. **Erasure is lawful
exactly when no future compile changes by a byte.** A cut needs no splice:
an address is a checksum, never an offset, so the survivors' scan order — a
subsequence of the total order — stays consistent with causality (§2.4), the
pruned addresses survive as names inside the surviving records (the graph's
skeleton outlives its flesh), and every reader is total against the holes:
the fold starts its chain at the first surviving output, the compile walk
ends at the watermark, the reach returns the surviving subgraph. Where a copy
lives beyond the medium's reach — federation, caches — erasure is the death
of a key: the blob store's payloads shred cryptographically, their
descriptors standing as tombstones by construction. Eviction itself is
never a machine operation: it is the medium's program, run by the monitor's
policy (§13). Forgetting is unrepresentable within the visible machine;
distance and erasure live behind its watermark.

A typed reference visible at that watermark extends the working set to its
target and typed-reference closure, including an indexed summary's records
and a queued input's attachments, without following trace leads behind the
cut. A textual address with no typed edge retains nothing. A missing target
therefore remains an honest tombstone, while a compact summary's typed edges
keep its indexed records on the live tier by construction.

## 10. Five Invariants — By Construction

1. **One `:=` onto the medium** — `tape.append`; every derivation is a pure
   function of the tape. (`Tape` has no overwrite method.)
2. **Erase everything but the tape** — the chain's facts restore bit-for-bit;
   the registers restore from the image. (Chain state is a return type; a second
   truth has nowhere to live. Registers are declared volatile.)
3. **History is never executed** — the model is called only at the tape's tip;
   replay is a theorem. (A completion on the tape is data forever.)
4. **Step ⊥ loop** — mechanics receives operands; the loop reads folds and
   consults the policy. (The step never chooses, the loop never steps, the
   policy is an entity of its own.)
5. **A trap does not write** — a handler returns content, drafts and register
   writes; the step appends and applies. (Confinement by types: a handler is
   handed only the read ports — `read` by address, `scan` in tape order.)

## 11. The Contract

After the first foreign implementation these cannot change. Everything else is
free.

| Frozen | Form |
|---|---|
| address | `sha256:<64 hex>` — self-describing; hex case irrelevant to the reader, and a unique digest prefix (eight hex or more, with or without the notation) restores at the reader the same way — the tape always carries the full address, ambiguity resolves to nothing |
| block | the four required fields (§3) and one canonical serializer — for the log, closures, and identity alike; readers ignore unknown envelope fields, so extension is additive (§3 forward compatibility) — the framing and the extension rules freeze, not the field count |
| body kinds | `input · data · output · result · bytes`; unknown kinds inert. Content parts: `text · json · block` — the typed block part carries the referential closure law |
| stop | concepts halt · trap · watchdog · policy; canonical tape notations `halt · trap · watchdog · policy` — vendor dialects map into them at adapters |
| machine instructions | **bind** (the one write word over the register file: a reserved name sets a control register, any other enters the translation table; null unbinds) · **mask** (narrow the instruction mask — the one monotone write; never widens, never clears, never loses bind) · **load** (read a name's block into context, led by its full address, kind and parents; applies nothing, restores nothing) · **put** (write a value: composable text, arbitrary json and typed block references become one quiet stored data record with model provenance; a tree is the frozen `{ tree: ... }` json convention; the result names its address; store at an address exists for no one) · **grep** (read by content: plain text folded case- and diacritic-insensitively in any script, newest first, the whole tape; the asking turn's own records never answer; never a regular expression — a hangable instruction is unrepresentable) · **compact** (the visibility cursor moves to the chain block before the call — the compacting turn is the fresh window's base; the cut must speak: a turn with no words beside the call refuses; unbinds on a chain's first turn); everything else is `tools/*`. Closing is NOT an instruction: a program exits (rest returns it — the monitor's road) and never shuts the machine down, the way LPSW was privileged; the terminal close pair is the operator's port act (§8) |
| registers | `system · model · base · tools` and the bindings; `base` — the visibility cursor: context begins after this block, everything before it drops out (moving it forward is choosing to forget); registers are volatile by declaration |
| tree manifest | a `data` record's json part `{ tree: { name: address } }`, each address also referenced as a typed block part — load-bearing for path resolution, so the form freezes with the vocabulary |

Deliberately *not* contract: the snapshot format (a cache), region layout
(microcode), retry ladders (policy), dialect vocabularies (adapters).

The contract's standalone notation is `spec/CONTRACT.md`, with a
language-neutral conformance kit (`spec/kit` — a golden tape, its fold,
its compiles, all byte-exact) and a reference second implementation
(`spec/berry.py`) that passes it from the contract text alone. The
freeze itself still waits on the first foreign implementation.

## 12. Conformance

An implementation conforms when it holds these as executable tests —
not as claims. Each is a one-line check; together they are the machine.

1. **Overwrite is unrepresentable** — the tape has no write-at-address
   operation; the attempt does not compile or does not exist in the API.
2. **Refold bit-for-bit** — erase all materializations, fold the one tape: the
   same tip, terminal and queue — deep-equal, not "similar".
3. **Compilation is byte-identical** — the same tape, tip, registers and
   installed context projection compile to a byte-equal context, twice.
4. **One writer** — trap handlers receive read access only; the architecture
   wall rejects the import of the writing port everywhere but the step and the
   ports.
5. **The write activates** — delivering a write activates the machine without
   a single hand-written activation call in the code.
6. **Pairing after a crash** — kill the machine between a call and its result:
   after restart every started call has exactly one result, read forward off the
   tape.
7. **Registers are volatile** — a new processor over the same tape starts with a
   fresh file; the chain's facts refold whole.
8. **One serializer** — a log line equals, byte for byte, the canonical text of
   the same record; second framings of durable bytes do not exist.
9. **Erasure is invisible** — prune a tape behind the watermark: every
   future compile is byte-identical, the fold's facts are unchanged, and the
   readers stay total over the holes; every visible typed-reference closure
   survives without retaining the trace leads behind the cut.

## 13. The Monitor — the Next Layer, Not the Processor

Everything plural lives above the core, as data and programs over the tape,
never as atoms of the processor: processes (named contexts with their own
register images), spawn and send between them, waiting on another's terminal,
the return of a terminated context's answer (the pending work program along the
Wheeler edge), budgets and policies — including the eviction program (§9):
the medium's compaction behind the watermark, run on the monitor's
budget, never by the processor's own hand.

**The first service stands: `switch`** — an extracode configured by the
composition, zero atoms added. A process is a register image: system and
base, plus the stable spawn address that identifies a called context
independently of its movable visibility cursor. The image lives as a stored
data record (`{ process: { system, base, spawn?, mail?, tools? } }` — an additive
convention like the tree manifest; the reader tolerates the elder key
`after`, and old images derive spawn from the cursor), so the
monitor's state derives from the tape and survives power-off. Switch saves
the caller's image, writes the target's — a fresh context starts its
window at the very call ({system}), a saved one restores verbatim ({to}) —
and binds `returned` to the block the caller stood on: the Wheeler return
by register. The handler reads "where the caller stopped" from the trap
frame (`call`: the trap output's own address — the classical SVC return
address). The mask never crosses a switch (restoring a wider saved mask
would widen it — attenuation stays monotone), and the bindings deliberately
stay outside the image: they are the shared return-register namespace. A
process whose mask lacks `switch` cannot switch — sandboxing falls out of
attenuation for free.

**The second service stands: `send`** — time-sharing's post (1961), one-way
mail into a suspended image. The note joins the target's mail and a
SUCCESSOR image commits: an address is a function of content, so mailing a
process assigns a new process value, and a *name* used as the target follows
the successor by re-bind (a raw address pins; the recorded result writes the
successor for the sender to file). Delivery is the switch-in's act: the
mail drafts as inputs the moment the process next takes the machine, and
the drained mail never re-saves — a fresh image writes from the registers,
which carry none. Send activates nothing: the ack is the recorded result —
enqueued, never answered — and the machine stays honestly idle until the
write it waits for arrives. The OPERATOR posts by the same law from the
port's side: the endpoint commits the successor (stored data, the
operator's hand) and delivers ONE input naming `{ posted, process }` —
the chain names the supersession, the table follows it, and the machine
wakes, because an input and an interrupt are one thing (§1), no
exceptions; world provenance guards the reading, so a peer's words can
never move the table, and delivery stays the switch-in's act whichever
hand mailed.

**The supervisor's budget stands (1964)** — the roadmap's STIMER, enforced
by the scheduler: a turn may spend at most a configured number of cycles before
the loop refuses the next slice. The count is a derivation, never a
counter — model cycles since the turn's last boundary (a halt, or a
previous preemption), read off the chain: the supervisor's clock is the tape.
The preemption is the processor's own watchdog output (§4: an external counter
expired; provenance tells it from a vendor's) and it consumes
nothing — the world's messages stay queued — while standing as the next
slice's boundary, so outstanding work buys a fresh slice and a pure trap
loop goes honestly idle with the preemption on the trace. The eternal callee is
thereby bounded: infinite is now distinguishable from waiting — it reads
as a recorded preemption and an idle machine, and the fix (conclude, or
switch back to the caller) rides the diagnostic.

**The return program stands (the pending work along the Wheeler edge; OS/360
end-of-task, 1964)** — a CALLED context's idle returns. The processor gains
no atom and no second seam: the one choice seam already stands, and the
dispatcher rules an idle unearned — the commit branch of its decision is
the classical exit routine that runs when a program falls off its end. The monitor's program derives everything from the tape: the
discriminator is the spawn road (the boundary fold derives the current
spawn, and new images store it independently of `base`, so compaction
cannot erase context identity, while a base context idles freely); the return frame is the spawn
handoff's own `saved` field, never the `caller` register (the shared
namespace lawfully moves under nesting — the ping-pong rebind). The fire
saves the idling image, restores the caller's frame, binds `caller` and
`returned`, and delivers a machine-provenance input carrying the called
context's complete last output as its return value — never its internal
trajectory — and naming the frame it filed
(`idled`) and the one it consumed (`restored`), the way a switch result
names `saved` and `switched`: the chain names every frame the monitor
moves, so the standing images stay a derivation off the tape. The return
input is the boundary value: the global chain keeps every called record for
audit, while the caller's compile selects only its own segments and this
explicit crossing. The same tape showed a restored context, handed "the new context's
first sight" with no new input, re-emit its whole settled report — so
the switch result's note states the two roads apart: a spawn is a
first sight, a restore is a resumption. And control never moves mute:
the explicit switch home returns the same way the return program does —
the switching context's parting words ride the restore result as text,
its output record rides as a typed part (`returned` names the same
block), and the note hands the bracketed token with the one relay law
(the operator's document collapses the other context; write the
requested result, never a pointer). Measured live: a researcher put its
report and dutifully switched home, the restore result carried no value,
and the resumed base told the operator the finished work was still
pending. Unwinding pops frame by frame
to the root and terminates by construction; firing rewrites `base`, so
a fire cannot repeat. The class this kills was measured live: a model
that wrote its return tool call as prose inside a halt, and one that
announced the switch and halted — each strand was a dropped return, and
falling off the end now returns, as a subroutine always has.

**The form lattice — control forms derived, never imported (Wheeler
1949 · Conway 1963 · OS/360 1967, met as checksums).** Control forms
are not features the machine copies from the classics: they are the
points of a small configuration space, and the classics converge with
this machine because both solve the same constraint system — state
bases of the same dimension (their PC · SP/FP · address-space id;
this machine's chain position · `base` · frame identity) admit the
same lattice of solutions. The basis: a frame is configured by the
pair **(system, base)** — which declaration rules, what the window
sees — beside two discrete axes: the bank ROW the cycle runs on (the
caller's own, or a new one beside it) and whether a return FRAME is
filed. The tip is not configuration — it is the medium's own fact, the
fold's. Every control form is one point of the product:

| system | base | row | frame filed | form | the canon's name for the point |
|---|---|---|---|---|---|
| same | same | mine | — | `load` | open subroutine — macro expansion |
| same | := the block before the call | mine | — | `compact` | the cut — the copying collector's flip |
| new | := here | mine | yes | `switch {system}` | the process — fork+exec |
| new | KEPT | mine | yes | the closed call | LINK — the closed subroutine (a named road, unbuilt) |
| new | := here | mine | no | transfer without return | XCTL / exec |
| from the image | from the image | mine | yes | `switch {to}` | restore — the coroutine transfer |
| new | := here | new | no | `attach` | ATTACH — the parallel task |
| new | KEPT | new | no | the inheriting attach | fork — the concurrent collector (a named road, unbuilt) |
| same | low — the snapshot rides the SELECTION | new | no | the branch | git branch; the era's regenerate/edit, best-of-N, Tree-of-Thought (a named road, unbuilt) |
| new | low — the snapshot rides the SELECTION | new | no | the counterfactual | the same past, another declaration — A/B on real history (a named road, unbuilt) |
| — | a turn drawing several returns | mine | — | the merge | git merge (octopus) — already expressed: the consumption law itself |

The branching coordinate is precise: the shared past lies deep below the
tip, so `base` stays low and the cut — the past to X plus my own records
— rides the SELECTION: the same snapshot law the inheriting attach waits
on (the concurrent collector's write barrier), one law covering three
cells. XCTL is likewise no service — `bind system` plus `compact` in one
bundle. The lattice thus stands fully expressed or named over the
mechanism: no form demands a new support.

The lattice explains what a ladder could only list. The machine has no
program counter, so the smallest saveable point of control is the
register image — the frame IS the pair, filed; and frames are VALUES
on an append-only tape, so the cells the classics paid dearly for come
free: a popped frame never dies (addressable, re-enterable — the
cactus stack Simula and Interlisp bought with heap allocation), and
the collector cells need no copy (the tape is its own from-space
forever). The closed call is one coordinate moved — `system` swapped,
`base` KEPT: the callee reads the caller's whole memory, works in its
own frame, and the pop drops its trajectory from the caller's view
while only the return value crosses; its frame will carry the STATIC
LINK (`scope` — the ALGOL activation record's own field; the dynamic
link already stands as `saved`/`caller`) so nested closed calls chain
lexically. Compaction then decomposes onto the lattice as closed call
plus flip — the collector reads from-space whole, the carry-over is
the live set, the cut is the semispace flip — and the inheriting-attach
cell is the concurrent collector, whose snapshot law (the child sees
the caller's memory only to the call point) the canon confirms as the
write barrier. Offsets never enter the basis: the chain is a
hash-linked list, not an array, and the window is ADDRESSED (§8) —
`bind base <id>` reaches any cut point by absolute address, relative
reckoning being the reader's derivation, exactly as a hardware register
holds the resolved address whatever addressing mode wrote it. `base`
is this machine's SP — the boundary register of the live region, the
records behind it the bytes below the stack pointer, out of scope yet
unerased; a frame's cleanup is lifetime, never protection, and the
scarce memory here is the window, which is why the fresh-memory cells
carry the protection.

Not every point is lawful: the lattice is the product MINUS the
constraint surface, which is why real solutions are few and mostly
unique. The mask restores only narrowed (attenuation is monotone), the
pairing law is total, the tape appends only, and the inheriting cells
wait on the snapshot law. THE METHOD this fixes for every future
control operation: write it first as a combination of register writes
over the basis — expressible means a monitor program or a composition,
never an instruction (§5's closure criterion, generalized); a missing
primitive is the real addition; and the canon is the CHECKSUM — a
derived point with no classical name suspects the derivation, a
classical name with no point names the hole (the closed call was found
exactly so). The era, deriving blind, filled the same cells —
instructions inlined into the context (`load`), subagents (`attach`),
the harness fork that inherits the conversation (the inheriting
attach) — and built no intra-context closed call, having no program
counter either. One asymmetry stays deliberate: the classical epilogue
restored SP machine-side, while moving `base` past a finished routine
is the model's own `compact` — policy, hardening into mechanism only
if live tapes measure the ritual dropped (the Wheeler rule).

**The process table stands (CDC 6600's DSD, 1964; Unix's `ps`, 1971)** —
the operator's display of contexts: a derivation, never a report. History
settled the shape three times over — the 6600's console was drawn by a
peripheral processor reading central memory, `ps` read the kernel's own
working structures, and the raw-layout road (`/dev/kmem`) lost to the
published projection (`/proc`) — so the truth is what the services
already write as their work (the frames each act names on the chain, above),
and one fold reads the standing images out of the trace in tape order:
the current context first (the register file's own — Linux's `current`;
its mail is 0 by construction, drained at switch-in), then each standing
image with its declaration and mail — suspended by a switch or a send,
returned by the return program. Identity is the spawn call: a context is
named by the switch call it was spawned to serve — the id law the
world's spawn already wears — and a base context has none; images are values
(§2.1), so identical saves collapse and the table is the set of
re-enterable values, never a counter of events. The endpoint serves the
table ON the page — one fold moment at one tip, so the table, the
registers and the trace are one coherent frame (the DSD repainted its
whole screen; a second endpoint would race the page) — and the glass
draws rows, knowing nothing of the convention. Zero atoms: the monitor
owns the layout, the reader stands beside it, the client reads.

**The view stands beside it (MVC, 1979; X11, 1987)** — many views, one
model: a view is a projection, and the truth stays one. The BOUNDARIES
fold names the context entered at each seam of the chain — a clean
switch result (the spawn road enters a fresh context on the
declaration, the restore road the saved image — the service's own
discrimination) and the return's input (it enters the restored caller)
— and rides the page beside the table, so every feed item attributes
to its context and a glass filters one context's thread the way the
6600's operator read one control point. The default reading is the
call tree (NLS's collapse, 1968; the debugger's step-over; the era's
threads): a guest's whole stretch folds behind the seam that entered
it — the address wears the count, the state, the mail and the run's
spinner — and opens beside the document, because the shell's own law
holds: contextual content never takes the document away; the flat
record in tape order stays one toggle from the eye — the fold is
presentation, never the truth. The reading law: a result
boundary speaks for the blocks after it (the pair is the seam), an
input boundary from its own block on (the return's input is the
restored context's first sight). The lens itself is the eye's own —
X11's verdict, mechanism apart from policy: which view stands open is
the operator's arrangement, never a record. And THE SIGHT: what a
context sees when it next runs is served at the endpoint by the one
compiler (§12.3) with the same address projection production installs —
the register file's current context bare, a saved image's context by its
stable spawn address — never approximated by a
client, because a glass approximation would be a second truth. The
processes row, the boundary seam and the sight are one family: the
window list, the job name on the line, and the debugger's memory view
— the 1964 console grown to 1979's law with zero new atoms.

**A named future organ: the projection namespace.** The compile already
projects one tape block forever — the `system` declaration — and the
register region beside it. The derived extension, waiting on evidence (a
live tape showing the model re-loading the same stored block every
turn): a reserved namespace in the one translation table (`open/…`)
whose entries project their CONTENT into every compile — the zero page
of the language machine, MIPS's wired entries for meaning. Zero new
atoms: `bind open/manual <address>` pins it open, re-bind revises,
unbind releases; the register region already shows what stands
projected, and the §9 economics must count what burns in every window.
The direction of flow is the law: tape INTO the processor's view —
never processor state derived back off the tape.

**A named future organ: the anchor.** A record's identity includes its
parents (§2.1), so the tip is a transitive commitment to the whole tape —
one hash attests everything behind it. The derived extension, waiting on
evidence (the first auditor's demand, or a federated dispute over whose
tape speaks true): an anchor program beside the endpoint that publishes
the current tip into an independent witness — a peer (federation already
witnesses every signed root it admits), a transparency log, or an
RFC 3161 timestamping authority. It closes the one attack tamper-evidence
cannot answer from inside — the owner rewriting the whole medium and
rehashing — and gives the trace a legal time without a clock entering the
processor: the core stays timeless (§12.3), the anchor is the world's act
at the endpoint, and one anchor covers the tape where a per-record scheme
pays per line. Zero new atoms: the tip is already derived, the signature
is already content, the roads are already ports.

**The dispatcher stands (OS/360 MVT, 1967)** — parallel contexts on one
tape, at the multiprogramming rung: cycles interleave turn by turn, the
turn is the quantum, and the measured need was a live tape that froze
the base for a researcher's whole fifty-record trajectory while the
operator could not speak to it. The pieces, each on its lawful layer,
zero new ISA words. THE TAG (§3; Tomasulo's tag, the TLB's ASID): an
interleaved tape's order no longer encodes attribution, so an input or
output may wear `spawn` — the context it belongs to — additive,
grammar-pinned on both implementations, a parent by the closure law,
inert to the fold and the compile; untagged is the base stream, whose
seam attribution stands unchanged, and the two never mix (the seam
folds skip tagged records; the selection has a tag road beside the seam
road); the mechanism never dereferences the tag — stamp and equality
only, the ASID to the monitor's pid: the notation's field name `spawn`
is the upper floor's word for what the mark holds. ONE REGISTER FILE
(the surviving canon: the OS holds a non-running task's registers in
its PCB/TCB; hardware task state — TSS, LDPCTX — lost): the processor
owns exactly its own file, multiplicity is the SCHEDULER'S state — a
cache of files rebuilt from the images on the tape, so power-off loses
only cache — and a cycle runs with the file its CONFIGURATION carries
(Turing's instantaneous description: chain, registers, tag, selection —
the step's one operand). Banks in the mechanism would be a map where a
parameter suffices. `attach`
(monitor; ATTACH beside switch's LINK): spawns a context that runs
BESIDE the caller — no frame saved, no register moved; the child's
identity is the SPAWN EVENT record (per slot — one bundle fans out
several), its image carries the caller's mask minus `switch` and
`close` under the intersection law (attenuation monotone by
construction; an attached thread is a leaf: its one tag is its whole
attribution, and nested attach stays lawful — a new thread needs no
seam). THE DISPATCHER (monitor, installed as policy): derives the live
threads off the attach filings and hands the loop ONE DECISION — a sum
by type: commit these drafts, or run this configuration, or true idle,
so no precedence rule can exist; the bare machine is the DEFAULT
dispatcher hardwired into the loop, and FOREGROUND FIRST (CTSS, 1961)
rules the pick: the operator's untagged stream preempts the
round-robin, the attached threads rotate behind it (measured: an
operator's word once waited out a researcher's whole stretch under
plain rotation). The dispatcher performs the attached end-of-task itself,
exactly where OS/360 kept it: the return is a MESSAGE to the attaching
context (SIGCHLD, the era's task notification) — the complete last
output under the one relay law, no restore, no discriminator in the
return program, whose transfer road stands untouched. `send` and the
operator's post detect a RUNNING target and deliver into its queue at
once — a live thread's mailbox would be a dead letter. The named next
rung is SMP: the commit rebase (out-of-order's store buffer — a
completion whose compiled selection admitted no new record re-parents
onto the moved tip instead of recompiling) and the width dial beside
the slice; until then completions serialize and everything else —
files, tags, selection, delivery — already speaks the parallel law. No
preemption between contexts, no priorities before evidence.

**The eviction program stands (Atlas, 1962)** — the medium's compaction
behind the watermark (§9), run on the monitor's policy and never
as a machine operation: derive the working set — the control registers with their
stored closure (the walk descends through data records alone, so a
pinned chain block keeps its bytes without resurrecting the trace), the
window from the tip to the watermark with its drawn inputs, the queue's own
words, and an active called segment back through its spawn boundary and
caller frame (compaction moves visibility, never restorable identity) — and copy the survivors onto a FRESH medium as a subsequence of
the tape's order, proving §12.9 before the medium believes it: the
fold's facts must deep-equal and both the bare and context-projected compile
must return byte-identical,
or the program refuses and nothing is swapped — unlawful erasure is
unconstructible through this road, and the source is never written. The
old log stands aside whole as cold storage (Atlas's drum beside the
core); deleting it is the death of a key — a human act behind the watermark.
The image needs no pinning to survive: every power-on takes it in again
from the bundle the bootloader hands over, so its records re-commit for
free; what else should outlive the cold belongs to the world or to an
explicit pin. The idle seam holds
more than one program: the return over the federation edge (§8 — a turn
a peer's message woke, idling unanswered, returns to that peer) looks
first, the called context's return second; each fire is a commit that
changes the next look. History's order is the roadmap's order: the bare
machine is 1936–1951; the resident monitor (1955) and time-sharing
(1961–64) arrive as one organ over it — reading the same tape, switching
the same one register file, adding zero record kinds to the medium.
