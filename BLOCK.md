# Berry — Block

**This document is frozen.** It defines the block — the atom every
record is made of — and nothing above it. The definition does not
change. Everything grown — payload families, heads, projection,
machine law — lives in `ARCHITECTURE.md` and builds on this base
without altering it. Witnesses pin this file's digest and the identity
recipe below: changing either is a refounding, not an edit.

## 1 The block

A block is one immutable, content-addressed fact. A record is an
append-only accumulation of blocks and nothing else: whatever happens
is a block appended, and a stored block is never edited and never
deleted — a later fact supersedes an earlier one by referencing it.
Every reading of a record is a pure fold over its blocks; reading
executes nothing.

## 2 Structure

Five fields. There is no sixth.

```ts
type Block = Readonly<{
  id: BlockId                 // derived: sha256 of the canonical preimage
  type: BlockType             // selects the payload family; the set is open
  payload: JsonValue          // the fact itself, within the codec bounds
  provenance: Provenance      // the production path
  parents: readonly BlockId[] // ordered, distinct, already-present blocks
}>

type Provenance = Readonly<{ kind: string; data: JsonValue }>

type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | Readonly<{ [key: string]: JsonValue }>
```

- `type` selects the payload family and codec. The set is open:
  a block of unknown type is transportable and inert — it can always
  be stored, referenced and re-emitted, never interpreted by guess.
- `payload` is any JSON value within the codec bounds. Content that
  is binary or larger than the bound lives outside as bytes under a
  `BlobId`, described by a block that references it — the block
  itself stays small canonical JSON.
- `provenance` records the production path. The base validates only
  the `{ kind, data }` envelope; provenance resolves nothing and
  grants nothing — a hash proves integrity, not real-world identity.
- `parents` are the graph: ordered, distinct block ids, each already
  present when the block is admitted.

## 3 Identity

`id` is sha256 over the canonical encoding of the preimage envelope:

```json
{
  "domain": "berry:block",
  "v": 1,
  "type": "…",
  "payload": …,
  "provenance": { "kind": "…", "data": … },
  "parents": ["…"]
}
```

The digest's text form is `sha256:<64 lowercase hex>`. Domain and
version tags live in the hashed preimage, never in the digest text;
the field carrying a digest defines its role. The id is a derived
value minted by the one constructor, never caller-supplied; admission
re-encodes the candidate, recomputes the hash and refuses a mismatch —
verification is recomputation, not trust.

Blob bytes hash separately: `BlobId` is sha256 of the UTF-8 bytes of
`berry:blob:1` followed by a newline, then the raw bytes. A `BlobId`
identifies bytes only.

Normative vectors — witnessed against the live codec:

- The block `{ type: "message", payload: { role: "user", parts: [] },
  provenance: { kind: "machine", data: null }, parents: [] }` mints
  `sha256:8afa1a53ed5d0366510a858b1c68cfd8f1d4d2ea7493332a4d70d085d1eba89b`.
- The blob bytes `hello` mint
  `sha256:821cd4d75a93fc1ce776b82b5f2e20e4b198bfe325c4e6a6b2ecee10bd945351`.

## 4 The canonical codec

One encoding, version 1. There is no second serializer.

- No whitespace.
- Object keys sort by Unicode code point — identical to UTF-8 byte
  order, so any reimplementation mints the same ids.
- One number rendering; finite numbers only.
- JSON values only; nesting depth is bounded at 128.
- The encoded preimage envelope is bounded at 262,144 bytes — larger
  payloads are blobs.

## 5 Parents

- A root has no parents.
- Every parent exists in the store before the block, or earlier in the
  same topologically ordered commit. Self, forward and missing parents
  are invalid — the graph is acyclic by construction.
- Ordered parents are distinct. The constructor skips exact duplicate
  ids only — no reachability search, no transitive minimization — and
  admission validates the list but never rewrites it.
- What a parent position means is law above this document; the block
  itself carries an ordered list and promises nothing more.

## 6 What follows

These are consequences of the structure, not additional rules.

- One fact has one id: identical content mints identical blocks, so
  deduplication is intrinsic, everywhere, with no mechanism.
- Shared history is shared blocks — literally the same ids — so a fork
  is a pointer, never a copy, and lineage needs no proof beyond the
  ids themselves.
- The transitive closure of a block over its parents is a
  self-sufficient subgraph: it can be exported, verified by
  recomputation alone, and admitted into any other store with its
  identity intact.
- A projection of blocks can be recomputed by anyone holding them and
  is bit-identical for everyone, because reading is a pure fold and
  the atoms cannot drift.
