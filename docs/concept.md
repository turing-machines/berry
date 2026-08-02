# Berry — A Language Computer

A machine whose processor is a model, whose memory is a tape of immutable
blocks, and whose only instruction is a step. Everything else — the classical
computer, the network, the screen — is peripheral hardware.

## 1. What Berry is

Berry is not an agent framework running on a computer. It is the computer.
The model does not "use tools provided by a runtime"; the machine's whole
state is a tape the model can read, and the machine's whole behavior is text
on that tape the model can rewrite. The system prompt is the seed, not a
cage: the first thing the machine may change about itself.

Two slogans carry the design:

- **Everything that exists is a block.**
- **Everything that acts is a model.**

## 2. The thin waist

Four primitives. Nothing else is part of the machine.

```
Block   Everything that exists.
        Immutable, content-addressed (hash of content), has a type, a
        payload, provenance (by), and parents[] — which makes the tape a
        Merkle DAG.

Head    The only mutable thing.
        Where a named line stands — moved exclusively by the line's own
        steps, persisted beside the tape like .git/refs/heads. Branching is
        opening a new head at an existing block — free, like a git branch.
        The head table, together with the machine's eye (`saw`, §10) and
        its run table (`runs`, §10), is the register file — the whole of
        the machine's mutable state, persisted beside the tape; everything
        else derives from the log.
        Durable NAMES are not heads: a name is tape content (a ref block),
        replayed at load, re-bound by another ref block — no gesture over
        names can move a line, by representation. A name, once bound, is
        never unbound: re-binding is its only amendment — absence is not a
        state of a name.

Model   Everything that acts.
        A mapping from context to blocks. "Model" is meant mathematically —
        a mapping — not "a neural network". Sampled or exact; determinism
        is a property, never what makes something a model. Code and scripts
        are NOT models: they are instruments of the peripheral classical
        computer, operated through steps the way in/out move bytes.
        Only models act; the periphery is operated.

Step    The only event.
        (model, context over a ref) → new blocks appended, ref advanced.
        Every step carries provenance: `by` on each block names the actor;
        which model acts, with which parameters, is machine configuration —
        the `config/model` cell on the tape, written when it changes, so a
        block's full provenance is the nearest such cell up its chain. A
        step is the ONLY way the tape grows.
```

### Boundary axioms

Three facts about the boundary cannot be expressed through the four
primitives and are therefore axioms of the core. They are properties, not new
nouns:

1. **Refs are observable.** The outside world can watch a ref and be notified
   when it moves. Without this, output does not exist.
2. **Steps can be initiated from outside.** The machine invokes models itself
   (pull), but an external actor — a keyboard, a human — performs a step of
   its own will (push). This is the interrupt. The actor itself is opaque: it
   exists on the tape only as the provenance of the steps it initiated.
3. **An admission rule exists.** Which external actor may step which ref. The
   germ of security; at the concept level it is enough that the rule exists.

### The purity test

For every candidate feature: **can it be expressed as blocks on the tape? If
yes, it does not belong in the core.** Devices pass the test (description
blocks plus a driver model), ports pass the test (a ref plus an admission
rule), tool calling passes the test (a call block plus a step). Ref
observability and external initiation do not pass — which is exactly why they
remain in the core.

## 3. The tape

The tape is a Merkle DAG of blocks. Content addressing gives three things for
free:

- **Caching as a structural property.** An identical tape prefix has an
  identical address — prompt caching becomes architecture, provided the
  context keeps its head stable.
- **Reproducibility and audit.** Every step carries provenance; any state of
  the machine traces to the steps that produced it.
- **Free branches.** A branch is a new ref to an existing block.

The block's wire format — the five fields, the address function, the
container — is frozen in [block.md](block.md): the field set never grows,
unknown block types are inert content, and a change there is a new format,
never a revision. What grows — the set of block types, their payload
conventions, the reserved actors — lives beside it in
[registry.md](registry.md), additively, the way protocol numbers live in a
registry and not in the packet spec.

**Nothing is ever lost.** A block that scrolls out of a context window is not
deleted — it is on the tape forever, addressed by its hash. Scrolling out is
a change of visibility, never of existence.

**Merge is a step, not a core operation.** Merging two lines of context is a
semantic act performed by a model. The core only allows a block to have
several parents and fixes one rule of the hardware: **a block's first parent
is the continuation of its branch; other parents attach content.** Every core
walk that needs an order — the image fold, name resolution, the window —
follows the first-parent chain, linear by construction.

**The operator may rewind.** Append-only is the machine's law about itself;
the outside hand may still perform a hard reset — truncate the tape file
after a chosen block and derive the rest (names replay from surviving ref
blocks, the head table shrinks to main at the cut, unreachable blobs are
swept) — the `git reset --hard` of the tape, taken only at quiescence. The
tape file is the single source of truth; everything else, including the
running process and every display, rebuilds from it.

## 4. Models

A "tool" is **a role, not a kind**. Tool-ness is relational: a tool is
whatever a model invoked in a given step — another model, a peripheral
instrument, a human reached through a port. The same model is an agent in one
step, a tool in another, a judge in a third. But only models act: an
instrument is operated, and a human is an external actor (axiom 2), opaque to
the machine, answering through the tape.

The machine holds no manifest. What a step may call is cells of its image
(§5); what a call runs is text at an address (§6); binding happens at run
time, by reading the tape — never at parse time.

### Determinism and caching

Model sampling is non-deterministic. Content addressing is unaffected (blocks
hash what was actually produced), but memoization requires purity: a sampled
model does not cache, and neither does an effectful instrument. Only pure
mappings — a model at temperature zero, a pure instrument — memoize. Step
provenance honestly records sampling parameters.

### Realtime / live models

A live voice session is a stream, not a discrete read-context-append cycle.
Berry treats it as an external source with internal state that periodically
commits blocks to the tape — like a journaling filesystem. The tape remains
the single source of truth; no streaming machinery enters the waist.

## 5. The image and the window

A step does not see "the tape". It sees a **context** assembled fresh each
step and thrown away: the **image** — the fixed part, folded from cells —
and the **window** — the moving part, the recent stretch of the tape.

**A cell is a key set to a value.** The act is the `sys_set` systool; the
record is a `set` block `{key, value, at?}`. Keys are paths, and the fold has
exactly two readers:

| Key prefix | Feeds | Meaning |
|---|---|---|
| `system/` | the system prompt | values joined in first-set order; per key, the nearest set wins |
| `tools/` | the tool list | the value is the schema a caller sees; `at` is the address of what runs |
| `view/` | the window | `view/floor` holds an address: the window walk grounds at the block it names (inclusive), resolved at every fold, the set-time pin as fallback |
| anything else | nothing | inert — the tape remembers it (`config/…`), the image ignores it |

Values are never validated: a badly written schema makes a badly declared
tool, and that is its author's error. The core reads no field of a value —
schemas are content, rendered into a provider's wire by the driver the way a
chat template renders them.

**The image is a projection, not a stored structure** — folded from the set
blocks along a branch's first-parent chain, later shadowing earlier, `null`
clearing a key. A ref placed at any block inherits the image that block
implies — no copying, no inheritance machinery. Merges never import the other
parent's cells: a callee's table cannot leak into its caller.

**The image has an exact industrial shadow.** Serialized by a chat template,
the image becomes the *prefix* — the byte-stable head of the context that
inference engines hash and reuse; materialized by an engine, the prefix
becomes the *KV cache*. Tape → image → prefix → KV: one thing at four levels,
each level below a discardable projection of the one above.

**The window is bounded; the tape is not.** Between them lives the view — the
language computer's MMU: fill the window from the newest block backwards
until a character budget is exhausted; clip any oversized block, leaving a
pointer to `sys_read` the whole of it. Data blocks enter the window as text
heads; those of the CURRENT EXCHANGE — since the last outside input, the
attachments that opened it included, decided by the same outside-input
predicate the reactive law and the seal share — are materialized as bytes
for the modalities the model declares, freshest first, under a byte budget
of their own (items alone bound nothing when one block can be megabytes).
The step carries the pixels, the tape only ever carries the address; a
past exchange's bytes leave the eye but never the reach — a `sys_read`
re-enters them, and an explicit reread outranks freshness. Without the
exchange bound, a glanced-at screenshot would ride every later step of
the session as a standing rent.

**THE TAPE CARRIES ADDRESSES; PROJECTIONS CARRY CONTENT.** Content enters
the tape once, where it is authored; every other place that needs it holds
an address, and the reader materializes it. One law, many readers: a thin
`system/` cell speaks the text its address names; a tools cell granted by
address speaks the cell it names (the grant, §6); a data block's bytes enter
the step beside their head; a QUOTING message — a `user` payload `{head}`
merging a line — and a merged `result` without `output` speak the merged
line's tip, in the window and on every display alike, the clip hint naming
the quoted block. Inline words are for what exists nowhere else: code and
systool returns, faults, and computed reports (a read's page is a query
result, not a quote). Whatever the reader cannot speak, the address still
names — nothing is lost, only unmaterialized.

And the readers themselves have one source: the tape is the single source
of truth for DATA, the core's pure readers (`alive`, `spoken`, the quote
rule, `closes` — the closing signature that decides a named line's
liveness) for INTERPRETATION — every projection, the window and the
displays and the CLI alike, runs the same functions over its own replay of
the tape. A projection re-deriving a predicate with a local rule is how a
display comes to lie about the tape (a grant once rendered as "cleared"; a
screen once marked done by a spawn's ack while the run still worked);
the readers are pure over `TapeReader` precisely so any client can run
them. Compaction and summarization are steps producing a block
that stands for older ones — policy over one mechanism: the `view/floor`
cell grounds the window walk at the block it names; everything older is
unseen, never lost. The fold never reads the floor — compaction compresses
conversation, not the image: cells laid below the floor still equip. And
only a line's own cells floor its window — a callee's cells never reach
its caller — so no one can blind another's line, by the same law that
isolates tables. A floored window also anchors the prefix: its start
stays byte-stable until the next compaction, so caching (§3) deepens
instead of sliding away.

## 6. Composition

### Text runs

Everything that runs is text on a block — a said message, a put file, or
`system/` cells. The text alone picks its processor, at the last possible
moment, on the folded result:

- Text opening with `#!` — bare, or as the first `#!`-fenced block of a chat
  message (models say scripts as prose around a fence; the reader peels it) —
  runs on the peripheral classical computer. Args arrive as environment
  variables; stdout is the result. The interpreter may be bare (`#!python3`)
  or a path; an attached device is an interpreter too (`#!voice`).
- Any other text runs on the language processor: it becomes the system prompt
  of a fresh line, and the call's args arrive as its opening message, as
  JSON. It starts clean — its text and the args, never the caller's context.

Text must be self-contained: files are scratch, the tape runs.

### Two triggers, one root

Text runs one of two ways — same resolution, same args, different start:

- **a tool call**, synchronous: the model names a tool; the name must be in
  its table (declared is callable); the result returns into the same turn;
- **`sys_spawn`**, detached: needs only an address; the run gets its own
  named branch, and the reply arrives later as a message.

**Addresses.** An address is a line name (its live head), a durable name, a
cell key, or a block hash — resolved in that order, by one resolver
everywhere: the head shadows the birth name, the live thing wins, and a
cell key names its nearest living set block. A NAME follows its ref at
every call — re-binding upgrades what runs; a HASH pins one text forever.
The address a cell carries is kept exactly as its author gave it.

### The image at an address

What loads when a call resolves somewhere: the **text** comes from the head —
a said or brought-in block IS the prompt; a set head speaks through the span's
`system/` cells. The **table** folds backward from the **binding** — the act
that bound the entry to the world: the tools cell that declared it, or the
ref block that named it. Everything its author set before binding, back to
the previous outside input, equips the callee — systool cells included. The
gesture is the GRANT, a reference and never a copy: a cell bare of value
whose address lands on another tools cell inherits it whole — value and
entry point — so `sys_set("tools/bash", at: "tools/bash")` hands the
caller's own cell down in one act, resolution starting below the grant (a
same-key grant names the prior cell, never itself) and following a grant of
a grant transitively — a hop budget guarantees termination — the set-time
pin speaking when the address no longer does. A full-value set remains the
way to diverge from the source. Outside INPUT means foreign words or bytes
— the same predicate
that earns a turn (§10): the machine's own trace and the periphery's acts
landing between the cells never cut the span, or a fault or a button pressed
mid-ritual would lobotomize a birth by timing. The binding seals the
equipment: cells set or cleared after it never reach the callee, and either
order of "equip" and "say the text" works. The table a callee is born with is
a fact the machine STATES — the spawn's ack names it — never something the
spawner re-derives or assumes.
Every callee may call its own name: recursion is the one edge content
addressing cannot draw, so the machine provides the fixpoint.

### The calling convention: call branches, return merges

When a model invokes tool T:

1. **site** — the call lands on the caller's line as a call block;
2. **branch** — a callee line forks at the site, seeded with the args;
3. **steps** — T's text steps there; it may call further tools, or itself;
4. **merge** — the result merges back: a block whose first parent is the
   caller's line and whose second is the callee's tip. The reply lives
   once — on the callee's line — and the merged result QUOTES it through
   that second parent (§5); inline output is for words that exist nowhere
   else: code returns, systool returns, faults. A job's delivery is the
   same quote in message clothes: `{head: "[job X done — 2 calls]"}`
   merging the run's tip — the envelope tallying the run's calls and
   faults, facts the machine holds for free, stated where the author
   decides what happens next.

A reply without calls ends the callee — with one refinement for detached
runs: models narrate plans between calls, and a narration delivered as the
result costs the author a respawn from scratch. So a detached run that has
made at least one call gets ONE grace (a budget, not a mode): its first
workless silence is challenged by a protocol block on its own line — the
machine's own prose, by `core`, cutting no span and earning no turn. The
challenge offers three exits, each a SHAPE: an EMPTY reply confirms — the
challenged reply stands and delivers at no cost, and an identical
restatement is the same confirmation, appending no second block; other
words REPLACE it as the entire result; calls continue the work. The
delivery's second parent and the closing ref name the block that provably
SPEAKS the reply — the quote gate searches the line instead of assuming
the tip, so a standing challenge never becomes what a name binds to or a
delivery quotes. A synchronous callee gets no grace: its caller reads the
result in the same turn and re-calls cheaply.

Code is the degenerate call: the peripheral has no steps of its own, so
nothing branches — its result lands directly on the caller's line, one
parent. The call stack is therefore not a runtime structure — it is the
topology of the DAG: auditable, resumable, branchable mid-call.

The callee's view is isolation by policy: its message walk stops at the
call site — args in, its own steps out. Its table is its image's span plus
whatever cells it sets on its own branch. The caller's wider image stays
readable through the tape, never callable. A name that resolves nowhere
produces a **fault block** — `{fault: true}` on the result, naming what is
callable — which the calling model can handle. Faults are blocks; no separate
exception machinery, and a fault is reported, never invented over.

### Output is inert; becoming callable takes an act

Everything a step produces lands on the tape — that is what a step is. But
text cannot install itself: a fetched page, a written schema, a said script
are output until an explicit act — `sys_set` or `sys_ref` — binds them. The
driver keeps the channel structural: a provider response already separates
text from tool calls, so acts enter at the boundary, never by scanning
content. Every cell's provenance records who set it. What this does not buy:
a model holding `sys_set` while reading hostile text can still be talked into
calling it — the confused deputy; reading untrusted content with a narrowed
image is policy above the waist.

### The systools

Operations no model can perform for itself: their effects are on the tape,
the refs, the image, or the initiation of steps. They are ordinary cells of
the table — visible, revocable, handed to a callee by copying — and the
`sys_` prefix marks them apart from every tool the machine builds. Admission
is stricter than the purity test: a systool is justified only if no model
could implement it. Everything else must be a model or a peripheral
instrument — content on the tape, never core.

| Systool | What it does | The question it answers |
|---|---|---|
| `sys_ref(name, at?)` | Binds a durable name to a block; bare, it names the newest block its caller produced. | How is anything kept? A name outlives the window. |
| `sys_read(at, depth?, from?)` | Returns block content or a walk of its history, paged. | How is anything recovered? Any block, however far outside the window. |
| `sys_set(key, value?, at?)` | Lays one cell; no value clears the key; `at` alone is a bare link. | How does the fixed part change? The one path from output back into the image. |
| `sys_spawn(at, args?, name?, deliver?)` | Runs whatever lies at an address, detached, on a named branch; the reply delivers as a message (`main` wakes the machine, `none` stays silent, a line name delivers there). | How does a step begin without a caller waiting? |
| `sys_in(from, media?)` | Brings bytes in: appends a data block referencing the bytes at a peripheral address. | How do bytes get onto the tape without passing through a model? |
| `sys_out(at, to)` | Writes a block's bytes out to a peripheral address. | How do bytes leave the tape, equally outside any context? |

The call itself is not a systool — a CPU has no instruction named CALL's
name: invocation is the step. Within one response, systools run first, in
emission order; the remaining calls fan out in parallel — an act on the
machine precedes the batch it shapes. And appending is not a systool: a
model's output is already on the tape; what it may still need is a name.

Data blocks carry a reference, not bytes: the bytes live in a
content-addressed store beside the tape, keyed by the sha256 of their
content — the tape stays a log of events. The machine knows blobs and
opaque peripheral addresses, nothing between: what an address names — a
file, a device, a stream — is the peripheral's own affair, and so is the
display name and media type it reports for the bytes.

## 7. I/O: tape-mapped

The outside world interacts with the machine only through the tape:

- **Input** is an externally initiated step (axiom 2): a keyboard, a
  microphone, a human — external actors appending blocks, provenance showing
  the origin.
- **Output is reading**: an external observer subscribes to a ref and
  materializes its content — renders a surface, plays audio. The machine
  never "sends"; the world watches the tape.

**Provenance is stamped, never claimed.** The `by` of an externally
initiated step is assigned by the port from the session it admitted — never
read from the wire — and the reserved actors (`core`, `port`) are
unassignable to the outside. The reactive law (§10) and boot's sovereignty
(§8) key on authorship; the stamp is the security floor under both. Which
actor may step which line — the admission rule's full shape — stays above
the waist (§14).

Derived vocabulary (defined terms, not primitives): a **port** is a ref
opened to the outside; a **device** is description cells plus a driver model;
a **screen** is a projection of a line — every line has one, and the client
composes them ([screen.md](screen.md)); a live **call** is a line whose
observer is a speech model ([voice.md](voice.md)); a **board** is a branch
many lines watch and one scribe accretes — postings reach readers as window
content, never as image cells.

## 8. Boot

The only thing baked into the machine is the six systool cells — the
declarations of its own operations. Everything else a fresh machine runs is
plain files in the seed directory of its home (`<home>/seed`, laid from the
stock copy at creation, editable by anyone): the system prompt
(`system/berry.md`) and the instrument set (`bash`, `read_file`, `edit_file`,
`write_file`, `voice_call`), each a text file plus a `.json` interface
beside it. The layout mirrors the image: a file's seed-relative path minus
its extension is the cell key.

Boot lands the seed on the tape through the machine's own three gestures, in
order: **put** — each text file crosses as a data block, a root line of its
own; **ref** — the durable name `text/<name>` binds to the block just
brought in;
**set** — each cell is laid holding the name (`tools/<name>` `{value, at:
"text/<name>"}`; `system/berry` the thin cell `{at: "text/berry"}` whose
standing text resolves through the name at every fold). The core constructs
no other format, and a fresh tape holds exactly one image — no duplicates,
no preinstalled agents.

The reset vector is idempotent and sovereign: editing a seed file and
restarting re-puts and re-binds — every cell holds the name and follows,
the same late binding every tool has. The core touches a name or a key only
while every write of it so far is the core's own; whatever the machine or
the user amended about itself is never touched.

Two consequences are accepted, not accidents. **The stock is a birth
template, not a live upstream**: creating a machine copies only what the
home lacks — a file the home already has is the machine's own, and a
changed stock file never overrides a living machine's seed (existence IS
the provenance; upgrading a living seed is a deliberate hand or a
rebirth). **The machine may retire even its own gestures**: clearing a
systool cell is an amendment like any other, and sovereignty forbids boot
from undoing it — a machine that clears `tools/sys_set` has closed its own
hands, and only the operator's reset reopens them. A real von Neumann
machine can overwrite its own interrupt vectors; the tape survives, and
rewinding it is what the operator is for.

Why the seed can be tiny: the system prompt teaches concepts, not parameters
— every systool's schema rides in its own cell, in front of the model on
every step. The prompt's sections: what runs (TEXT), the two triggers, how a
tool is made (text → ref → declare → prove), how an agent is made (equip →
text → bind), the disk discipline, the periphery, secrets, screens, voice,
and the machine's manners.

## 9. Programming the machine

You start the machine with systools and instruments only — no network, no
search. Everything else it builds for itself, and each cell works on the very
next step: creation is installation.

- **A tool**: say or sys_in its text, `sys_ref` it, declare it with `sys_set`,
  prove it with one real call. Upgrade by re-binding the same name; retire by
  clearing the cell — the text stays on the tape.
- **An agent**: grant the cells it may call, say or sys_in its prompt, bind it —
  a tools cell to call it in turns, or a bare `agent/<name>` ref to spawn it
  from the disk. No cells, no hands.
- **Composition is content.** The core holds primitives only; compositions —
  a put-then-ref archiver, a review pipeline, an installer for foreign
  formats — are texts on the tape, written by the machine, run like anything
  else. Prototype as prose; harden into code when it deserves determinism.
- **Skills are per-agent**: a callee holds exactly what its span equips —
  isolation is design, not a hole.

## 10. Concurrency

The machine's line has one stepper: turns and job deliveries queue in a
mailbox, in arrival order — steps are too expensive for optimistic retries,
and a queue is deterministic and auditable. Within one step, tool calls fan
out in parallel on their own branches and merge in completion order; the
provider's pairing discipline is restored by the driver.

The port's law has two halves. **Acts land at the act**: words, bytes and
screen events reach the tape the moment they arrive — an act held in
process memory is an act a crash loses silently. **Turns are the
machine's**: the outside only wakes it (`wake`), and the core's own
**reactive law** decides whether a turn is earned — only by INPUT the
machine has not seen (`saw`, its own statement of coverage): foreign words
or bytes past `saw`, or a fault result it never had in view. The machine's
own trace is output, not input — an abort block earns no turn, by
authorship. The eye is a register beside the heads (§2), persisted at
every view build; a start that finds no register derives a conservative
eye — the machine's newest words on main — so a lost register costs at
most one redundant turn, never a lost act. Consecutive wakes collapse and
a wake over a seen line is a no-op, so there is no inbox and no
backpressure: a hundred acts on the tape are covered by however few turns
catch up with them.

Detached runs (`sys_spawn`) live on named branches; deliveries batch through
one flush and wake the machine with a single turn — a hundred completions are
not a hundred turns. Per-line state stays with its line — one line's reads
never re-aim another's eye. Quiescence (`settled`) is when no job runs and
the mailbox is drained; the operator's reset takes the world only there.

A running job is never process state alone: the run table — a register
beside the heads and the eye — holds every detached run still owing its
delivery, each name to its call site, cleared only once the delivery is ON
the tape. A restart re-steps what remains (`resume`): the site names the
address, the arguments and the delivery; the run's branch holds every step
taken so far; resumption is replay, not recovery. At least once, never a
lost reply — a crash between the delivery and the clearing costs one
redundant delivery, and a rewind empties the table: a rewound world owes
no deliveries.

A delivered run CLOSES its line: a closing ref re-binds the run's name to
the finished tip — reading by name keeps meeting the newest work — and the
head retires, for a head is the machine's promise that a line may still
advance, and a delivered run never will. Content outlives state; the
register file holds only the living. An ended call line closes the same
way, at the port. The closing act's signature is structural — the newest
ref binding the name is authored by the name itself — and LIVENESS IS
READABLE: sys_read states, at every read of a line, whether it is live
(the head stands) or closed (nothing further will arrive), because the
closing ref is the tip's child, invisible to a backward walk, and a
reader told "done" only once can misread it once and then wait forever. And a taken run name never faults: it is qualified with
the site — models reuse memorable names, and a refusal whose recovery is
mechanical is a refusal the machine absorbs — the ack states the name that
stands. A reply aimed at a line that closed meanwhile falls back to main.

## 11. Non-goals of the waist

Deliberately **not** in the core, because they pass the purity test or belong
to layers above:

- permissions and capability systems (beyond the admission rule's existence);
- schedulers and planning policies;
- tool-call formats and agent frameworks;
- view and compaction policies (the core provides the mechanism);
- UI protocols;
- any specific model provider, registry, or API.

The temptation to put "one more small thing" into the waist is the main
threat to this project.

## 12. Prior art

Berry deliberately steals the best parts of:

- **git / IPFS** — content-addressed Merkle DAGs, cheap branches; names
  follow, hashes pin;
- **event sourcing** — the tape as the log, every state a projection;
- **Smalltalk images** — a self-growing environment that is its own state;
- **Lisp** — code is data; Berry's eval is the step, and `sys_set` is the
  boundary that makes it explicit;
- **the Unix/Plan 9 discipline** — "everything is a file" becomes
  "everything is a block"; the shebang picks the processor;
- **x86 protected mode** — segment tables, call gates, W^X: the table of a
  step, the systools, output-is-inert;
- **the IP narrow waist** — a core small enough to never change;
- **Forth** — boots from a tiny word set and defines its own vocabulary;
- **Redis** — one write shape: a key set to a value;
- **agent runtimes** — composition of prompts and code as equals; Berry
  keeps the composition and dissolves the manifest.

## 13. What exists

A TypeScript implementation, structured to port to Rust as-is: the core
(tape, image, view, machine) is pure logic over ports; adapters fill them on
Node (an OpenRouter driver, the shell peripheral, JSONL storage, blob store,
register store, the operator's reset). A port process exposes the tape over
WebSocket/HTTP; an Expo client composes screens, renders surfaces, carries
voice calls, and offers the tape view with per-block reset. The offline
smokes are the executable spec: the machine run against a scripted model,
every reform pinned as an assertion.

## 14. Open questions

1. **Authority of copies.** Systool cells are handed by copying; a callee
   holding `sys_set` can copy itself more. Withholding cells confines, but a
   capability discipline above the waist is undesigned. Name authority is
   likewise flat, by decision: every ref block from every line replays into
   one global table, so any holder of `sys_ref` may re-bind any name —
   ownership, if it ever comes, is policy at equipment time, never a filter
   in the replay.
2. **View policy from inside.** The floor is a cell (§5) and compaction is
   policy over it; what remains open: window and media budgets as `view/`
   cells, and a discipline against self-stuffing.
3. **Admission rule shape.** Per-ref ACLs? Capability entries? Undecided.
4. **Multi-process.** One writer per tape is law; the mailbox serializes one
   machine. The cross-machine shape — several cores, one world — is open.
5. **The prose contract.** The seed is interpreted by the model itself;
   replacing the model can shift the machine's semantics. How is a system
   prompt tested against a model?
6. **Secrets.** An append-only tape cannot forget; redaction happens at the
   boundary or not at all. What encryption or expiry discipline the tape and
   blobs need is undecided.
7. **Bounding a step.** Budgets and faults exist (steps, depth, jobs);
   timeouts and cost metering are open — the mechanism belongs to the
   hardware.
