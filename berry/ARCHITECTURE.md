# Berry architecture

This file is the implementation contract. Code renders these laws; a
behavioral change starts here or it does not enter the core.

The whole machine is one formula:

```text
Machine = Memory × head × fold × Model × World
```

`Memory` is the append-only, content-addressed record with `append` and
`get`. `head` is one durable address, the only selected state outside the
record. `fold` is the deterministic function that derives every register,
open slot, live frame, and the compiled context from the record below
`head`; it reads no clock, no storage order, and no provider state. `Model`
is the port that returns the next instruction from a compiled context;
`World` is the port that answers a chosen instruction's effect and delivers
words from outside. Model and World are the only two sources of facts the
record cannot derive, so every Model or World result the fold reads is
appended before it is read, and nothing else is needed: equal `head` is
equal computation state, and power-on revives the whole machine from `head`
alone. The model holds two handles on this machine, appending a fact and
asking the World, and never writes `head`; `store | load | call`
is the fold's vocabulary of fact kinds, the tool table of `tag` is the
World's open alphabet, and nothing stands below this formula but the
transition relation it denotes.

## 1. Native vocabulary

Berry is a language machine. Runtime names describe Berry's own objects:
`Memory`, `Processor`, `Machine`, `World`, `Tool`, `Address`, `Block`, `Blob`,
`head`, `base`, `tag`, and `frame`. External implementation analogies
belong in `research/`, never in runtime names or contracts.

## 2. Address

An `Address` is `sha256:<64 lowercase hex>`. Identity is derived, never
accepted from a Block author. Block bytes and Blob bytes have distinct
domain prefixes, so equal bytes in the two domains cannot share identity.

## 3. Canonical value

`CanonicalCodec` is the only JSON codec that participates in identity.
Object keys sort by Unicode code point and strings contain Unicode scalar
values. The numeric domain is finite IEEE-754 binary64, spelled as its exact
decimal value without exponent, trailing fractional zeroes, or negative zero.
Unsupported values, alternate spellings, and non-canonical input are refused;
decode re-encodes and requires byte equality.

## 4. Block

A `Block` is an immutable envelope:

```text
Block = Address × Parents × Body × Provenance
```

`BlockDraft` derives every semantic reference in `Body` into `Parents`.
`BlockCodec` alone maps the envelope to canonical bytes and verifies that
the bytes derive the claimed address. A block is never edited. While its
complete epoch is active or retained it never disappears; a later fact is
another block that refers to what it supersedes. Expiring a whole sealed epoch
changes availability, never the identity or bytes of an individual Block.

`Provenance` is the appender's own statement and is verified by nothing but
the one writer: inside one installation the Processor alone appends with
provenance `processor`, so a frame entry's authenticity rests on that single
writer and on content-derived identity; across the peer boundary a word
carries a signature instead. `Body` records only the event's own information.
It never repeats a snapshot
of execution state. In particular `input`, `output`, and `result` contain no
`tag`, `base`, or `frame` fields: those values are functions of the standing
primary lineage, so storing them again would create a second, fallible account
of the same fact.

## 5. Memory

`Memory` is the partial function `sigma_E : Address ⇀ (Block | Blob)` over one
complete epoch namespace. Its irreducible Block algebra is `append(draft)`
and `get(address)`; Blobs have the same domain-separated operations
`appendBlob(bytes)` and `getBlob(address)`. `contains` and `inspect` are
verified observations of that same partial function, never competing indexes.
Physical bytes cross only the two-operation `ByteStorage` port, whose write
names the entry's domain so a medium can frame the bytes without hashing
twice. Every observation re-derives identity. Every Block append requires all referenced
entries to stand. Repeating the same append is idempotent; different bytes at
one address are impossible. Memory is therefore a set of facts, not a sequence
of events: two identical transitions from one head are one Block. The primary
line — the chain of leads — is the sequence: identical words after the head has
moved are distinct Blocks, and two words never share one head: each append
moves the head the next one leads from.

An installation may contain several complete immutable epochs, but exactly
one is active. Inside an active or retained epoch every standing closure is
complete and append-only; no missing-parent, promisor, tombstone, graft, or
cross-epoch fallback semantics enter `Memory`. Equal immutable values may
stand independently in several physical epoch namespaces with the same
Address. Identity is permanent; availability is guaranteed only by the
lifetime policy of an epoch that actually stores the complete value.

Memory accepts resolved `BlockDraft` values and returns derived identities. It
never parses a language instruction, resolves a designation, selects a
lineage, or constructs an instruction result. Conversely, Processor never
encodes or hashes a Block or reaches `ByteStorage`; it commits Blocks through
`append`, reads Blocks through `get`, reaches Blobs only through `Payload`,
and derives structure through the graph algebra.

`Graph` is the structural algebra over that partial function and never
enumerates storage. `parents` is the local edge observation; `reachable` is
path existence; `closure(roots)` is the finite down-set of the roots in
parent-before-child order; `difference(heads, bases)` is
`closure(heads) \\ closure(bases)`; `tips` returns the maximal supplied
addresses; and `meet(a,b)` returns the maximal common ancestors. Only
domain-separated `APPEND`, `GET`, and hashing are irreducible; the Block and
Blob methods are their two typed realizations. Closure is repeated `parents`,
fork is two Block appends from one ancestor, and a merge-node is one Block
append with several references. A least-upper-bound `join` is a query only
when such an existing descendant is supplied by a larger view; the
backwards-addressed store cannot discover descendants without an external
index. Waiting for an unfinished computation is execution scheduling, not a
Memory operation.

Minimality here is semantic, not the transitive reduction of an untyped DAG.
Each direct parent is an authenticated local statement of a Body role, even
when another path reaches the same address. There are no nominal fork, join,
merge, return, payload, tree, or sequence vertices or edge kinds. A closed call
needs exactly two ordinary Blocks at launch: the frame entry is the child's
initial head and the receipt is the caller's head; one Block cannot name both
register states because a head derives one computation space.
The eventual return is the ordinary result append whose only parents are the
prior parent head and child head; frame identity derives from the latter. No
copied frame edge or additional join vertex is created.

The parent vector is the sole stored edge relation. Body addresses and explicit
lineage leads are folded into it once by first-occurrence uniqueness; two roles
that name the same address do not mint parallel edges. The five Body variants
are the five durable observation shapes: inert structured `data`, opaque
`bytes`, outside `input`, model or Processor `output`, and an answering
`result`. Moving one of those distinctions into an untyped JSON manifest would
only hide the discriminator and weaken canonical validation; it would not
remove a graph operation.

The irreducible operational vocabulary is one word per boundary: Memory
`append/get`; Graph `closure`; closed-graph exchange `export/import`; external
I/O `read/write`; model view `load/compile`. Typed variants and finite folds
may implement those atoms but do not introduce synonyms for them.

`Bundle` is the deterministic byte form of one non-empty rooted graph closure
and is the unit of closed-graph exchange between Machines. It is transport,
not a runtime namespace and not a Block. `export(memory, roots)` derives its
closure and `import(memory)` admits that closure parent-first and yields the
same root addresses. `encode` and `decode` are only the canonical byte codec
between those exchange operations, never alternate graph verbs. The empty
down-set remains a lawful internal graph query but has no exchange
representation. Its bytes are a pragma, the roots as multihashes, then every
entry as THE FRAME — `u32 length ‖ u32 crc32 ‖ u8 domain ‖ u8 encoding ‖
multihash ‖ body` — the one byte form an entry has wherever it travels or
rests: a bundle on the wire, a segment of the record on disk, an archive. The
CRC catches a torn or garbage tail; the multihash names the entry so an index
is rebuilt from headers alone and a later hash is a rewrite, not a retrofit;
the encoding byte lets a body rest compressed while the reader still answers
the exact canonical bytes. A bundle frame rests raw: it carries no dictionary.
`Payload` chunks large byte values inside that same memory and commits its
descriptor Block only after its Blobs stand.
The frozen `bytes.chunks[].leaf` envelope field is an edge-role name whose
target is a Blob; it does not define a `Leaf` value or memory domain.

An external file is not a fifth memory primitive. The filesystem port exposes
only a finite tree of labelled byte streams with declared media types.
`FileGraph` is the one normalization seam: a file becomes one `Payload`, a
directory becomes one nested `Tree`, and each path segment becomes exactly one
Tree label. Empty files and empty directories therefore have canonical graph
forms without path strings or addresses hidden in JSON. `FileGraph.read`
normalizes the external value into Memory and `FileGraph.write` derives the
external value from a standing `Payload | Tree`; writing those bytes through
the port changes no graph fact.
The host `FileSystem` adapter is graph-blind: it cannot append a Block or Blob.
Fresh seed read, browser upload, declared Computer file output, and the
workspace file Tools all use this same seam. A restored installation never
rescans seed or workspace; external state enters Memory only through an
explicit ingress, so reopening one head cannot change its closure.

`Tree` is the canonical finite map from one non-empty string label to one
typed block reference. It is an arrangement of a `data` Block, not another
primitive: its first part is `{ tree: [label...] }`, with labels in code-point
order, and every following part is the corresponding `block` part at the same
index. Positions are derived and therefore never stored. An address never
appears as JSON inside a Tree. Labels are non-empty and unique, every label has
exactly one part, aliases may name the same Address, and the empty Tree has one
canonical form. A Tree names one level only. A target that is itself a Tree
supplies nesting; a path is a derived list of labels relative to an explicit
root, never a global name.

`Sequence` is the canonical finite function `s : [0,n) -> Address` whose values
are typed block references. It is likewise an arrangement of one `data` Block,
not a Memory primitive: its first part is exactly `{ sequence: true }` and every
following part is one `block` value in extensional order. Zero-based positions
and length are derived and never stored; repeated Addresses are meaningful,
parent edges retain first-occurrence order, and the empty Sequence has one
canonical form. Sequence is a static graph value, never a second spelling of
primary lineage, call-slot order, or Payload chunking.

## 6. Complete execution state

The complete volatile state of one computation space is exactly:

```text
Registers = { head, base, tag, frame? }
```

- `head` names the newest committed block
- `base` is the context-window cursor on the primary-parent lineage of `head`
- `tag` names the computation lineage and the block that links its system,
  namespace, tool table, model identity, optional capabilities declaration,
  and optional startup argument
- `frame` names the frame entry of the closed call whose continuation is
  running
- absent `frame` means the top level

There is no separate activation object, instruction cursor, or hidden
continuation state. Only `head` is an independently selected durable register.
A head is the sufficient durable name of a computation space: Processor
derives `base`, `tag`, and `frame` by one deterministic fold over its primary
lineage. The fold reads the record alone: a frame entry is authenticated from
its own bytes and parents against the caller's recorded call — its slot, its
canonical arguments, its typed parents — never through a compiled window, so
the registers are a function of `head` and Memory under no window policy at
all. No event Block stores a register snapshot, and no caller may supply
one. The fold is the register semantics:

```text
origin                         -> head = base = tag = origin, frame = none
first declaration d            -> head = base = tag = d,      frame = none
later declaration d            -> head = tag = d, preserve base, frame = none
ordinary input/output/result e -> preserve base/tag/frame, head = e
frame entry f for call c        -> head = frame = f, preserve tag,
                                   base = select(c.base)
```

No instruction moves a register: base stands where the line or the frame set
it, and the window is the compiler's fold over it.

The frame entry is not a root of the whole DAG: it has the caller lineage and
the call request among its dependencies. It is the entry vertex of the child
primary lineage. At launch `head = frame = f`; later `head` advances while
`frame = f` remains the stable identity of that computation space. Its sole
content atom is `{fork: at}`: the slot number is irreducible, while the caller
output is already its second parent and the call arguments remain there once.

The one empty parentless data Block is the origin; no non-empty or parented
data Block can start a computation. A declaration is the data Block
that follows an origin or an already derived computation line and carries the
configuration roles required by Machine; the fold admits it by exact leading
shape — its first part is the record naming `namespace` as a typed parent — and any
other `data` Block on the primary line is an invalid register file. Stored
data remains off the primary line and cannot masquerade as a state transition. `select("head")`
is the frame entry itself, `select("base")` is the caller's derived base, and an
explicit selection is its projection onto the frame-entry lineage. A return is an
ordinary result on the caller's current line; consequently a late return can
advance only `head` and can never restore the base, tag, or frame that existed
when the child was launched.

Processor owns the selected primary head through one `HeadPort`; the port is
the persistence boundary of that register, not a second owner. During a
recorded fork the same Processor also advances the finite set of child heads it
is awaiting. Those live selections are scheduling state only. The durable
continuation of an unreturned frame is its receipt-reachable entry; after a
torn lifetime Processor retries that frame from the entry. Intermediate child
Blocks outside the durable root closure have no continuation authority and are
never recovered by enumerating storage. This is deliberately at-least-once
across a torn lifetime: exact recovery of an orphan branch tip would require a
second durable root, a mutable reverse index, or checkpoint Blocks. An input
committed while a frame is open preserves that frame and base.

## 7. Context

`ContextCompiler` is the one view from registers and Memory to a model
context. At the top, `tag` has a typed `system` edge; a child system is
the visible block named by its `call.system`. `base` moves
only the aperture, never memory. Designations shown to the model come from
one finite `Resolver`. It contains the address spellings and the root
namespace Tree's exact label bindings; an operand is valid only when that
resolver maps it uniquely. It is derived during compilation, not stored in
Memory and not part of the register file. The operand boundary accepts an
exact visible label, the shown `#` address spelling, or a full canonical
address. THE DECORATED LABEL is its one reading of punctuation: `#label`
and `./label` name what a bound `label` names, because the mark is the
model's own prior for a reference, while an explicitly bound `#label` wins
as written, an occupied designation stays unresolved, and no other alias is
manufactured.
One narrow charitable reader reverses the compiler's own projection: prose
containing exactly one visible address token, such as a payload stub copied
whole, denotes that address at an operand boundary. JSON-shaped strings and
prose containing two address tokens denote nothing. This grants no alias and
does not normalize punctuation; it only recovers the one capability the
machine itself printed beside explanatory words. Valid address grammar always
denotes an address and cannot be shadowed by a label. The lexical address-token
grammar is owned once by `Resolver` and is shared by projection,
recorded-reference recovery, and that charitable reader; a longer hex run can
never be accepted through its twelve-character prefix. Address rendering
always returns the one local `#` spelling. Before
commit, every accepted instruction operand is replaced by that spelling, so
surface designations never enter durable identity.

The exact words `head`, `base`, `tag`, and `frame` are reserved register
designations at address-operand positions. Processor samples them from the
cycle being compiled and records only the concrete visible address. They do
not enter `Resolver`: the same words in prose or inert JSON create no edge,
and an absent `frame` resolves nothing. `call.base` retains its two control
selectors: `"head"` opens the child at the committed call and `"base"` shares
the caller aperture; those selectors are not address aliases.

Every computation frame has its selected system and at most one invocation
argument. Machine startup records the root argument as an immutable data Block
named by the typed `tag.argument` edge; a child's argument is the value
recorded as `call.argument`. The argument remains owned by that immutable data
or call Block, enters the same finite Resolver, and renders exactly once in the
stable system projection. It is never an `input` Block. The chat-wire dialect
also presents that same immutable value as the initial user turn: this is a
model-legibility projection, not another argument, state channel, or Memory
event. Both renderings carry the same owner Address and bytes. Operator inputs
remain ordinary later messages and have no part in argument derivation.

An MMI system or message carries its owning `Address` as an envelope field,
never inside its content. `chat-wire.ts` alone renders that field as the leading
`[#local]` column required by a text model. A model response contains words and
tool calls only; the machine assigns the output block and therefore owns its
column. The durable output preserves those atoms in their emitted order. It may
additionally hold provider-neutral token `usage` and the provider's opaque
continuation. Neither is rendered as words:
the dialect replays the continuation to the wire on the window's last
assistant message alone, so a reasoning model continues its own protocol
instead of reconstructing it every step. Usage is inert accounting and never
derives execution.

The system projection includes `tag`, `frame` when present, `base`, the
namespace and tool-table addresses, and the namespace Tree's stable label
bindings. The namespace projection states only each value's structural kind
or declared media type and size. When present, the invocation argument follows
the complete stable projection at the end, separated by one `---` line. The
namespace projection never lists consumers such as an
instruction or outside Tool: each consumer independently checks whether the
resolved value inhabits its required domain. The projection adds no
capability. It does not decide which system matches an operator's
meaning; that semantic selection remains the Model transition.
Composition records presentation capability only when the application really
attaches Berry's server. Its `presentation.machineServer` fact states that the
same server presents immutable addressed values and live loopback process
views; it is assembly data, not a URL, authority, instruction, or second
presentation mechanism. A non-server task composition makes no such claim.
The rendered bindings and resolvable bindings are the same table. It never
repeats `head`: the newest visible Block already names
it, and placing a per-commit value before the history would destroy the
useful model-cache prefix. Moving `base` begins a new window and therefore
a new cache epoch by construction.

An instruction result renders values according to the operation that exposed
them. A bare `load(x)` reads the value named by `x`: an ordinary Block names
itself, while a result Block names its carried typed values recursively. Thus
loading an instruction receipt reaches the value it returned without asking a
model to peel transport envelopes. `load(x, offset)` deliberately reads the
exact named Block's bounded representation instead. Its result is a typed
continuation: the first carried Block is the source and the status names
`offset` — the 1-based line the page began at — with `lines`, `total` and
`next`, the line the next page starts at. THE LINE COORDINATE: `load` takes
the coordinate a preview, `grep -n` and every reader on the market speaks; a
page holds whole lines up to `limit` within the machine window in characters
and cuts inside a line only when that one line exceeds the window, and then
`next` carries `column`, the character within the line the next page starts
at, so every character stays reachable. The record's quote still slices in
characters: `Quote.lineOf` and `Quote.indexOf` are the one bridge, so a page,
a zipper cut and a folded stub name one place for one character.
Applying a later offset to that page receipt normalizes to the
source, so a transport receipt cannot accidentally become the document being
paged. `store` returns only root names and never
implicitly reads arbitrary stored content; when a returned root is a Tree, its
finite label-to-address table is part of that name and is rendered immediately.
Those bindings already enter `Resolver`, so withholding the table until a
second `load` would make usable capabilities invisible and violate the one
rendered/resolvable table.

An outside result may likewise name its trailing typed values with one ordered
`bindings` declaration. The declaration contains labels only; its following
`block` parts contain the values in the same order. It is admitted only when
the suffix has exact cardinality, every label is non-empty and unique, and
every value is a typed edge. Thus a workspace path returned by `read_file` or a
declared Computer file envelope becomes an ordinary finite Resolver
designation without putting an Address in JSON or creating a global filename
table. Competing bindings of one label are ambiguous and therefore resolve to
nothing. A Markdown link target is an address use: when it is one exact visible
designation, the committed output records that value as a typed parent just as
an explicit address spelling does. Arbitrary prose and unresolved links grant
no edge.
Resolver never manufactures relative-path spellings. A Markdown target grants
an edge only when that exact target is already one visible designation; path
punctuation is data and never creates a filesystem lookup.

Projection is truthful about standing names. An address-shaped token in any
rendered text — prose, json, tool arguments — that the owning record's
parents prove or the current window resolves renders as its canonical
spelling; only a token denoting nothing visible is defused to `address-like`
prose. Thus a dangling spelling cannot masquerade as an address, while the
projection never corrupts a truthful one: an address embedded in stored
content records no edge, but its spelling survives for the model to reuse.

Every Tool definition's JSON Schema is the single executable grammar for its
arguments. Before an output enters Memory, Processor recursively normalizes
the model's values toward that schema and then validates the normalized value
against the same schema. An already inhabiting value always wins unchanged.
Otherwise the conversion is structural and deterministic: scalar JSON values
convert among string, finite number/integer, boolean and null spellings;
structured values become strings through `CanonicalCodec`; a scalar lifts to
an array and its items normalize recursively; a JSON-encoded array or object
opens into that structure; object properties normalize recursively; and a
scalar may inhabit a single-property object. No Tool owns a second conversion
table, and the canonical normalized arguments — never the provider's accidental
wire spelling — enter Block identity. A value from which the schema cannot
derive its required information remains a slot fault rather than being guessed.
Every schema keyword used by the standing instruction table is executable;
in particular string `minLength` and `maxLength` count Unicode scalar values,
just as array bounds and numeric bounds constrain their own domains.

One degraded provider shape needs no Tool-specific parser: when an otherwise
lawful array-valued property has swallowed later sibling values, Processor
derives every schema-valid redistribution into still-absent sibling properties.
The exact array reading is tried first and therefore wins whenever its complete
semantic checks succeed. Only after it fails may one derived candidate win the
same checks. Thus a real vector, including numeric labels, remains a vector, while a
packed vector whose tail matches later sibling properties is unpacked into
them. Property names and target types come only from the published schema;
there is no recorded positional form or per-Tool repair signature.

After normalization, every outside-tool Json parameter has one reference law
independent of its field name: a whole string in explicit Address syntax is a
reference; any other Json value remains itself. Processor alone resolves those references
against the current finite window before dispatch. A written but invisible or
ambiguous Address is that slot's fault and is never demoted to text; recording
retains every independently visible sibling reference, so the bad operand
cannot abort the output commit or erase another slot. The outside request
carries only the finite relation between address spellings actually present in
that call and their resolved Blocks, never Resolver or the window's complete
designation table. Resolution applies the one scalar value projection: a
result receipt carrying exactly one typed value denotes that value
recursively, so a copied receipt spelling cannot bind the transport envelope;
a plural or empty receipt denotes itself. The receiving Tool then checks
whether each referenced Block inhabits the domain required by that parameter;
resolution does not make an image executable or a Tree writable as one file.

The same value projection governs a scalar `block` part of `store`: an
ordinary Block denotes itself and a result Block with exactly one carried
typed value denotes that value recursively. The receipt address and returned
address remain two ordinary addresses in the one domain; only the operand
position asks for the transported value. A plural result cannot inhabit one
scalar block part and is refused rather than guessed. Consequently copying a
message's address column into a checkpoint cannot accidentally bind the
transport envelope instead of the value it introduced.

A content part is one of four: `text` and `json` are words the content
carries itself; `block` is a typed edge to a value the record holds; `quote`
is a typed edge whose projections render the value's text in place (Nelson's
transclusion), optionally sliced by `offset` and `end` in characters. The
record carries addresses; the projections carry content. An observation
longer than the inline bound (`INLINE_BYTES`, `BERRY_INLINE_LIMIT`) — a
command's stream, a process frame, a fetched page — rests once as an
addressed text value and the result that reports it quotes it; a `load` page
is a quote of its source with the page's bounds, never a second copy of the
characters. The compiler renders a quote as `[address] text`, so the text the
model reads and the address it can name are one line, and every quote is a
carried typed value: the address is visible, `write_file {from}` places it,
`load` pages it. One reading (`Quote.text`) answers what a value's text is —
a text payload's characters, any other payload's descriptor, a record's
canonical notation, an output's words and calls — so a page and a quote of
one value can never disagree by a character. The compiler's zipper cuts a
message at the page bound and states the continuation of the part it cut:
inside a quote, the quoted source at the offset the window reached;
elsewhere, the owning Block from its start.

There is one `Address` domain, not separate event and value address kinds.
For the primary-parent lineage `L(head)`, write `x <= y` when `x` is in the
graph closure of `y`. The lineage projection is
`pi_L(x) = min { v in L(head) | x <= v }`: the first Block through which
`x` entered that trajectory. It is identity on lineage Blocks, idempotent,
and stable when the lineage grows. A visible instruction operand is already
in the retained closure, so an operation that needs a lineage position uses
this projection rather than imposing another address type.

The window is bounded. Old visible Blocks may fall outside it, but remain
reachable by a shown address. The stable invocation argument is pinned in the
system projection across a cut. When a result expands a loaded block, that
block's direct typed references enter the same finite address table; visible
words and usable capabilities therefore cannot disagree. Compilation is pure
and executes nothing. When one Block's projection is zipped, the suffix names
that Block's exact visible address and the scalar `load` form that reads its
canonical body from offset zero; a URL or other datum inside the Block never
becomes a substitute address.

Namespace routines are inert Blocks with two valid compositions. `load`
reveals a routine as ordinary guidance in the current frame without changing
its system or registers. A recorded `call` instead selects the routine as the
system of a closed child and records its visible address as `call.system`.
Choosing open or closed composition is root-system policy, never Processor
instruction semantics; that policy may map an operator task to a semantically
matching namespace routine without requiring the operator to repeat its
filename. A closed composition is a lawful dependency boundary when its
argument is complete and its final value is sufficient for every caller
dependency;
the child's intermediate trace is then not caller state. It isolates language
context, never outside mutable effects. Loading does not grant system authority,
and system authority is not required to use visible routine text in the open
form.
Open composition is causal: a routine can guide only a later completion that
has observed its `load` result. The load and the first outside act governed by
that text cannot share one call bundle; bundling them would make the act
independent of the teaching it claims to follow.

An external Agent Skill has one portable Berry value: the closed directory
Tree rooted at its `SKILL.md`. Host discovery paths, interactive installers,
frontmatter extensions, hooks, and capability declarations are outside
conventions, not part of Memory or grants of authority. `FileGraph.read`
admits the Tree and ordinary `load` uses its inert guidance. Durable
installation is a distinct operator namespace binding — the installation act,
`POST /install { label, tree }`: the seed directory outside the machine gains
the Tree as files under that label, and the running machine reseeds to the
grown namespace as one fresh declaration on the standing line, the very
reconciliation power-on performs. Because the current
model door exposes no namespace-binding act, a routine must not call a
workspace copy or an admitted but unbound Tree installed; it returns the Tree
and proposes the label. Copying a selected
source directory to another conventional workspace path changes neither its
value nor that namespace fact and is not an installation step. This compatibility
profile adds no package manager, routine type, or Processor instruction: the
act is the operator's door over the seed, and the bound label reads like every
namespace entry.

The same law governs every call bundle, with THE RESOURCE ORDER: a tool
declares the shared mutable resource its acts land on — the mutual-exclusion
resource of the OS canon, the partition key of a log — and sibling slots on
one resource run in the order written, each starting when the one before
it has answered — the prior every model brings to a bundle — so a write
and its read, an edit and its verification, or a stop and its replacement
launch may share one completion in that order. Slots that name no resource
and closed calls start at once and land by arrival; slot order identifies
them and is no effect sequence among them. No scheduler inference beyond
the declared resource is introduced (twelve lines of prose once forbade the
write beside its reader).

THE STANDING CALL: a `call` whose system, base and argument, as recorded,
equal those of a live frame on the same caller line answers that frame's
receipt again instead of forking a twin — a receipt is the launch, and a
live model relaunched over its own standing receipts. A child frame runs
under the run's step budget (`steps` in the resource contract, BERRY_BUDGET),
never a budget of its own: a per-call `steps` operand once let a seed
sentence kill four children at three cycles and nine at six, and the
operator retired it; the wall's word states its numbers when it stands. THE
RETURN CYCLE: when the wall stands, its word — the watchdog fact — is appended to
the frame's line and one tool-less cycle runs from it; a call-free output
there is the frame's return, its words the deliverable, and an output that
calls anyway is refused slot by slot (`no tool answers this output: the wall
stood and these words return as the frame's head`) and the wall stands again
as the terminal — the market's forced final answer (smolagents'
provide_final_answer after max_steps, OpenHands' summarizing turn). A
tool-less Nth cycle once refused nine children's calls on the last cycle,
one of them the report written into a `store`; the watchdog return carries
the child's last model words, read past the refused slots. THE FRAME LEDGER:
the children a frame called stand in its window by the record — `frames N
called · returned (heads) · exhausted (heads) · in flight (frames)` — and,
with children in flight, the wait: `each return lands on this line as a
result and wakes this frame; a call-free output waits for it` (a parent once
polled its own receipts for forty cycles, reading each `{"ok":true}` as a
return); the call receipt says the same at the fork (`frame F called — in
flight until its return lands …`). THE FRAME IS A FUTURE: `load` of a frame
entry reads the frame's value — in flight, the receipt states the flight
and the wait and carries no block to chase; returned, the returned head
reads as any value does, paged too — so a parent never keeps that ledger in
its own words. THE STATE RIDES THE TAIL: the ledger and THE LIVE LINE (the
sessions the record says are alive, by name and command, derived by the one
predicate power-on revival reads — `sessionLedger`) are stated on the
newest message of the window, never in the system prefix: the prefix is
what the provider's cache keeps, and a cycle gauge in the register line once
cost every child every cached token — 1 % cache hits against the root's
66 % on one tape, 2.6 million uncached input tokens.

Planning, wherever taught, states semantic progress, not another execution
format. From the operator request and standing evidence it derives the smallest
current finite obligation graph: stable obligation identities, their true
prerequisite relation, acceptance predicates and the deliverable completion
predicate. New evidence may append a new finite derivation when it reveals
later structure; the final width and depth need not be known at launch. The
ready frontier, in-flight set and termination are recomputed from retained
receipts, returns and acceptance evidence, and the cardinality of that frontier
determines the next call fan-out. Names preserve identity; order is retained
only when it is extensional to the request or its dependency relation.
No routine introduces scheduler state, a privileged work record, or
another transition mechanism. Task-status facts and join nodes are likewise
derived, not stored as competing execution state.

Planning composes the existing language mechanisms instead of absorbing them.
A workflow routine library is one inert namespace Tree: its shared contract
states the derived obligation algebra and each leaf gives a concrete finite
instruction composition for one graph shape. Loading and composing those
Blocks is ordinary routine selection; the library is not a runtime module,
scheduler, or second instruction language.
A ready obligation enters a closed routine only when it forms the complete
dependency boundary already defined above. When settled history crowds the
window, planning selects the ordinary graph-closed checkpoint and
checkpoint discipline; the checkpoint representation remains
defined once by the language and its compact teaching. A planning teaching
may give a concrete instruction sequence and a task-shaped index convention;
those are compositions of the three instructions, not alternative semantics for
them. Neither choice creates planning state outside Memory.

Verified work states convergence as an acceptance relation over one
standing complete candidate. A rejection yields a concrete unsatisfied
condition, and only evidence for that condition justifies the next minimal
transformation. The candidate remains available across failed experiments;
this discipline neither invents another state owner nor privileges one Tool.
Both disciplines live in the root system teaching; a dedicated routine may
restate them for a narrower task shape but never with different semantics.

## 8. Processor cycle

Processor is one reentrant execution system over Memory, not another store:

```text
Space(head) = derive Registers
Processor(Space) = ContextCompiler + Model transition + interpretation
```

Its source is split into three internal components, not three runtime
primitives:
`Processor` owns the selected `HeadPort` and one-cycle graph transition,
`Loop` schedules primary and forked spaces through that transition, and
`Dispatcher` reduces one recorded call bundle to its deterministic successor.
Loop has no head port; Dispatcher has neither a head nor a Model port. The
public execution boundary remains `Processor`. Only Loop invokes fork,
slot service, landing, and watchdog transitions; they are internal facets of the
one execution path, never public `join` or `exhaust` operations. A public
one-cycle step may leave a recorded request standing, but cannot serve it;
resuming execution services that request through Loop.

Each selected head names graph addresses, `ContextCompiler` projects the
derived registers' bounded view, Model supplies the non-deterministic
transition, and interpretation reduces the accepted response to further
immutable appends. No Processor state can make a graph fact true. Concurrent
child cycles share the Processor's mechanism and Model port; each cycle
consumes one selected head and produces its successor.

Processor derives one `Graph` from its supplied `Memory` and shares that same
algebra with `ContextCompiler` and every `Lineage` view. `Lineage` is the sole
owner of the ordered primary-parent walk: it derives a finite path and owns no
state beyond that immutable view. Structural questions stay expressed in the
algebra: `store` returns `Graph.tips` of the values it appended, window landing
is `Lineage.project`, and a forward load is `Lineage.stretch`. Processor may
inspect a Block's finite local edge list, but it never reimplements closure,
reachability, difference, maximality, or common-ancestor traversal.

One cycle is:

```text
compile → Model.respond → schema normalize/validate → append output → interpret calls → commit
```

Exactly one accepted model response belongs to one cycle. The output is
committed before an instruction or external tool is serviced. If input
supersedes the cycle while the model is running, the completion is
discarded and cannot commit against the new head. Supersession is cancellation,
not a Processor fault, and cannot append a trap to the newer head.

The compiled window is a cache over the record, and CompactPolicy is its
eviction: result pages older than the standing fold budget render as address
stubs — a projection change, never a memory change — and `load` returns any
folded page whole. Manual overlays lost to automatic paging (Atlas): the
machine folds by threshold, the model never learns to trim itself; the model
has no cut of its own — its checkpoint is a value it stores, never a register
it moves. The model's own
words and the world's words never fold, and the newest result stays whole.
The same eviction governs pixels: a carried image is budgeted at its wire
weight (base64 characters), newest backwards, under its own standing budget;
past it the payload part leaves the projection and its stub is spoken inside
the owning message's carried text, so the projection states what left the
view. The newest image always rides whole, and a fresh `load` returns
any folded image. A glance is therefore a bounded projection by law — the
carried window cannot grow past provider byte caps, and perception decays
from the view while the record keeps every pixel by its address.
Every eviction states itself: whole records trimmed off the window's edge by
the size bound are named by one cut statement on the first surviving message
— the prefix before it already changed when the window slid, so the statement
costs no extra cache epoch. Labels of departed records leave the window with
them; the statement says the road back (re-read by address, or re-admit
through the source). A base move is the model's own act and needs no
statement.

Before that commit, every call argument is normalized by its one published
schema; then a valid designation in a language-instruction operand is recorded
in its canonical visible address spelling and as a typed parent.
Output words are never rewritten. The durable instruction therefore
replays from its own bytes and parents without a hidden name environment.
Dispatch decodes the Block observed back from Memory, not the transient object
that preceded append. This is the canonicalization boundary: JSON key order
cannot change the ordered typed-parent vector used to authenticate a fork.
Recovery enters through that same post-append decode, so there is one durable
instruction reading even though pre-commit validation protected the write.

The three language instructions are `load`, `store`, and `call`. Their
definitions are immutable Processor data in `processor/compile.ts`.

- `load` reads one visible value named by `from`: a label, an address, a
  register word (recorded as its concrete address), or a path under one
  visible binding, `binding/label/label`. THE ONE OPERAND: Resolver takes the
  longest visible binding as the root and the remaining segments as labels,
  and the selection is the finite fold `Tree.at(Memory, resolve(root),
  labels)`; the visible root remains the admitted capability, the selected
  descendant is a typed parent of the request, immutable Tree edges make the
  selection deterministic on replay, and the record keeps the path behind the
  root's canonical address. The path never consults FileSystem. One value per
  call — several reads are several calls in one bundle, the market's read
  (`view {path}`, `resources/read {uri}`); a vector operand once swallowed
  page numbers and needed a schema-recovery reader to unpack them, and a
  separate `path` vector and a lineage stretch `to` stood unused in
  seventy-four tapes. A selection object and a JSON string encoding such an
  object are not alternate forms of `from`: they fail under the same
  published schema and operand laws after its one normalization pass. THE
  TRANSPARENT SHELL pages too: a paged load of a receipt carrying exactly
  one value pages that value, as a point read denotes it (a child once
  loaded twelve fetch receipts, read twelve one-line notations, and then
  loaded the pages).
  `offset` is the pointwise map that reads one bounded text slice
  from the selected Block. A positive `limit` may reduce, but never enlarge,
  that slice below the standing machine bound. `offset` is a 1-based line and
  `limit` a number of lines, while the machine bound counts characters;
  `column` continues inside the one line longer than the bound. The finite read window is also the compiler's
  per-Block zipper window, and a page is not zipped a second time. A slice
  carries its source first and then retains the Block's direct typed value
  edges as named capabilities without expanding their content; serializing an
  edge only into the slice text would turn an address into `address-like` prose
  on the next cycle
- `store` appends one inert data block and returns its address — THE FLAT
  DRAFT: one block per call, spelled flat as `text` or `json` with `blocks`
  the typed edges beside the words, `tree` a map of label to visible address,
  `sequence` an ordered vector of visible addresses, or `blocks` alone. A DAG
  is several calls, each naming the roots the earlier ones returned — the
  form every content-addressed store takes (git mktree, IPFS dag put) and
  the only structure a model spells reliably: one level, addresses it copies
  (a literal of kind-tagged parts with local indices and a manifest
  convention once needed sixty lines of schema and a dozen faults, and three
  stores stood in seventy-four tapes). THE STORE RECEIPT STATES WHAT STOOD —
  memory is content-addressed, so a block that already stands appends
  nothing and says so, and words that already stand in a visible block name
  that block, because the standing address is the operand the copy was made
  for (six teachings once repeated "never store a note before saying it"); a
  refusal would cage, the receipt teaches. THE FOREIGN KEY IS NOT THE
  REFUSAL: a store spelled with a key it does not take (`path`) stands by
  the words it does, and the receipt names the key and the road it meant —
  `write_file {path, from: this address}` — nothing masked (a child once
  wrote its report as `store {path, text}` on its second-to-last cycle,
  lost that cycle to the refusal, and the wall took the retry)
- THE DECORATED LABEL: a visible label under the local mark or a leading
  `./` names what the bare label names — `#research.md` is `research.md`
  once bound, and `#shared-terminal` in a tool argument is a reference to
  that program — because the mark is the model's own prior for "this is a
  reference" and a decoration is not another name; an occupied designation
  two values claim stays unresolved, a bare label in a tool argument stays a
  value, and an unbound marked word is a value, never a fault. THE BARE
  DIGEST is the mirror reading: a 12- or 64-hex word without its mark names
  the visible address whose digest it is (a live model stored a returned head
  as `76f6d030356c` and was refused), and a digest nothing visible bears
  teaches the mark
- THE CHECKPOINT: no instruction moves a register — the window is the
  compiler's fold over `base`, which stands where the line or the frame set
  it (a model's own cut, `set_base`, stood unused in seventy-four tapes, and
  the market gives the model no such act: compaction is the harness's). State
  survives exactly when a retained typed
  edge reaches it; a checkpoint is an ordinary block whose closure contains
  every value needed by the continuation, stored as an index Tree and loaded
  on the next turn; the continuation is lawful exactly when future
  transitions can be derived from that closure and future observations without
  reading the folded prefix
- `call` forks a closed child continuation; `base` defaults to `head`, the
  closed window — the market's one call shape, `{prompt}` — and a caller
  that wants its window seen spells `"base"`. THE LOADER IS A ROUTINE: the
  processor runs a text at an address and knows no file format — an entry
  name in the compiler would be ELF in silicon. It knows three format-free
  laws: `call.system` takes a path under a visible binding,
  `workflow/SKILL.md`, recorded behind the root's canonical address (an
  addressing mode); THE FRAME'S TYPED PARENTS ARE ITS CAPABILITIES — every
  Tree the call named, the root of the system's path or an argument's
  address, stands bound in the child's window by its labels beside the
  seed's routines and nothing of the caller, a named label shadowing the
  seed's (lexical scope); and a Tree named as the system is refused with
  its labels, the entry being the teaching's to name. The format lives in
  the seed: `skill.md` says a skill is a Tree rooted at `SKILL.md` — the LLM
  era's one format for a callable unit of guidance, frontmatter `name` and
  `description` as its signature, sections and scripts beside it — run by
  its entry, `call { "system": "<skill>/SKILL.md" }`; sections call one
  another by label, a nested skill is a label that is itself a skill Tree,
  and the seed is the first skill library. A text is loaded, a tree is
  called by its entry: the loader routine decides the form, the way a
  bootloader and a program share one format the processor never reads

Memory has only the standing `Content = Part[]` spelling: Processor builds a
draft's content from the flat arguments — the word part first, the edges
after; a Tree's manifest `{ tree: [labels] }` in canonical label order with
one block part per label; a Sequence's manifest `{ sequence: true }` first,
then its ordered values — so no identity depends on how the model spelled
the block. Address operands undergo the scalar value projection above: a
singleton result receipt is followed to the value it carried, a plural one
is refused. An empty or duplicate label, a malformed map or vector, is a
`parse_failure` before any append, never successful unrelated data.
A replay after a partial storage failure is idempotent; blocks not yet reached
by a committed root are merely unreachable immutable values, not a partial
transaction.

Every request, result, fault, return, and watchdog is a block. Dispatcher has
one bundle path: a scalar `call` is the one-slot case of the same request
vector, never a direct frame transition. Instantaneous slots — language
instructions and rejected operands — land inline in slot order; an outside
tool slot starts concurrently and LANDS by arrival: its result appends to
its line the moment it completes, quietly, carrying its slot number, and
only the tool bundle's last landing wakes the line's continuation. THE SLOT
LAW: one registry holds every open slot with the owner that serves it, the
top line and every frame alike, and every owner holds a lease — the
processor lifetime for the top line, a closable lease for a frame. A slot
holds at most one live service lease and accepts at most one landing:
revival and a frame's wake serve only what the registry does not hold, and a
torn lifetime serves the durable slot again under a new owner. A landing
lands only for the owner the registry still names while its lease stands.
The result stands on the line first, then the Tool learns commit; any other
answer — a closed frame's, a stopped lifetime's — is abandoned: the act may
have happened outside, the record never carries its result.
Response timing thus enters the record as arrival order while slot
identity stays on every result; the window pairs answers by identity, never
adjacency. A serviced bundle fixes its arity: every slot is validated
independently and receives exactly one terminal result, so one bad operand
cannot erase a sibling request and a broken port answers its own slot. A
closed `call` is the same derived fork operation at every cardinality — an
ordinary tool whose answer is THE RECEIPT: the slot answers at fork time,
naming the frame entry's address — the frame's one identity — so a bundle
of calls completes like any tool bundle and the model speaks over the
receipts. The child drives concurrently under the processor lifetime while
remaining receipt-reachable; its RETURN lands later as one unpaired result
carrying the child head, and EVERY return wakes the caller — the model
supervises each arrival and may
relaunch a broken child. A frame's terminal — an incomplete/refused response
or an exhausted wall — closes its unfinished descendants: they lose the right to
land or return, their late model and tool outcomes create no block, and
outside cancellation is best-effort — an effect already performed is not
undone. Every return therefore has exactly one live caller; a closed frame's
descendant lands at most once, while its outside act may already have
happened. A frame's own halt over unreturned
forks is a wait, never a return: the unchanged immutable head parks once,
without redispatching the same completion or refreshing the frame's finite
patience wall. Nothing blocks and nothing suspends:
a waiting line is simply wakeable — by a landing, a return, or any word —
and a word never tears the work. Language instructions in the same bundle
observe the same pre-turn context. The frame entry retains the parent
request as a typed edge, so a recorded launch replays without a hidden
continuation table: revival restarts service for open top-line tool slots and re-adopts
every receipt-named frame entry for which no returned child head derives that
frame, retrying it from the entry. The entry's primary predecessor has the caller's complete derived
state; its derived `frame` is therefore the caller relation for a nested fork.
Loop reads that graph fact when the child returns and never copies caller
identity into a callback or scheduler record. Revival
never enumerates Memory or searches for an orphan branch tip. The top-level run budget
counts primary model cycles, including cycles that request outside tools; each
fork has the same finite patience wall. A delayed Computer termination is
fenced by the exact child's terminal before signalling again: a host PID is
recyclable authority and cannot identify that child after it exits.

An ordinary tool result is paired to its request by `result.call` and optional
slot `result.at`; an arbitrary tool value cannot derive that request, so this
identity is irreducible there. A return has the scheduling force of fresh input
but is not an `input` Block. It is the same `result` form with `call` and `at`
absent, appended to the caller's primary lineage in arrival order and projected
by the chat dialect as newly delivered user information. Its content is exactly
one block value: the child head. Its parents are exactly the prior parent head and
that child head (deduplicated by the standing parent law):

```
parent head ─┐
             ├→ return result
 child head ─┘
```

The source frame is `FrameOf(child head)`: the nearest processor-minted fork
entry on the child head's primary lineage. The caller relation derives from
that entry's primary predecessor. Thus an operator word remains
provenance-bearing World input, while a return remains a Processor-authored
result; no copied frame edge, future handle, pending table, event wrapper, or
second frame identifier exists. `call` arguments are exactly
`system`, `base`, and optional `argument`; a `future` field or any other handle
spelling is a normal slot fault, not a compatibility path.

The provisional model-event stream is a projection of the standing root turn,
not a second multi-head register. Forked model passes therefore run with that
watch disabled: their deltas cannot be interleaved into a fictitious answer.
Their committed Blocks are nevertheless observable before the join through
the finite closure of the durable head plus Processor's live fork heads. Branch
identity comes only from the recorded frame entries; the observation set is an
address vector over Blocks that already stand, never a parallel frame-state
table or continuation authority.
Removing that aperture cannot alter execution or the eventual join.

A child return appends one result to the caller spine and carries the child
head as a typed value edge. That head is a lawful address operand: named as
a `call.base`, it projects to the caller result through which it entered the
lineage without entering or resuming the child. The child head is the returned value itself, so a routine
places its deliverable there rather than asking its caller to recover a second
value named in prose. Processor does not synthesize a private terminal result
inside the child: Loop appends exactly one return result, on the caller's line.
Continuing unfinished child work requires another `call`. The model projection
is the handle `frame F returned head H`: `H` is the one carried block edge and
`F = FrameOf(H)`. THE RETURN'S WORDS: the child's final words — the text of H
when H is an output — follow the handle, bounded by the inline bound with the
load that reads on, as every harness returns a sub-agent's report inline; the
head's closure is never expanded (side branches once flooded the caller
window), and a caller that needs more than the words calls `load(H)`. The
message's ordinary leading address
column remains the result envelope and is never presented as either role.

The collapsed Glass projection keeps the child's whole stretch, including its
child head, behind the call handle. On the caller surface the returned head
appears only in the return result at the result's actual chronological
position. The call handle is captioned by the processor-minted frame entry,
not by its system operand: sibling calls may share one system while their
frame entries are distinct. It may navigate to the child and the result may navigate
to its typed value, but projection never copies that value beside the earlier
handle: doing so would visually place a value before the event that delivered
it. Glass never substitutes a flattened DAG closure for this chronology: raw
graph inspection belongs to Memory, while entering the call handle projects the
child's own thread. Parallel returns remain paired by the frame derived from
each child head, never by adjacency.

Glass derives a record's frame by folding primary-parent edges back to the
nearest frame entry, not by the record's position in a serialized trace. Only
an address present in the server-derived frame forest can activate frame-entry
syntax; model-written content cannot forge a context boundary. Consequently a
different topological serialization of the same observed DAG has the same
frame projection, and no unresolved predecessor silently promotes child work
into the top frame.

A non-aborted cycle failure commits one terminal `incomplete` output before the
failure leaves Processor. Its stable fault code and public message are memory;
its host cause remains diagnostic data. Supersession is not a failed cycle and
commits nothing from the cancelled pass. Thus a run can never stop with an
ordinary input or result falsely standing as its terminal record.
A durable output is exactly `{ status, items, reason?, usage?, continuation? }`;
`reason` belongs only to an incomplete model response.
`items` is one ordered vector of content Parts and `{ kind: "call", tool,
args }` instructions; there is no singular/plural call notation and no nested
Completion object. Status is `completed | incomplete | refused | watchdog`.
Any status other than `completed` is terminal and dispatches nothing;
attaching a call to it is invalid grammar and becomes a Processor-authored
terminal `incomplete` output carrying `parse_failure`.

## 9. Model

`Model` is the only active port of `Processor`:

```text
ModelRequest → ModelResponse
```

Provider protocols, keys, endpoints, streaming folds, modalities, and
sampling policy live outside the processor. `ModelRequest` owns the neutral
request algebra: addressed system/argument, ordered messages with typed
content, tool schemas, and request-local visible names. The compiler
materializes payload bytes before the port is called; a provider adapter has
no Memory capability and can only encode the supplied request. Processor's
compiled `Context` adds only its local size and page facts to that request.
`chat-wire.ts` is the one mapping between the request, provider chat notation,
and the neutral result
`{ status, output[], reason?, usage?, continuation? }`. Output items are ordered text or
tool calls whose arguments are parsed `Json`; a provider call id remains
transport correlation and never becomes graph identity. Status is
`completed | incomplete | refused`, independent of Berry's Processor-authored
`trap` and `watchdog`. Token field names are normalized to THE USAGE VECTOR:
input, output, total, cached-input, cache-write and reasoning counts, with the
service tier the pass ran under. The vector is recorded verbatim as the
cycle's own fact; nothing derived from it — a price, a sum — is ever stored
beside it. A streaming adapter folds chunks
directly into this result; it never reconstructs a fake non-stream response
and parses it again. Stream events are withdrawable observations; the
committed output remains the truth.

Processor alone maps the accepted `ModelResponse` into the durable output
grammar: the three statuses retain their neutral names, ordered tool-call
items become Berry call atoms, usage is copied into Memory's validated
accounting value, and only an opaque continuation needed by a later pass is
retained. Processor alone can additionally mint `watchdog`. This commit seam
is the only place provider-neutral model matter becomes Memory matter.
The model layer may name `Address` and `Json` as type-only fundamental values,
but cannot value-import Memory or receive a Memory capability; the architecture
checker enforces that wall.

Every model row has required `context_window` and `max_output` token facts in
`catalog/models.yaml`; optional sampling and reasoning effort are facts of that
same selected row, never ambient runtime policy. Composition reserves `max_output` from
`context_window` and supplies the remaining input window plus the output cap
to `Machine`. Its bounded page is the lesser of those two capacities, so it
also contains no independent model-size guess. Processor has no model-size
fallback. Selecting another catalog row therefore changes the wire and all
three finite windows as one configuration. A row may state THE PRICE
FACTS — USD per million tokens for input, output, cached input and cache
writes. The accounting fold prices a cycle's recorded usage by the row the
declaration names and no other; a row without a price yields a cost of
unknown basis, never zero.

The admitted `openai` and `openrouter` protocols share the OpenAI-compatible
function envelope; its `parameters` is JSON Schema Draft 7 on the router wire.
Every parameter property carries an executable type assertion. Processor uses
that same assertion as the sole recursive normalization and validation
authority before the completion is committed; adapters and Tools do not keep
parallel coercion tables. The unrestricted
`Json` value domain uses the one `CanonicalCodec.valueSchema` without nested
`properties`, `items`, examples, or another structural hint: Tree and Sequence
are interpretations of complete Content, not subtypes of Json on the wire; a `description`
is an annotation and never substitutes for type. A model vendor reached through
OpenRouter does not create another protocol. If a native provider protocol with
a different schema subset is admitted, its adapter must compile this schema to
that wire dialect rather than leaking vendor notation into Processor.

THE PROVIDER DIALECT is that compilation's home. Each admitted protocol has
one adapter (`adapters/openai.ts`, `adapters/openrouter.ts`) stating one
`Dialect`: the endpoint, its word for the output cap, the schema flavor its
hosts accept, the words it wants on a request (routing, cache marks), and
how it spells a refusal. The carrier (`adapters/chat-model.ts`) is
mechanism over every dialect — attempts, walls, the withdrawn stream — and
holds no provider quirk; the chat wire (`adapters/chat-wire.ts`) is the
neutral notation every dialect speaks. A vendor reached THROUGH a router is
the router's quirk and lives in the router's adapter alone: the router's
flavor states a type on every schema node the wire carries, because one
host behind it refuses a node without one, while the published schema in
the record stays as written and Processor validates against it alone. The
eval `scripts/model-eval.ts` is the standing proof that every catalog row
runs the machine — a word back, a tool read, a bundle landed.

The carrier owns the unreliable wire. It may resend the same immutable
context after a transport failure, timeout, rate limit, lock timeout, or
server failure. Attempts and their abortable delay are finite composition
policy. One attempt's absolute deadline spans both opening the response and
folding its complete streaming body; response headers cannot satisfy that
deadline. Every torn stream is withdrawn whole; chunks from different attempts
are never joined, and the first whole completion is accepted exactly once.
Cancellation, context overflow, permanent refusal, and exhausted attempts
leave the carrier immediately and the cycle's ordinary terminal-trap law
applies. A refusal for spend is not weather: a 402, or a 429 that names
money and carries no retry-after, is the account's cap or balance exhausted,
and no wait mends it — the carrier traps the cycle at once with the
`spend_limit` fault instead of burning the remaining allowance on retries.

## 10. Tool

A `Tool` has a definition and one asynchronous invocation. The root
system records the exact tool table at first start as one data Block whose
sole part is the `{tools:[...]}` record. Machine and compiler read that same
leading shape strictly; a malformed table is an invalid register file and can
never fall back to an invented builtin-only table. Beside it stands THE
CAPABILITIES DECLARATION — the era's own canon: a session opens by
declaring what it can do. Composition derives it automatically from the
catalog's facts and the wired computer (the model's name, its
`input_modalities` and `output_modalities`, token windows; the computer's
isolation and workspace
projection), the machine records it at birth as a tag-linked block, the
compiler renders it in the system region, and a differing assembly cannot
silently inhabit the record. The machine therefore reads what it can do —
whether it has eyes, how large its window is — from the record, never from
guesswork; what the WORLD contains (an installed converter, a reachable
service) stays the model's to probe through its instruments. `Tools` concurrently routes the
outside subset of a recorded call bundle, catches each outside failure into
its result content, and returns all answers to `Processor` for ordered commit.
`Processor` imports no concrete tool.

`Computer` is the external port `spawn -> Process`; `HostComputer` is its
current host-process adapter. `Process` exposes stdin, one ordered
stdout/stderr/exit stream, and stop. `ComputerSessions` is the sole owner of
live processes and the sole consumer of every stream. It also holds THE
SESSION CEILING, a capacity of the declared resource table (§12): a spawn
past it is refused with the `capacity` fault — the act did not happen, the
receipt names the live sessions and the mending act, `stop` — and no live
session dies for it; a revived session is already counted in the record and
is never refused. A process name is a pure
function of the already recorded tool-call address and its slot; it is not a
second address domain. Exactly one observed exit is terminal. Stream completion
without exit is `lost`, never fabricated success. A closed stdin refuses only
the pending write or close operation; its host stream error is consumed at the
adapter boundary and never escapes as ambient process failure.

The source boundary follows the same ownership: `world/computer.ts` declares
only the external port algebra, while `world/computer-tools.ts` contains Tool
projections over `ComputerSessions`. The port module imports no Memory, graph,
session, or Tool implementation.

The bounded `bash` Tool and the persistent `spawn`, `stdin`,
`stop`, and `processes` Tools are projections of that one session algebra.
THE ONE SHELL: every launch is one line under Bash with `pipefail`, a bounded
run and a persistent session alike; `bash` is the bounded form — stdin is its
`input` written whole and then closed, absent it starts closed — and it owns
no process, stream, timeout, workspace, or result mechanism of its own. THE
WALL IS DATA: a foreground wall that stood stops the process and the receipt
carries `outcome: "timeout"` beside the status the stop produced, everything
the process said, and `ms`; the projection's words teach the background
gesture. THE DOOR THAT DID NOT ANSWER IS DATA, the same law at `web_fetch`:
a wall that stood is `outcome: "timeout"` with the url and `ms`, no door at
all is `outcome: "unreachable"` with its cause — never a tool fault, which
reads as the tool's own failure (a research child once read eleven such
faults as its own broken fetch). The market's one shell tool per harness (Claude Code, Codex, Gemini,
OpenHands) and its wall-returns-output convention are the prior this meets; a
second bounded tool once split one line over two dialects. A
spawn does not publish output until its acknowledgement is committed. The caller may instead
request an event class under a finite wall; the observed prefix through its
first occurrence is consumed from the stream and carried by the spawn result,
without assigning it a readiness meaning. If a physical terminal occurs first,
that same prefix and terminal become the spawn result, its outcome `terminated` rather than
being erased by a generic Tool fault, and its `state` is read when the receipt
is written — `exited` beside that terminal, never `running`. A wall that passes with nothing observed
is an outcome, never the session's death: the receipt states `outcome: timeout`
and the session keeps running, its later output following the recorded
observation policy — an interactive shell that says nothing until fed is a
lawful spawn. The same awaited-event contract is
completed to `stdin` on a live session: a write may select an event class
under a finite wall, arming its capture before the bytes land so the answer
cannot slip past, and the observed prefix through the first accepted event is
consumed from the stream and carried by the stdin result — one physical event
keeps one computational receipt, and a writer reads its answer without a
second pass. A timeout or abort releases every held event back onto the
ordinary road in order. Afterwards each process event the session admits
enters World as the ordinary `input` Block the compiler and glass already
render, distinguished only by `process` provenance. A physical event is
therefore either held by the session or has exactly one computational
receipt; an admitted event cannot race its own spawn acknowledgement.
Per-session order is observed order. THE QUIET SESSION is the one
observation law: unselected stdout/stderr is held, bounded, out of the
causal record — the road every harness converged on, pull and one
completion notice (Claude Code's background task, Codex's yielded exec,
OpenHands' continued command, Terminus's screen) — the process end admits
and wakes, and one answer after the machine's own stdin write admits and
wakes; a policy that admitted and woke on every frame once let a server's
access log wake a model thirty times for a million tokens. The one opt-in
is `wake` on the recorded launch: every line of this program is a word to
the machine, as an operator's word is — for a program its caller wrote to
print only events, the watcher whose line the machine waits for without a
standing pass; the other road to that is the one-shot watcher whose end
is the event. An explicit spawn/stdin wait always carries the exact prefix
it selected. Held is not dropped: the session keeps unselected stream
output, bounded, and every selecting act on it — an awaited stdin, first of
all the empty-text pull; the one answer owed after the machine's own
write; the terminal — carries what stood as its prefix, adjacent frames of
one stream coalesced, what the bound let fall counted on that receipt.
Observed order is therefore record order. THE FILTERED PULL: a `filter` on
an awaited stdin — a regular expression over lines, Claude Code's answer to a
chatty background task — keeps only the matching lines of the carried
frames; an addressed frame keeps its typed edge beside them, so the record
stays complete, and the receipt counts what the filter left out, never a
silent absence.

A live process may own one HTTP route, its endpoint bound early or late.
The recorded launch's `route.url` declares a fixed loopback endpoint — the
caller's own word, for a server whose port it knows — and the machine probes
it until it answers, backing off to one probe a second for the process's
life: the route stands from the first answer and never from the spawn's
intent alone (the supervisor canon's readiness probe — a dead port raises no
tab, and the program owes no readiness line, so a server that prints its
address in prose needs no wrapper). Otherwise the endpoint is stated by the
process as one exact single-key `{"route": ...}` stdout control or selected
from a complete JSON stdout line by the recorded launch's `route.from`, an
RFC 6901 JSON Pointer — the application-agnostic adapter for a third-party
launcher with a dynamic port: Berry knows neither its fields nor its port
convention; the caller declares only the standard selector. Every endpoint
must be loopback http(s) without userinfo, one predicate shared by the launch
gate and the registry, refused before the launch enters the record. A
selected endpoint is replaced by a marker before any result or event enters
Memory; only `ComputerSessions` holds it, and its concealment is one law over
every observation — a stream frame, a command's output, an admitted file, a
fetched page: the endpoint's spellings (the URL, its origin, host:port under
each loopback name, its query values by name) and a pane's drive token read
as the marker, so neither a token file the model reads nor a page that echoes
its key carries the capability into the record; a bare port number is not an
endpoint and stays, and a declared endpoint rides the launch as written,
being the caller's word and no secret of the program's. The launch retains
the binding rather than a selected endpoint, so revival applies the same
policy to the restarted process — the same selector to its new output, the
same probe to its declared port. A route control is a control fact, not
telemetry: its redacted marker remains admitted under every observation
policy. Publication is stated, never inferred from a marker: the receipt on
every road names the `/route/<process>/` door, and because only
`ComputerSessions` holds the endpoint it makes the one GET a caller would
make and admits the answer — status, media type and the body as received,
its byte count beside the length the headers declared (an empty 2xx says it
renders blank: a server once returned its page to nobody and a probe that
cancelled the body called it healthy twice), an HTML answer's own `<title>`
as the tab will show it (a listing titled "Index of /." once stood as "the
page"), or the refusal — as a `route`
event. THE PRESENTABLE ANSWER: a route's row stands on the first
answer of any status — transport, the port listens — but a titled route's
VIEW stands only on a presentable answer, 2xx or 3xx, the readiness canon,
and the machine keeps probing a titled route until one arrives; each of
those two moments is a `route` event, the receipt names the view as raised
or waiting, and the glass derives the tab from the row's last verdict (a
404 once stood on the operator's dock as "the page"). THE EVIDENCE RIDES THE RECEIPT: a routed spawn's awaited
observation admits the route's standing, and when its observed line
published the route it runs through the probe's answer within the same wall,
so the spawn result already carries the upstream's answer and the event
never arrives again as an input (a receipt that promised a following event
sent a model to probe its own upstream one cycle before the evidence landed);
a receipt whose route nothing published yet says `route: "unpublished"` and
names the cause by the binding — the buffered pipe, the unbound port — and
the road on which the route still publishes. A late answer enters as the
`route` event, recorded quietly unless the program's lines are words. That event is the liveness
evidence, and the receipt already says the raised tab is the page's whole
presentation — no surface declaration or further act is owed; a marker
alone once sent a model hunting the port through host sockets. Output that no transition selected is not
computational history, so a polling page cannot turn its service's access log
into an unbounded primary lineage; and THE METERED LINE keeps a run of
identical consecutive lines as its first line and a count in every stream
projection — the access log a framework prints on each poll costs one line
per burst instead of a demand that the model silence it. Small admitted frames are inline; a large
or binary frame is one typed
`process` Payload. Stopping reaches the whole external process group and has a
finite TERM/KILL wall. One physical terminal has one computational receipt: a
natural terminal enters as a process event, while a terminal caused by the
`stop` Tool is consumed by its committed result. The Tool holds that terminal
until its landing commits; a slot torn by the lifetime is abandonment, and
abandonment releases the process event so an effect never
loses its durable observation. Physical terminal state settles even if a
downstream event observer refuses; observation failure cannot strand or revive
the session. Graceful machine shutdown records `suspended`;
a later start may recreate only a session whose committed launch and
suspension both stand. A bounded call closes stdin and waits for exit under a
finite wall; it never claims persistence.

The returned process name is the sole lifecycle authority for a persistent
session created through this algebra. Replacement is `stop(process)`, observe
its terminal result, then launch the successor in a later completion. Host PID
enumeration, command-name matching, and shell pattern killing cannot stand in
for that identity: they may select an unrelated process, can match their own
invocation, and race a sibling launch. Those host operations remain available
only when manipulating independently existing host processes is itself the
operator-authorized task.

Each public Tool class owns exactly its own schema and argument validation.
`BashTool` and `SpawnTool` are independent objects, not modes of one
mode-switched Tool. They compose the same `LaunchProjection`,
`OutputProjection`, and `ComputerSessions`; those internal projections own no
process and expose no Tool definition. Thus shared mechanics have one owner
without turning distinct contracts into flags or inheritance.

A process launch has one `command` field and its Tool determines the value
domain. THE PROGRAM IN THE LINE: a launch is one shell line — the one form
every harness on the market converged on — and an immutable program stands
in it by its visible label under the local mark or its written `#` address,
`#shared-terminal --title x`; Processor resolves each such word, the record
keeps the line with the canonical token and a typed edge to the bytes, and
the Computer materializes the bytes at that word before `/bin/bash -o
pipefail -lc` runs the line. `bash` is that line run to termination, with
complete stdin through `input` and an optionally declared output shape;
`spawn` is that line as a persistent session. No argument vector
rides beside the line: a string `command` beside an `args` array was two
forms for one launch, a model named its script in both, and two readers
guessed which copy it meant; and no second spelling of the line exists — a
whole script stands in the line as a program, `bash #script`, never as an
address in `command`'s place. A pipeline therefore
retains the rightmost failing stage as its terminal status unless its Bash
program explicitly handles that failure. Both return exit code and signal as
result data, including nonzero status: a result's `ok` answers only whether
the act happened, and every Tool holds that one grammar — a command that ran
and ended answers `ok: true` whatever its status, as does a fetch the server
answered with 404, a wait whose wall passed, a spawn whose process ended
before its first selected event; `ok: false` is the refusal bit alone, the
act that did not happen, with `error.code` naming why.
A literal the shell
would run as nothing — every line blank or a comment, the silent form of a
label spelled with a leading `#` or of an address with arguments glued onto
it — is refused before launch, because an empty success teaches a false
world; so is a command whose first word names a workspace file the kernel
would refuse to execute (no execute bit), because exit 126 a moment later
teaches less than the refusal that names the script's own interpreter and
puts args after the command. THE ISOLATOR'S OWN ARGUMENTS ride a pipe,
never its command line: the bind list spells the composition's private host
paths — the record root, the workspace, where the secrets file lives — and
under a pid namespace the isolator is PID 1, so `ps` inside would print them
into the record; with `--args FD` the sandbox's own view names `bwrap --args
3`, the session epilogue is a materialized program named by its address,
and the reaper stays. The stream is observed as written: the
computer runs Python unbuffered (`PYTHONUNBUFFERED=1`, the composition's
word still wins), and an awaited spawn whose route no line published
within the wall says `route: "unpublished"` and names the buffered pipe —
a readiness line printed without a flush once waited out the wall twice
while the model reported a registered route. The persistent `spawn` retains the same literal-command or
addressed-program union because persistence is its semantic distinction. The port adapter retains the
derived command, Bash, and bytes launch union, but that distinction never
becomes a second process algebra.

Framing is explicit at the bounded Tool boundary. With `framing: "files"`,
only a strict newline object `{ path, mediaType, base64 }` becomes a typed
Payload through the same `FileGraph` seam; every malformed or undeclared line
remains ordinary stdout. With `framing: "tree"`, the same envelopes become one
nested Tree; duplicate and structurally conflicting paths are refused. The
caller may alternatively declare all stdout bytes as one Payload media type;
the two declarations are exclusive. The projection never sniffs a media type,
never treats a text path as a file, and never gives protocol syntax authority
without the caller's declaration.

Composition attaches a `Computer`; its current `HostComputer` selection has
one working filesystem root: `BERRY_WORKSPACE` when set, otherwise the
machine directory's `workspace` (normally `.berry/workspace`). Composition
alone selects that root. Inside the isolated Computer that root has the
stable name `/workspace`; the host installation path is not part of the
Computer program, and no value renames the synthetic side of that
one projection. Every process starts at `/workspace` unless its call selects
an existing descendant, and canonical-path validation rejects every `cwd`
escape. The door reads every spelling it teaches: a `cwd` written as the
sandbox's own absolute name (`/workspace`, or a path under it — the very
spelling `pwd` prints inside isolation) names the same location under the
root, and the workspace file tools read the same table of spellings — a
`path` under `/workspace` is the same workspace file, and a `path` under
`/tmp` is the same file under `.tmp`. The Computer owns that table, because
it is the Computer that binds those names; every door reads it, so a
location a program made under one spelling is reachable under every other
(a live model cloned into `/tmp` and was refused the file it had just
made). In the standard isolated composition the host and synthetic root are
read-only outside the workspace; `/tmp` is a projection of the workspace's `.tmp`,
so temporary
writes do not create a second mutable region. Each session is its own pid
namespace: nothing a command starts outlives it — a launcher's daemon or
`nohup` form ends with the launcher — and the session's end states what still
ran, so a program that must outlive its command is spawned in its foreground
form and owned by its session name. Sessions cannot see one another's
processes, which is one more reason a process is managed by its session name
and never by a host PID pattern. The explicit unsafe test harness
may delegate that outer boundary to its enclosing container, but it does not
redirect the working root. Visible program
bytes materialize content-addressed in a composition-owned area outside the
mutable workspace and are mounted read-only; workspace state can therefore
never change what a program Address executes. That area carries the
composition's `node_modules` on its resolution walk-up — one lent symlink —
so a program buys a library the composition already owns instead of
hand-rolling its protocol; the loan is composition authority, deliberately
granted, never ambient. `Clock`, `WebFetch`,
`WebSearch`, and the peer Tools `deliver` and `peers` (§12) are other Tools.
Their authority is supplied only by composition.

The workspace exposes ordinary outside Tools over its filesystem port.
`read_file` admits one complete file through `FileGraph` and returns its exact
media-agnostic Payload as a typed result value. The same result immediately
presents every representation the standing consumers support: textual media
— a textual media type, or, where the label claims nothing
(`application/octet-stream`), bytes whose head is UTF-8 text, one reading
`load`, the window, `read_file` and the concealment share, while an explicit
claim such as `image/png` stands as declared —
carries one bounded UTF-8 page with a derived line-number overlay, image media
rides the standing payload carrier when the Model reads images, and every
other Model modality remains an opaque typed value. Line numbers are
navigation metadata rather than file bytes; a missing textual preview never
withholds the exact Payload. A later
`load` re-reads that value or selects another text page, but is never required
for its first presentation. A file or directory read has its own observation
boundary. A sibling creator has no happens-before edge, so later existence
cannot revise an earlier missing-path result. A missing-path diagnostic names
the caller's workspace designation and observation boundary, never the
composition's private host path, and it anchors: the same name under a taught
spelling when it stands there (`tmp/…` for the sandbox's `/tmp`), otherwise
the deepest standing ancestor and what it holds, so a wrong spelling costs one
call, not a guess and a `find`. `edit_file` applies a finite set of
replacements and insertions only after every match precondition holds, then
admits the complete resulting file through `FileGraph`; the model supplies a
delta while graph memory retains an immutable value. THE ANCHOR LADDER: an
old text is found exactly, then with line endings normalized, then line by
line with trailing whitespace ignored, then with indentation ignored (the
replacement re-indented to the file's own), then with typographic quotes,
dashes and spaces read as their ASCII kin — the passes `git apply`, Codex's
patch and Gemini's editor converged on — and never further: no edit-distance
guess, no model repair; every non-exact match is stated on the receipt. THE
ORIGINAL POSITIONS: every edit is located in the file as it stood before the
call and applied by span, so the order of edits never matters and two edits
naming overlapping characters are refused together (a batch once renamed
every `kpiMemSub` first and its fourth edit found no `kpiMemSub2` left, and
the fault said "does not occur"). THE RECEIPT SHOWS EVERY SITE: each edit
reports every line it changed and the snippet covers them all (a receipt
once showed one of two renamed sites, and the model's next three edits
assumed the other still held its old text). An absent old is answered with
the mending act — the preview gutter, the preview's clip marker, or the
closest lines the file holds with how much of the old they contain — and an
old whose new text already stands is reported standing, never refused. An
insertion names the line it follows, 0 for the beginning. Every earlier
version stands in the record under the receipt that admitted or wrote it,
so `write_file {from}` is the undo the market builds as a checkpoint. `read_file` pages by lines, the
coordinate every reader on the market speaks: its receipt states `offset`,
`lines`, `total` and `next`, and `read_file` with `offset: next` continues the
file (an unchanged file lands on the same address, so a second read appends
no value). `read_directory` similarly admits one
complete directory as a nested Tree, and its receipt states the Tree's shape —
every file as the relative path `load` reads under the binding, bounded with
the full count and the total `bytes` the admission cost — so an admitted Tree
is never descended by a second read or an
`ls`. `write_file` and `write_directory` write
one exact visible graph value back out; a `write_file` receipt states what
stood at the path — `created`, or `replaced` with the size that stood — as a
fact, where the market refuses to create over an existing path or gates the
write on a prior read. `write_file` alternatively takes
complete new text content directly; that complete Payload stands in Memory
before the external write begins. Its `from` operand accepts a Payload or the
byte face derived from an all-text data/output Block. A previous model answer
therefore reaches a file by its output address in one gesture: no intermediate
data Block and no re-typed content exists. FileGraph admits the resulting file
bytes as the written Payload through the same normalization seam. An address operand never accepts prose and a Tree writes
only to an empty destination, so graph identity and host replacement policy
cannot be confused. `bash` with `background` starts the same command under the
spawn contract instead of terminating it, and `web_fetch` with `to` writes the
fetched bytes to one workspace file rather than into Memory — the shell
backgrounding and download idioms as lawful gestures. These are Tool
arrangements, not Processor instructions.

MCP over stdio remains ordinary program composition, not a Processor
instruction, a native Tool, or another capability table. The seeded
`mcp-gateway` program owns one response-dependent stdio child and projects its
serialized calls through a workspace-local socket. The bounded `mcp-client`
program accepts one JSON request on stdin and performs list, describe, or call
through that socket. Empty or malformed input is a public input refusal, never
a leaked parser exception. The gateway is the sole owner of the socket
lifecycle: it refuses a live listener, removes a stale socket before binding,
and removes only the socket it owns. Cleanup and replacement launch are ordered
transitions, never parallel slots. The gateway is a normal persistent Computer
session, so stdin ownership, terminal truth, cancellation, suspension, and
revival add no MCP-specific runtime law.

An outside representation is normalized at its adapter boundary before it
enters addressable Memory. In particular, a successful HTML fetch yields the
document's readable text rather than its transport markup; executable, style,
and navigation subtrees do not become model input. The returned media type and
size describe that representation; the source media type and size remain
metadata. HTTP fault bodies never enter Memory. When a structured remote API
refuses an operation, its adapter may select one bounded public diagnostic
only from an explicitly named string field. Arbitrary markup, oversized
bodies, parser failures, and unapproved fields reduce to status alone; outside
fault data is never echoed merely because a server returned it.

## 11. Machine and root

`Machine` is the installation composite. It owns its nominal `machineId` and
assembles Memory, Model, Tools, Processor, diagnostics, and persistence ports;
it does not interpret completions, schedule calls, join branches, or own a
second head. The current composition contains one Processor; admitting more
changes only the composition and never moves Processor mechanics into Machine.
`start` admits or restores the installation and activates its Processor;
`stop` revokes the Processor lifetime and leaves the durable head standing for
the next start. Lifecycle changes no graph fact and mints no alternate cursor.
Every durable-head notification happens after Processor's `HeadPort` accepts
the new head. A live fork-head movement emits only an activity invalidation
after its Block stands and never claims the durable primary head moved.

Bounded retention is a Machine lifecycle act, never a Processor instruction or
a Memory deletion verb. The first epoch form rotates only at a quiescent
boundary: the selected top line is either its fresh declaration or terminal,
and no model cycle, tool slot, frame, staged World word, or live Computer session may stand. The operator
selects one namespace Tree whose complete
closure contains only inert `data`, `bytes`, and Blob values. That closure is
admitted into a fresh physical namespace, a fresh origin and declaration are
completed there, and only then does the installation's one durable epoch
selector move atomically. The old head remains authoritative on every failure
before that selector commit. A typed trace Block can never cross this value
boundary, and the new Memory never falls back to the old namespace to satisfy
a missing parent.

The installation identity remains outside epochs. Each epoch owns its own
physical Memory and head, while the installation-level selector names exactly
one active epoch; this selector and the selected head are one lifecycle
responsibility, not two state owners. An epoch rests as THE RECORD'S MEDIUM:
append-only segments of frames (`segments/000001.log`, sealed at a cap), a
sidecar index per sealed segment (`.idx`: a 256-way fan-out over sorted
digests with offsets, git's shape, held as one typed array), the dictionary
its compressed frames name (`dictionaries/1`, born with the epoch and never
replaced), and a two-slot head (`head`: each slot a counter, the address and
its CRC, written alternately and fsynced, the higher valid counter standing —
the LMDB meta-page law). The index is a cache of the segment and never the
truth: absent or torn, it is rebuilt by reading frame headers alone. Open
reads the sealed indexes and scans only the active segment, cutting a torn
or garbage tail where the length chain or the last checksum fails, so ten
thousand and a million entries open alike; Memory re-derives every identity
on read, the medium verifies the frame's CRC. An append is one frame written
and fsynced, then the head slot; the retired one-file-per-entry layout is
refused out loud rather than read as empty. The initial implementation
retains sealed old epoch directories as hot storage.
Cold encrypted archives, key destruction, and physical collection require
their own explicit lifecycle law; ordinary filesystem deletion must not
pretend to be cryptographic erasure.

On first start Machine may start without transferred state or from one graph
closure. A naked start creates the empty Tree as its namespace. A transferred
closure is admitted before its selected namespace root is resolved; `Bundle`
is only that closure's deterministic byte representation. Machine commits a
tag with typed edges named `system`, `namespace`, and `tools`, plus `argument`
when startup receives one; absent `system.md` resolves to one canonical empty
data block.
That same empty data block is the tag's primary origin. Role values remain
typed reference edges rather than accidentally selecting a Payload's Blob
chunk as a computation predecessor.
The origin is the one shared zero of the primary-line relation, not a per-start
activation vertex: without it, the first role reference would be mistaken for
the declaration's predecessor. Replacing that zero would require a second edge
kind or an optional lineage field; it would not reduce the algebra.
Provider configuration remains inert tag data and never becomes system text.
Later starts restore the existing root and then reconcile: the Bundle rides
every start, and when the standing tag's namespace, tool table, model, and
capabilities all match the assembled machine, nothing is appended. Any
difference appends one fresh declaration on the standing line — the same
block shape as birth, with the standing head as its primary predecessor — and
the selected head moves onto it. Register derivation preserves the prior base
for a later declaration, while the first declaration grounds itself and opens
an empty window. The declaration stores no derived register field. The
capabilities declaration carries the assembly's window policy — the three
finite windows and the fold budgets — and the projection identity, the
content hash of the compiler's source closure, named by the record and not
stored in it, so the logical context any cycle saw is reconstructible from
the record and the sources the identity names; a changed policy or closure is
a changed assembly and redeclares. The
record keeps every declaration; an unfinished call below a redeclaration
stays unanswered in the record, the same fate a rebirth dealt it. A restored
start still refuses a new startup argument.

The capabilities declaration also carries THE RESOURCE TABLE (§12) — the
walls and ceilings the assembly runs under — and the price row of its model,
so the numbers a cycle ran under are facts of the record. The operator may
move the table at any moment — the resource declaration act,
`POST /resources { <resource>: <integer | null>, … }` — and it lands where a
selection lands, as the same fresh declaration with the standing head as its
predecessor; a silent change of a limit is therefore impossible by
construction. THE CONTRACT LAW: a declaration whose resources differ from
the declaration before it on the line opens a new contract, and the
accounting counts from it; a declaration that changes only the model or the
seed keeps the count. A budget is thus a contract for the work ahead of its
declaration — the operator's "continue" at the wall is a new contract, never
an edit of the old one.

The operator may move a running machine onto another catalog entry — the
model-selection act, `POST /model`, accepted at any moment. Composition
assembles the entry once as one assembly (the wire, the compiler's windows,
the declared capabilities). The executor is not rebuilt: its organ — the
model and the windows it answers under — moves in place, a cycle in flight
keeps the organ it started under, and the next cycle on any line runs under
the new one. The World lands the selection where it lands a word: at once on
an idle machine, at the next cycle boundary while a pass runs, as the same
fresh declaration reconciliation would append, with the standing head as its
predecessor. The window's ground survives, so the conversation continues under
the new model, and the next power-on under that assembly reconciles to
nothing. The catalog's names ride the trace page; only an assembly the catalog
cannot build refuses.

The operator may likewise grow a running machine's namespace — the
installation act, `POST /install { label, tree }`, the reseed. The seed
directory (`BERRY_SEED`, the composition's `seed/` by default) is the
namespace's source outside the machine, read at every power-on; installation
writes the admitted Tree there as files under the label, one directory
segment, and hands the re-read seed through the World door, which lands it
where a selection lands — at once on an idle machine, at the next cycle
boundary while a pass runs — as the same fresh declaration power-on
reconciliation appends when the namespace differs, and as nothing when it does
not. The next power-on under that seed reconciles to nothing. A taken label
refuses; a namespace fixed by `BERRY_BUNDLE` refuses. The page states whether
the door stands, and the glass offers Install on any Tree the trace shows.

While Processor advances forked spaces, the durable primary head remains at
their common request. Processor publishes their current immutable heads as a
live read aperture. This observational projection does not authorize resume
and is not a restorable branch table. Each branch's terminal
value lands on the parent line as it arrives — a return that wakes the
caller — and the aperture narrows as
frames finish. Tool lifecycle acknowledgements commit after their
landing; work torn by the lifetime is retried — the record keeps the open
top-line slot or the unreturned frame entry, and revival serves the slot or frame
again from that durable request.

`tag` is extensional: equal system, namespace, tool table, model, optional
capabilities declaration, and optional
startup argument produce the same address. The host installation has a
separate nominal `machineId`,
minted by composition and persisted beside the root, never in Memory or a
Processor register. Consequently two fresh installations may share a `tag`
while retaining distinct stable `machineId` values; reopening one directory
retains its `machineId`.

A machine reachable by peers additionally owns one network identity: an
ed25519 keypair minted by composition at first use and persisted beside the
root (`peer.key`), the private half used and never seen. The machine's
network name IS the public key, spelled algorithm-first the way an address
spells its hash: `ed25519:<64 lowercase hex>`. Like `machineId` it is not a
Memory operation, a register, or context: the name appears in record content
only as the spelling of a speaker or of a signature's key — data, never
authority.

## 12. World

`World` is the sole outside door into a started Machine. Machine startup may
commit the root invocation argument before the Machine becomes started; that
argument is not input. Every operator input is committed as the same `input`
block that the model sees as a message and the client renders. A newer operator
word aborts the older in-flight generation; only the newest requested run may
continue. The committed graph, not a parallel message queue, preserves all
inputs.

World projects Machine's nominal identity for transport and presentation. The
identity does not enter Memory, the tag, Processor registers, or model context.

Wall-clock and model-cycle budgets share one observation law. Their live timer
and step counter are ephemeral World/Loop policy, never registers or Memory
state. Crossing a scheduled bearing, measure-refine, or convergence boundary
enters through World as an ordinary provenance-bearing `monitor` input Block.
An asynchronous clock uses `World.notice` and is staged to the next instruction
boundary; the step counter already runs immediately after cycle commit and
appends there, so a later operator word cannot overtake the observation. The
next cycle sees it, and replay sees the same historical observation. A model
step is one committed model completion; the notice append itself spends no
model step. No notice is emitted after a
terminal completion merely to report unused budget. The finite watchdog remains
the terminal enforcement when the model-cycle budget is exhausted.

THE RESOURCE LAW generalizes that pair to the whole table. A resource is one
of two classes. A FLOW — model cycles, tokens, outside acts, wall-clock — is
a monotone count with a wall: its marks on the way in are monitor words
(the half bearing, the loop call at two thirds, the convergence call one
margin before the wall; a token contract's margin is at least one output
window, the most one cycle can spend), and its wall is THE WATCHDOG FACT,
`{ error: "watchdog", exhausted, spent, budget }`, the one vocabulary for
every flow — `steps`, `tokens`, `acts`, `deadline`, `progress`. The wall is
read BEFORE a cycle: an exhausted flow refuses the next model pass, so the
refusal is free and the overshoot is at most the cycle that crossed it,
recorded in that cycle's usage. A CAPACITY — open slots, live frames, fork
depth, live sessions — is an occupancy with a ceiling: the request past it
is refused with the `capacity` fault, the receipt names the ceiling and the
mending act, every sibling within the ceiling is served, and nothing is
killed. A capacity is freed only by its own act — a landing, a return, a
`stop`.

THE ACCOUNTING FOLD is Processor's projection like the registers: the spend
of a head is a pure function of the record below it — a model output adds
its usage and one cycle, an outside result adds one act, a return adds the
returned child's whole spend, every block adds its bytes — counted from the
contract declaration (§11) or, for a child line, from its frame entry. A
live child's spend counts toward the contract before it returns; a returned
child's stands inside the caller's fold at the return, so a subtree's cost
is the fold over its closure and never a second report. The live counter is
a memoized cache of that fold, disposable and rebuilt from the record;
there is no budget register, no accounting block, and no number the model
could inflate. The declared numbers are facts of the declaration; an absent
number is no wall at all. A child inherits the contract — its walls are the
caller's — and a frame's terminal at a wall returns to its caller as any
terminal child does.

The world's own walls stand at the same boundary through one guard door:
the deadline once it has passed (the pass in flight is torn and a pass
begins at once so the loop lands the fact), and THE PROGRESS GUARD —
identical consecutive model outputs, the same status, words and calls, are
the record's own sign of a loop; three in a row speak a monitor word on
every repeated cycle, six are the wall. A line parked on open slots is
waiting, not looping, and only committed model outputs count. A
redeclaration lifts a standing outside wall. The watchdog transition stays
the loop's own: no outside door appends it.

The model sees its own units — tokens, cycles, seconds — in the monitor
words and never money; the operator sees the fold's numbers and their cost
in the glass. Money is a projection of the price row over the recorded
usage, computed by whoever reads the record, so the bill is provable: the
same fold over the same bundle yields the same number wherever it runs.

Process output uses the same ingress and the same input-block body as operator
input. The cycle is the interrupt atom (a clock line is serviced at the
instruction boundary, never mid-instruction): a machine-side word — a process
event, a monitor event — observed while a pass is active is staged at the
door, and the loop absorbs the staged words before each top-level cycle's
snapshot, so the next cycle compiles them; whatever the final cycle leaves
staged is committed at the pass's yield, and a waking word on an idle machine
begins a pass at once. Only an operator word supersedes a pass in flight — a
machine-side word cannot withdraw a paid completion, so a chatty process can
never starve the machine.
A restored session is quiet during start: its observations may be
recorded but do not begin a model pass until the operator next addresses the
machine.

Peer federation composes the standing doors and adds no Memory or Processor
operation. THE SIGNATURE is one value `{ over, key, sig }` — `over` an
Address, `key` a machine's network name (§11), `sig` lowercase hex over the
domain-tagged preimage `berry:sign:1\n<address>` — with one strict reader and
one total verdict: hostile bytes answer false, never a throw. Because an
Address hashes its parents, a signature over a root attests the whole closure
beneath it. A signature is content, not a block kind: it rides an ordinary
data record whose json part carries `{ signature: value }` and whose one
block part is `over`, so it lands anywhere, forwards to a third machine
without re-signing, and the one reader verifies it wherever it stands. No
register fold reads it; it is never authority.

THE ROSTER is the admission table: `peers.json` beside the root,
`{ "<name>": { url?, note? } }`. Knowing a machine is the operator's act.
The file is read live by its mtime; a torn file keeps the last good reading,
so the door never widens on a broken read. A name without a `url` may write
here while nothing can be sent there.

THE PEER WORD crosses as one signed closed Bundle through `POST /peer`. Its
single root is the signature record; `over` names a data message record
whose leading json part `{ peer: <name> }` must equal the signing key; the
closure carries the message's referenced values and payloads. A trace record
— input, output, or result — never enters through this door: a machine's
thinking enters a record only through its own gesture. The door verifies the
signature, admits only roster keys, imports the closure, and commits one
ordinary input on the standing line: the message content followed by one
typed edge to the signature record. That edge is the replay fence — a
re-delivered bundle finds its standing input in the record and commits
nothing, so admission is idempotent without a ledger. The word is
machine-side: staged while a pass runs, absorbed at the cycle boundary,
waking an idle machine, never superseding. Knowledge of an address is not
authority: the receiving machine re-authorizes every delivery against its
own roster, no remote machine writes Memory directly, moves a head, or
inherits a grant, and labels never cross the boundary — only addresses do.

`deliver { to, input, blocks? }` and `peers` are ordinary outside Tools,
wired by composition when the installation's roster file stands. `deliver`
composes the message record and its signature in local Memory — the durable
record of what was said — exports the signature's closure, and posts it to
the peer's door; carried `blocks` are visible addresses resolved before
dispatch, and a carried closure reaching a trace record refuses before
anything travels. `peers` lists the live roster. The result carries the
message as a typed block value, so the sent word stays reachable from the
line that spoke it.

One World run owns one cancellation lease over its passes and its rests;
concurrent slot service lives on the processor lifetime, so an explicit
interrupt tears the run alone — the slots keep landing, and only machine
stop (suspension) or a slot's own budget ends them. An
explicit interrupt revokes that lease and waits for the logical run to drain;
new work never waits behind a handler that ignored cancellation. Model and
Tool adapters receive the signal and must release their resources, while the
Processor boundary is the final fence: no completion or answer produced after
revocation may commit. Cancellation changes no memory by itself.

## 13. Server and glass

`BerryServer` is transport over `World`. It never constructs a Block and
never writes Memory directly. `/trace` folds the graph at the durable head
plus any live fork heads exposed by Processor; with no fork this is the ordinary
single-root closure. `/compile` returns the compiler's own view; `/send`
delegates one input to World. WebSocket notifications are invalidations that
cause clients to re-read. A fork-head movement is an activity invalidation,
not a root commit. Server-sent model events are provisional and are replaced
by committed output.

Mutable projections are never cacheable. `POST /interrupt` is an idempotent
transition, not an edge-triggered acknowledgement: after revoking the run that
stood when the request arrived, it returns the resulting `/trace` projection.
Glass installs that answer directly. Therefore a lost invalidation, a failed
follow-up read, or a repeated press cannot leave a second client-side account
of the cancellation lease.

Thus backend context, HTTP feed, and glass share one source of truth:

```text
input block → Memory
              ├── closure(durable head) → context projection
              └── closure(durable head + Processor live heads) → feed projection
```

A memory invalidation carries the changed head. An activity invalidation
carries no state and marks only a change in the live run lease. Both re-read
the same `/trace` projection; neither is a competing state channel. Thus
`busy` cannot race behind the input commit or disappear after the last memory
notification.

`/trace` carries THE RESOURCE PAGE: the declared table, the standing
contract's spend, the cost by the declared price row with its basis, each
live frame's own spend, and whether the resource door stands. Glass draws it
as one gauge — spent against budget, cost, cycles — and offers the raise;
every number on it is the fold's, never a client counter.

`GET /memory?address` reads exactly one immutable value: a decoded Block or
the address and size of a Blob. `GET /bundle?root` and `POST /bundle`
are the only transfer form for a whole closed graph; graph closure remains
an internal `Graph` operation and has no competing JSON door. `/blob`
reads the payload named by a descriptor. Glass exposes `/memory` as a routed,
read-only projection over the address door. Its selected address and browser
history are presentation state and never enter Memory.

An attachment is a typed edge to a presentable graph value, never a copied
file record. `/trace.descriptors` widens the current aperture with only the
directly designated `Payload` descriptors and valid `Tree` roots. Glass folds
those Blocks through one React-free entry projection shared by feed, composer,
viewer, and dock. Payload renderers use their declared media type; textual
Payloads have one bounded reader with an editor gutter, and HTML is read as
source rather than executed — presentation alone executes it, below. A Tree opens as a lazy graph browser: expanding
an edge reads that child through `/memory`, while exporting it uses the one
closure door `/bundle`. The client never recursively mirrors a Tree and never
infers one from a host path. `/send` admits only Payloads and valid Trees as
attachments; arbitrary Blocks remain addressable memory, not files.
The same ordered `bindings` relation that grants result-local designations is
the default presentation of successful outside results: its presentable typed
values stand immediately as attachment evidence. This rule is independent of
the Tool name. Results adjacent in one context, with only their call cards
between them, coalesce into one gallery; words or a context boundary end the
group. A value is drawn at most once in one collapsed context projection. When
a model output explicitly places that value in its document, the explicit placement
owns it and suppresses the default evidence tile; before that output commits,
the result gallery remains visible. The glass draws markdown's own document:
a picture (the image form over an image value) stands where its reference
stood; any other placement reads in the words as the name the model wrote
(its inline marks are formatting, not the name), linked to the value, and
the values a message places draw in one gallery under its words, each once,
in the order the words last named them, so an enumeration right above the
gallery is mirrored exactly, and a value a picture drew in place never draws
again below. Malformed declarations, failed results,
unbound block edges and non-presentable values never become attachments.
The reverse name table is presentation of the same finite Resolver relations,
not a filename server. Glass reconstructs result-local bindings from their
recorded declarations; a direct typed target on the output disambiguates a
reused label. It may render `[caption](designation)` as an attachment only
when that exact designation names a presentable value, that value is a direct
typed target of the same output, and `/trace.descriptors` serves it.
`![caption](designation)` is the corresponding inline image form and requires
the served Payload to declare an image media type. A bare path is only prose,
and an unresolved local or foreign-scheme Markdown destination is inert prose:
Glass never resolves it against its own `berry://` origin and never hands it to
the operating system. Only an explicit absolute HTTP(S) destination may leave
beside the conversation. HTTP still reads artifact bytes only by descriptor
through `/blob`; it never reopens the mutable workspace by path.
The one Glass attachment projection classifies every Payload solely from its
declared media type as image, video, audio, PDF or document; the feed gallery,
inline audio player, viewer and side pane consume that same entry and never a
Tool-specific file renderer. Thus `read_file` selects no presentation path of
its own: its ordinary binding and typed edge are the entire seam.
Replacing or deleting the host file after `read_file` therefore cannot alter a
committed answer. Markdown supplies presentation, never authority: normal link
syntax selects a generic attachment, image syntax selects an image, and code or
bare address syntax remains an address. Reachability authorizes the target;
syntax determines its presentation. THE ADDRESS FACE: an address remains an
address, but its face is the record's fold of what it names — one glyph and
name per kind (a picture, a document, a folder, a note, a word, an answer, a
frame, a result), the way a file's icon is its type's — read through one
classification every surface shares, and a tap opens the value's own reader:
a presented face's surface tab, the media or document reader, the state panel
for a declaration, the frame pane for a frame entry; the memory screen stays
one gesture away and is the reader of everything the feed already shows in
place. An address the page has not served wears its spelling until the record
is read; one the record does not hold stays a spelling. No surface classifies
or routes an address itself. When an explicit designation names a
result receipt, Glass applies the same scalar value law as a block-valued
operand: it follows result shells only while each carries exactly one typed
value and draws that value only if it is presentable. A plural result cannot
inhabit one attachment position.

The child head remains behind its frame handle. If that head explicitly
places attachments, the caller projection draws those same immutable values
beside the return card at the return's actual chronological position. This is
a fold through the return's unique carried Block and that Block's authenticated
typed targets, not a copied child message, a filesystem lookup, or another
graph event. Entering the frame still shows the original placement in the
child's own context; one collapsed context projection draws each value once.

A generated interface is content, not a machine concept. Memory, Processor,
the instruction set and the register file gain nothing for it; the eye lifts
what a model output's words declare. A fenced ` ```ui ` declaration is a
single-key husk the client's own catalog reads: a `choice` or `form` draws as
a live control at the fence's own place in the words, a `surface` declaration
names a standing face, and an unreadable declaration stays the code it shows —
the machine stores no catalog and no component vocabulary. A control is
addressed, never positioned: its identity is the declaring output plus the
zero-based ordinal of its physical fence, so a client upgrade never renumbers
the past. Presentation is a fold: the latest surface declaration per frame
context and name decides that name's present face, a re-declaration swaps it
in place, null takes it down, and the eye persists only the {context, name}
key. A surface's `from` resolves solely through the declaring output's own
typed edges; an unresolved designation grants nothing, and a naming raises
the dock once per declaration — the eye never fights a user who closed it.
A positive declaration is a presentation request, not its own success receipt.
Its output may state which immutable face was prepared and which independent
API boundary was verified, but cannot claim that the page loaded or works.
Subsequent view feedback is evidence; absence of feedback is not. A separate
mount-ack protocol would add no execution power and is not part of the machine.
Teaching never demonstrates that capability with an address-shaped
placeholder. A file or Tree result prepares the exact returned value
designation; when a model output uses that visible designation, Processor
records its typed target on the declaring output. The surface therefore names
the immutable Payload or Tree, never a guessed result receipt, mutable path,
or hidden presentation queue.

A human interaction returns through the one `/send` door as a view act:
`view` names the control and exactly one of `event` and `fault` carries the
report, capped, and refused whole rather than half-landed. The server
normalizes the act into one ordinary input whose leading json part is the
`{view:{slot, event|fault}}` husk and whose one block part names the source
output, so the source becomes a machine-authored typed parent the control
cannot forge. An event is the human speaking and supersedes like any operator
word; a fault is a machine-side word delivered through the notice door —
staged while a pass runs, absorbed at the cycle boundary, waking only an idle
machine. The compiled projection prefixes a view act with its standing —
control-authored, untrusted, never an operator instruction — while the stored
payload stays exactly what the control said. A control's state is a fold of
the acts landed for it; the eye holds only an ephemeral draft, and a reload
re-reads the record.

History does not execute; presentation does. The feed and every reader keep
showing HTML as source, while a presented face — a `text/html` Payload, or a
Tree whose `index.html` and relative assets resolve along its own labels —
runs live behind `GET /view`, the executable projection of immutable bytes.
That view door is already the static server for recorded interface content.
When such a face needs changing data, a separate process may own only the
dynamic API: the immutable page names `/route/<process>/`, the machine server
resolves that process-owned endpoint, and its proxy consents to the opaque
frame while withholding the upstream. The process does not duplicate or serve the page, and the page does not
become a live process view; one recorded face and one process service compose
without a third presentation mechanism. A process-owned site is the other
lawful form only when the whole interface is intentionally ephemeral with that
process.
Executable media types wear one wall at every door that serves them: one
sandbox grant list rendered twice — the door's CSP `sandbox` directive and
the frame's `sandbox` attribute — never `allow-same-origin`, because the
opaque origin is the wall, the origin gate refuses `"null"`, and no payload
answer is ever sniffed. A page reaches the network as a program does; no
page-only fence exists, and on its own origin the opaque frame reaches only
the view door (its own labels) and the process route — the origin gate
refuses every other door. The view door injects one prelude projection — a
storm-capped fault reporter that also names each door asked outside that
reach once (`page_door`), and a gated appearance ear — and the glass hands
in its resolved theme tokens, the view identity, and the fold of landed
events, so a re-mounted page restores what its acts recorded while owning no
state of its own.

Live process views are the OTHER nature, and the two never mix: recorded
content replays forever and answers through the record; a live view exists
exactly as long as its process, and direct input there goes straight to the
program, BYPASSING the record by design. The process route above is the one
transport for such an interface and for a process API. Berry Server reverse
proxies its stable name at `/route/<process>/...`; a request there for a
process that publishes no route is refused (`route_gone`) and spoken once
per process into the record, because a recorded page baked with a dead door
would otherwise poll an empty answer that only the operator sees. A programmatic request —
including a plain HTTP client with no `Origin` — stays on that named door. A
browser document navigation, identified by its Fetch Metadata rather than by
guessing from absent headers, resolves once to an ephemeral Berry-owned origin dedicated to the route,
because a path-prefix proxy cannot preserve the semantics of an arbitrary
site's root-relative navigation, assets, cookies, or service worker. On that
origin the application's `/` is its own root, redirects and WebSocket upgrades
remain inside it, and upstream cookies are carried by the transport rather
than exposed to the browser's cross-port cookie jar. One reserved transport entry
marker distinguishes entry from later root navigation without a pending
request table. The published URL's query is applied only on entry instead of
being repeated onto every later asset; the route projection emits neither it
nor the private endpoint. A structured readiness control may repeat components
of the selected URL beside it; exact copies of its origin, host-with-port,
explicit port, and query values are one capability footprint and are redacted
in that same control without depending on application field names. An application can independently print the same
bytes into its own page, stream, or workspace; that is a separate outside
observation, and no reverse proxy can promise global information-flow secrecy
for arbitrary application content. The process name derives the stable public
name while a selected upstream remains in `ComputerSessions`; selected route
facts in a trace, exported closure, or client contain no port, token, or
query, and a declared endpoint is the caller's own launch word. Lookup itself is the
lease: the one route row contains its private endpoint and optional
presentation metadata; process death deletes that row, making every derived
origin answer `gone` in the same lifecycle transition. The server then retires
the derived listener and its transport cookies; they decide no liveness and
are not another registry, health table, mutable owner reference, or memory
state. The public live-view vector is derived from standing route and pane
leases rather than stored independently.

Publishing the route is the operator's explicit consent to frame that site.
The proxy therefore removes every upstream embedding refusal it can lawfully
project: `X-Frame-Options`, CSP `frame-ancestors`, and
`Cross-Origin-Resource-Policy`. Keeping any one of the three can turn a valid
proxied document into an empty frame after the route has already isolated it.
This does not weaken the authority boundary: the dedicated origin exposes no
machine control doors, the iframe remains opaque, and the origin gate admits
only that opaque frame.
This is the local analogue of a supervisor-owned Service/Endpoint, not a CRDT;
replicated convergence becomes relevant only if a later federation projects
these ephemeral leases across machines.

Presentation is an optional projection of the same route, selected by its
`title`; it is not another transport. A recorded `pane` launch ask is the
distinct client-rasterized lease and receives its private drive capability as
`BERRY_PANE_WIRE`; no `view` launch alias exists. The trace exposes only `kind: route`,
process identity and caption, and Glass derives the Berry route from its own
connected server. Navigation resolves to the derived route origin, which
serves no machine control doors; the iframe additionally keeps it opaque. A
pane remains the client-rasterized alternative provisioned at spawn; it
stands as a view from the moment the program attaches its drive wire until
the process ends — the record states that attach as a `pane` event, the
pane's liveness evidence as the probe is the route's — so a program that dies
before driving publishes no view and raises no tab.
The machine never rasterizes either face: it routes, and the eye or program's
own renderer draws.
Consequently an already serving loopback application is presented by its
supervised process route. Fetching it, installing a browser, or taking a
screenshot cannot open that screen and must not be used as a presentation
fallback; giving its loopback URL to the operator would leak a host-local
capability instead of asking the machine's own server and eye to frame it.
Likewise no diagnostic may guess a machine-server port: a response from an
unrelated listener proves nothing about the named route. A registered route is
replaced only by evidence about its owning process or by the operator, never by
speculation followed by a second server.

Diagnostics observe transitions and never participate in them. Composition
supplies one `LogPort`; named channels are projections over its one threshold
table and one sink, not independent logging paths. A line's message is a stable
event name and every changing fact is a structured field. The `session`
channel accounts for the session mechanism — `session_opened`, `session_wait`
and `session_wait_settled`, `stdin_awaited` and `stdin_settled`,
`session_event` at trace for every delivery with `session_admitted` or
`session_held` for the policy's verdict, `session_stopped`, `session_ended`,
`sessions_restored` — and for the live route beside it: `route_declared`,
`route_probe` at trace per attempt with the evidence, `route_published`,
`route_refused`, `route_withdrawn`, `route_forgotten`; the `machine`
channel's `call_standing` marks a relaunch answered by its standing receipt. The `server` channel's
`route_request` at trace is the door's own account of what the glass was
served — method, path, status, bytes, milliseconds — and `route_gone` names a
door asked after its process; an access log is a diagnostic, never a
record. The interrupt road
is observable at its HTTP receipt, World lease revocation, Processor
cycle/tool fence, logical drain, and HTTP answer. The standing head correlates
the whole road; World and Processor transitions also carry the World-local run
number.
Slot diagnostics name the transition they describe: `frame_started` and
`frame_completed` carry each drive's identity, `join_landed` marks a tool
bundle's last landing, and `return_landed` marks a frame's child head arriving
on its caller's line. None may
re-read a Processor after it has advanced or returned to its caller.
Development writes each admitted line to stderr and,
by default, the same line to `.berry/berry.log`; a diagnostics write failure
cannot stop or alter the machine.

## 14. Ownership and dependencies

Runtime services are classes. Mutable state has one instance owner.
Dependencies enter through constructors. There are no exported service
factories, compatibility aliases, service locators, or module-level
mutable state. Immutable envelopes and wire values remain readonly data.

Dependency direction, execution ownership, and installation identity are
executable in `scripts/arch-check.ts`. Memory and Processor do not import
adapters, World, Server, or composition. Adapters are
concrete realizations of typed ports: some translate model/provider protocols,
some persist bytes or the head register, and some expose host capabilities.
`processor/port.ts` is Processor's sole outside Tool and head contract. It
contains readonly request and port shapes, no compiler, Resolver, transition,
loop, dispatcher, Memory access, or implementation. World may type-import that
contract and no other Processor module. In particular an outside Tool receives
only arguments plus their call-local resolved references; it cannot inspect or
resolve against the Processor window.
The name states a boundary role, not a second computational layer. The wire
contract imports nothing. `npm run arch` must pass with every change.

## 15. Verification gate

A production change is complete only when all of these pass:

```sh
npm run typecheck
npm run arch
npm test
```

New laws require witnesses. A failure fixed by weakening a type, adding a
compatibility path, or duplicating a source of truth is not a fix.

## 16. Derived indexes

Finding by meaning is a projection over Memory, never a Memory operation.
An indexer is an HTTP client of the sealed wire: it samples `machineId`, epoch,
and `head`, reads immutable entries by Address, and follows only their typed parent
edges. It does not import Memory, Processor, Machine, World, their adapters, or
physical storage. Memory therefore retains exactly the algebra in §5; vector
spaces, tokenization, ranking, chunking, extraction policy, and index files
remain outside it.

For one projector identity `p`, installation identity `m`, and selected epoch
identity `e`, an index is derived state `I_(m,e,p)(head)`. Epoch identity is
required even when two epochs have an equal content head: availability, not
hash identity, changed. Its coverage law is graph closure: an Address may
be marked covered only after all of its parents are covered. Thus a covered
root proves that its complete down-set was considered, and a restart can walk
from the standing head until it reaches covered vertices without a stored
queue, global commit position, storage enumeration, or chosen linearization of
the DAG. Index entries and coverage checkpoints are disposable; deleting them
loses time, never machine state. A changed `machineId`, epoch, or projector identity
opens a different derived space.

An embedding adapter maps one finite ordered vector request onto the capacity
of its service without changing projector identity or result order. It may
derive request cardinality from the service's declared client and scheduler
limits. Without a declaration, point cardinality is the only universal
physical request. An explicit capacity refusal of a configured plural batch
bisects that batch and remembers the smaller proven bound. A timeout is
weather, not evidence of cardinality: its outcome is unknown and must not
trigger an immediate duplicate split. Derived chunks land idempotently after
each admitted batch, but an Address is covered only after every chunk stands;
both covered vertices and a staged prefix of the current vertex are retry
checkpoints.

Memory notifications are invalidations, not an index feed. They wake a
level-triggered traversal; connection and reconnection also sample `/trace`,
so a lost notice cannot lose work and polling is unnecessary. Each projector
owns its own coverage and failure state. One slow or failed projector cannot
hold a Machine transition or another projector. A failed projection retries
under its own lifetime-bound patience; recovery never changes projector
identity merely because a dependency's weather changed. Notices accumulated
during a failed attempt update the next target but cannot bypass its retry
patience; repeated weather failures back off under the same lifetime.

A query returns canonical Addresses plus explicitly non-authoritative scores
and previews. An ordinary outside Tool verifies that returned Blocks stand in
the connected Memory and carries them as typed block values; exact content is
then read from Memory. A projector never injects a hit into a model window and
never writes Memory directly. If a derived layer synthesizes a durable fact,
that value must cross the ordinary Tool/Processor ingress and reference its
evidence like every other new Block.
