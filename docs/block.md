# The Block — Frozen Wire Format

*The specification of Berry's block: fields, address, container. **Frozen
2026-08-01.** This is the IP packet of the ecosystem: everything above it
changes freely; this document does not change. An incompatible need is a new
container format under a new header — never a revision of this one.*

## 1. The block

Five fields. The set never grows.

| Field | Type | Meaning |
|---|---|---|
| `type` | string | The block's self-declaration — like the protocol field of an IP packet. |
| `payload` | JSON value | The content. Must be a JSON value; its shape is a convention per type (§3). |
| `by` | string | Claimed provenance: an opaque actor name. A claim, not a proof — attestation layers above (§6). |
| `parents` | array of hashes | The DAG. **The first-parent law:** `parents[0]` is the continuation of this block's own line; every other parent attaches content (a merge). Every walk that needs an order follows the first-parent chain. |
| `hash` | string | Derived — the address (§4). Never part of the preimage. |

## 2. Types

Seven types are defined. The set may grow; the reader rules (§5) keep growth
compatible.

| Type | Meaning |
|---|---|
| `user` | Addressed to the line's owner: outside words, a call's args seeding a callee branch, or the kernel's fault report. Authorship is in `by`. |
| `assistant` | What a model produced. |
| `call` | A tool invocation — the call site on the caller's line. |
| `result` | What the invocation returned; two parents when it merges a callee's branch. |
| `mount` | An entry for a region of the image. |
| `ref` | A durable name bound to a block. |
| `data` | Raw bytes put on the tape by reference; never enters a window. |

## 3. Payload conventions

Normative for kernel-authored blocks; readers apply §5 to everything else.

| Type | Payload |
|---|---|
| `user`, `assistant` | the text (a string) |
| `call` | `{ id, name, args }` — `args` is the raw string the caller emitted |
| `result` | `{ id, name, output, fault? }` — `fault: true` marks a refused or failed act |
| `mount` | `{ region, key, value }` — `value: null` removes the key |
| `ref` | `{ name, at }` |
| `data` | `{ blob, size, media?, name? }` — `blob` is the full sha256 (lowercase hex) of the raw bytes in the container's blob store |

## 4. The address

Two domain-tagged levels, full width:

```
payload_hash = sha256( "berry:payload" LF canon(payload) )
address      = sha256( "berry:header"  LF canon({ "type": type, "by": by, "parents": parents, "payload": payload_hash }) )
```

- `sha256` — lowercase hex, all 64 characters. Never truncated.
- `canon` — the canonical form of RFC 8785 (JCS), which is normative: UTF-8
  bytes, object keys sorted recursively by UTF-16 code units, no
  insignificant whitespace, numbers and strings in the ECMAScript
  serialization the RFC mandates.
- The tags — the ASCII bytes `berry:payload` / `berry:header`, each followed
  by one LF (0x0A) — keep one hash from ever denoting two kinds: a payload
  crafted to read exactly like a header still hashes into a different space
  (the git-object-type / RFC 6962 prefix lesson).

**I-JSON constraint.** Every field value MUST be I-JSON (RFC 7493): object
keys unique, strings sequences of Unicode scalar values (no lone
surrogates), numbers within IEEE 754 double precision — never NaN or
Infinity. A writer refuses a violating payload at append; a reader that can
detect a violation (a duplicate key; a number literal that is not the ES
serialization of its own parsed value) treats the line as corruption.

**Conformance vector.** The block
`{type: "user", payload: "hello", by: "user", parents: []}` has the address
`95e5dcf4b1bc2a5b088ebde80e471211f28f6a4cc846077720825062ff380a89`.
An implementation reproduces this section when it matches the vector and
preserves address equality under payload key reordering — integer-like keys
included (`"10"` sorts before `"2"`). Conformant JCS libraries exist for the
usual languages; the ECMAScript trap to avoid: object round-trips reorder
integer-like keys numerically, so canonical text must be emitted directly,
never through a rebuilt object.

The header — the body with the payload replaced by its hash — is what the
address covers. Consequences, each deliberate: a chain of custody verifies
from headers alone (fork a huge machine, fetch payloads lazily); history can
be pruned to headers without losing verifiability; an inclusion proof
reveals no payload it walks past. These are properties of the address, not
of this container: every `berry` 1 line carries its full payload (§7);
header-only artifacts belong to a future container under its own header.

**Interchange form.** Inside a container and in `parents`, an address is the
bare 64-hex string. Quoted outside any container — an anchor, a machine
identity, a cross-tape mention — it is written `sha256-jcs:<64hex>`, so the
bare form never travels without its function.

**Verification.** A reader recomputes every block's address on load and
refuses a mismatch — a tape is content-addressed or it is nothing. A
byte-identical duplicate line is the same block, ignored; a different body
claiming an occupied address is a refusal, not a choice.

## 5. Reader and writer rules

- An unknown `type` is inert content: carried, displayed at most as a header,
  never acted on.
- Unknown fields inside a `payload` pass through untouched.
- An unknown `region` in a mount is ignored by the image fold.
- A writer never adds a sixth top-level field. Anything a block must carry
  goes in `payload`; anything a store must remember goes in the container (§7).
- A verified hash proves self-consistency, not shape: a reader also refuses a
  line that is not a well-formed block — `type` and `by` strings, `payload`
  present, `parents` an array of full lowercase-hex addresses — exactly as it
  refuses an address mismatch.
- A hash's role is defined solely by the field that carries it: a `parents`
  entry is an address, the preimage's `payload` field is a payload
  commitment, a data payload's `blob` is a blob key. No tool may pool
  addresses, payload commitments, and blob keys into one hash-keyed
  namespace without the role attached.

## 6. Actors

`by` is an opaque string. Three names are reserved: `user` (the outside actor
at the port), `kernel` (the machine itself), `port` (the port's own acts).
`berry` is the default main agent's name — configuration, not protocol. Any
other name is free. Binding a name to a key, and signing blocks, are
conventions layered above: a signature is detached (over the address), never
a field.

## 7. The container

A tape travels as one JSONL file plus sidecars.

- **Line 1 — the header:** `{"berry": 1, "address": "sha256-jcs"}`. A file
  that does not declare this exact format does not load. The header is the
  format's version field: an incompatible future is a new header, and old
  readers refuse it loudly instead of misreading it silently.
- **Every further line — one block:** `{ hash, type, payload, by, parents }`.
  Stored key order is free; the address does not depend on it.
- **Append-only.** A torn final line — one that does not parse — is a crash
  mid-append: the block never fully existed; drop it. A final line that
  parses but lost its terminator is healed by appending the terminator — a
  parsed block is never dropped. A torn interior line, or a line with
  duplicate JSON keys, is corruption — refuse to load.
- **Sidecars:** `<tape>.refs` — the ref table, `{name: hash}`; `<tape>.blobs/`
  — one file per blob, named by the full sha256 of its raw bytes (the
  header's declared function fixes this hash primitive too — untagged, over
  raw bytes; a new function is a new header for blocks and blobs alike);
  `<tape>.lock` — the single-writer pid lock.
- **Annotations.** A container may annotate a block's line with storage
  metadata (e.g. `at`, the moment the store observed the block — reflog
  semantics, an observation, never a claim). Annotations never enter the
  address, and a loader strips them from the block.

## 8. Frozen absences

Decided, permanent — each lives where it belongs instead:

| Absent from the block | Lives instead |
|---|---|
| timestamp | a container annotation (§7) — clocks witness observation, only the chain witnesses order |
| version | the container header (§7) — versioning the packet per block was IP's mistake, not its lesson |
| signature | detached, above the waist — signed attestations reference blocks by address |
| key identity in `by` | a registry convention on the tape |

## 9. What freezing means

The five fields, the first-parent law, the address function, the container
format, the payload conventions, and the reader rules — that is the whole
surface. Signatures, anchoring a head hash externally, Merkle checkpoint
trees, boards, view policies, new regions, new tools: all of it lands above
this line without reopening it. The reference implementation of this
document: `src/core/block.ts` (fields), `src/adapters/sha256.ts` (address),
`src/adapters/jsonl-store.ts` (container).
