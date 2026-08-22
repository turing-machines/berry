# The Berry Contract — berry-1

Status: **draft**. This text freezes upon the first foreign
implementation (§12); until then it may still be amended. It is the
standalone notation of ARCHITECTURE.md §11: everything needed to read,
write and run a berry tape without reading the reference code. A
conforming implementation is one that passes the kit (§11).

The contract covers the **medium and the machine**: addresses, the
canonical serializer, the record, the chain fold, the registers, the
compile, the stops, the instructions, pairing and erasure.
Everything else — endpoints, transports, monitors, clients, catalogs,
snapshot formats, retry policies, region layout — is deliberately NOT
contract and stays free.

## 1. Addresses

An address is the string `sha256:` followed by 64 lowercase hex digits —
the SHA-256 of the content it names, self-describing so a future
algorithm can coexist. Two readers exist:

- **A record writes addresses canonically or it is not a record**: every
  address inside a durable record is exactly lowercase.
- **Model-written text restores case**: an address read from prose may
  arrive in any case and is lowercased; anything else stays prose.

An address is a function of content alone: identity is assigned by the
write, never supplied.

## 2. The canonical serializer

There is exactly one serialization of durable bytes:

- UTF-8, no whitespace between tokens.
- Object keys sorted lexicographically by UTF-16 code units.
- Strings escaped per JSON with the minimal escape set (`"`, `\`,
  control characters; the usual short forms `\n \t \r \b \f`).
- Numbers must be finite; notation follows the ECMAScript number-to-
  string rules (as in RFC 8785). Writers SHOULD prefer integers.
- `true`, `false`, `null` as themselves.

These rules ARE the JSON Canonicalization Scheme (JCS, RFC 8785): the
canonical text of a json value is its JCS serialization, and the RFC's
appendix vector is a conformance pin. Outside JCS's scope stand the
machine's own laws: the newline-terminated line framing, the `sha256:`
address notation in lowercase hex, and the rule that a non-canonical
notation is not a record — readers validate and hash the bytes as
written, never re-canonicalize.

A record's identity is the SHA-256 of its canonical bytes. **A second
framing of durable bytes does not exist**: the log line, the exchanged
record and the identity all use these exact bytes.

## 3. The record

```
{ "parents": [address, ...], "body": { "kind": string, ... }, "provenance": p }
```

- `parents` — addresses, all canonical. `parents[0]` is the trace edge
  for chain records; the rest are data edges.
- `provenance` — one of `model | processor | monitor | world | process`:
  who authored the record. It is a record of what the admitting port knew,
  never a proof; no reader treats it as authority.
- The **id is not a field**: it is the hash of the record's bytes.
- **Extension is additive**: readers ignore unknown envelope fields; a
  future field changes the identity of new records only and never
  carries load an old reader must understand. Unknown body kinds decode
  whole and stay inert. The framing and these extension rules freeze,
  not the field count.

**The referential closure law.** Every typed address a body names (block parts, a
result's `call`, a descriptor's `blob`) is a direct parent. A composer
builds parents as: the leading trace/base edges, then every exposed
address, deduplicated in that order. The graph therefore carries control
flow and data flow at once, and a closure is a subgraph.

## 4. Body kinds

Content is an array of parts: `{"kind":"text","text":s}` ·
`{"kind":"json","value":v}` · `{"kind":"block","block":address}`.

| kind | shape | meaning |
|---|---|---|
| `input` | `{kind, content, spawn?: address}` | the world spoke — the activation |
| `data` | `{kind, content}` | stored data — inert until fetched, queues nowhere |
| `output` | `{kind, completion, spawn?: address}` | the model spoke |
| `result` | `{kind, call: address, content, at?: number}` | a trap's answer, paired through `call`; `at` names the answered slot of a bundle (absent = 0) |
| `bytes` | `{kind, blob: address, mediaType: string, size: number}` | a byte-blob store descriptor |

`spawn` on an input or output is the CONTEXT TAG: the spawn call of the
context the record belongs to — written by an implementation whose
contexts interleave on one tape, where tape order no longer encodes
attribution. It is additive (absent on every historical record), a
canonical address when present (present-and-null refuses, the same
reading as `call`), a parent by the closure law like every typed address
a body names, and INERT to the fold and the compile below — attribution
is a program's derivation above the core, never the medium's.

A completion is `{"stop": s, "content": parts, "call"?: {"tool": name,
"args": json}, "calls"?: [{"tool", "args"}, ...]}` with `stop` one of
`halt | trap | watchdog | policy` (§8). The bundle notation: arity one
writes `call`, arity above one writes `calls`, and issue order is the
law — results answer slots by `at`; one reader merges the two notations,
no consumer branches on them. A record whose body fails this grammar is
not a record; a record with an unknown `kind` is a record and is inert.
When model text contains `[address]`, admission resolves that address
notation against the local tape and appends each unique standing target
as a block part without changing the text. Thus bracketed notation and its
full typed edge represent one relation; unknown or ambiguous prefixes stay
text. A reader exposes an inline link only when one typed target matches the
notation; the link carries that full target address, never the local prefix.

## 5. The tape

- `append(bytes) → address` — the one write; the address is the OUTPUT.
  Overwriting does not exist as an operation.
- `read(address) → bytes` — self-verifying: the bytes are re-hashed on
  the way out; wrong bytes cannot be served.
- `scan() → addresses in write order` — tape order is machine time.
- Identical content collapses into one record: linking never copies.

**The log encoding**: one record per line, the line being the record's
canonical text, newline-terminated. Junk lines (undecodable bytes) are
inert to every reader. Replaying a log re-assigns every identity.

Large payloads live in a **blob store** beside the tape — write/read/has
by the same address discipline; the tape holds their descriptors, and a
payload is durable before the record that references it.

## 6. The chain fold

One scan pass derives the chain — `{tip?, status, inputQueue}` — total
against junk, holes and forks:

1. Walk the tape in scan order; skip undecodable records.
2. An `input` joins the candidate queue.
3. An `output` or `result` extends the chain only from its tip: the
   first `output` seen is the genesis (a `result` cannot start a chain);
   after that a record extends only if `parents[0]` equals the current
   tip. Anything else is inert.
4. When an `output` extends, all of its parents are marked consumed —
   only an output draws inputs into the turn.
5. When a `result` extends and slot `at` (absent = 0) of the bundle its
   `call` declares calls the tool `close`, the trace is terminal
   (`status: "closed"`) — unless the result's first json part carries a
   `fault` key: a fault states, it closes nothing.
6. The queue is the inputs not consumed, in tape order.

**Refold law**: erase every derived structure and one scan restores the
same facts, bit for bit — on a full tape and on a lawfully pruned one.

**Advancement**: extending the chain is a compare-and-swap on the tip; a
content address never repeats, so ABA is unrepresentable. An input is
not a chain record and never moves the tip.

## 7. The registers

Volatile processor state, never derived from the tape and never stored
on it: `system`, `model`, `base` (control registers — each holds one address;
`base` is the visibility cursor — the window is the range `base..tip`, git's
own notation; elder texts and images spelled it `after`, and a reader of an
image tolerates the elder key),
`tools` (a mask — instruction names), and free `bindings`
(name → address). One write road: a reserved name configures, any other
name binds, `null` unbinds. The `tools` mask only ever narrows, is never
cleared while standing, and can never lose `bind` — lockout is
unrepresentable.

**Resolution** (one law): a written address pins; an exact bound name
(control register or binding) wins next; an ABBREVIATED address — a
unique digest prefix of eight hex or more, with or without the `sha256:`
notation — restores at the reader the way wrong hex case restores (the
tape always carries the full address; a prefix two records share
resolves to nothing — ambiguity is never a guess); a name containing `/`
resolves its first segment and walks tree manifests — late at the root,
pinned below.

**The tree manifest** (frozen convention): a `data` record whose json
part is `{"tree": {name: address, ...}}`, each address also referenced as a
typed block part. Without the typed twin it is not a manifest. Names are
single path segments — never empty, `.`, `..`, or containing a separator.

The short notation is reader tolerance local to one tape. Bundles and
federated messages carry full `sha256:` addresses: prefix uniqueness is
not a fact one machine may export to another.

## 8. Compilation

A pure function of the tape and the registers — the same tip and
registers compile to byte-identical output, always:

1. **Standing part**: if `system` is pinned, its record's content (as
   parts, verbatim). Then, if any register is set or any binding stands,
   one region part:
   `[{"kind":"json","value":{"processor":{"bindings":{...},"system"?,"model"?,"base"?,"tools"?}}}]`
   with addresses as plain strings.
2. **The window**: walk from the tip backwards; stop before reading the
   record `base` names, or at the chain's genesis. Every window message
   carries the ADDRESS COLUMN — `"id"`: the first twelve hex of its own
   record's digest — so the compiled context is addressed memory, not a
   transcript. An `output` becomes
   `{"id":short,"role":"assistant","stop":s,"content":parts,"call"?,"calls"?}`;
   the inputs among its parents (in parent order, then reversed) follow as
   `{"id":short,"role":"user","content":parts}`; the walk continues
   through its first output/result parent. A `result` becomes
   `{"id":short,"role":"result","call":address,"content":parts,"at"?}`
   and continues through `parents[0]`. Anything else ends the walk.
   Reverse the whole window.
3. **Pending**: each queued input, oldest first, as a user message with
   its `"id"`.
4. The context is `{"system":[...],"messages":window+pending,"tools"?}` —
   `tools` present exactly when the mask is set.

The stop vocabulary: `halt` (idle until a foreign write), `trap` (a
synchronous service request; a result record answers it), `watchdog`
(an external counter expired — the supervisor's own preemption wears
`processor` provenance), `policy` (stopped by policy). A faulted turn
(watchdog/policy) consumes nothing: the queue stays outstanding.

## 9. The instructions

Movement, naming and privilege — each axis closed by one word — plus
free `tools/*` names:

- **bind** — write a register: resolve `value` (§7 resolution), refuse
  the unresolvable with a diagnostic fault; `null` unbinds; the mask is
  not bindable — narrowing has its own instruction. The recorded result
  states the act; the pinned block rides the result as a typed block part.
- **mask** — narrow the `tools` mask: the one monotone write — it only
  ever narrows, never clears a standing mask, and never loses `bind`
  (lockout is unrepresentable).
- **load** — read a name's record into the result, led by
  `{loaded, kind, parents}` with full addresses and followed by its
  content. Applies nothing, restores nothing.
- **put** — write a VALUE: a quiet stored `data` record, model
  provenance, activating nothing; the result names its address as a
  json string. Operands compose: `content` (a text part), `json` (one
  arbitrary structured part), and `blocks` (an array of resolved typed
  references riding the value). A json `{tree: {...}}` invokes the
  manifest convention: targets resolve to full addresses and ride as
  block parts. At least one value part is required.
  Identical values collapse; store at an address exists for no one.
- **grep** — read by CONTENT: plain text over every record's words,
  folded case- and diacritic-insensitively in any script; newest first,
  the whole tape including behind the visibility cursor; the asking
  call and the inputs its turn drew never answer themselves; matches
  carry addresses and excerpts. Deliberately not a regular expression —
  a hangable pattern would wedge the step.
- **compact** — move the visibility cursor to the chain block before
  this very call: the compacting turn becomes the window's base and
  everything older leaves sight; write bracketed addresses for key records
  in the summary so its typed edges retain the index targets. The cut
  must speak: a turn with no words beside the call refuses with
  `carry_over_missing`. On a chain's first turn the cursor unbinds.
- **close** — end the trace with a terminal, forever: the close trap and
  its result commit as ONE atomic pair, whoever asks — a closed machine
  with an unanswered call is unrepresentable. The tape stays readable;
  the trace takes no more input.

Every fault is a json part `{"fault": name, ...diagnostic}` — the name of
the violated law and the fix, at the point of failure.

## 10. Pairing and recovery

**Every call that starts gets exactly one result.** A running machine
with a dangling call is unconstructible: recovery — reading the tape
forward and pairing any unanswered trap with a diagnostic fault — is the
precondition of opening a tape. A trap that names no instruction pairs
immediately with a fault. History is never executed: a completion on the
tape is data forever, and the model is called only at the tip.

## 11. Conformance and the kit

An implementation conforms when the nine tests of ARCHITECTURE.md
§12 hold as executable tests, and when it passes the kit in `spec/kit`:

- `tape.log` — a tape exercising every kind, a settled trap pair, a
  pending input, a tree, a descriptor, an unknown kind and a junk line.
- `chain.json` — the canonical text of the fold's result.
- `compiles.json` — `[{registers, context}, ...]`: register files (as
  plain json) and the canonical contexts they must compile to.

Three checks, all byte-exact: every decodable line re-serializes to
itself through your serializer; your fold's canonical text equals
`chain.json`; each register file compiles to its published context.
`spec/berry.py check spec/kit` is the reference second implementation of
exactly these checks; the kit regenerates deterministically with
`npx tsx scripts/make-spec-kit.ts`, and a test pins the published
files to the reference machine.

## 12. Freeze

After the first foreign implementation, the following can never change:
the address form, the record framing and its extension rules, the
canonical serializer, the body kinds and content parts, the stop
notations, the instructions of §9, the register names, the tree
manifest convention, and the fold's semantics as specified here.
Everything the contract does not name stays free — including how any of
it is implemented.
