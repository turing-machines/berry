// The embedder — embed: text -> a point in meaning-space.
//
// The machine has two models. The big generative model (llm) writes
// M; this small frozen one writes nothing — it only reads and answers
// "where does this live in meaning-space". Addressing is a degenerate
// form of reading, so its organ is a model, not a table: it is not an
// author of M and not a new carrier of machine state.
//
// Deterministic, no sampling — a locality-preserving hash: near meanings
// land near. That is the exact opposite property to a cryptographic hash,
// which is why this memory is associative, not content-addressed in the
// git/IPFS sense.
//
// The address of an utterance is the coordinate of its OPENING: texts
// are snipped to EMBED_SNIP chars before embedding. This is deliberate
// physics, not a server accident: the embedder's compute is linear
// in tokens, and a bound body of several thousand chars costs seconds
// per message on a CPU server — an addressing pass over a context
// holding one large skill would hang for minutes. Messages are
// short — the snip almost never bites; a long body is addressed by its
// opening, and the episode is still reachable through every other
// message it contains plus the bundle.
import { trigram, trigramEmbedder } from '../../core/embed/index.ts';

const EMBED_URL = process.env.EMBED_URL ?? 'http://127.0.0.1:8600/embed';
const EMBED_SNIP = Number(process.env.EMBED_SNIP ?? 1000);
const STUB = EMBED_URL === 'stub'; // the offline embedder: the core reference (core/embed trigram), locality-preserving enough for unit tests

function snip(text: any) {
    return text.length > EMBED_SNIP ? text.slice(0, EMBED_SNIP) : text;
}

// The embedder card:
// instruction-tuned embedders are trained ASYMMETRIC — the query side
// wants its instruction, documents ride raw. Asking symmetrically
// forfeits the trained margin; and the asymmetry is exactly why old
// archives keep working: journaled addresses were embedded raw, which
// IS the document regime — an instructed query against them is the
// trained pairing, not a mismatch. The card is matched once against
// the server's own model id (/info — the TEI door) and cached; an
// unknown model, a non-TEI server or a failed probe get the identity
// card (raw both sides).
const CARDS = [
    {
        match: /qwen3-embedding/i,
        query: (text: any) => `Instruct: Given a search query, retrieve relevant passages that answer the query\nQuery: ${text}`,
    },
];
let card: any;
let modelId: any = null;
async function cardOf() {
    if (card !== undefined) return card;
    try {
        const res = await fetch(new URL('/info', EMBED_URL));
        const { model_id } = (await res.json()) as any;
        modelId = model_id ?? null;
        card = CARDS.find(c => c.match.test(model_id ?? '')) ?? null;
    } catch {
        card = null; // a server without /info answers embeds raw — the identity card
    }
    return card;
}

// The embedder's IDENTITY — the card's second half: the embedder id
// keys every derived view. Journaled
// addresses are vectors in THIS model's space; a query embedded by a
// different model against them is nonsense that cosine will not
// confess to. The id rides every EPISODE record; restore refuses to
// serve foreign-space vectors (they degrade to 'committed unaddressed'
// — readable, re-addressable, never silently wrong).
export async function openEmbedder() {
    if (STUB) return { id: trigramEmbedder.id, embed, embedAll };
    await cardOf(); // resolves the model id, once
    return { id: modelId ?? `unknown@${EMBED_URL}`, embed, embedAll };
}

// role — 'document' (the default: addressing, what the index holds) or
// 'query' (a search asking: pins, recall) — the card decides what, if
// anything, the role changes on the wire.
export async function embed(text: any, { role = 'document' } = {}) {
    if (STUB) return trigram(snip(text));
    const wrap = role === 'query' ? (await cardOf())?.query : null;
    // The wire deadline: a hung embedder answers as a fault the callers
    // already handle (pin -> unsearchable note; addressing -> committed
    // unaddressed), never as a hung burst.
    const res = await fetch(EMBED_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inputs: wrap ? wrap(snip(text)) : snip(text) }),
        signal: AbortSignal.timeout(Number(process.env.EMBED_TIMEOUT_MS ?? 30_000)),
    });
    if (!res.ok) {
        throw new Error(`embed: ${res.status} ${await res.text()}`);
    }
    const [vector] = (await res.json()) as any[];
    return vector;
}

// All coordinates of an episode, one address per message. PER-MESSAGE
// settling, and this function never throws (§5 in adapter form): one
// slow or refused embed costs ITS address — null — never the batch —
// and an unbounded fan-out is a herd that CAUSES the very timeouts it
// then pays for. So the pass runs in a few
// LANES (EMBED_LANES, small — the adapter owns the operator override,
// core reads no env), and a failed item is retried ONCE before its
// null is conceded: with no herd, a second ask is a real second
// chance, not the same stampede. The contract every embedder adapter
// owes: an array parallel to texts, a vector where the
// server answered, null where it did not.
const EMBED_LANES = Number(process.env.EMBED_LANES ?? 4);
export async function embedAll(texts: any) {
    const out = new Array(texts.length).fill(null);
    let next = 0;
    const lane = async () => {
        for (let i = next++; i < texts.length; i = next++) {
            try {
                out[i] = await embed(texts[i]);
            } catch {
                try {
                    out[i] = await embed(texts[i]); // one honest retry, then the null is conceded
                } catch {
                    /* this address stays null — the repair pass pays it later */
                }
            }
        }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(EMBED_LANES, texts.length)) }, lane));
    return out;
}
