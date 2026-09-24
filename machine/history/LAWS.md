# History

The history is the truth of what happened. [Control](../control/LAWS.md) is its only
writer. Everything else is derived from it and can be rebuilt: sessions, views,
windows, indexes, portraits.

The canon names it so: Temporal's "Event History" is "an append-only log of
Events", Anthropic Managed Agents keep an "event history", and Google ADK
calls a session's events its "History".

## Model: a graph of immutable blocks

```text
Block   = data × finite-set(Address)
Address = SHA-256(canonical block bytes)
```

- **One canonical encoding.** A `u32be` edge count, then the edges sorted by their
  32 bytes, then the data. A decoder refuses duplicate edges and any other order.
  Edges have no names, order or roles; any meaning lives in the data.
- **JSON data is canonical.** A JSON block is written in RFC 8785 canonical form
  and is accepted only if re-encoding it gives the exact bytes read.
- **A block's identity carries no time.** Appending the same value twice is the
  same append. Time lives in the events that observe it.
- **Addresses are the only identity.** A short prefix shown to a model is
  presentation; it is expanded to the full address before use.

## Commits: the spine

Every transaction is a **commit**: a block in the same graph that references the
previous commit and lists the heads it moves.

```text
commit = { parent: Address, moves: [(head, before, after)…] }
```

- **The chain of commits is the total order of the machine.** A sequence number
  is a derived index, never the truth.
- **A head is a named pointer.** Examples: a session's line, an inbox, the machine's
  declared assembly. Its current value is its latest move along the chain.
- **Fork, rollback, watch and sync cursors are positions on the spine.** No other
  ordering mechanism exists.

## Operations

```text
append(data, edges) → Address            every edge must already stand; repeating is idempotent
get(address)        → Block | absent
commit(expected, moves, blocks) → commit | conflict
                                         all or nothing; `expected` is the current tip
watch(from)         → the commits after a position on the spine
```

These are derived from `get` and edges, and are not primitives:

- `closure`, `walk`, `difference`, `referrers`;
- **export and import.** An export is a self-verifying stream: a root and every
  block it reaches, each target before any block that refers to it. Import
  refuses the whole stream if a block does not stand at its own address, if an
  edge dangles, or if an address is shunned.

## Laws

1. **Blocks never change.** A block leaves the store in only two ways:
   - it is collected because it is unreachable;
   - its content becomes unreadable because its key was destroyed.

2. **An edge stands before the block that names it.** The graph is acyclic by
   construction.

3. **A commit is atomic.** Every head move in a commit takes effect, or none does.
   One turn is one commit, however many heads it touches.

4. **One writer per instance at a time.** The writer holds a lease with fencing, so
   a stale writer can never commit after losing the lease.

5. **Durability order.**
   - The blocks a commit references are durable before the commit.
   - The commit is durable before anyone is told it happened.

6. **The history is self-sufficient.** It needs nothing but files and hashing:
   - append-only **segments**, each holding canonical JSON blocks (events and
     commits) as one block per line, in commit order, every line checkable by its
     own hash;
   - **packs** of binary blocks addressed by hash.

   Sealed segments may be compressed. On open, a torn last line is cut back to the
   last complete block. No block is ever stored as a file of its own.

7. **Every index is derived and can be rebuilt from the history.**
   - An index snapshot is itself an object in the history, and it names the commit
     it covers.
   - Recovery loads the latest snapshot and replays the commits after it. It never
     folds history from the beginning.
   - An index store such as SQLite is an optional adapter for speed. It is never
     the truth and never required.

8. **Verification happens where trust changes.** Hashes are checked on import, on
   sync, and by a background scrub of the store. A mismatch is a fault, never
   silently repaired.

9. **Retention is collection by reachability.**
   - **Roots:** the heads at the tip, pinned objects, and retained checkpoints.
   - **Collection:** a block unreachable from every root, and older than the
     retention window, is collected. A reachable block is never collected.
   - **Policy:** the windows for each class of data belong to the agent's assembly,
     not to this law.

10. **Forgetting is by key.**
    - **Encryption:** personal content is encrypted with a per-subject key, and its
      address is the hash of the ciphertext. Which content counts as personal is
      assembly policy. The machine's declarations, routines and descriptors stay in
      plaintext.
    - **Forgetting a subject:** destroy its key, append a tombstone to the history,
      and add the affected addresses to the shun set, so sync and import cannot
      bring them back.
    - **What survives:** every edge and every commit stays verifiable.
    - **Where keys live:** keys never enter the history.

11. **Sync is a cursor plus a union.** A replica takes the commits after its cursor
    and fetches the blocks it lacks by address. Every block is verified on
    arrival, and shunned addresses are refused.

12. **Meaning never depends on enumeration.** Semantics reach blocks only through
    heads and edges. Maintenance (collection, scrub, index rebuild) may enumerate
    the store.

## Lineage

- **Storage:** like Git: content-addressed objects, a commit chain, named pointers,
  packs, and collection of what is unreachable.
- **Semantics:** like event sourcing: the log is the truth, and state is derived
  from it.
- **Sync:** like the AT Protocol: commits over a content-addressed repository, plus
  a stream of changes.
- **What differs from Git:**
  - it records events, not snapshots of a file tree;
  - blocks are untyped, and identity carries no time;
  - it has one writer per instance, not merged branches;
  - forgetting is by destroying keys, not by rewriting history.
