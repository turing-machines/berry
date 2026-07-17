// The store PORT — the contract as an artifact (CANON §9: a port is a
// future Rust trait; this interface is its crib, test/store-conformance.ts
// its law, adapters/store-fs its reference implementation). An adapter
// earns the name by passing the conformance suite, never by resembling
// another adapter.
//
// Two planes, positional and content identity (see store.ts for the
// record dialect and the doctrine).

export interface StoreListEntry {
    ref: string;
    mediaType?: string;
}

// A journal record — an event on the log ("what happened here"). The
// dialect is a tagged union under `kind` (MESSAGE, BIND, SPAWN, …); the
// index signature keeps the port permissive until each kind earns a
// precise shape (see store.ts for the record dialect).
export interface JournalRecord {
    kind?: string;
    [key: string]: any;
}

export interface Store {
    /**
     * Journal one record; appends land in call order (the adapter owns
     * ordering AND durability policy). The first append claims the
     * writer's fence — one legitimate writer per archive.
     */
    append(record: JournalRecord): Promise<void>;
    /**
     * The journal from the beginning, in append order; empty for a fresh
     * archive; a torn last line drops (log recovery), a torn middle throws.
     */
    replay(): AsyncIterable<JournalRecord>;
    /**
     * Own bytes on the content plane, once — returns "sha256:…"; dedup by
     * construction.
     */
    put(base64: string, mediaType: string): Promise<string>;
    /**
     * Bytes back by content address; null when the plane does not hold
     * them (callers degrade, never die).
     */
    get(ref: string): Promise<string | null>;
    /**
     * Enumerate the content plane AT REST — every ref the plane holds,
     * with its media type where the medium records one (store-fs does
     * not). The mover's door (cmd/move.ts): what travels is the resting
     * bytes, so an enveloping decorator answers its inner plane's refs
     * (ciphertext identities), never the plaintext ones its keys unlock.
     */
    list(): AsyncIterable<StoreListEntry>;
    /**
     * Drain every append accepted so far to durable media — the burst
     * boundary's checkpoint. Optional: an adapter whose append is
     * durable at resolve needs none. Never rejects: a faulted append
     * already rejected ITS caller; the drain just outwaits the queue.
     */
    flush?(): Promise<void>;
    /**
     * Lift the writer's fence on clean shutdown; a crash relies on the
     * staleness takeover instead. Optional: a read-only handle has no
     * fence to lift.
     */
    release?(): Promise<void>;
}
