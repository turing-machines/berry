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
        The head table, together with the per-line eyes (`saw`, §10) and
        the run table (`runs`, §10), is the register file — the whole of
        the machine's mutable state, persisted beside the tape; everything
        else derives from the log. Even WHICH lines the machine steps is
        derived, never stored (§10): a named head whose fold yields a
        standing prefix — the registers hold position and coverage, never
        identity.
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
blocks, the head table shrinks to the root line at the cut, unreachable
blobs are swept) — the `git reset --hard` of the tape, taken only at
quiescence. The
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
exactly three readers:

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
pointer to `sys_read` the whole of it. The clip obeys the FRESHNESS LAW:
blocks of the current exchange read whole, bounded only by the window's
own share — rationing what a turn just earned re-runs the work instead
of re-reading it (the refetch tape: one page fetched three times, each
result clipped to the same rent the window had room to exceed) — while
older blocks pay the fixed block rent, their tails one `sys_read` away.
Data blocks enter the window as text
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
  runs on the peripheral classical computer. Args arrive the classical way —
  an object as `--key value` pairs in argv, standing in the environment as
  well; a bare string or an array as positionals; and always whole in
  `$ARGS` as one JSON string, so every parser a model naturally writes is
  fed. stdout is the result. The
  interpreter may be bare (`#!python3`)
  or a path; an attached device is an interpreter too (`#!voice`).
- Any other text runs on the language processor: it becomes the system prompt
  of a fresh line, and the call's args arrive as its opening message — an
  object as JSON, a bare string verbatim. It starts clean — its text and the
  args, never the caller's context.

Text must be self-contained: files are scratch, the tape runs.

### Two triggers, one root

Text runs one of two ways — same resolution, same args, different start:

- **a tool call**, synchronous: the model names a tool; the name must be in
  its table (declared is callable); the result returns into the same turn;
- **`sys_spawn`**, detached: needs only an address, and what it becomes is
  the text's own choice. Code opens as a PROCESS on its own line (§10) —
  its settled output lands there as blocks, its stdin is the line's unseen
  input, its exit delivers and closes. Prose is born as a STEPPED LINE (§10) — a
  resident the machine keeps stepping: its args are its opening input,
  each turn's final reply delivers as a message, between turns it waits,
  and it lives until the `sys_kill` act. Either way the run gets its own
  named line, watchable live by name.

**Addresses.** An address is a line name (its live head), a durable name, a
cell key, or a block hash. TWO readers answer it, split by what asks — the
split is law, not accident. A GESTURE reads the live world (`resolve`:
head, then name, then cell, then hash — `sys_read` watches a line,
`sys_out` speaks to it; the live thing wins). Anything that LOADS TEXT to
run or fold (`content`/`resolveAt`) follows deliberate refs only — never a
line's head: a birth ref binds a name to its own SITE and a closing to its
finished words — biography, not meaning — so a head-lookup over a lived
name would serve the line's newest words as its law (the bridge tape: an
agent named after its code, and its law flickered into its own last
reply). A NAME follows its ref at every call — re-binding upgrades what
runs; a HASH pins one text forever. The address a cell carries is kept
exactly as its author gave it.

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
spawner re-derives or assumes. For a spawned line the sealed equipment LANDS
on the new line itself, as cells carrying addresses (`system/<name>` plus
the granted tools cells) — so re-binding a name upgrades a living agent the
way it upgrades any tool, and the birth is readable on the tape.

The sealed span is not the only door: **the spawn itself grants** —
`sys_spawn(…, tools: ["bash", …])` hands names from the caller's own table
to the born line, atomically at birth. In a live machine the span ritual is
racy: a delivery from any living line is foreign input that cuts the span,
and a grant laid after the binding is sealed out until a re-bind — an
equipment assembled by timing (the tg-bridge tape: four spawns in a row
born bare while the grants stood one block too late). The spawn-time grant
lands the same grant cells on the new line — a reference through the
caller's own key, pinned at the declaring cell — so it amplifies no
authority: you can only hand what you hold, and an unknown name faults
naming the table you do.
A synchronous callee may call its own name: recursion is the one edge
content addressing cannot draw, so the machine provides the fixpoint. A
stepped line needs none — it lives, and more input is its continuation.

### The calling convention: call branches, return merges

When a model invokes tool T:

1. **site** — the call lands on the caller's line as a call block;
2. **branch** — a callee line forks at the site, seeded with the args;
3. **steps** — T's text steps there; it may call further tools, or itself.
   Code takes the same branch: the process opens on it and its settled
   output lands there as blocks (§10) — one shape, both processors;
4. **merge** — the result merges back: a block whose first parent is the
   caller's line and whose second is the callee's tip. The reply lives
   once — on the callee's line — and the merged result QUOTES it through
   that second parent (§5); inline output is for words that exist nowhere
   else: systool returns, faults, a multi-chunk stream whose tip alone
   would lose its head. A delivery is the same quote in message clothes:
   `{head: "[<name>]"}` merging a stepped line's turn reply or a
   process's settled answer, `{head: "[process X done]"}` merging its
   exit (§10).

A reply without calls ends a synchronous callee — its text is what merges
back to the caller, however unfinished it sounds. On a stepped line the
same shape ends only a TURN (§10): the reply delivers and the line waits
for its next input, so an unfinished-sounding reply is answered by landing
more input on the living line — never by respawning. Death is an act,
never a shape.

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
content. The same boundary refuses a completion the provider PROVABLY
mangled — a finish reason claiming a tool call that never arrived, or a
family's native tool markup leaked into the content — as wire weather: a
resample heals a stochastic template break, where landing it would write
hallucinated breakage onto the eternal tape as the line's own final words
(the mangled-completion tape: a leaked `</invoke>` husk ended the turn and
the session died staring at it). Every cell's provenance records who set
it. What this does not buy:
a model holding `sys_set` while reading hostile text can still be talked into
calling it — the confused deputy; reading untrusted content with a narrowed
image is policy above the waist.

### The systools

Operations no model can perform for itself: their effects are on the tape,
the refs, the image, or the initiation of steps. They are ordinary cells of
the table — visible, revocable, handed to a callee by granting — and the
`sys_` prefix marks them apart from every tool the machine builds. Admission
is stricter than the purity test: a systool is justified only if no model
could implement it. Everything else must be a model or a peripheral
instrument — content on the tape, never core.

| Systool | What it does | The question it answers |
|---|---|---|
| `sys_ref(name, at?)` | Binds a durable name to a block; bare, it names the newest block its caller produced. | How is anything kept? A name outlives the window. |
| `sys_read(at, depth?, from?)` | Returns block content or a walk of its history, paged. | How is anything recovered? Any block, however far outside the window. |
| `sys_set(key, value?, at?)` | Lays one cell; a SAID absence (`value: null`, or the provider-forced `""`/`{}`) clears the key — a call naming neither value nor address is a touch, not a write, and faults with the three lawful acts (read, amend, clear), because reading a bare key as a clear amputates silently (the amputation tape: a model touched `tools/edit_file` meaning to look at its own hand, the machine took the hand off, and the model rewrote whole files for the rest of the session never noticing); `at` alone is a bare link. The `secret/<NAME>` region is the environment's door: the machine moves the value OFF the record before the call block lands — the tape keeps only the counting mark (`[$NAME: 46 chars redacted]` — evidence that many live chars stood there, never a placeholder), `$NAME` stands in the environment of every call and process, and any window of the value redacts wherever it later appears. | How does the fixed part change? The one path from output back into the image — and the one door a secret enters by. |
| `sys_spawn(at, args?, name?, deliver?, tools?, proof?)` | Runs whatever lies at an address, detached, on a named line: code as a process, prose as a stepped line (§10); each reply delivers as a message (omitted — the spawner's line; `none` — silence; `"here"` or a living line's name — there, and NAMING a target subscribes it to a process: every settled output streams as a message, the push channel a daemon is built on). `tools` grants a born agent names from the caller's OWN table, atomically at birth — the ack states the table it was born with. `proof` hands the callee its finish line — the covenant §10 states. | How does a step begin without a caller waiting? |
| `sys_kill(name?)` | Kills a line: a stepped one closes behind its mailbox — the closing ref binds its name to the finished work, the head retires; a running process dies, its exit delivering and closing; killing the already-dead acks idempotently — a fault would only teach a model to retry the gesture. It wears the KILL's name because a name is a magnet: the act was once called *end*, and every end-of-turn prior reached for it at every farewell — no prior finishes a reply with "kill", and Unix taught every model what kill(name) does. A life ends only BY NAME — a line's own included: sys_kill(name: "&lt;self&gt;") is the one lawful suicide, its final reply still delivering before the line closes. BARE, the gesture is the EMPTY REPLY in sayable form on EVERY stepped line, never a death: judged against the TURN'S ENTRY charge — the very state the [mail] vector spoke from, so the vector's offer and the gesture's law cannot diverge — it ratifies mail the turn OPENED already covered (words narrated beside the gesture change nothing: they stand over the same span and are themselves the ratified answer — reading the turn's VOICE instead once turned every narrated gesture into an inescapable fault, five identical on the narrated-ratification tape), consumes settlement-only mail, and otherwise is a no-op that TEACHES — over an open ask it points back at the ask (done-ness never buries an ask, the silence law in gesture form), over mail only this turn's own words cover it names the one ending: end the turn — and the turn RUNS ON: a reply without calls is the one ending, all by itself. One gesture, one meaning, whichever line it is said on: the machine itself teaches the bare gesture as ratification vocabulary (the [mail] vector, the seed), and while bare-on-an-agent still meant suicide, a chat agent with nothing to say reached for the ratify word and died (the suicide tape). A called tool's bare gesture ends its call alone; the bare gesture is never rewarded as a terminator (rewarding a turn-ending gesture around a mere announcement once trained a farewell habit no law has — the ratification turn rewards no announcement: the covering reply already stood when the turn began). | How does a life end? Only by an act — silence is waiting, never death. |
| `sys_in(from, media?)` | Brings bytes in: appends a data block referencing the bytes at a peripheral address. | How do bytes get onto the tape without passing through a model? |
| `sys_out(at\|text, to)` | Writes content out to a peripheral address — or into a living line: `to` naming one lands it there as input, and whatever reads the line receives it. One source per call: `at` for a block on the tape (landed as a quote), `text` for new words that exist nowhere yet (landed inline — the anti-copy law's own clause). The reader is total over the aiming prior: `text`+`to` is a complete call, and whatever rides in `at` beside them — the destination restated, or an echo a processor cannot drop — is ignored and said so in the ack; `at` alone naming a living line while `to` is silent reads as the destination (the eleven-fault tape: a model aims its words AT the line, and no teaching text unteaches a parameter a provider re-emits). | How does content leave the tape, equally outside any context? |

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

The only things baked into the machine are the seven systool cells — the
declarations of its own operations — and the **reset vector**: the fixed
NAME of the line the machine opens at power-on, wiring configuration like
a CPU's boot address. Everything else a fresh machine runs is plain files
in the seed directory of its home (`<home>/seed`, laid from the stock copy
at creation, editable by anyone): the system prompt (`system/berry.md`)
and the instrument set (`bash`, `read_file`, `edit_file`, `write_file`,
`voice_call`), each a text file plus a `.json` interface beside it. The
layout mirrors the image: a file's seed-relative path minus its extension
is the cell key.

Boot lands the seed on that line through the machine's own three gestures,
in order: **in** — each text file crosses as a data block, a root line of
its own; **ref** — the durable name `text/<name>` binds to the block just
brought in; **set** — each cell is laid holding the name (`tools/<name>`
`{value, at: "text/<name>"}`; `system/berry` the thin cell `{at:
"text/berry"}` whose standing text resolves through the name at every
fold). The core constructs no other format, and a fresh tape holds exactly
one image.

So the root line is born the way every spawned line is born — by cells
landing on it, the `system/` cell making it stepped (§10) — and the birth
is a block ON the tape, the same gesture everywhere. Opening the line is
not birth: a machine over an empty tape steps nothing. WHO wakes to the
first word is the seed's decision, never the machine's code — no
preinstalled agents, and no agent register anywhere to hold them.

Boot is idempotent and sovereign: editing a seed file and restarting
re-puts and re-binds — every cell holds the name and follows, the same
late binding every tool has. The core touches a name or a key only while
every write of it so far is the core's own; whatever the machine or the
user amended about itself is never touched.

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
  from the disk. No cells, no hands. Spawned, it is a stepped line (§10):
  a resident answering each input on its channel until `sys_kill`.
- **Composition is content.** The core holds primitives only; compositions —
  a put-then-ref archiver, a review pipeline, an installer for foreign
  formats — are texts on the tape, written by the machine, run like anything
  else. Prototype as prose; harden into code when it deserves determinism.
- **Skills are per-agent**: a callee holds exactly what its span equips —
  isolation is design, not a hole.

## 10. Life and concurrency

**The stepped line.** The machine steps a line exactly when its named head's
fold yields a standing prefix — a live `system/` cell. This is a property
DERIVED from the tape at every look, never a register: the same tape
mounted anywhere steps the same lines, and what the texts call an *agent*
is, to the machine, nothing but this. One kind of life everywhere: the
root line differs from a spawned one only in having no creator. Birth is
the `system/` cell landing on the line — boot lays the root's (§8), a
spawn lays a callee's as birth equipment (§6) — one gesture, readable on
the tape. Death is only an act: `sys_kill` — a line's own bare gesture, or
another's by name — lets the turn in flight finish and deliver, then
lands the closing ref (the name re-binds to the newest reply) and retires
the head. A headless name cannot be stepped, so birth, life and death are
all decided by tape content plus the head table. A reply without calls
ends a TURN, never a life: between turns the line simply waits.

**Turns are per line.** Every line has its own mailbox: turns on one line
run one at a time, in arrival order — steps are too expensive for
optimistic retries, and a queue is deterministic and auditable. Different
lines step concurrently, so one slow line starves no other; per-line state
stays with its line — one line's reads never re-aim another's eye. Within
one step, tool calls fan out in parallel on their own branches and merge
in completion order; the provider's pairing discipline is restored by the
driver.

The port's law has two halves. **Acts land at the act**: words, bytes,
screen events and deliveries reach the tape the moment they exist — an act
held in process memory is an act a crash loses silently. **Turns are the
machine's**: the outside only wakes it (`wake` — aimed at one line, or a
bare sweep over every stepped line, the catch-up at the door), and the
core's own **reactive law** decides, per line, whether a turn is earned —
only by INPUT the line has not seen (`saw`, its own statement of coverage,
one eye per line): foreign words or bytes past the eye, or a fault result
it never had in view, the walk bounded at the line's birth site — below
the fork lies the creator's history, never this line's mail. The line's
own words and the machine's trace are output, not input — by authorship.
The eyes are registers beside the heads (§2), committed when a turn ENDS —
a turn a crash cut short commits nothing, so the next start replays its
input from the tape. A turn infrastructure kills — a provider out of
retries, a store refusing — commits nothing either. The machine OWES the
wake that retries unpaid mail, and the DRAIN decides it as it ends: mail
still standing — whatever turn left it, a flaky processor's empty reply
over a fresh ask or an infrastructure death — arms the line's re-wake,
backing off while the weather lasts, reset by the first drain that ends
clean; a crash loses the timers, and the boot sweep at the door pays the
same debt. Unpaid mail always holds a bound wake — the act that landed
it, the armed re-wake, or the door — so a dead hour is unconstructible:
the act's wake is consumed by the turn it earns, and the drain re-arms
before it lets go (the dead-bridge tape: one ask, one empty completion,
thirty-eight silent minutes waiting on a knock nobody owed). And ONE EXCHANGE PER TURN: a turn's mail is the
oldest unseen exchange — the contiguous run of input just past the eye,
read at the turn's start — and the eye stops just below the earliest
input past it, a later standing ask and a mid-turn arrival alike; the
wake DRAINS the line one turn per exchange, so every ask gets a turn in
which it is the newest mail — the one slot a model provably attends
(the dropped-second-ask tapes: a model deep in its work finishes around
mail it demonstrably read, wherever it sat in the window). One
exception, and it is the RATIFICATION UNIT: mail the line's own words
already stand over is one span — every unseen input below the newest
such words, judged whole in one turn. Per-exchange replay of covered
mail buys no attention (the model faces its own standing reply, not
work) and costs a completion per backlog entry while replaying stale
notices as if current (the eight-kill tape: a long working turn's
backlog of process deliveries replayed one per turn, seven bare
gestures answering seven replays — and the oldest stale "[process
done]" notice, replayed alone, read as current state and killed the
live bridge). The
interrupt carries its vector: whenever the window alone leaves the
turn's charge ambiguous — the mail buried under newer input, or a
reply already standing over it — the view states the machine's
question at the tail: which mail this turn answers, and which endings
are lawful. A protocol is stated at the point of use, never left in
standing law alone (the callee's CALL_PROTOCOL, the voice's dispatch
protocol, this vector — one canon), because a machine-scheduled turn
arriving context-blind turns every law-vs-prior gap into chat noise
or a lost ask. And SILENCE RATIFIES, NEVER
BURIES: a turn that lays no words over fresh mail commits nothing —
the mail stays unseen and returns at the next wake, so a flaky
processor's empty reply can never bury an ask; the same silence over
mail whose answer already stands above it ratifies the standing reply,
and nothing lands — no double answer, no lost ask. And FRESHNESS AT
LANDING, for the WHOLE step: a completion composed while an outside
word was landing acted on a world that is gone. An ending would answer
yesterday's word — the reader watching the machine answer what nobody
asked anymore; an ACT is worse — it would run past a standing word
that may forbid it (the countermanded-spawn tape: the user's all-caps
"spawn nothing" landed mid-completion, the machine ran the very spawn
that completion carried, and the model's announcement of it landed
above the ban, reading as defiance). Nothing of a stale step lands or
runs — no words, no calls; the step reruns over the refolded view,
which now holds the word. Only outside words stale a step: the
machine's own routed envelopes and settlements never do — the machine
does not interrupt itself. A corollary: a COVERED span is always mail
the covering reply's window actually held — a reply can no longer
stand blind over an ask it never saw. The operator holds a cancel: interrupting a line
aborts its in-flight step and the turn dies as the machine's own
lawful refusal — the trace lands as a block, the mail is consumed by
the operator's word, and the line waits for fresh input. The design
errs toward answering, never toward dropping. A start
that finds no register derives a conservative eye — the line's newest
own words — so a lost register costs at most one redundant turn, never
a lost act. Consecutive wakes collapse and a wake over a seen line is a
no-op, so there is no inbox and no backpressure: a hundred acts on the
tape are covered by however few turns catch up with them.

**Each turn delivers.** A spawned line's final reply of a turn lands on its
route's line as a quoting message — `{head: "[<name>]"}` merging the reply,
which lives once, on the line that said it — and the wake schedules the
receiver's catching-up. The reply is the turn's ENDING — what the step
loop returned — never a rescan of the line: mid-work narration is not a
reply, and a turn that died delivers nothing — its unpaid mail replays,
and the retried turn's ending delivers once. One exchange, one delivery:
a creator is never told a dead turn's last words were the line's word
(the phantom-delivery tape: the root nudged a working agent). The route
is read from the spawn site at every
delivery: omitted, the spawner's line; `none`, silence — the work stays
readable by name; a living line's name, there; a dead target — a closed
line, a CLOSING one (its act already refused every further turn) — falls
back to the root: never a lost reply, never a quote buried in a grave. A
delivery the store refuses is RE-LANDED, backing off while the store's
weather lasts, the route re-read at every try; the routing rides process
RAM — its one stated limit: a crash during store weather loses the
routing alone, the content staying readable on the line that said it. A
delivery ends a turn, never the line:
input landing on the line — a reply, `sys_out(at, to: name)`, another
spawn delivering there — earns the next turn, and the root's watchers need
no route at all: output is reading (§7).

**Code is a PROCESS.** A `#!` text opens on the peripheral as a pipe bound
to its named line: settled output lands there as the line's own blocks,
unseen input past its eye is written into its stdin (`sys_out(at, to:
name)` is the write), each settled answer to a write delivers at once, and
the FIRST settled words of a run that keeps running deliver too — the
process ANNOUNCES itself, a daemon's "ready" reaching its spawner without
a poll (a one-shot's exit outruns the announcement's grace and speaks for
the same words: one envelope per fact). A spawn that NAMED its delivery
target (`deliver: "here"` or a line's name) STREAMS: every settled chunk
delivers, one envelope per grace window pointing at the newest words —
per-frame delivery, the push channel a poller or a bridge is built on;
omitted keeps the quiet default a build wants (the tg-in tape: a poller's
frames landed silently and its spawner believed deliveries that never
came). The exit is the closing act —
`{head: "[process X done]"}` quoting the tip
when the process spoke, plain text when it did not, a fault naming the
reason when it died — and a died exit QUOTES the line's last words when
it spoke them: a bare "exit code 1" with the traceback one block below
is how graves get exhumed three times. A one-shot command and a daemon are the same open;
they differ only in when the exit fires — the machine holds no second
mechanism, and THE EXIT IS THE COMPLETION SIGNAL, never the stream's EOF
alone: a background survivor holding the inherited pipe past the exit
(the subshell of a compound `… && nohup … &` job) is detected within one
settle window, killed with the process group — one call, one lifetime —
and the ending states it, naming `sys_spawn` as the lawful daemon
gesture (the tg-in tape: a two-second command hung to the full sync
budget, and the degraded line's group-kill shot the innocent poller).
The same run, awaited, is the synchronous tool call: within the
sync budget the exit resolves the caller and the result quotes the line;
past it the run DEGRADES — named, leashed, alive — and its exit delivers
later as a message: a slow build is watched, never shot. A FRESH WORD
landing on the caller's line ends the wait the same way, at once — the
run degrades and lives on, the step returns naming the cut, and the next
view answers the newest word: responsiveness is bounded by input, never
by the sync budget. The flood budget
bounds what one process may land; past it the machine kills it, and a
condemned run lands nothing further — the kill is the boundary. Processes
alone need a register: the run table (§2) holds every run still owing its
exit's delivery, each name to its call site, cleared only once the
delivery is ON the tape; a restart re-opens what remains (`resume`) and
the feed replays unseen stdin from the tape itself — at least once, never
a lost reply, and a crash between delivery and clearing costs one
redundant delivery. Stepped lines need no such table: their debt is unseen
input past their eye, and the next start's wake sweep replays it from the
tape.

**Closing is structural; liveness is readable.** A line ends by the closing
signature — the newest ref binding its name, authored by the name itself:
a process's at its exit, a stepped line's at `sys_kill`, an ended call
line's at the port. Content outlives state — the register file holds only
the living, and the name keeps meeting the finished work. `sys_read`
states liveness at every look — stepped, live, or closed — because the
closing ref is the tip's child, invisible to a backward walk, and a reader
told "done" only once can misread it once and then wait forever. Naming
reads the caller's intent and never faults: only a LIVING line's name is
untouchable — it is qualified with the site, and the ack states the name
that stands AND its cause, the living holder (silently renamed, the
spawner believes the old line dead and stacks a second run against the
first's port and state — the twin-bridge tape: a mis-parsing bridge kept
its port, the fresh spawn qualified without a word, died on "Address
already in use", and the model explained the corpse with PID-namespace
fiction) — while a closed line's durable name re-binds: the respawn is
the name's next incarnation, the same law every ref lives by. A process
birth also states its OPENING in the peripheral's own words (`Pipe.how`,
the one spelling the died fault quotes): "no args arrived" is read at
the spawn, never first learned from the corpse (the argless-spawn tape:
three identical spawns, each omitting args, each learning it only from
exit 2).

**The proof covenant.** `sys_spawn` may hand the callee its finish line —
`proof`: an address the machine ITSELF runs at the line's closing. "Done"
is a claim, and the claim's check belongs to the moment it is made — the
closing, never the birth — so the covenant's one home is the birth
certificate (the spawn call's own args), read back at the death. The proof
is an ordinary spawn of the declared address; its verdict lands on the
same route as the ending. A proof that cannot run delivers its ABSENCE as
a statement naming what the claim is now worth — the line's work stands
UNCHECKED, and the reader decides what unchecked work is worth believing:
work "verified" by nothing failing is the state this covenant exists to
kill.

Quiescence (`settled`) is when no process still owes its exit and every
mailbox is drained;
the operator's reset takes the world only there, and a rewound world owes
no deliveries.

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
is pure logic over ports, walled inside along its tiers — the substrate
(block, tape, ports, budgets), the interpretation readers (image), the
ACI ([aci.md](aci.md)): the codec between tape-state and model dialogue
(the window and the eye, the charitable readers, the spoken protocol,
the systool vocabulary), and the mechanics (machine, systools, spawn,
runs, delivery, genesis); adapters fill the ports on
Node (an OpenRouter driver, the shell peripheral, JSONL storage, blob store,
register store, the environment file, the scheduler behind the core's
time-shaped debts, the operator's reset). A port process exposes the tape over
WebSocket/HTTP; an Expo client composes screens, renders surfaces, carries
voice calls, and offers the tape view with per-block reset. The offline
smokes are the executable spec: the machine run against a scripted model,
every reform pinned as an assertion. One duplication is kept deliberately
and paid at every rename: the systool semantics are stated three times —
the genesis cells (machine-facing), the table in §6 (intent), the seed law
(the machine's own summary); the NAME lists are pinned equal by a witness,
the prose is three hands by design.

## 14. Open questions

1. **Authority of grants.** Systool cells are handed by granting; a callee
   holding `sys_set` can grant itself more. Withholding cells confines, but a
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
   boundary or not at all. The entry is decided: the environment file beside
   the tape (`secrets.env`), grown at runtime by `sys_set("secret/<NAME>")` —
   the value moves off the record before the call block lands, stands as
   `$NAME` in every call's and process's environment, and redacts by window
   wherever it later appears. The mark COUNTS the chars it scrubbed: a mark
   that only said "redacted" was readable as absence, and a stateless reader
   whose own recorded args wore it concluded it had passed a placeholder and
   asked the user to paste the secret again (the re-paste tape) — a secret
   is never verifiable by sight, so every mark must be evidence and the
   proof is use. What remains open: encryption at rest for the
   file and the blobs, expiry, and whether a value the operator pasted
   BEFORE registration can ever be rewritten out of history (today it
   cannot — the tape is eternal, and rotation is the honest cure).
7. **Bounding a step.** Budgets and faults exist (steps, depth,
   processes, stepped lines, the sync, flood and re-wake budgets); cost
   metering is open — the mechanism belongs to the hardware.
