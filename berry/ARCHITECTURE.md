# Berry — The Language Machine

First Draft. Normative: implementations are written from this document. Everything
below is definition, not description — an organ is necessary, the organs together
are sufficient, and everything else is expressed as a program on top of them.

The machine's central property, from which the rest follows: **the complete
machine state is derivable from one immutable, content-addressed journal.** A
mutable memory makes an agent unreproducible after any interruption; a tape
whose addresses are checksums makes restoration a fold, replay a theorem, and
audit a read.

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
needed, use `reach`. "Head" on first use is always the full phrase "a head over
the tape" or "multi-head machine".

## 1. The Five Organs

| Organ | What it is | The one assumption it corrects |
|---|---|---|
| **tape** | One memory for code and data. Bytes are inert until fetched. Append-only: overwriting does not exist as an operation; an address is the *output* of a write; the order of writes is the machine's time. | Classical memory is overwritten — the tape is minted. The machine has no scratch space: everything ever written is the permanent record. |
| **step** | The one cycle: compile → complete → append. There is no program counter: `tip := hash(what was written)`. | The instruction pointer is not incremented — the address of the next instruction does not exist before its content does. |
| **model** | The computer: context → completion. Designed stochasticity lives only in the sampler, with temperature as an operand. | Nondeterminism is not excluded; it is localized in one organ and separated from substrate leakage (§3.3). |
| **input** | The world writing onto the tape through a port. It is also the only activation: THE TAPE ACTIVATES. | The interrupt controller dissolves into the memory organ. An interrupt and an input are one thing. |
| **output** | There is no output device: ports and clients *read* the tape. The world is an outside medium, connected only through ports. | The one truth is read, never duplicated. |

## 2. Four Corrections

**2.1 Memory is minted, not overwritten.** The read port is self-verifying: an
address is the checksum of its content — wrong bytes cannot be served. The write
port is inverted: it takes data and returns the address. Consequences: references
point only into the past; the graph is acyclic by construction; identical records
collapse into one block (linking never copies, copying never forks); the closure
of a block carries everything the block points to. Deduplication is scoped by
identity on purpose: a record's identity includes its head and parents — a
record is an *event*, and the same words in two places are two events. *Values*
deduplicate in the byte plane, where identity is the payload alone. The truth is the log;
everything else is a cache of a subset of the log.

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

An address is self-describing: `sha256:<64 hex>` — the algorithm spelling is part
of the address, so the door to a future algorithm stays open and deduplication
holds within one algorithm. Hex case is irrelevant to the reader of a
model-spelled address — wrong case restores. The record itself is canonical:
the one serializer writes lowercase, and a record spelling an address any other
way is not a record. Large payloads
live in a **byte plane** beside the tape, addressed by the same discipline; the
tape holds their descriptors, so closures stay light and bytes stay durable
before the referencing write.

```ts
type Hash = string & { readonly __mint: "tape" }

interface Tape {
  append(bytes: Uint8Array): Hash      // the machine's one := ; the address is the OUTPUT
  read(hash: Hash): Uint8Array         // re-hashed and verified on the way out
  scan(after?: Hash): Iterable<Hash>   // tape order IS machine time
}
```

```ts
interface Block {
  id: Hash                  // derived from content; never an input
  head: HeadId              // whose trace this block extends
  parents: Hash[]           // parents[0] — the trace; the rest — data edges
  body: Body
  provenance: Provenance    // who authored it: model | machine | world | process
}

type Body =
  | { kind: "input";  content: Content }                 // the world spoke — this is the activation
  | { kind: "output"; completion: Completion }           // the model spoke — NOT a trap result
  | { kind: "result"; call: Hash; content: Content }     // a trap's answer, paired through `call`
  | { kind: "boot";   bindings: Bindings; config: Config } // a head's boot block — the fold's base case (§7)
  | { kind: "bytes";  blob: Hash; mediaType: string; size: number } // byte-plane descriptor

type Bindings = { readonly [name: string]: Hash }  // the initial name table, whole (§7)
type Config = Readonly<{ system?: Hash; model?: Hash; after?: Hash; tools?: readonly Name[] }> // §5
```

```ts
type Completion = Readonly<{
  stop: "halt" | "trap" | "watchdog" | "policy"  // the tape's canonical stop spellings (§4)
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
a machine state; it is bytes awaiting recovery.

**Forward compatibility.** Extension has two lawful axes. Unknown body *kinds*
are inert: the tape reads them forward-compatibly. Unknown *envelope fields*
are ignored by readers: the five fields of §3 are the required minimum, and a
future additive field (a signature, an epoch) changes the identity of new
records only — it never carries load an old reader must understand. What
freezes is the framing and these extension rules, never the field count.

## 4. The Cycle and the Stop Vocabulary

```
compile   fold the head's trace from tip down to its boot block → context
          (pure, byte-deterministic: this is microcode)
complete  one pass of the model — the cycle's only designed stochasticity
append    the output goes onto the tape; memory mints the address
tip:=hash the instruction pointer is the result of the write, not an increment;
          on a trap: service runs, its result lands on the tape, same trace
```

The stop vocabulary is **conceptual**: the set of stop causes is fixed; vendor
dialects are absorbed by adapters, which map them into the tape's canonical
spellings:

| Concept | Machine semantics | Tape spelling |
|---|---|---|
| halt | the stream itself said "no more work" — the head goes idle; only a foreign write activates it | `halt` |
| trap | a synchronous service request from within the stream: the machine stops, the privileged layer executes by the table, resumption carries the result on the tape | `trap` |
| watchdog | an external counter expired — the model knows nothing of it *at the cut*; the trace tells it after, on the next compile | `watchdog` |
| policy interrupt | a stop by policy — recorded like everything else | `policy` |

Faults are precise: every fault names the violated law and the mending act at the
point of failure, and is recorded. A faulted turn does not settle the debt: the
inputs it would have drawn stay queued, and the truncated output stays readable
on the trace. A trap that names no instruction is itself a fault, paired
immediately — the pairing discipline is total against malformed completions.
Retry ladders are the loop's policy, never the step's mechanics. **History is never executed:** a completion on the tape is data
forever; the model is called only at the edge of the tape; replay is a theorem,
not an engine feature.

## 5. Heads Over One Tape

The machine's formal shape: one tape, many heads, one shared finite control. A
**head** is a positional node — it holds literally a position (`tip`, the edge of
its own trace) and its configuration. The **model** is the shared finite control
of all heads: weights sit in the slot a state table would occupy. A **trajectory**
is a head's recorded trace: the chain of blocks along `parents[0]`. There is no
second carrier of state — everything the machine knows about a head folds out of
the head's own trace. The machine is the only subject: it feeds inputs to heads,
picks the head for a cycle, and draws the trace through the model.

**Kinematics: heads do not seek.** Positions do not exist before writing (the
address is the output of the write), so a head cannot travel — it stands at the
edge of its own trace and moves only by growth. Each cycle the machine draws the
visible trace of the chosen head through the model and grows the edge. The
claim is about the write position alone: *visibility* moves freely in both
directions — `after` is a projection choice over the past, not a seek, and
moving it never moves the head.

Three derived entities; each is read by exactly one ring:

| Entity | Contents | Sole reader |
|---|---|---|
| `tip` | the edge of the head's trace — a growth mark, not a cursor | the step |
| **config** | `system · model · after · tools` — what microcode reads every fetch | the compiler; the pins also answer name resolution — memory-mapped, the write side's own precedent (`bind system` writes the register, so `load system` reads it); the mask is enforcement's operand |
| **bindings** | the fold of bind instructions: name → address; free names, `tools/*`, the head's account record. A name follows, a hash pins, and a path (`seed/system.md`) resolves its first segment in the bindings then walks tree manifests — late at the root, pinned below; the head's own exact word always wins over a walk | name resolution; the account — the scheduler |
| snapshot | the fold's cache — **invisible**: not a name and not a field, recognized by shape | the fold itself |

```ts
type HeadState = Readonly<{
  tip: Hash                          // edge of the trace
  status: "open" | "closed"          // does the trace accept writes
  inputQueue: readonly Hash[]        // inputs delivered, not yet drawn into the trace
  bindings: ReadonlyMap<Name, Hash>  // fold of bind instructions; a name follows, a hash pins
  config: Readonly<{                 // what the compiler reads every cycle
    system?: Hash                    // declaration of the standing part of the context
    model?: Hash                     // compute selection
    after?: Hash                     // visibility cursor: context begins after this block (§9)
    tools?: readonly Name[]          // which trap-table entries project; narrows monotonically
  }>
}>
```

**Refold law.** A fold from a snapshot equals a fold from scratch — otherwise the
snapshot lies. Erase everything but the tape and the machine is restored
bit-for-bit.

**Advancement law.** A step ends in exactly one outcome; the write arbiter
decides races — advancement is a compare-and-swap on the trace's edge, and the
loser re-reads the tape. CAS on the tip alone is sufficient; no version counter
is needed: a content address never repeats (the ABA problem is unrepresentable),
and every transition that must break another cycle in flight — cancellation,
closing — is itself a write on the trace (a cancel mark, a terminal) and
therefore moves the edge. Delivering an input deliberately does *not* break a
cycle in flight: an input is not a trace block — it has no place in the chain
along `parents[0]` — so its write cannot move the edge, and the captured queue
prefix stays immutable while the new input goes honestly to the next cycle.
The discriminator is structural, not a classification: a write breaks a cycle
exactly when it extends the trace the cycle is standing on. Switching heads is free: save/restore does not exist.

## 6. Time, Activation, Debt

**THE TAPE ACTIVATES:** every write activates the heads it touched; a hand-written
"wake" call does not exist — there is nothing to forget. The loop (policy: who
steps and when) is separate from the step (mechanics: one cycle of the head it is
handed): the step never chooses, the chooser never steps. The served set is a
derivation, never state: each round the loop refolds who owes (open ∧ owes) from
the tape and steps every member once — no worklist exists, so power-on resumption
is simply a fact the first round reads, and fairness holds by construction.

**Debt.** Transfer of control is a recorded obligation, not a call stack; the
answer returns by closure delivery along the account record, and a child head's
termination is delivered to its parent by the debt program (§7: debt and closure
delivery are programs over the tape, never step mechanics). Delivery is
exactly-once by content: the delivery record is a deterministic function of the
child's trace, so a replay collapses into the same address — the tape is the
ledger, and a crash between the termination and its delivery heals on the next
sweep with no bookkeeping.

**The monitor-wait.** A call may defer its pairing: the trap stays lawfully
waiting, the caller's edge freezes (it owes nothing it can act on; inputs
queue and keep), and the debt program pairs that very call with the callee's
final at its close — the caller resumes as from any trap. Waiting is
distinguishable from a crash by the graph alone: a live callee's boot edge
names the trap it answers, so the account record is a derivation of the
Wheeler edges, never bookkeeping. Wait blocks a head, never the machine —
the loop runs every other head meanwhile. Wait cycles are unrepresentable:
wait follows boot edges, and boot edges point only into the past. Idle is a declared state: a head
with no debt is inactive, and this is visible.

**The send acknowledgment tells the truth:** "enqueued — this is not a reply";
answers, if any, arrive as future inputs. **Heads share no context:** "above"
does not exist between heads — only a delivered block exists; deixis without a
block is addressed to nothing.

## 7. Boot: Powering On a Head

A new head **powers on**, and power-on takes operands — there is no burned-in
reset vector and there cannot be one:

| Operand | What it is |
|---|---|
| base | the block at which the child's fold will stop |
| table | the initial bindings + config, whole |
| name | addressing of the head; the machine's namespaces are reserved |
| input | the first activation, creating the debt |

**Boot is one block:** the `boot` block carries the entire initial table and is
the base case of the fold — read by the same materialized-form reader as the
snapshot: one form, two positions (mid-trace it is a cache; at the boot position
it is the truth). The boot block's parents are the base and the table's pins: a
closure carries the whole boot.

**Authority law.** A child head powers on with exactly the table it was handed —
and nothing else. Grants resolve in the parent's bindings (child ⊆ parent by
construction); inheritance is unrepresentable — the fold stops at the boot block.
Authority is an explicitly handed reference, never ambient.

**Attenuation is monotone.** A head may narrow its own table and never widen it;
a wider table exists only for a new head at power-on — and even then the child's
authority is bounded by the parent's own: a handed mask can only narrow the
parent's standing mask, and omitting the mask hands the parent's mask whole.
Escalation is unrepresentable at every seam. A mask that would remove `bind`
itself refuses, whoever spells it: a head can always move its own bindings —
lockout is unrepresentable. **Restart does not exist:** a trace continues or ends; the
name-collision refusal teaches exactly this — to talk to a head is `send`, to end
it is `close`, new work is a new `boot`. Return is not part of boot: debt and
closure delivery (§6) are programs over the tape.

## 8. The World

The world is outside the device, connected only through ports. An input port
writes onto the tape in the same format the machine's own traps use — the record
reads in one vocabulary whoever the author was (authorship rides in provenance).
A client is a reader of the tape, never a second truth.

**The closure is the unit of exchange.** Nothing enters the machine except
as a landed record, and structured data enters as a landed closure: leaves
before roots (an edge can only point at what is written), and QUIET —
landing activates nothing; activation stays with the input that references
the root. A user message is a closure with one root; a boot is the closure
of its boot block; a routine or a document tree is a closure whose root is a
tree record — a json manifest naming child addresses, each also exposed as
a typed block part, so the exposure law alone carries the subtree. Egress
is the same unit read back: the reach of a root, in tape order. Landing is
idempotent by construction: identical records collapse, so re-landing a
tree costs exactly its changed path. The landing door admits STANDING DATA
only — reserved-namespace records with world provenance, every parent
already standing or landing earlier in the bundle, the whole bundle or
nothing; a trace record enters only through its own gesture, so a forged
step is unrepresentable at this door.

**The port is the trust boundary.** Content addressing gives the tape integrity
— bytes match their address — and deliberately nothing more: `provenance` is a
record of what the admitting port knew, not a proof. Authenticity, where a
deployment needs it, is a door concern — ports authenticate the world
(signatures, transport identity) at admission; inside the tape it is
unrepresentable by design, so no reader may treat provenance as authority.
The fold is written for exactly this world: it reads any tape as untrusted —
the first boot is the base, the trajectory is the chain, a fault re-binds
nothing, a non-canonical spelling is not a record. Machine state projects
into the context as mapped regions: the model reads the device's registers by
ordinary fetch — data, never instructions.

## 9. Economics

The price of context is prefix-shaped: providers cache the exact prefix, reads
cost a fraction of writes, and mutating the prefix costs an order of magnitude
more than appending to it. An append-only context is therefore price physics, not
taste — this document gives it a law. The second half: an advertised window is
capacity, not fidelity — recall degrades non-uniformly as the occupied window
grows. A bounded, curated working set — `after` plus compaction-with-snapshot at
the boundary — is the correct design under any window size, not a workaround.

The tape itself grows without bound, by design — and the refold law constrains
*erasure*, never *locality*. Content addressing makes the tape a logical entity
over tiers: the closure of the live heads (boot to tip) is the working set;
everything outside it can move to cold storage and be fetched back by address,
like any content-addressed archive. Forgetting is unrepresentable; distance is
not. Trimming the record is not a supported operation of this machine — an
economy that needs one is running a different machine.

## 10. Five Invariants — By Construction

1. **One `:=`** — `tape.append`; everything else is a pure function of the tape.
   (`Tape` has no overwrite method.)
2. **Erase everything but the tape** — the folds restore the machine
   bit-for-bit. (`HeadState` is a return type; a second truth has nowhere to
   live.)
3. **History is never executed** — the model is called only at the tape's edge;
   replay is a theorem. (A completion on the tape is data forever.)
4. **Step ⊥ loop** — mechanics receives operands; policy reads folds. (The step
   never chooses, the chooser never steps.)
5. **A trap does not write** — a handler returns content; the step appends.
   (Confinement of the one `:=` by types: a handler is handed only `read`.)

## 11. The Contract

After the first foreign implementation these cannot change. Everything else is
free.

| Frozen | Form |
|---|---|
| address | `sha256:<64 hex>` — self-describing; hex case irrelevant to the reader |
| block | the five required fields (§3) and one canonical serializer — for the log, closures, and identity alike; readers ignore unknown envelope fields, so extension is additive (§3 forward compatibility) — the framing and the extension rules freeze, not the field count |
| body kinds | `input · output · result · boot · bytes`; unknown kinds inert. Content parts: `text · json · block` — the typed block part carries the exposure law |
| stop | concepts halt · trap · watchdog · policy; canonical tape spellings `halt · trap · watchdog · policy` — vendor dialects map into them at adapters |
| boot | one `boot` block carrying the whole initial table; inheritance unrepresentable |
| machine instructions | **bind** (bind a name to a block; null unbinds) · **load** (read a name's block into context; applies nothing, restores nothing) · **boot** (power on a NEW head: write its boot block — the base of every future fold; restart does not exist) · **send** (deliver a block into another head's input queue — one-way) · **close** (end the trace with a terminal, forever; the head stops accepting; a foreign close lands the same trap/result pair on the target's trace — the pair closes only the head it names, never the asker); the machine's namespace is reserved; everything else is `tools/*` |
| config | fields `system · model · after · tools`; `after` — the visibility cursor: context begins after this block, everything before it drops out (moving it forward is choosing to forget) |
| tree manifest | a tree record's json part `{ tree: { name: address } }`, each address also exposed as a typed block part — load-bearing for path resolution, so the form freezes with the vocabulary |

Deliberately *not* contract: the snapshot format (a cache), region layout
(microcode), retry ladders (policy), dialect vocabularies (adapters).


## 12. Conformance

An implementation conforms when it holds these witnesses as executable tests —
not as claims. Each is a one-line check; together they are the machine.

1. **Overwrite is unrepresentable** — the tape has no write-at-address
   operation; the attempt does not compile or does not exist in the API.
2. **Refold bit-for-bit** — erase all materializations (head states, snapshots,
   indexes), fold the one tape: the same heads, edges, queues, bindings, and
   configs — deep-equal, not "similar".
3. **Compilation is byte-identical** — the same tip and boot base compile to a
   byte-equal context, twice.
4. **One writer** — trap handlers receive read access only; the architecture
   wall rejects the import of the writing port everywhere but the step and the
   ports.
5. **The write activates** — delivering a write activates its addressee without
   a single hand-written activation call in the code; a send to a foreign head
   does not spawn a second executor.
6. **Pairing after a crash** — kill the machine between a call and its result:
   after restart every started call has exactly one result, read forward off the
   tape.
7. **Boot isolation** — a child head sees exactly the handed table: not one
   name or tool of the parent crosses the boot on its own.
8. **One serializer** — a log line equals, byte for byte, the canonical text of
   the same record; second framings of durable bytes do not exist.
