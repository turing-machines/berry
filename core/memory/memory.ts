import { invariant } from '../std/index.ts';
import { cosine, sum, quantize } from '../vector/index.ts';
// Floor 2 — memory: the machine's reachable past.
//
// Floor 1 resolved the base's tension and left its own: compaction declares
// the departing prefix "completed, never erased", yet the continuing
// context cannot reach it — the seed's summary is all that remains of
// it there. Memory resolves this with material that already exists:
// completed prefixes become episodes.
//
// Memory is the machine's trajectory, materialized across compactions. Within
// one episode the ratchet makes state, trace and trajectory coincide —
// every state contains its predecessors as prefixes, the orbit is written
// in M itself. compaction breaks that: a dissipation event, projecting
// many possible futures onto one seed. So the log keeps what the state no longer
// carries: each episode is one continuous episode of the orbit, the log is the
// full orbit of the run.
//
// This is also the RAM tier of the machine's hierarchy: context (M, no
// addressing, read whole) -> memory (episodes, volatile — it lives and dies
// with the run) -> archive (the run's logs made durable — a journal the
// machine replays at boot; core/store.ts is the contract, adapters are
// the media). Memory itself stays a pure in-RAM class: the machine
// journals commits by its own act and replays them back through this
// same commit door.
//
// Addressing — absent inside M by design — appears here for the first
// time, and it is two-level, like virtual memory taken to its
// conclusion:
//   physical address  = the generation number (a moment in time; the
//                       log's own coordinate — it never leaves memory)
//   logical address   = a point in meaning-space (computed by the
//                       embedder at commit; see adapters/embed-http)
//   translation       = nearest neighbour: meaning -> moment
// The model never speaks physical addresses — it cannot know what lies at
// n, it was not alive then. It speaks queries: an address in this machine
// is a description of the missing knowledge, not a place.
//
// Granularity: the address quantum is the MESSAGE — the machine's natural
// word, already cut by stop. Every message of every committed episode carries
// its own coordinate, so addresses stay sharp (one per utterance, never
// an average over a whole episode). The transport unit stays the EPISODE — a
// hit on a message returns its entire episode, provenance-complete. Sharp
// recall by the quantum, full re-reading by the episode.
//
// Addressing is ADDITIVE over M: the address of any span is the
// sum of the addresses of its parts (bundling — in high dimensions a sum
// stays similar to each of its summands). So an episode's own coordinate is
// simply the sum of its messages' coordinates, derived for free at commit:
// the bundle answers overview queries ("the episode about X in
// general") while message addresses keep pointed queries sharp. (Under
// cosine the bundle points the same direction as the mean, so it doubles
// as the episode's centroid — but the stored object is the sum, and the
// HDC canon names that operation bundling.) The same
// algebra extends upward unchanged — the whole trajectory is the sum of
// its episodes.
//
// This is the machine's second stateful entity, and therefore its second
// class (one class per carrier of state). In the etalon form (docs/CONCEPT.md
// §7) it is the log plus an index. The episode BODIES are append-only —
// committed once at compaction, their content never rewritten in place. But
// "append-only" is a DISCIPLINE over the bodies, not a freeze over the whole
// subsystem, and it is worth naming honestly which of the two it is: the
// bodies stay fixed because a stable body is what lets a binding into an
// episode dereference forever and what keeps the KV-cache coherent — it is a
// COST argument (changing an earlier body would invalidate everything derived
// from it), not a claim that change is impossible. Around those fixed bodies
// memory accepts two control-plane cursors that change what RECALL surfaces
// while touching no body:
//   readdress  fills a null address (the embedder was down at commit) — it
//              only ever fills, never overwrites a live one.
//   retract    drops an episode from the meaning search and the index
//              (wrong, poisoned, superseded) — the messages stay on the
//              trajectory, find(seq) still resolves them; a tombstone over
//              the index, the registry-retire analog, NOT an erasure. The
//              one true removal (the bytes gone) is a different, operator-
//              only door: adapters/store-shred.
// Both are expressed the machine's ONE way — append a record, move a derived
// pointer — so the journal only ever grows (§8/§10) and the past is
// re-VIEWED, never rewritten in place. The meaning coordinates and the
// retracted set are that derived index: pointer-sized, the mutable layer
// above the immutable bodies.
export class Memory {
    // The log: frozen {n, by, episode, addresses} records in COMMIT
    // order — one record, one push, an episode and its coordinates
    // cannot desync; the addresses array is parallel to the episode's
    // messages and the lengths are asserted equal on commit. The
    // episode number n is assigned at the episode's BIRTH (write
    // intent, as log-structured stores do), not at commit: with many
    // agents alive at once, their compactions interleave and commit order
    // is nobody's family chain — so the number rides in, and
    // `by` (the id of the agent that lived it) keeps the lineage that
    // order alone cannot carry.
    #log: any[] = [];

    // The retracted set — episode numbers dropped from recall (the
    // control-plane tombstone, journaled as RETRACT and replayed at
    // restore). Derived index state, pointer-sized: the bodies in #log are
    // untouched, so find(seq) still dereferences a retracted episode and a
    // binding into it holds. near() and list() read this; find()/read() do
    // not — retraction hides an episode from SEARCH, never from a pointer.
    #retracted = new Set<number>();

    // A null address means "committed unaddressed" (the embedder was down
    // at commit): the episode stays physically readable — bindings resolve
    // through find(seq) — but that message is invisible to the meaning
    // search. seqs — the messages' trajectory coordinates, parallel to
    // the episode: the segment's range of the primary log, what makes a
    // committed message findable by the address it was born with.
    // Optional (null) for callers with no registry to serve.
    commit(n: any, episode: any, addresses: any, by = 0, seqs: any = null) {
        // Length mismatches are composition bugs, never data: the panic
        // path (core/std/assert.ts), not a Result.
        invariant(addresses.length === episode.length, `commit: ${episode.length} messages but ${addresses.length} addresses`);
        invariant(seqs === null || seqs.length === episode.length, `commit: ${episode.length} messages but ${seqs?.length} seqs`);
        // Addresses live in RAM QUANTIZED (core/vector quantize — int8,
        // one byte a dimension): cosine is scale-invariant so ranking
        // survives whole, and a heavy machine's index stays megabytes.
        // The journal carries the embedder's own floats (the caller
        // journals BEFORE this door); replay re-quantizes through here.
        // The bundle sums the quantized forms — one uniform scale, one
        // direction (mixing raw floats with int8 magnitudes would let
        // the int8 summands drown the rest). Typed arrays refuse
        // Object.freeze; the bodies' discipline covers them.
        const stored = addresses.map(quantize);
        this.#log.push(
            Object.freeze({
                n,
                by,
                episode: Object.freeze(episode),
                addresses: Object.freeze(stored),
                seqs: seqs === null ? null : Object.freeze([...seqs]),
                bundle: Object.freeze(sum(stored)),
            }),
        );
        return n;
    }

    // Physical read — by episode number; undefined if no such episode.
    // The segment transport: recall's unit.
    read(n: any) {
        return this.#log.find(record => record.n === n)?.episode;
    }

    // Physical read — by trajectory coordinate; null if no committed
    // episode holds that message. The pointer dereference: the
    // registry's unit. An episode is a RANGE of the trajectory, so a
    // message is found by the address it was born with, wherever the
    // compaction's cuts happened to segment its life.
    find(seq: any) {
        if (seq === null) return null;
        for (const { episode, seqs } of this.#log) {
            const index = seqs === null ? -1 : seqs.indexOf(seq);
            if (index >= 0) return episode[index];
        }
        return null;
    }

    // The translation meaning -> moment: cosine nearest neighbour over
    // every message of every episode, plus each episode's bundle as a
    // whole-episode candidate (message: null). Physically this is one parallel
    // similarity pass over the whole index; a full scan is the honest
    // form of it.
    //
    // near — the ranked translation: the k best candidates. tie is the
    // present's advantage: candidates within `tie` of the TOP score sort
    // newest-first ahead of the rest. Meaning alone cannot tell an
    // update from the line it superseded — time can. tie=0 (recall's
    // form) is the pure ranking; the pin fold passes a window AND k>1,
    // so the superseding line rides beside the stale one it displaced
    // instead of being shadowed by it.
    near(query: any, k = 1, tie = 0) {
        const candidates = [];
        for (const { n, addresses, bundle } of this.#log) {
            if (this.#retracted.has(n)) continue; // retracted: out of the meaning search
            for (let j = 0; j < addresses.length; j++) {
                if (addresses[j] === null) continue; // committed unaddressed
                candidates.push({ n, message: j + 1, score: cosine(query, addresses[j]) });
            }
            if (bundle !== null) {
                candidates.push({ n, message: null, score: cosine(query, bundle) });
            }
        }
        if (candidates.length === 0) return [];
        candidates.sort((a, b) => b.score - a.score || b.n - a.n);
        if (tie === 0) return candidates.slice(0, k);
        const top = candidates[0]!.score;
        const window = candidates.filter(c => c.score >= top - tie).sort((a, b) => b.n - a.n || b.score - a.score);
        const rest = candidates.filter(c => c.score < top - tie);
        return [...window, ...rest].slice(0, k);
    }

    // The single-hit form recall dispatches through — near's head.
    nearest(query: any, tie = 0) {
        return this.near(query, 1, tie)[0] ?? null;
    }

    // The translation opened per-message for ONE episode: the same
    // cosine near() runs over the whole index, returned as an array
    // parallel to the episode's messages (null where a message is
    // unaddressed), or null for an unknown episode. The delivery wall
    // spends its budget by meaning — islands around the best-scoring
    // messages — and this is the data it spends it on: the addresses
    // already paid for at commit, read once more. A retracted episode
    // still answers: retraction hides it from SEARCH, and here the
    // caller already holds the episode.
    scores(n: any, query: any) {
        const record = this.#log.find(record => record.n === n);
        if (record === undefined) return null;
        return record.addresses.map((address: any) => (address === null ? null : cosine(query, address)));
    }

    // The physical table of contents — number, lineage, size and first
    // line of every committed episode, in commit order: memory's `ls`.
    // Semantic search finds by description, but a description cannot
    // reach the one question resurrection keeps asking — "what exists
    // at all"; the index is the honest door for it — without it the
    // model stops at the nearest hit, blind to episodes it has no words
    // to describe. `unaddressed` counts the
    // messages the meaning search cannot reach (CANON §5/§7: a listing
    // that hides the gap makes a miss read as coverage).
    list() {
        return this.#log
            .filter(record => !this.#retracted.has(record.n)) // retracted leaves the listing (the retire analog)
            .map(({ n, by, episode, addresses }) => ({
                n,
                by,
                messages: episode.length,
                unaddressed: addresses.filter((address: any) => address === null).length,
                first: snippet(episode[0]),
            }));
    }

    // The write-back debt: every episode with messages the meaning
    // search cannot reach, with the exact positions (0-based) that lack
    // an address. The repair pass (machine/compacting.ts repair) reads
    // this, re-embeds exactly these messages, and pays the debt through
    // readdress below.
    gaps() {
        const owed = [];
        for (const { n, addresses } of this.#log) {
            const missing = [];
            for (let j = 0; j < addresses.length; j++) {
                if (addresses[j] === null) missing.push(j);
            }
            if (missing.length > 0) owed.push({ n, missing });
        }
        return owed;
    }

    // The amendment — the one mutation memory ever accepts, and it only
    // ever FILLS: an incoming vector lands where the current address is
    // null (committed while the embedder was down, or degraded from a
    // foreign space at restore); a live address is never overwritten —
    // a repair repairs, it does not rewrite. The record is replaced
    // whole (records stay frozen), the bundle is re-derived. Returns
    // the merged addresses (the caller journals them as the ADDRESS
    // amendment) and how many gaps were paid; an unknown episode pays
    // nothing.
    readdress(n: any, sparse: any) {
        const at = this.#log.findIndex(record => record.n === n);
        if (at < 0) return { repaired: 0, addresses: null };
        const record = this.#log[at];
        invariant(sparse.length === record.episode.length, `readdress: ${record.episode.length} messages but ${sparse.length} addresses`);
        // fills land quantized like every stored address (commit's law).
        // The ANSWERED addresses are what the caller journals as the
        // ADDRESS amendment (packed at that seam — core/vector pack):
        // fresh fills ride as the embedder's floats for the caller to
        // pack, held columns as their stored ints in plain arrays (a
        // typed array does not survive JSON; their max is ±127 so a
        // re-pack is lossless): replay's merge is fill-only, so held
        // columns are inert on the record.
        const merged: any[] = record.addresses.map((held: any, j: any) => held ?? quantize(sparse[j] ?? null));
        const answered: any[] = record.addresses.map((held: any, j: any) => (held !== null ? Array.from(held as ArrayLike<number>) : (sparse[j] ?? null)));
        const repaired = merged.filter((address: any, j: any) => address !== null && record.addresses[j] === null).length;
        if (repaired === 0) return { repaired: 0, addresses: record.addresses.map((held: any) => (held === null ? null : Array.from(held as ArrayLike<number>))) };
        this.#log[at] = Object.freeze({
            ...record,
            addresses: Object.freeze(merged),
            bundle: Object.freeze(sum(merged)),
        });
        return { repaired, addresses: answered };
    }

    // The retraction — memory's control-plane tombstone (the registry-
    // retire analog, §8/§10). Episode n stops surfacing in the meaning
    // search and the index — it was wrong, poisoned, or superseded — but
    // NOTHING is erased: the bodies stay in #log, find(seq) still
    // dereferences them, so a binding into a retracted episode resolves
    // exactly as before. The machine journals a RETRACT cursor so it
    // crosses power-off; destroying the bytes is a different, operator-only
    // door (adapters/store-shred). Returns whether a live episode was
    // retracted — an unknown or already-retracted n changes nothing (the
    // door reports that honestly).
    retract(n: any) {
        if (this.#retracted.has(n) || !this.#log.some(record => record.n === n)) return false;
        this.#retracted.add(n);
        return true;
    }

    // Retraction's inverse — the episode surfaces again. Because retraction
    // erased nothing, a mis-retract is fully recoverable (the registry-
    // rebind analog). Returns whether a retracted episode was restored.
    unretract(n: any) {
        return this.#retracted.delete(n);
    }

    get count() {
        return this.#log.length;
    }

    // The retracted episode numbers, sorted — machine state the /memory
    // view surfaces so a retraction is discoverable for restore (§7: the
    // machine answers for its own state). Kept OUT of list() and the recall
    // index, which ride every recall answer and stay the clean recallable
    // set; this is the explicit `ls`, where knowing what to un-retract lives.
    get retracted() {
        return [...this.#retracted].sort((a, b) => a - b);
    }

    // How many episodes recall can still reach — total minus retracted.
    // `count` stays the physical truth (every episode ever committed);
    // `live` is what the meaning search and the index answer over, so the
    // recall door can tell "empty" from "all retracted".
    get live() {
        return this.#log.length - this.#retracted.size;
    }
}

// The first line of an episode, as a label: content only, no author
// tag, capped — an index entry, not a quotation.
function snippet(message: any) {
    const { content } = message;
    const text =
        typeof content === 'string'
            ? content
            : (content.find((block: any) => block.type === 'text')?.text ?? `[${content[0]?.type ?? 'blocks'}]`);
    return text.replace(/\s+/g, ' ').slice(0, 80);
}

// A message rendered as text with its author tag visible — the unit the
// embedder reads, and the line format episodes are re-read in.
export function messageText({ role, content }: any) {
    if (typeof content === 'string') return `[${role}]\n${content}`;
    const body = content
        .map((block: any) => {
            if (block.type === 'text') return block.text;
            if (block.type === 'tool_use') return `[tool_use ${block.name}(${JSON.stringify(block.input)})]`;
            if (block.type === 'tool_result') return `[tool_result]\n${block.content}`;
            // a media ref renders as its address — provenance readable,
            // bytes never inlined into text
            return block.ref ? `[${block.type} ${block.ref}]` : `[${block.type}]`;
        })
        .join('\n');
    return `[${role}]\n${body}`;
}

// An episode rendered as a document: the successor reads its ancestor's episode
// as text, not as its own turns.
export function episodeText(episode: any) {
    return episode.map(messageText).join('\n\n');
}

// cosine (the meaning metric) and sum (bundling) live in core/vector
// — the algebra is the embedder's space, not memory's private tool; the
// board draws the same cosine without reaching across into this module.
