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

Ref     The only mutable thing.
        A name pointing to a block hash. Branching is creating a new ref to
        an existing block — free, like a git branch.

Model   Everything that acts.
        A mapping from context to blocks. "Model" is meant mathematically —
        a mapping — not "a neural network". Sampled or exact; determinism
        is a property, never what makes something a model. Code and scripts
        are NOT models: they are instruments of the peripheral classical
        computer, operated through steps the way put/export move bytes.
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
never a revision.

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
after a chosen block and derive the rest (the ref table replayed from
surviving ref blocks, unreachable blobs swept) — the `git reset --hard` of
the tape, taken only at quiescence. The tape file is the single source of
truth; everything else, including the running process and every display,
rebuilds from it.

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
heads; the newest few that match the model's declared modalities are
materialized as bytes — the step carries the pixels, the tape only ever
carries the address. Compaction and summarization are steps producing a block
that stands for older ones: mechanism in the core, policy above it.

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

**Addresses.** An address is a durable name, a cell key, or a block hash. A
NAME follows its ref at every call — re-binding upgrades what runs; a HASH
pins one text forever. The address a cell carries is kept exactly as its
author gave it.

### The image at an address

What loads when a call resolves somewhere: the **text** comes from the head —
a said or put block IS the prompt; a set head speaks through the span's
`system/` cells. The **table** folds backward from the **binding** — the act
that bound the entry to the world: the tools cell that declared it, or the
ref block that named it. Everything its author set before binding, back to
the previous outside input, equips the callee — systool cells included, by
copying them. The binding seals the equipment: cells set or cleared after it
never reach the callee, and either order of "equip" and "say the text" works.
Every callee may call its own name: recursion is the one edge content
addressing cannot draw, so the machine provides the fixpoint.

### The calling convention: call branches, return merges

When a model invokes tool T:

1. **site** — the call lands on the caller's line as a call block;
2. **branch** — a callee line forks at the site, seeded with the args;
3. **steps** — T's text steps there; it may call further tools, or itself;
4. **merge** — the result merges back: a block whose first parent is the
   caller's line and whose second is the callee's tip.

Code is the degenerate call: the peripheral has no steps of its own, so
nothing branches — its result lands directly on the caller's line, one
parent. The call stack is therefore not a runtime structure — it is the
topology of the DAG: auditable, resumable, branchable mid-call.

The callee's view is isolation by policy: its transcript walk stops at the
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
| `sys_put(file, media?)` | Appends a data block referencing a peripheral file's bytes. | How do bytes get onto the tape without passing through a model? |
| `sys_export(at, file)` | Writes a block's bytes back to a peripheral file. | How do bytes leave the tape, equally outside any context? |

The call itself is not a systool — a CPU has no instruction named CALL's
name: invocation is the step. Within one response, systools run first, in
emission order; the remaining calls fan out in parallel — an act on the
machine precedes the batch it shapes. And appending is not a systool: a
model's output is already on the tape; what it may still need is a name.

Data blocks carry a reference, not bytes: the bytes live in a
content-addressed store beside the tape, keyed by the sha256 of their
content — the tape stays a log of events.

## 7. I/O: tape-mapped

The outside world interacts with the machine only through the tape:

- **Input** is an externally initiated step (axiom 2): a keyboard, a
  microphone, a human — external actors appending blocks, provenance showing
  the origin.
- **Output is reading**: an external observer subscribes to a ref and
  materializes its content — renders a surface, plays audio. The machine
  never "sends"; the world watches the tape.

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
(`system/core.md`) and the instrument set (`bash`, `read_file`, `edit_file`,
`write_file`, `voice_call`), each a text file plus a `.json` interface
beside it. The layout mirrors the image: a file's seed-relative path minus
its extension is the cell key.

Boot lands the seed on the tape through the machine's own three gestures, in
order: **put** — each text file crosses as a data block, a root line of its
own; **ref** — the durable name `text/<name>` binds to the block just put;
**set** — each cell is laid holding the name (`tools/<name>` `{value, at:
"text/<name>"}`; `system/core` the thin cell `{at: "text/core"}` whose
standing text resolves through the name at every fold). The core constructs
no other format, and a fresh tape holds exactly one image — no duplicates,
no preinstalled agents.

The reset vector is idempotent and sovereign: editing a seed file and
restarting re-puts and re-binds — every cell holds the name and follows,
the same late binding every tool has. The core touches a name or a key only
while every write of it so far is the core's own; whatever the machine or
the user amended about itself is never touched.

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

- **A tool**: say or put its text, `sys_ref` it, declare it with `sys_set`,
  prove it with one real call. Upgrade by re-binding the same name; retire by
  clearing the cell — the text stays on the tape.
- **An agent**: set the cells it may call, say or put its prompt, bind it —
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

Detached runs (`sys_spawn`) live on named branches; deliveries batch through
one flush and wake the machine with a single turn — a hundred completions are
not a hundred turns. The **reactive law** makes duplicate wakes
unrepresentable: a turn is earned only by input the machine has not seen
(`saw`, the machine's own statement of coverage); a wake over a seen line is
a no-op. Per-line state stays with its line — one line's reads never re-aim
another's eye. Quiescence (`settled`) is when no job runs and the mailbox is
drained; the operator's reset takes the world only there.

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
ref store, the operator's reset). A port process exposes the tape over
WebSocket/HTTP; an Expo client composes screens, renders surfaces, carries
voice calls, and offers the tape view with per-block reset. The offline
smokes are the executable spec: the machine run against a scripted model,
every reform pinned as an assertion.

## 14. Open questions

1. **Authority of copies.** Systool cells are handed by copying; a callee
   holding `sys_set` can copy itself more. Withholding cells confines, but a
   capability discipline above the waist is undesigned.
2. **View policy from inside.** Window sliding and compaction as cells the
   machine sets for itself — programmable context management with a
   discipline against self-stuffing.
3. **Admission rule shape.** Per-ref ACLs? Capability entries? Undecided.
4. **Multi-process.** One writer per tape is law; the mailbox serializes one
   machine. The cross-machine shape — several cores, one world — is open.
5. **The prose ABI.** The seed is interpreted by the model itself; replacing
   the model can shift the machine's semantics. How is a system prompt
   tested against a model?
6. **Secrets.** An append-only tape cannot forget; redaction happens at the
   boundary or not at all. What encryption or expiry discipline the tape and
   blobs need is undecided.
7. **Bounding a step.** Budgets and faults exist (steps, depth, jobs);
   timeouts and cost metering are open — the mechanism belongs to the
   hardware.
8. **The spec's type table.** block.md is frozen; the machine's live types
   (`set`, the `at` payload field, the `core` actor) outgrew its §3/§6
   listings. Whether the frozen document may take additive rows, or a v2
   spec supersedes it, is the operator's call.
