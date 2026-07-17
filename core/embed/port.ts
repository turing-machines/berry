// The embedder PORT — the meaning plane's resolver (CANON §9: a port is
// a future trait; this interface is its crib, test/embed-conformance.ts
// its law, trigram.ts its reference proof; adapters/embed-http is the
// wire form). The machine has two models: the big generative one writes
// M; this small frozen one writes nothing — it only reads and answers
// "where does this text live in meaning-space". Addressing is a
// degenerate form of reading, so this organ is a model, not a table:
// never an author of M, never a new carrier of machine state.
//
// The id IS the space (CANON §15): journaled addresses are vectors in
// this embedder's space and every derived view keys on it — a swap
// degrades loudly and repairs, never lies.
export interface Embedder {
    /** the space's identity — stamped on every act it shapes (§15.1) */
    id: string;
    /**
     * One text -> one vector. role 'query' may wrap the ask (the
     * instruction asymmetry of tuned embedders); 'document' is the raw,
     * archival regime. May throw or hang: callers degrade per event
     * (§5 — pin answers unsearchable, addressing commits unaddressed),
     * never die.
     */
    embed(text: string, opts?: { role?: 'document' | 'query' }): Promise<number[]>;
    /**
     * All texts -> a PARALLEL array; settles per item and never
     * throws — a vector where the resolver answered, null where it did
     * not (the repair pass pays the nulls later).
     */
    embedAll(texts: string[]): Promise<(number[] | null)[]>;
}
