# 07 — Content-addressed code and data

**Berry status: IS.** A block's address is the hash of its content; blobs
are keyed by the sha256 of their bytes; `sys_ref` is a *separate, mutable*
naming layer on top.

## The idea

The identity of a thing is **computed from the thing**, not assigned to it.
Git does this for trees, IPFS for files, Nix for build outputs, and Unison
for *code*: each definition is identified by the hash of its syntax tree
plus the hashes of everything it depends on.

The consequences are larger than they look:

- **Names become a separate layer.** Renaming is instant and non-breaking,
  because a name is just a pointer to an unchanged hash.
- **There are no version conflicts.** Two different versions are two
  different hashes; they can coexist in one system without a resolver.
- **Deduplication and caching are free** and *provably correct* — same
  hash, same bytes, always.
- **Distribution is trivial.** Content can be fetched from anywhere and
  verified locally; trust moves from the source to the content.

## Tree

```
07-content-addressed/
  store.js       canonical serialization, addressing, a merkle DAG, a name layer
  store.test.js  witnesses: determinism, dedup, tamper detection, rename-is-free
```

## The part everyone gets wrong: canonical form

`hash(JSON.stringify(x))` is a bug. Key order, number formatting, and
unicode normalization all change the bytes without changing the meaning,
and then "same content, same address" quietly stops holding.

You need a **canonical serialization** — one function, used everywhere,
where equal values produce byte-identical output. Berry uses sorted-key
JCS-style JSON; the miniature here implements the same. Pin it with a
witness that hashes the same object built two different ways.

## The two-layer law

```
address  = hash(content)      immutable, global, verifiable, ugly
name     → address            mutable, local, human, cheap to change
```

Keep these strictly apart. Every bug in this family comes from letting a
*name* be treated as an *identity*:

- berry's "mirror law" — a system cell that named its own line watched its
  law become whatever the line's newest block happened to be;
- the same class again at the spawn door — a name that means "a live line"
  vs. a name that means "the text it was born to run".

The fix, both times, was to make the *reader* explicit about which layer it
wants: `resolve()` answers "what line is this?", `content()` answers "what
words does this mean?". **One resolver per question.**

## Trade-offs

| Buys | Costs |
|---|---|
| Verifiable identity, free dedup, free cache | Addresses are unreadable; a name layer is mandatory |
| No version conflicts; instant renames | Deleting is hard: anything can still reference it |
| History is structurally tamper-evident | Canonical form must be pinned and never drift |
| Distribution needs no trusted source | Hash changes cascade if you address dependencies too |

## Prior art: who already built storage on a merkle DAG

All of it. This is one of the most thoroughly explored structures in
systems work, and every entry below is worth reading for a *different*
decision it made:

| System | The DAG holds | The decision worth stealing |
|---|---|---|
| **Git** | trees + commits | history as a DAG of immutable snapshots; refs are the mutable name layer, exactly the two-layer law |
| **IPFS / IPLD** | chunked files, any linked data | the DAG is *the* interchange format; codecs (dag-cbor, dag-json) and one link type (CID) — a narrow waist for linked data |
| **Perkeep** (ex-Camlistore) | personal blobs + schema blobs | mutable "permanodes" layered over immutable blobs — how to get mutation without giving up content addressing |
| **Hypercore / Dat** | an append-only log | a merkle tree over a LOG rather than a tree — sparse verified replication of any range, which is the closest prior art to a tape |
| **ZFS / btrfs** | disk blocks | checksums are the tree — end-to-end integrity as a storage-layer property, not an application one |
| **Nix / Guix** | build outputs | addressing *derivations*, so the identity of an artifact is the identity of how it was made |
| **Unison** | code definitions | hashing the syntax tree *plus dependency hashes* — the version-conflict problem simply stops existing |
| **Ethereum** (MPT) | account state | a merkle-Patricia trie for *proofs about state*, not just integrity |
| **Automerge / OrbitDB** | CRDT operation graphs | merkle-CRDTs: convergence without coordination, with the DAG as the causal history |
| **BLAKE3 / Bao** | any byte stream | verified *streaming*: you can check a slice without the whole file |

The lesson for a tape: the closest neighbour is **Hypercore**, not IPFS —
a merkle structure over an append-only log, where the interesting
operations are "verify a range" and "replicate a suffix", not "find a file
by content". If block-level replication or third-party verification ever
becomes a requirement here, that is the design to read first.

The second lesson is Perkeep's: the moment you need *mutation*, you do not
weaken the addressing — you add a **named, signed pointer layer** on top.
That is precisely what `sys_ref` already is, which is a good sign the
structure was chosen correctly.

## Whether to address dependencies too (Unison's choice)

Berry hashes a block *including its parents*, so an entry's address commits
to its whole history — a merkle DAG, tamper-evident by construction.
Unison goes further: a definition's hash includes the hashes of every
definition it calls, so changing a leaf changes every hash above it. That
buys "no builds" and perfect incrementality, and costs a rename-and-update
ceremony for the whole dependency cone. For a *tape* the berry choice is
right; for a *code database* Unison's is.
