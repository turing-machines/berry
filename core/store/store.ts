// The archive — the third tier of the machine's hierarchy, and its
// contract with every adapter.
//
//   context   M — no addressing, read whole, dies at compaction
//   memory    episodes — volatile, lives and dies with the run
//   archive   the run's logs made durable — survives power-off
//
// The archive adds NO new structure, and that is the point: the two
// carriers of state that outlive a compaction — memory and the registry — are
// already append-only logs with derived caches over them. Durability is
// therefore not a new store but a JOURNAL of the same appends, and
// resurrection is a replay of the journal into the same classes — the
// WAL/event-sourcing canon, the log-structured lineage the whole machine
// is built on (docs/CONCEPT.md §6: the log is primary, mutability is a
// pointer table above it).
//
// The contract is two planes, two verbs each:
//
//   THE JOURNAL — positional identity (a record is "what happened at
//   this point of the order"):
//   append(record) -> Promise     journal one record; the adapter owns
//                                 durability policy AND order — appends
//                                 must land in call order
//   replay()       -> AsyncIterable<record>
//                                 the journal from the beginning, in
//                                 append order; empty for a fresh archive
//
//   THE BLOB PLANE — content identity (a blob is "these bytes",
//   wherever and however often they appear):
//   put(base64, mediaType) -> Promise<ref>   own the bytes, once —
//                                 "sha256:…", dedup by construction
//   get(ref)               -> Promise<base64 | null>
//                                 null for a blob the plane does not
//                                 hold — the caller degrades, never dies
//
//   The journal carries STRUCTURE AND REFERENCES; bytes live in the
//   blob plane (TOAST/git-blob/claim-check canon — see core/blob.ts for
//   the dehydrate/rehydrate seams). Journal lines stay small, replays
//   stay fast, and a context never re-sends megabytes it can name.
//
// The record dialect is the machine's, not the adapter's: an adapter
// moves opaque JSON-shaped records and never reads them. ONE data-plane
// kind (MESSAGE) and cursors over it (CANON §8: the trajectory is
// primary; everything else names positions in it — the kinds only grow,
// §10, so no count is stated here to rot):
//
//   { kind: MESSAGE, agent, seq, role, content, stop?, note?, model?, letter?, guest? }
//     the WAL —
//     a message journals the MOMENT it enters any context, at the
//     trajectory coordinate it was born with. The journal IS the
//     trajectory made durable; contexts, memory and the registry are
//     views over it, rebuilt by replay. Grown fields (§10) carry
//     what the message IS beyond what it says: `stop` — who ended an
//     assistant burst (so a budget-cut turn stays OWED across
//     power-off; absence = a plain settled message); `note` — a
//     rebased seed's provenance ({kind:'seed', episode}), so no reader
//     re-derives "machine writing, not speech" from the prose; `model`
//     — which model spoke an assistant burst (§15, the prior plane's
//     resolver identity); `letter` — a world-line's provenance ({via,
//     from, …}), the receive canon (machine/crossing.ts), so the
//     world's voice never wears the model's; and `guest` — the foreign
//     plane's mark, journaled by the harness socket (actors/harness.ts):
//     a tenancy log the machine WITNESSED, never a native life its
//     driver computed (a foreign plane's `agent` is 0 or NEGATIVE — one
//     per worker — a space disjoint from the native table's positive,
//     spawned ids). Absence of any reads as the old meaning.
//   { kind: EPISODE, n, by, seqs, addresses, window }    a compaction — a
//     cursor advance, no data: the departing segment's trajectory
//     coordinates (seqs), its meaning coordinates (addresses — derived
//     but expensive; carried so resurrection needs no embedder), and
//     the context window standing AFTER the swap (window — an ordered
//     seq list, because context order is not seq order: the seed
//     rides above an older verbatim tail). Old-dialect records that
//     carry the messages verbatim (`episode`) replay forever.
//   { kind: BIND, name, seq, use?, by?, volume? }        a registry
//     bind — the pointer only, one trajectory coordinate; the body
//     already rides in its episode. `use` (grown, §10) sharpens the
//     pointer to the exact tool_use block that spoke this version, so
//     two writes of one name in one burst dereference exactly; absent
//     (an archive dialect) reads as the first matching block — those
//     journals admitted one write of a name per message. `by` (grown,
//     §10) names
//     the agent whose act spoke this version — the writer id of every
//     log-structured store, read back into the binding at replay (the
//     /registry view shows it; ownership walls may read it); absent
//     claims no owner — a pre-ownership archive, or the machine's own
//     hand. `volume` (grown, §10) is provenance the machine stamped at
//     the acquire door — which volume this version installed from;
//     absent reads as local work, the old meaning. A content-plane bind
//     carries that plane's coordinate instead: { kind: BIND, name, blob,
//     media_type, by?, volume? } — the body already lives in the blob
//     plane, once; a text/* media_type is a registry TEXT by content
//     address (an acquired record file — core/blob textPlane), replayed
//     into the machine's content carrier at restore
//   { kind: SPAWN, agent, system, episode, by?, background? }  a birth —
//     the agent table's own WAL: identity is durable from the first
//     breath, not from the first shutdown; a crash can no longer
//     unmake an agent. Two grown fields (§10) make the birth WHOLE:
//     `by` — who spawned it (0/absent = the world), `background` — the
//     tool shape (a background spawn), so a resurrected child still
//     knows whom its first answer is owed to; absent reads as an
//     interactive life.
//   { kind: EXIT, agent, by }                              a death — the
//     birth's inverse cursor: the agent leaves the table and never
//     wakes again (agent ids are never reused, so one record settles it
//     forever). `by` names the hand — the agent's own id (an exit),
//     a sibling's (the kill door), or 0 (the world). The context's
//     messages stay on the WAL and its compactions stay in memory: death is
//     control-plane, the trajectory is forever (§10).
//   { kind: FOCUS, agent }                                 job control
//     crossing the power boundary: whose mailbox the world's lines
//     land in — the last one in the journal wins.
//   { kind: PARK, agent, system, episode, window, answered? }
//     an agent parked ACROSS the power boundary — metadata and the
//     window's coordinates only; the messages already ride the WAL.
//     `answered` (grown, §10): a tool-shape child that already
//     delivered its first answer parks the fact, so the next life
//     never delivers it twice; absent reads as "not yet answered".
//     Not a memory commit: the stretch is still being lived, stays
//     live-semantics (invisible to recall) and will commit to memory
//     at its own compaction, in whatever run that happens — once, never
//     twice. Old-dialect parks carrying `messages` verbatim replay
//     forever, and their `focused` claim is still read (in those
//     journals it is job control's only witness; live writes speak
//     FOCUS records instead).
//   { kind: FAULT, agent, seq, message }                   a model-subsystem
//     refusal the driver could not absorb (a spent cap, a dead gateway):
//     the turn stayed OWED and the agent WAITS for the world. Control
//     plane, deliberately OFF the context — a machine line on M would
//     wake the agent into the identical failing burst; journaled so a
//     window's look back explains the silence its live viewer saw. seq
//     is an M coordinate (minted from the same clock), so a feed orders
//     and pages the fault beside the messages it fell between.
//   { kind: SUBSCRIBE, agent, query, address, embedder }    a standing
//     interest on the board; the vector rides so resurrection needs no
//     embedder, its space named so a foreign vector never serves.
//   { kind: UNSUBSCRIBE, agent, query }                     the interest
//     retired — a tombstone on the board's own little log.
//   { kind: DAEMON, name, args?, url?, by }                a resident
//     stood on the computer (the connect door): an MCP server — the
//     recorded name that runs over stdio (with its argv), OR a remote
//     one at `url` over HTTP; `by` is the author whose mail hears its
//     notifications. Standing state like SUBSCRIBE's: the latest record
//     per name wins — restore reattaches every name still standing, a
//     stdio one at the tool's CURRENT version (the registry stays the
//     one source of the body), a remote one by reconnecting. Its bridge
//     tools are NOT journaled — re-derived from tools/list on reattach.
//   { kind: DAEMON, name, tombstone: true, exit? }         the resident
//     ended — by the door, by the flood wall, or by its own exit
//     (`exit` carries the code where one exists). A tombstoned name
//     never relaunches; shutdown writes NO tombstone — residents park
//     through power-off like agents do, and the next boot stands them
//     up again.
//   { kind: ADDRESS, n, addresses, embedder }             an amendment
//     to an EPISODE's meaning coordinates: the repair pass re-addressed
//     messages that committed unaddressed (the embedder was down) or
//     degraded at restore (a foreign space). Carries the episode's
//     FULL merged address array and the space it lives in; replay
//     applies it after the EPISODE row it amends (journal order
//     guarantees the order), same foreign-space law. Grown per §10:
//     readers that predate this kind never required it — absence reads
//     as "never repaired".
//   { kind: RETRACT, n, by?, restore? }                   a memory
//     cursor — episode n RETRACTED from recall (wrong, poisoned, or
//     superseded): the meaning search and the index skip it, but
//     nothing is erased — its messages stay on the WAL and any binding
//     into it still dereferences (Memory.find(seq)). Retraction is
//     control-plane, the registry-tombstone analog, NOT a deletion
//     (destroying the bytes is the operator's shred, adapters/store-
//     shred). restore: true lifts it (a mis-retract is recoverable —
//     nothing was lost). Latest record per n wins. `by` names the
//     retracting agent (§8 — a shared-plane verb's wall is
//     accountability, not ownership: curation must stay open to any
//     sibling). Grown per §10: a reader predating this kind reads
//     absence as "never retracted"; an unattributed RETRACT is simply
//     a pre-attribution write.
//
// What is deliberately NOT journaled: the boot bindings (init, compact —
// the hardware's own text, bound identically at every boot; journaling
// them would version-bump on every resurrection); and per-boundary
// transients (compactAsked, an in-flight compaction — its messages
// are on the WAL; the compaction simply re-arms in the next life).
// Everything else crosses the power boundary the moment it
// happens: messages as MESSAGE, compacted segments as EPISODE, pointers
// as BIND, births as SPAWN, and shutdown parks coordinates as PARK
// (machine.ts #park) — boot wakes every agent where it fell asleep.
// Honest price, narrowed to the true window: a real crash — the
// process killed mid-run — loses at most the appends still in flight,
// the fsync boundary every store lives with. The stretch since the
// last compaction is on the WAL; bindings into it resolve after
// resurrection like any other.
//
// The machine journals its own transports (commit, bind) by its own act
// at its own boundaries; an adapter is a wire format, never an author.
//
// A deferred fork, recorded so the decision is not relitigated: NO
// Merkle tree/DAG for now. Two identities must not be conflated — the
// journal's is POSITIONAL (a record is "what happened at this point of
// the order"; its truth is the order, the LSN canon), a blob's is
// CONTENT (hash; dedup for free) — and Merkle structures serve content
// identity of composites, which the machine does not yet have. The
// layer stays retro-addable without migration (Certificate-Transparency
// canon: the tree is a pure function over an existing append-only log;
// a JSONL line is already a canonical leaf). Triggers that would make
// it due: replica sync of archives (diff by roots), untrusted storage /
// integrity proofs to third parties (a consistency proof is the
// cryptographic form of the ratchet's own axiom), or chunked giant
// blobs sharing subtrees across versions.

export const MESSAGE = 'message';
export const EPISODE = 'episode';
export const BIND = 'bind';
export const SPAWN = 'spawn';
export const EXIT = 'exit';
export const FOCUS = 'focus';
export const PARK = 'park';
export const FAULT = 'fault';
export const SUBSCRIBE = 'subscribe';
export const UNSUBSCRIBE = 'unsubscribe';
export const ADDRESS = 'address';
export const DAEMON = 'daemon';
export const RETRACT = 'retract';
// The harness socket's allocator grant (actors/harness.ts): one foreign
// plane name bound to one NEGATIVE agent id, forever — {plane, name, at}.
// A tenancy fact like `guest` messages: no native reader folds it.
export const PLANE = 'plane';

// Foreign-space vectors never serve: a
// record's cached addresses were embedded in ONE embedder's space, and a
// DIFFERENT embedder's vectors are nonsense measured against them — so a
// replay trusts a cached vector ONLY when the record's `embedder` names
// today's space (the mounted embedder's id, or null when none is
// mounted). A record with NO `embedder` field (`undefined` — a journal
// that predates the stamp) is a LEGACY space, never the current one:
// unproven provenance reads as foreign — the trust axis's fail-closed
// rule at the address plane (CANON §15). The cost is honest and paid
// once: the vectors degrade to "committed unaddressed" at replay and the
// repair pass re-addresses them in today's space on the first proven
// embedder contact; reading them as current would instead serve silently
// wrong nearest-neighbours forever after an embedder swap. ONE home so
// the rule cannot drift per kind: every replayed kind that caches a
// vector (EPISODE, ADDRESS, SUBSCRIBE) reads it HERE.
export function sameSpace(record: any, embedderId: any) {
    return record.embedder !== undefined && record.embedder === embedderId;
}
