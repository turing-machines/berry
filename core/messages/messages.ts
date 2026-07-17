import { charsMeter, cost } from '../meter/index.ts';

// M — the messages: the machine's working memory, with the accumulator
// profile (it accumulates, is read whole, has no addressing inside).
// Named by the field on both sides: the messages API calls this slot
// messages, and "context" is deliberately NOT used for it — the context
// is the WHOLE window (system prompt, tools, messages; what a context
// switch saves), i.e. the whole serialized request. M alone is just the
// messages — the working-memory part of that window.
// One instance is one stretch of the trajectory — compaction swaps an instance
// for a fresh one (the seed plus the verbatim tail), so instance
// boundaries and level-4 clock boundaries coincide by construction.
// An append-only message log: each message is tagged with its author —
// 'assistant' is the model, 'user' is everything outside it (the input,
// harness protocol messages, recalled episodes). Message content is either a
// token string or an array of API content blocks (text, tool_use,
// tool_result): M stores what was actually said, in the shape the
// realization speaks. Authorship is not part of the base (messages are
// messages); the tags are the realization's bookkeeping, which the messages
// API rewards with prompt caching.
// Nothing is ever rewritten or erased; within one episode M is
// simultaneously the machine's full trace and its trajectory:
// the ratchet makes every state contain its predecessors as prefixes, so
// state, trace and trajectory coincide until the next compaction. The past is
// immutable — the one axiom the base insists on, enforced here by
// deep-freezing every message on append: nested state (a tool_use input,
// a block list) is locked too, not just the surface.
// Across compactions the distinction sharpens: the TRAJECTORY is the
// append-only truth (materialized in memory, episode by episode), and
// the context is a WINDOW over it with a stable identity — one
// context per agent for life; compaction moves the window (see rebase
// below), never rewrites what it showed.
export class Messages {
    #messages: any[] = [];
    #seqs: any[] = []; // trajectory coordinates, parallel to #messages — see seq() below
    #costs: any[] = []; // token cost per message, measured once at arrival — derived, control plane
    #clock: any;
    #onAppend: any;
    #meter;

    // clock — the machine's trajectory counter (() => next seq); absent
    // in bare-floor demos, where nothing addresses messages.
    // onAppend(role, content, seq, meta) — the context's one write tap
    // (CANON §8): fired for every message that enters, append and
    // rebase-seed alike, AFTER its coordinate is assigned. The machine
    // hangs its WAL here; core stays pure — an injected observer is
    // wiring, not an effect. Restore rebuilds windows with the tap off
    // and attaches it after (replayed history must not re-journal).
    constructor(clock: any = null, onAppend: any = null, meter = charsMeter) {
        this.#clock = clock;
        this.#onAppend = onAppend;
        this.#meter = meter; // the context's rod — injected, defaulting to the pure estimate
    }

    // Attach (or replace) the write tap — the restore path's door.
    observe(onAppend: any) {
        this.#onAppend = onAppend;
    }

    // seq — the message's TRAJECTORY coordinate: assigned by the clock
    // the moment the message first enters any context, and carried
    // VERBATIM across every compaction seam (the third argument — the tail
    // transport passes the old coordinate through). A message keeps its
    // seq for life; compaction re-segments the trajectory into episodes, but
    // no cut ever moves an address — pointer stability by construction,
    // the LSN canon (an address names a position in the log, never a
    // position in a segment).
    //
    // meta — what the message IS, beyond what it says: facts known only
    // at the moment of the append and to its author (the burst's
    // stop_reason; a rebased seed's provenance), stamped in STRUCTURE at
    // birth and carried to the tap so the WAL keeps them (CANON §8: the
    // trajectory is primary — a fact re-derived downstream from the
    // message's own prose is a drift this field makes unrepresentable).
    // Never sent to any provider: the wire reads role and content only.
    append(role: any, content: any, seq: any = null, meta: any = null) {
        if (Array.isArray(content)) {
            content = Object.freeze(content.map(block => deepFreeze({ ...block })));
        }
        const at = seq ?? this.#clock?.() ?? null;
        this.#messages.push(Object.freeze({ role, content, ...(meta !== null ? { meta: deepFreeze({ ...meta }) } : {}) }));
        this.#seqs.push(at);
        // Messages are frozen on arrival, so each is measured exactly
        // once, at append — by the rod's block table (ref blocks carry
        // the cost stamped at dehydration; the context never weighs
        // bytes it does not hold).
        this.#costs.push(cost(this.#meter, content));
        this.#onAppend?.(role, content, at, meta);
    }

    // The compaction's swap door — and the reason the context survives it
    // with its IDENTITY intact. An agent has ONE context for life (the
    // hardware); compaction changes its CONTENTS: the context is a window
    // over the trajectory, and rebase moves the window — the first cut
    // messages leave (they live on, committed in memory), the seed (a
    // fresh message of the trajectory, clock-stamped) takes their place
    // at the top, the tail stays put with the coordinates it was born
    // with. Because the object never changes, a burst in flight —
    // holding this context across an await — lands its emission after
    // the very tail it was continuing, and a swap is safe at ANY moment
    // of the driver's schedule, by construction — no hand-picked swap
    // points, no choreography for callers to keep. The past is
    // not rewritten: every message stays frozen, the trajectory stays
    // append-only — what changes is which stretch of it this window
    // shows.
    rebase(seed: any, cut: any, meta: any = null) {
        this.#messages.splice(0, cut);
        this.#seqs.splice(0, cut);
        this.#costs.splice(0, cut);
        // A null seed is a compaction without notes: the window just
        // moves — no message is minted, nothing is tapped. The seed slot
        // holds the MODEL's words or nothing (one author of M): the
        // machine never fabricates a message to fill it.
        if (seed === null) return;
        const at = this.#clock?.() ?? null;
        this.#messages.unshift(Object.freeze({ role: 'assistant', content: seed, ...(meta !== null ? { meta: deepFreeze({ ...meta }) } : {}) }));
        this.#seqs.unshift(at);
        this.#costs.unshift(cost(this.#meter, seed));
        // The seed is a fresh message of the trajectory — the tap sees
        // it like any other (meta included: the seed's provenance is a
        // fact of the trajectory, not of its prose); the tail moved
        // nowhere and is not re-seen.
        this.#onAppend?.('assistant', seed, at, meta);
    }

    // The model reads M whole every micro-tick — no addressing
    // inside M. Returns a copy: M leaves this class read-only.
    read() {
        return [...this.#messages];
    }

    // The trajectory coordinate of the message at a context index —
    // null when unstamped (no clock: the bare demos).
    seq(index: any) {
        return this.#seqs[index] ?? null;
    }

    // All coordinates, context order. After a compaction the order is not
    // monotone — the seed (a fresh message) sits above an older verbatim
    // tail — and that is honest: the context is not a chronology, the
    // trajectory is.
    seqs() {
        return [...this.#seqs];
    }

    // Trajectory coordinate -> context index; -1 when this context
    // does not hold that message.
    indexOf(seq: any) {
        return seq === null ? -1 : this.#seqs.indexOf(seq);
    }

    // Total content size in TOKENS — the fullness observable the compaction
    // policy watches, measured in the unit the physics is priced in
    // (the window and the budgets are token counts; see core/meter,
    // seam #5). Block messages are measured by their serialized form: a
    // fair proxy for what they occupy in the window.
    get size() {
        return this.#costs.reduce((n, cost) => n + cost, 0);
    }
}

// The pawl: freeze an object and everything reachable from it. Shallow
// freezing would leave nested state mutable — a hole in the axiom.
function deepFreeze(value: any) {
    if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const key of Object.keys(value)) deepFreeze(value[key]);
    }
    return value;
}
