# Berry — the architecture of a language machine

A language machine is a computer whose finite control is a language
model and whose memory is an append-only Merkle DAG. This document is the
canon of the machine as it stands: what is forced, what was chosen, where
each law lives in the code, and what is deliberately not here yet. The
derivation behind it is the research (`research/processor-foundation.md`,
`research/merkle-dag-llm-processor.md`, `research/monitor-foundation.md` —
local to the repository); the witnesses are the tests; the code states
every law once, at the one place it is enforced. The previous canon (the
first core, with its monitor of switch/attach/send) stands in the git
history before this file's rewrite.

## 0. Method

- **Forced before chosen.** A mechanism enters the machine only when the
  research shows it forced (by the axioms of the medium, the executor or
  the open world) or when a live tape convicts its absence. Chosen things
  are named as decisions (D1–D18 of the research) and have one place.
- **One statement per law.** A law is written where it is enforced — a
  gate, a composer, a reader — and nowhere else; a second statement is
  drift. Names come from the CS canon (git, the OS, the CPU) and say the
  literal action; anthropomorphism, "code", "disk", "handle", "path" are
  anti-names on the machine layer.
- **The tape convicts, the law answers.** A failure on a live tape is
  reproduced by replaying the window against the wire; the fix is an
  invariant at a gate, never a prompt patch for a mechanism defect.
- **Witnesses.** Every law has a test that fails without it: the
  processor's invariants I1–I23 in `tests/processor.test.ts`, universality
  in `tests/universality.test.ts`, the memory and the world in
  `tests/tape.test.ts`, `tests/directory.test.ts`, `tests/machine.test.ts`,
  `tests/server.test.ts`, the dialect in `tests/chat-wire.test.ts`.

## 1. The organs

| Organ | What it is | Where |
|---|---|---|
| **tape** | the memory: a Merkle DAG of records, append-only, content-addressed; leaves for payloads; the closure and its byte form, the bundle; the tree form | `tape/` |
| **processor** | the CPU: one step = compile → infer → parse → append → commit; registers head/base/tag/frame; the ISA `load / store / set / call` (LD / ST / MOV / CALL); exceptions; replay and restore | `processor/` |
| **world** | the ports and devices: the port (inputs as events, the boot block, the reset rule), the bundle door (the import law), the clock; the devices `date`, `web-fetch`, `web-search` | `world/`, `adapters/web-fetch.ts`, `adapters/serper.ts` |
| **adapters** | dialects and media: the chat dialect and its stream fold, the model catalog, the vendor seats, file and memory storage | `adapters/`, `model/`, `catalog/` |
| **machine** | the composition: one directory is one machine (`tape.log`, `blobs/`, `head`); the start takes a closure or nothing; firmware, decides nothing | `machine.ts`, `main.ts`, `scripts/console.ts` |
| **endpoint / clients** | the HTTP/WS endpoint over the machine and the clients that render the tape | `server/`, `clients/` |
| **monitor** | the next layer — processes, scheduling, waiting, compaction; NOT in this tree yet | `research/monitor-foundation.md` |

The machine has no disk. Its memory is the tape; the one unit of exchange
between the memory and the world is the closure; what the world calls
files exist only as records and leaves once inside.

## 2. The tape — memory

**Records.** A record is `{ parents, body, provenance }` serialized by
the one canonical serializer (sorted keys, no whitespace, UTF-8); its
hash is `sha256:<64 hex>` of its bytes under the RECORD domain byte,
leaves under the LEAF domain byte (RFC 9162 domain separation: the bytes
of one kind never carry the name of the other). Kinds: `input` (the
world spoke), `output` (the model's turn: a completion with words and
calls, the registers after the step — base, frame — and the tag),
`result` (a call's answer, paired to the output by address and slot),
`data` (a stored value: words, a note, a tree), `bytes` (a payload
descriptor: media type, size, the leaves). Provenance says whose hand
wrote it: `world`, `model`, `processor`.

**The medium axioms (M1–M4).** Names are hashes of content (a clash is a
trap, never a second content under one name); the store only grows —
there is no overwrite, no delete, no "was it new"; every parent of a
record stands before the record (M3 at append; a leaf stands before the
descriptor that names it); the tip is never found by scanning — only the
durable root restores it. The register file is the one mutable cell.

**Leaves.** A payload larger than a leaf (256 KiB) is a chunk tree of
leaves behind a `bytes` descriptor; leaves are written first and verified
by their own hash on every read; the leaf store is a device of the
composition (`adapters/file-storage.ts`, `memory-storage.ts`).

**The closure and the bundle.** The closure of a root is everything it
reaches; its byte form is the BUNDLE (`tape/bundle.ts`): record lines in
commit order (leaves before roots), an empty line, then each leaf framed
by its address line and its exact size — no header, no count, no
manifest; a hole, a reorder, a flipped byte is undecodable. The form has
one shape and two ends, `bundleOf` (a stream out) and `openBundle` (a
stream in), and no whole-in-memory twin: a closure never stands whole in
RAM on its way in or out.

**The tree form.** `{ tree: { name: address } }` with every child also a
typed block part — the one convention of named children (git's tree
object), composed by the world's converter for the image; a tree reads
as its names beside their addresses, every hop is a load. It is a
payload grammar of the tape, never an instruction.

## 3. The address

The window is addressed memory. Every message begins with its record's
address in brackets — the column, `[#1a2b3c4d5e6f]` — and every record
named inside a message shows as an address: `#` and twelve hex of the
record's hash (a clash inside one visible set falls back to the full
digest). The address is the one operand that reaches the tape: `load`
reads a record by it, `set { base }` moves the window to it, a written
address is a citation; there is no other way to name a record — no name,
no path. **The window shows no raw hash**: every visible name it writes —
the column, a collapsed line, an address inside a json, a json's keys —
is spelled by the step's table (`processor/address.ts`). **And spelling
is delivery**: the render is the one authority on what the window handed
the executor — a name it spells beyond the enumerated visible set (a
range's columns) enters the table by the act (`processor/compile.ts`),
so a shown column the executor may not copy is unrepresentable (read off
a live tape: a range showed a note's column, the table lacked it, and
the executor was refused its own honest copy three turns running).

**The visible set** (Miller's lemma): the executor may write only the
addresses rendered in its window, delivered to it (a load's target's
names, a call's value), the names the system text renders, and the
registers' own; an operand that IS an address dereferences — it names a
record of the table or the call is refused (`address_not_found`) without
a lookup (forced: the visible-set law). THE COPY LAW (chosen, G3 read
literally) over what the executor HANDS TO THE MACHINE — an operand, a
note for `store`, a child's `input`, a query: the
window is its one source of tokens — a token the window shows nowhere
(invented, or recalled from a window that is gone) is a preimage guess,
and the call is refused before anything is written (one scanner,
`designatedIn`), so no note, no
argument with an invented name
ever stands; a token the window shows but does not name (a routine's
example, a refusal's quote, a dead name inside a loaded note) is a copy —
prose that names nothing, admitted (`Context.shown`). THE WORDS ARE
SPEECH: in the executor's own words a visible name is a designation and
any other token is prose — never refused, never an edge (the theory's
position: a live model
narrating a method with illustrative addresses was refused whole, to no
one's gain). An operand that is one bracketed
address — the column copied whole — reads as the address it shows (the
one reader of the operand's notation, `processor/parse.ts`); a bracketed
token inside prose that names nothing visible is the column's echo and
leaves the words.

**A written address is an edge.** Wherever the executor writes a visible
address — in its words, inside a stored note, in a call's `input` — the
named record rides the output as a typed block part, a parent by the
closure law, and stays loadable after the window moves on. A stored note
that names records by address is a structure: one name and its address
per line is a list, a queue, a table of results; a symbol and one address
is a cell of a chain; loading the note brings every named record back
into the window. Structures are notes; `store` is the one write.

## 4. The processor

**The step** (`processor/step.ts`): compile the window from the registers
and the tape → one oracle call (exactly one accepted sample; retries
inside the step) → parse the completion against the step's tools and the
visible set → append the record → commit the head. Nothing of the output
survives the step outside the record (Rep): the configuration is a
function of the log, and replay (`processor/replay.ts`) recomputes every
window the oracle ever saw without the oracle.

**Registers** (`processor/registers.ts`): `head` (the tip of the chain),
`base` (the window's cursor), `tag` (the genesis — the block the
computation was born from; its projection is the system text at the
top), `frame` (under a closed call, the call record). Between steps the
register file holds names only; every output carries base, frame and tag
(registers as nodes), so restore reads one record. **The spine** is the
chain along `parents[0]` — inputs, outputs, results and the genesis they
grow from; the image's records the genesis names are not the chain; one
walker (`spineOf`) serves the loop, the window, restore and replay.

**The window** (`processor/compile.ts`), a deterministic projection of the
registers' closure into at most W characters:
- the system text — the projection of the record the frame names as the
  DECLARATION: the genesis at the top (it carries the words the port
  composed at power-on and names what the line starts with), the record
  at `system` under a closed call;
- THE ARGUMENT STANDS — the input the run answers heads the window
  wherever the base stands (inside base..head a message; below the base
  the first message, never collapsed); under a closed call the call's
  `input`, under the call record's address;
- THE MESSAGES ARE THE SPINE from the base (exclusive) up to the head —
  this computation's chain alone, O(window) reads per step; what hangs off
  the chain (a stored value, a child's records behind a resume) is reached
  by address, never rendered;
- a load's answer expands the named record one level (its readable text,
  the slice the call asked for, its `parents:` line); a closed call's
  value expands one level; a data or bytes record is never a message;
- THE ZIPPER — no block enters whole beyond `zipper` characters; a long
  record shows a focus and a tail naming `load { from, offset }`; a
  textual payload reads off the leaves; a binary payload states itself —
  and THE WINDOW NAMES ITS PAYLOADS: a binary descriptor the window
  expands (an attachment, a load's target) stands beside its stated line
  as a payload block — its name, media type and size, never its bytes; the
  processor knows bytes and media types and nothing of pictures: the
  oracle's adapter, a device, reads the payload off memory by name and
  carries it the way its dialect and its model's modalities allow, or not;
- THE COLLAPSE — when the rendering exceeds W the oldest messages collapse
  to their address lines, never the argument's, never the head's; a core
  that still exceeds W is `context_overflow`.

**The ISA** (`processor/loop.ts` declares and serves it):
- `load { from, to?, offset? }` — read memory into the next window: one
  record by its address, or with `to` a RANGE — the chain's records from
  `from` up to `to`, oldest first (block transfer: S/360 MVC, git A..B;
  the ends stand on one chain, `from` behind `to`, or the call is
  refused; a range past the zipper budget cuts between records and names
  where to continue — the cursor of a stretch is an address, as the
  cursor of one value is an `offset`). A pair that names one record is a
  pointer to it (the store's pair reads as the stored words); a tree as
  its names beside their addresses; every hop a load.
- `store { text }` — append a data record under the model's hand; the
  pair names it; the addresses written in the text are its edges (the
  note is a save-point).
- `set { base }` — THE REGISTER WRITE (MOV reg): the executor's one
  writable register, validated whole or refused whole; head, tag and
  frame are the machine's, an unknown key is refused. `base` — move the
  window's cursor forward. EVERY VISIBLE ADDRESS HAS A POSITION ON THE
  CHAIN (`positionOf`): a record of the chain stands for itself; a value
  hanging off the chain — a stored note, a loaded record — stands where
  it entered the window, the earliest message since the base that names
  it (the pair that answered the store, the result that loaded it); a
  visible name no message of the window names has no position and is
  refused. THE CURSOR IS A RATCHET — a position at or before the base is
  refused; what was moved past is read by address, never by moving back
  (the Lag window of the research: deleted at the left, appended at the
  right). THE MOVE CARRIES ITS STATE — between steps the executor holds
  nothing (E3); what survives a move is what stands after the target,
  and the moving turn's OWN WORDS stand after it (the turn is at the
  head): they are the carry — a bare move is refused, and so is a cut to
  this very turn (`base: "head"` — it would drop the words with the
  move), and so is a move whose words name no address while the turn
  stores and loads nothing (THE GATE OF THE CARRY: an unnamed carry is
  not a carry, and the cutting turn is the last moment the addresses are
  still in view to copy — read off a live tape: an announced carry
  naming nothing, the queue gone with the stretch, the child returning
  placeholders and the caller rebuilding state for a hundred records).
  THE CUT STANDS AS ITS NAME (`compile.ts`; BLIND/truncate,
  Miller: a blinded position is replaced by its name): the base record —
  the message the window begins after — stands at the head of the
  stretch as its address line, the way a folded message does, so the
  executor sees where its window was cut and can name or load the base;
  nothing at the genesis or at a frame's start. THE ANSWER NAMES WHAT
  THE EXECUTOR NAMED — `base set past [#…]`, the operand as its edge,
  never the chain position (a record behind the window's edge, in the
  machine's terms — a live model read it as "the address of a result"
  and went looking for it) — AND STATES WHAT THE MOVE DID: how many
  records left the window and how many this turn keeps by name (the
  gauge; the ack is the executor's only memory of its act — a live
  model announced a carry, named nothing, and lost its thread past the
  cut); the position is the base register, carried
  by the next record's own `base` field; restore recomputes it from the
  pair the way the loop did (`registers.ts setOf`).
- `call { system, base, input?, tools?, frame? }` — THE CLOSED CALL IS
  AN ACTIVATION RECORD, and THE CHILD'S WINDOW IS AN OPERAND (the
  lattice of forms): the call record is the child's head and frame under
  the caller's own tag (a subroutine, not a process); `system` is an
  ADDRESS — the record it names, any record, is the child's declaration
  (the frame is the declaration's carrier); `input`, when given, its
  argument — the first message of its window; `base` — REQUIRED — names
  where the child's window begins: `"head"` — this very call, a clean
  window (the closed form; a call naming no window is ambiguous between
  two forms and refused, as a mute move is); `"base"` — the caller's own
  base, the child sees the caller's whole window (the classical call —
  a child OVER the trajectory: a summary, a review); a visible address —
  that position of the caller's chain. `tools` narrows the child's
  permissions to a subset of the caller's (D17, monotone along the
  frames). `frame`, left out, makes this call the child's frame — the
  child's end_turn writes the resume record on the caller's chain with
  the value as a link and restores the caller's registers from the
  frame; `frame: "frame"` MARKS THE TAIL — no value ever lands at this
  call: the return passes tail frames by to the nearest non-tail
  ancestor's call (`registers.ts landingOf` — the tail call), and when
  the whole ancestry is tail-marked the child's halt is the terminal
  record (exec: the same computation under a new declaration, no way
  back). Restore re-derives the child's file off the call record alone
  (`registers.ts childRegistersOf`). A procedure of arity zero runs on
  its declaration alone.
- A turn of words with no call ENDS THE RUN (D14: the terminal record);
  under a frame it returns. A budget of steps is the watchdog.

**Permissions — THE DECLARATIONS ARE DATA OF THE LOG** (`processor/tools.ts`):
the words a step may call, as the model sees them (the processor's four
and the world's devices), are a record of the world written when the
processor is composed and named by the genesis under the role `tools` —
the device table in memory; the step reads its list off the tag, never
off the composition; a frame narrows it by the call's `tools`. Replay
needs no composition. Changed declarations are a changed birth.

**Exceptions** (`processor/exceptions.ts`; every class has a producer):
`output_overflow`, `parse_failure`, `unknown_tool`, `address_not_found`,
`stuck` (a declared word nobody serves) — recorded as a trap: the turn as
spoken stands in the log, and the trap-record names the class so the
executor sees it and the run goes on; `context_overflow`, `halted`,
`infer_failed`, `name_clash`, `parents_missing` — thrown upward and ended
with a watchdog record the model never sees. The empty turn is a trap,
never a silent stop.

**Universality** is witnessed (I14): a finite table runs a Turing machine
on two chains of stored notes through `store / load / set` alone, the
window a constant size while the tape grows.

## 5. Power-on and the world

**The start takes a closure, optionally, and the start parameters —
nothing else.** The seed (`seed/`) is a directory outside the machine;
`run dev` is the bootloader: it folds the seed into a bundle with the
shell utility (`scripts/bundle.ts`, `scripts/directory.ts` — the
directory ↔ closure converter: a small UTF-8 file a text record, anything
else a payload whose leaves are mapped onto the file and stream out) and
hands the machine the file (`BERRY_IMAGE`), which the composition root
streams in. The tape takes the bundle by THE IMPORT LAW
(`world/bundle.ts`: verify ∘ append — records judged first, every parent
standing or traveling earlier, provenance `world`, data and bytes alone;
then the leaves, each verified; whole or nothing) — that closure is the
IMAGE; its root is the bundle's one tip. Nothing of the seed is copied
into the machine; the machine knows no directory, no seed, no file.
Without an image the machine starts from the BARE genesis.

**The boot block** (`world/port.ts`, one layout, one reader): the
declaration (`system.md` at the image's root, or nothing), then one json
part saying the roles of what the line is born holding — `{ image?,
previous?, tools }` — and the same names as block parts. The roles are
SAID, never read off a position. **The reset rule**: a durable root
restores its line; no root loads the boot block as the genesis; a root
whose line was born under another image or other declarations loads the
boot block again — a rebirth naming the previous head (a changed image is
a boot, not a resume). The model is never called at power-on: the write is
the activation.

**The port**: a delivered input is an event — it leads with `{ at }` (the
world's clock; the processor is timeless) and the head it arrived after;
while a run holds the chain the loop is its one writer, the port hands
words to the loop's inbox; the operator's interrupt cuts the run's signal
and the loop records the cut.

**The doors** (`server/server.ts`): `POST /send` (words and attachments —
committed payloads named by address), `POST /blob` (a payload streamed
onto the leaf store, its descriptor on the tape), `GET /blob` (by
descriptor, with ranges), `POST /closure` (a bundle in, by the import
law), `GET /closure?root` (a root's bundle out, streamed), `GET /trace`,
`GET /compile` (the sight), `GET /stream` and `WS /events` (the
transient). Closures in, closures out: the same law as the classical
machine's memory against its I/O.

**The devices**: `date` (the clock), `web-fetch` (a page's words beside
its bytes, the bytes a payload on the tape), `web-search` (when a key
stands). A device is declared in the composition and served by its
handler; the model sees its declaration in the tools record.

## 6. The adapters

**The chat dialect** (`adapters/chat-wire.ts`): the one translation between
the compiled window and the chat-completions wire; the stream fold
assembles the one payload (text deltas, tool calls by slot, the finish
reason, usage), kills the mimicked address column at the start of the
words and a leaked think wrapper (reasoning is aliveness, never content);
pairs calls and results by adjacency with the compile's ids; an unpaired
call writes itself as words, an unpaired result arrives as a user
message; THE CARRIER (`carrierOf`) reads a named payload off memory and
renders the dialect's part under the model's modalities (the catalog's
`reads`: `image/*` as an `image_url` data URI for a model that reads
images; nothing for a kind it does not read) — in user messages alone, a
payload loaded by a bundle's result following the bundle. `readCompletion`
reads the payload into the tape's grammar: halt with the bundle of calls,
`max_tokens` a trap, a provider's filter a policy stop.

**The catalog** (`catalog/models.yaml`, `model/catalog.ts`): providers
(protocol, base URL, the key's environment name) and models (wire id,
context window → W, max_output, `reads`/`emits`, an `upstream` pin for a
router whose hosts differ — measured: a host dropped a third of a model's
tool calls and finished `stop`). A model not in the catalog does not
exist.

## 7. The endpoint and the clients

The endpoint is plain JSON over HTTP with one WebSocket for notifications
that carry no data (a write commits, the client re-reads); the transient
(the model's pass as it forms) fans out over SSE. The clients render the
tape — the feed folds the trace into cards, the sight shows the compiled
window — and speak through the doors; the machine is the only truth.

**The glass is the debugger.** The page's `trace` is THE LINEAGE
(`lineageOf`): the spine and every closed call's chain spliced between
its call record and its resume — the whole computation, frames and all;
`frames` is THE FRAME STACK — the top and every call record of the
lineage with its declaration's address and its state (`current` holds
the machine, `suspended` waits for its child, `returned` has its resume).
THE FRAME IS THE CONTEXT (`clients/app/src/feed.ts`): every item is
attributed by the frame its record carries — an output's `frame`, a
result's call's, an input's the frame it was appended into — read off the
records, never off a table; the closed call's card is the frame's HANDLE:
the collapsed document of a frame folds a child's whole stretch behind
its card (the count, the state off the stack, the spinner while the child
is current and the machine busy), the flat lineage stands one toggle
away, and a tap on the card — or on a row of the stack in the state panel
— opens THE FRAME PANE (`frame-pane.tsx`): the frame's declaration and
argument at the head, its own thread below, nested calls folded again;
the dock's history walks back and forward over the frames like a browser.
Every address anywhere in the glass is drawn by one module
(`address.ts`, `address-link.tsx`): one spelling, one reader of the
notations a model writes, one link.

## 8. Impossible by construction

Overwrite or delete; a dangling edge in the machine's own store; a cycle;
a pointer forward; a name the executor never saw in a record; a window
depending on anything outside the registers' closure; a step that
influenced the future without a record; a halt as a fixed point; a tip
found by scanning; a second executor state between calls; a raw hash in
the window; the base moving backward; a tool list outside the log.

## 9. Not here — the next layer and the world's debts

- **The monitor** (`research/monitor-foundation.md`): processes as
  configurations with a nominal atom (NEW — a nonce in the spawn record),
  the run queue as a record of the monitor's chain, the scheduler at ≥ 2
  live heads (a decision is a record), WAIT/SEAL, COMPACT/GC behind the
  watermark, the exception handler's policy, delivery to processes. The
  processor adds nothing for it; the monitor is data and programs over the
  tape.
- **Federation**: the peer organs of the previous core (`world/peer.ts`,
  `peer.ts`) stand unwired; a peer's message enters by the import law.
- **The computer**: a program-running peripheral (`world/computer.ts`,
  previous core) — a device beside the tape, never a disk of the machine.
- **Time**: the clock stands; the alarm does not (`research/time.md`).
- **Video on the wire**: the catalog may say `reads: video`; the window
  names every binary payload alike — the dialect's carrier renders
  `image/*` today; other kinds await their carrier.

## 10. Vocabulary — code ↔ research

| Research | Code |
|---|---|
| NAME, H∘enc, hash of the canonical bytes | `Hash`, `hashOf(domain, bytes)`, `idOf(draft)` (`tape/hash.ts`, `tape/block.ts`) |
| relocation map, the visible set's spelling | `Address` (`#<12 hex>`), `Addresses` (address ↦ hash), `addressOf` (`processor/address.ts`) |
| APPEND / GET / VERIFY | `tape.append`, `tape.read` (the decode memo), `verifyRead` (`tape/tape.ts`) |
| VIEW, window policy D5 (cursor + links), zipper D2, collapse | `compile` (`processor/compile.ts`), `Limits {contextWindow, zipper, reads}` |
| RECORD, registers as nodes | `recordOf` (`processor/record.ts`), `Registers` |
| DECODE / TEST, the trap | `parse` (`processor/parse.ts`), `trapRecord` (`processor/exceptions.ts`) |
| BASE, the Lag cursor | `set { base }` — the register write, the ratchet, the carry in the moving turn's words (`processor/loop.ts`) |
| CALL / RET frames, the activation record, the form lattice | `call { system, base, input?, tools?, frame? }`, `frame`, `frameCallOf`, `declarationOf`, `landingOf`, `childRegistersOf` |
| permissions D17 as a node reachable from tag | `declarationsOf` / `toolsOf` / `permittedOf` (`processor/tools.ts`), the role `tools` |
| HEAD write, durable root | `commit`, `RefStore` (`processor/ref.ts`) |
| closure, tips, meet; the bundle | `closureOf`, `tips`, `meet` (`tape/closure.ts`); `bundleOf` / `openBundle` (`tape/bundle.ts`) |
| IMPORT = VERIFY ∘ APPEND | `importBundle` (`world/bundle.ts`) |
| the port, the boot block, the reset rule | `Port`, `bootOf`, `bornUnder` (`world/port.ts`) |
| the image (the closure the machine starts from) | `openMachine({ image })` (`machine.ts`) |
