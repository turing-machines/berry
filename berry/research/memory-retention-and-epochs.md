# Memory retention, cryptographic erasure, and epoch boundaries

> **Status — implementation begun, 2026-09-01.** The first adopted slice is
> the hot-epoch lifecycle: complete physical namespaces, an atomic active
> selector, quiescent rotation, and transfer of independently complete inert
> value closures. Cold encrypted archives, key destruction, and physical
> collection remain research until their key-management and backup domains are
> implemented explicitly; ordinary deletion is not treated as crypto-erasure.
> The owner-facing selection and exchange law is derived separately in
> `research/closure-exchange-and-consumer-namespace.md`: a portable value is
> retained by a human path in the standing namespace Tree itself, not by a
> reserved wrapper or another mutable root catalog.

## 1. Question

Berry treats the causal record as computational state:

```text
State(head) = Fold(Closure(head))
```

That gives deterministic reconstruction, crash revival, cheap forks,
provenance, closed-graph exchange, and stable content addresses. It also means
that a current head retains its complete causal down-set. The research question
is therefore not whether old chat text is pleasant to read. It is:

> Can Berry bound storage and satisfy erasure requirements without corrupting
> content identity, inventing a second state owner, or weakening the execution
> model into an incomplete graph?

The short answer is yes, but not by editing or splicing a live Merkle DAG. The
clean form is a sequence of complete immutable execution epochs. A completed
epoch is retained, archived, or destroyed as a unit; selected values are
materialized as independent closed roots and admitted into a fresh epoch.

## 2. Result

The recommended model is:

```text
one address algebra
one execution algebra
a forest of complete immutable epoch DAGs
three storage policies: hot, cold, gone
```

Within an active epoch:

```text
StateE(head) = Fold(ClosureE(head))
GuaranteedE  = ClosureE(ActiveRootsE)
```

At a legal boundary:

```text
old epoch --project values--> independent retained roots --> new epoch
```

Erasure is:

```text
destroy epoch key, then collect the sealed epoch storage
```

It is never:

```text
edit Block
splice parents
rehash a suffix and call it the same history
leave a missing payload inside an active closure
```

The decisive distinction is:

```text
identity(address)    is permanent: address = H(canonical bytes)
availability(address) is governed by the lifetime of the epoch that stores it
```

An unavailable address still identifies exactly one possible byte string. The
system merely no longer promises to possess those bytes.

## 3. What current Berry already proves

The standing architecture gets the hard computational part right:

1. `Memory` is a partial content-addressed function, not a mutable object
   table.
2. Every observation re-verifies identity.
3. A Block append requires all parents to stand.
4. `Closure(head)` is sufficient to derive execution registers and model view.
5. `Bundle` transports one complete rooted closure and preserves addresses.
6. `set_base` bounds the model aperture but deliberately does not delete
   evidence.
7. A live closed call is recoverable from its receipt-reachable frame entry;
   storage is never enumerated to discover an orphan tip.
8. Current doctrine makes missing payload unrepresentable and gives
   `ByteStorage` no deletion operation.

These laws should remain absolute inside a live epoch. The retention question
belongs to Machine/storage lifecycle, not the model ISA and not the Block
algebra.

## 4. External evidence

### 4.1 Git: identity, reachability, and history rewriting are separate

A Git commit contains its parent commit identities. Changing the parent or any
other commit bytes creates a new commit identity. Git's own documentation warns
that amending changes the commit hash, and a rebase creates replacement
commits. This is the same impossibility Berry faces: changing an interior
Merkle node necessarily changes every descendant on that parent path.

Git garbage collection does not rewrite reachable history. It removes objects
that are unreachable from branches, tags, reflogs, the index, and other roots,
with a grace period to reduce races with concurrent writers. Git therefore
supports the root-reachability principle but also demonstrates that GC needs an
explicit, single-owned root system and concurrency discipline.

Git shallow repositories are a different semantic mode: commits still contain
parents, while repository metadata tells traversal to pretend selected commits
are roots. Partial clone likewise distinguishes an intentionally missing
"promisor object" from corruption and depends on another repository to supply
it. Neither form is ordinary complete content-addressed memory. Berry should
not silently acquire shallow/promisor semantics because they would weaken
`closure`, `Bundle`, and autonomous verification.

Evidence:

- [Git objects](https://git-scm.com/book/en/v2/Git-Internals-Git-Objects.html)
- [Git history rewriting](https://git-scm.com/book/en/v2/Git-Tools-Rewriting-History)
- [Git garbage collection](https://git-scm.com/docs/git-gc)
- [Git shallow repositories](https://git-scm.com/docs/shallow)
- [Git partial clone](https://git-scm.com/docs/partial-clone/2.16.6.html)
- [Git replace/graft](https://git-scm.com/docs/git-replace)

**Lesson for Berry:** GC may collect unreachable objects; rebase is a new
history; grafts and missing-object promises are additional semantics, not free
properties of a Merkle DAG.

### 4.2 IPFS and Nix: content identity does not imply immortality

IPFS retains recursively pinned CIDs and garbage-collects unpinned local
objects. After local collection, a CID remains a valid content name and might
still resolve from another node. Availability is therefore explicitly
different from identity and is local to storage providers.

Nix uses garbage-collector roots. A rooted store path and all its dependencies
survive collection. Unrooted paths can disappear while their content-derived
names remain meaningful.

Evidence:

- [IPFS pinning and recursive retention](https://docs.ipfs.tech/how-to/pin-files/)
- [IPFS persistence](https://docs.ipfs.tech/concepts/persistence/)
- [IPFS Kubo garbage collection](https://docs.ipfs.tech/how-to/kubo-garbage-collection/)
- [Nix garbage-collector roots](https://nix.dev/manual/nix/2.34/package-management/garbage-collector-roots)

**Lesson for Berry:** `Guaranteed = Closure(Roots)` is a proven CAS retention
shape. It does not imply that a previously successful `get` remains successful
forever, so adopting it changes the availability contract even if hashing and
append remain unchanged.

### 4.3 Temporal and Durable Task: durable histories need generations

Temporal's history service documents the event-sourcing invariant directly:
workflow history alone is sufficient to recover the relevant execution state.
Temporal nevertheless provides Continue-As-New: the current workflow execution
closes and a new execution starts with the same workflow identity, a new run
identity, explicit carried state, and fresh event history. Its guidance says to
wait for message handlers to finish before crossing the boundary.

Microsoft Durable Task reaches the same design independently. An eternal
orchestration periodically calls `continue-as-new`, passes serializable state
to the next generation, retains the public instance identity, and creates a
new execution identity. Incomplete tasks are discarded unless a specific
external-event carry policy says otherwise.

Evidence:

- [Temporal History Service architecture](https://github.com/temporalio/temporal/blob/main/docs/architecture/history-service.md)
- [Temporal Continue-As-New](https://github.com/temporalio/documentation/blob/main/docs/develop/typescript/workflows/continue-as-new.mdx)
- [Microsoft Durable Task eternal orchestrations](https://learn.microsoft.com/en-us/azure/durable-task/common/durable-task-eternal-orchestrations?tabs=csharp)
- [Microsoft `ContinueAsNew`](https://learn.microsoft.com/en-us/dotnet/api/microsoft.durabletask.taskorchestrationcontext.continueasnew?view=durabletask-dotnet-1.x)

**Lesson for Berry:** bounded durable history is normally expressed as a new
execution generation with explicit state transfer, not mutation of the old
event history. A safe boundary is quiescent or must explicitly account for
every pending message and task.

### 4.4 Ethereum history expiry: checkpoints replace genesis replay

EIP-4444 proposes that execution clients stop serving old block bodies and
receipts and may prune them locally. It explicitly accepts that full sync from
genesis is no longer available from ordinary peers. A new client instead uses
a valid weak-subjectivity checkpoint as its effective genesis; archival history
is provided out of band. The proposal also notes that an API can become unable
to distinguish an invalid hash from an expired one.

Evidence:

- [EIP-4444: Bound Historical Data in Execution Clients](https://eips.ethereum.org/EIPS/eip-4444)
- [EIP-7927: History Expiry Meta](https://eips.ethereum.org/EIPS/eip-7927)

**Lesson for Berry:** deleting history necessarily changes the bootstrap and
availability contract. A checkpoint can replace old history only under an
explicit trust rule. Berry's equivalent should be a new authenticated epoch,
not an apparently complete closure with interior holes.

### 4.5 Merkle transparency logs: a signature attests; it does not splice

Certificate Transparency signs Merkle tree heads and uses consistency proofs
to show that a newer tree is an append-only extension of an older tree. The
proof retains enough commitments to verify the relationship. A signature can
attest a root or a transition statement, but it does not make two different
roots identical and cannot repair a missing parent in a content-addressed DAG.

Evidence:

- [RFC 9162, Certificate Transparency Version 2.0](https://www.rfc-editor.org/rfc/rfc9162.html)

**Lesson for Berry:** an epoch transition signature can truthfully say "this
machine selected these values from that old head". It cannot prove semantic
completeness, preserve old replay after erasure, or turn the new genesis into a
Merkle descendant without retaining the old closure.

### 4.6 Cryptographic erasure: immediate confidentiality, not free GC

NIST SP 800-88 Rev. 2 defines cryptographic erase as sanitizing the keys that
protect encrypted target data so recovery of plaintext becomes infeasible.
Google Cloud uses cryptographic erasure to make deleted data unrecoverable
before all active and backup blocks are physically overwritten. Regulatory
guidance still requires retention schedules and backup handling: the ICO says
backup data must be put beyond use and later overwritten, while the EDPB notes
that backup integrity and erasure procedures must be handled explicitly.

Evidence:

- [NIST SP 800-88 Rev. 2](https://csrc.nist.gov/pubs/sp/800/88/r2/final)
- [NIST definition of cryptographic erase](https://csrc.nist.gov/glossary/term/cryptographic_erase)
- [Google Cloud data deletion](https://docs.cloud.google.com/docs/security/deletion)
- [ICO right to erasure and backups](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/individual-rights/individual-rights/right-to-erasure/)
- [EDPB 2025 coordinated enforcement report](https://www.edpb.europa.eu/system/files/2026-02/edpb_cef-report_2025_right-to-erasure_en.pdf)

**Lesson for Berry:** crypto-erasure is the fast confidentiality action;
physical collection remains the capacity action. The valid product sequence is
"shred now, collect later", not "shred instead of retention design".

### 4.7 Encryption and global deduplication conflict

Randomized per-subject or per-epoch encryption produces different ciphertexts
for equal plaintext and therefore defeats cross-domain physical deduplication.
Message-locked/convergent encryption restores deduplication but leaks equality
and is vulnerable to guessing attacks for predictable content. DupLESS adds a
key server and oblivious PRF to mitigate that class, demonstrating that secure
encrypted deduplication is a separate cryptographic subsystem rather than a
free consequence of content addressing. Envelope encryption scales key
management by wrapping many data-encryption keys under fewer key-encryption
keys.

Evidence:

- [DupLESS, USENIX Security 2013](https://www.usenix.org/conference/usenixsecurity13/technical-sessions/presentation/bellare)
- [Google Cloud envelope encryption](https://docs.cloud.google.com/kms/docs/envelope-encryption)

**Lesson for Berry:** deletion domains and deduplication domains must be chosen
together. Confidential values that must be independently erasable should not
depend on a single globally shared ciphertext/key. Epoch-scoped storage
namespaces are the simplest honest first design.

## 5. Impossibility results

### 5.1 Interior deletion cannot preserve descendant identity

Let:

```text
address(x) = H(body(x), parents(x), provenance(x))
A -> B -> C
```

Removing `B` while retaining a connected chain requires changing the parents
of `C`. Therefore:

```text
parents(C') != parents(C)
=> canonical(C') != canonical(C)
=> address(C') != address(C)
```

Every descendant on the rewritten parent path changes recursively. Rehashing
from the cut is lawful only as construction of a new DAG. Calling it the same
history would collapse identity and provenance.

### 5.2 A signature cannot repair hash continuity

For old head `h`, new root `g`, and machine key `k`, a signature may establish:

```text
Verify(k, Sign(k, H(h) || H(g) || policy))
```

It establishes that the key holder made the statement. It does not establish:

```text
h in Closure(g)
```

and it cannot establish that the retained projection is semantically complete
without an independently checkable projection function and witness.

If the old head is a typed parent of the attestation, then the attestation
retains the old closure and defeats collection. The old head must appear only
as detached commitment bytes, never as an Address edge, after the boundary.

### 5.3 In-place payload shredding breaks complete Memory

Berry identities cover the canonical bytes of both Blocks and Blobs. Destroying
bytes while preserving their hash leaves a commitment, not a standing value.
A future `get` cannot re-derive identity or return the original value. Such a
shape may be useful in a redacted archive protocol, but it is not the current
complete Memory algebra and cannot remain inside an active closure.

Whole-epoch cryptographic erasure is different: the epoch ceases to be an
available Memory. Its old addresses remain commitments, but no active
computation claims that their closure stands.

### 5.4 `set_base` is not an execution checkpoint

`set_base` proves only that the current model projection can omit a prefix.
Processor state also includes the register fold, live calls, pending external
effects, tool and model declarations, and the semantic dependencies of values
that future instructions may load. Therefore:

```text
Compile(new) = Compile(old)
```

is necessary but not sufficient for physical deletion. A legal epoch boundary
must either prove complete continuation equivalence or occur after all open
work has settled and intentionally start a new computation from selected
values.

### 5.5 Root-scoped GC is a real availability law

Suppose storage state is `sigma` and retention roots are `R`:

```text
Live(sigma, R) = Closure_sigma(R)
Collectable    = dom(sigma) \ Live(sigma, R)
```

After collection, an address that previously resolved may no longer resolve.
That is compatible with permanent content identity, but it is not the current
strong interpretation of append-only availability. It requires an explicit
contract:

```text
get(a) is guaranteed only while a is in the closure of a retained root
```

It also requires one owner for `R`, safe coordination with concurrent appends,
and a physical storage lifecycle beyond today's two-operation `ByteStorage`.

## 6. Doctrinally clean form for Berry

### 6.1 The unit of completeness is an epoch

Define an epoch as one complete Memory together with its selected execution
roots:

```text
Epoch E = (sigmaE, headE, liveForkHeadsE)
RootsE  = {headE} union liveForkHeadsE
```

While `E` is active:

```text
ClosureE(RootsE) subseteq dom(sigmaE)
every observation re-verifies identity
no Block or Blob disappears
```

This preserves the current Berry laws exactly where execution depends on
them.

### 6.2 The legal cut is quiescent

The minimal first version should permit rotation only when:

```text
OpenFrames(headE)   = empty
PendingEffects(E)   = empty
InFlightCycles(E)   = empty
```

This intentionally rejects clever transfer of half-completed work. Carrying
open frames or unprocessed messages across an epoch is possible, as Temporal
demonstrates, but it requires a complete serialization law for every pending
obligation. Berry should not introduce that law until a measured workload
requires it.

### 6.3 Retention transfers values, not history

Let `P` be an owner-selected projection from the old complete closure to a
finite set of retained values:

```text
P : ClosureE(headE) -> {v1, ..., vn}
```

Each value must be materialized as an independent graph-closed root in the new
epoch. Merely retaining an old output or artifact Block is insufficient when
that Block has a causal parent in the old epoch.

The safety condition is:

```text
ClosureNew(RetainedRoots) intersect dom(sigmaOld) = empty
```

unless the intersecting values belong to an explicitly permanent shared
domain that will not be erased.

For files, Berry already has the correct semantic seam: external `write` then
new-epoch `read` materializes a value without pretending to preserve its
execution history. A future optimized transfer may avoid physical byte copies,
but it must preserve the same semantic separation. Full `export/import` is not
the cut operation because it deliberately preserves the old closure.

### 6.4 New genesis, not an epoch splice Block

The transition has two sides:

```text
old epoch: oldHead -> optional ordinary seal statement

new epoch: parentless origin -> declaration/genesis -> normal execution
```

The new genesis may carry selected values and an optional signed transition
statement. That statement may commit to:

```text
old head digest
new retained-root manifest digest
retention policy identifier
machine/operator key identity
```

The old digest must be encoded as non-resolving commitment bytes, not as a
typed graph Address. Berry's existing signature record signs an `over` Address
and therefore retains its closure; it is not a pruning bridge.

The signature changes the trust basis honestly:

```text
before erasure: verify old bytes by hash closure
after erasure: verify only that an authorized key attested the transition
```

It does not claim that erased evidence remains independently replayable.

### 6.5 One existing mutable owner selects the active epoch

Epoch rotation must not create a second head database. Machine already owns
the selected durable head through `HeadPort`. Rotation is a Machine lifecycle
act that atomically selects the new genesis as the active head after retained
values stand. Processor and Model do not receive a new instruction.

The initial implementation should use a separate physical storage namespace
and encryption domain per epoch. This avoids adding enumeration and deletion
to Memory or `ByteStorage` and prevents collection from racing active appends.
An installation-level catalog may name the active namespace, but it must be
owned by the same lifecycle component that owns `HeadPort`, not by a second
projection or reverse index.

### 6.6 Three storage policies

```text
hot:
  active complete epoch
  low-latency Memory
  full reconstruct and revive

cold:
  sealed encrypted Bundle/archive
  full reconstruct when the archive and key are restored
  no execution mutates it

gone:
  epoch key destroyed
  ciphertext subsequently collected from active storage and backups
  only detached commitments/attestations may remain
```

Crypto-erasure and physical collection solve different problems:

```text
crypto-erasure -> confidentiality now
physical GC     -> capacity later
```

### 6.7 Encryption domains

The default confidential design should use envelope encryption:

```text
per-epoch or per-subject DEKs
wrapped by an installation/account KEK
```

Before an old key is destroyed, retained values must be admitted and encrypted
under the new epoch's key. Public immutable routines may live in a permanent
shared domain. Private content requiring independent deletion must not rely on
a ciphertext or key shared with another retention subject.

Hashing plaintext still exposes equality and permits guessing low-entropy
content. Encryption at rest does not erase addresses, sizes, parent topology,
timing visible outside the core, model-provider logs, exported Bundles, peer
copies, workspace files, or plaintext cached elsewhere. A deletion claim must
state its domain precisely.

## 7. Minimal algebra after adoption

No Processor instruction or Memory graph primitive is added:

```text
Memory: append / get
Graph: closure
Exchange: export / import
World: read / write
Model: load / compile
```

Epoch rotation is a lifecycle composition:

```text
quiesce
project values
materialize closed roots
start new Memory/head
archive or erase old storage
```

It is no more a model instruction than power-off, changing a disk, restoring a
Bundle, or selecting a new provider. The model may request that an artifact be
retained, but policy and authority decide whether it becomes a retained root.

## 8. Terms

The overloaded word `replay` should be split:

- **reconstruct** — derive registers and projections from a standing record;
- **revive** — resume unfinished recorded work after a torn lifetime;
- **rerun** — execute a workload again, usually for evaluation or development;
- **archive restore** — re-admit a cold complete epoch and make reconstruct
  available again.

Epoch erasure removes reconstruct and revive for that epoch. Retained artifacts
remain usable as values in later epochs; they do not retain the erased causal
proof.

## 9. Rejected forms

### Rehash the suffix

Valid as a new graph, rejected as retention doctrine because it rewrites every
descendant identity, invalidates old references, and requires an `old -> new`
mapping that becomes a second account of history.

### Splice or graft node

Rejected. A typed edge retains the old closure; an untyped digest is only an
attestation. Git graft/replace semantics prove that pretending parentage is a
separate view mechanism with its own metadata and caveats.

### Missing-parent or promisor Memory

Rejected for the core. It makes `closure` partial and moves correctness to a
remote availability promise. Such a projection could exist as a client cache,
never as the authoritative Machine memory.

### Tombstone replacing old bytes

Rejected. It changes content identity, breaks descendant verification, and
makes authorized deletion indistinguishable from tampering without a second
trust system.

### Chameleon hashes

Rejected. Editable commitments destroy Berry's independent `bytes -> identity`
verification and make mutation authority part of every read.

### In-place crypto-shredded payload in an active graph

Rejected. It leaves an incomplete closure and makes future reconstruction
depend on whether a missing value was erased, corrupted, or never present.

### Root-scoped GC hidden entirely below current Memory

Rejected as wording. It is a plausible later implementation, but it changes
address availability and needs root ownership, deletion, and writer/collector
coordination. Those laws must be explicit if that design is adopted.

## 10. Proposed contract delta if evidence justifies implementation

No contract change should be made merely because this report exists. The first
cloud retention limit, storage-cost threshold, or valid erasure request is the
evidence gate. At that point the smallest deliberate delta is:

1. **Memory lifetime:** change "never deleted" from installation-global to
   absolute within a live or retained epoch.
2. **Machine lifecycle:** define quiescent epoch rotation and make the existing
   head owner select the new genesis.
3. **Continuation:** state that no frame, in-flight cycle, or pending effect
   crosses the first epoch implementation.
4. **Value retention:** require every retained root to be graph-closed and
   independent of the doomed epoch.
5. **Exchange:** preserve `Bundle` as complete closure exchange; define cold
   archive as an encrypted Bundle plus lifecycle metadata, not another Block.
6. **Availability:** document that expired epoch addresses may become
   unresolved even though their identity remains valid.
7. **Storage:** compose epoch-scoped encrypted storage and key destruction
   outside Memory; do not add delete to the model ISA.
8. **Attestation:** if required, define a signed transition statement whose old
   root is commitment bytes rather than a parent edge.

The witnesses must prove at least:

```text
no rotation with an open frame
no retained root reaches the doomed epoch
new epoch reconstructs from its own closure
old typed addresses are absent from new parents
destroying an epoch never changes another epoch
failed rotation leaves the old head authoritative
successful rotation selects the new head only after all retained roots stand
```

## 11. Final doctrine

The causal record remains the state of an execution. That does not force every
execution record to be immortal.

The clean boundary is:

```text
active execution  -> complete immutable journal
human value       -> explicitly retained independent artifacts and facts
long-term history -> optional encrypted epoch archive
erasure           -> destroy the complete epoch's availability
continuation      -> new genesis from selected values
```

Therefore the long-term foundation is not "one infinitely retained graph" and
not "mutable history with deletion exceptions". It is:

> Complete causal truth inside each epoch; explicit value transfer between
> epochs; immutable identity forever; availability only for what the owner has
> chosen to retain.
