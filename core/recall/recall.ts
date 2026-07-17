import { messageText } from '../memory/index.ts';
import { mediaLabel, modality, mediaBlock } from '../blob/index.ts';

// Floor 2 — recall: a typed tool over memory, addressed by meaning.
//
// The model asks by describing what it is missing — a query, never a
// location. It cannot know what lies at generation n (it was not alive
// then), but it always knows the shape of the hole in its knowledge.
// The harness embeds the query with the embedder, translates meaning
// to moment (nearest episode), and appends that episode as a tool_result message.
// Physical addresses never leave the memory subsystem; the returned episode
// is labeled with its generation number only as provenance — so the model
// knows WHEN, not so it addresses by it.
//
// The polling basis is preserved: the model asks (it ends its burst with a
// typed request — stop_reason 'tool_use'), the harness answers, the next
// burst reads. One author decides what enters M and when. The alternative
// — the harness injecting episodes into M on its own initiative (interrupt
// basis, RAG-style) — would mean two authors of M; it is deliberately not
// built. The pin fold (machine/pin.ts, CANON §6) is not that
// alternative: the incoming line's nearest memory rides the REQUEST as an
// ephemeral note and never lands on the log — render, not M. This tool
// remains the model's own act, for everything a pin's one scent missed.
//
// The channel is a typed tool addressed by meaning. Underneath it is
// still in-band tokens; the convention lives in a protocol the model is
// trained on and the provider parses.
//
// recall carries no state of its own, so it is functions, not a class.
//
// The answer to a recall is read only by the NEXT burst, so the cut
// rule protects it: an unanswered response is never compacted away — it
// crosses the seam verbatim, in the tail (see machine/compact.ts cut()).
// A total compaction therefore cannot eat a response before it is read.

export const recallTool = Object.freeze({
    name: 'recall',
    description:
        'Recall a completed episode of this conversation by describing what is ' +
        'missing — the best match returns with an index of every episode: whole ' +
        'when it fits the delivery budget, else its working notes plus the ' +
        'passages nearest your query, every gap named with the exact read that ' +
        'crosses it. A fact not in view may still be in memory: recall before ' +
        'declaring it unknown. recall(episode: n) is the exact read by index ' +
        'number — a big episode pages, from: k continues it. recall(retract: n) ' +
        'stops episode n from surfacing (nothing is erased); recall(restore: n) ' +
        'lifts that.',
    input_schema: {
        type: 'object',
        properties: {
            query: {
                type: 'string',
                description:
                    'A description of the missing knowledge — what you need, not where it is.',
            },
            episode: {
                type: 'integer',
                description: 'instead of a query: return this episode number (from the index) — the exact read, when you know WHICH episode rather than what it said; a retracted episode still resolves and says so',
            },
            from: {
                type: 'integer',
                description: 'with episode: continue the exact read from this message number — a delivery that did not fit names the next from',
            },
            retract: {
                type: 'integer',
                description: 'instead of a query: retract this episode number (from the index) — it stops surfacing in recall; nothing is erased',
            },
            restore: {
                type: 'integer',
                description: 'instead of a query: lift the retraction on this episode number, so it surfaces in recall again',
            },
        },
    },
});

// The recall request the model ended its burst with, or null.
export function recallRequest(message: any) {
    return message.content.find((block: any) => block.type === 'tool_use' && block.name === 'recall') ?? null;
}

// The call's query, or null when the burst was cut before the input
// finished streaming (max_tokens firing mid-tool_use — seam #3 reaching
// into the call: the ask is in M, its argument never
// completed). A cut call still needs a tool_result — the protocol
// demands every ask be answered — so recallResponse names the failure
// instead of translating.
export function recallQuery(call: any) {
    return typeof call.input?.query === 'string' && call.input.query.length > 0 ? call.input.query : null;
}

// The correction verbs a recall burst may end with instead of a query —
// an episode number to retract from search, or one to restore. Integers
// only; the number comes from the memory INDEX (the model learns what
// exists there — a QUERY, by contrast, is never addressed by number).
// Null when absent; the door reads retract/restore before the
// query path, the subscribe(retire) precedent.
export function recallRetract(call: any) {
    return {
        retract: Number.isInteger(call.input?.retract) ? call.input.retract : null,
        restore: Number.isInteger(call.input?.restore) ? call.input.restore : null,
    };
}

// The exact read the model asked for instead of a query — an episode
// number from the index. The one address the meaning search cannot
// serve: WHICH episode, not what it said. Symmetric with lookup's
// version pin (the registry's exact read); needs no embedder, so it
// works through an embedder outage — and it is the curator's read
// (CANON §12): judging a derived seed against the verbatim past must
// not depend on a description happening to land on the right episode.
export function recallEpisode(call: any) {
    return Number.isInteger(call.input?.episode) ? call.input.episode : null;
}

// ── the delivery wall — the memory transport's three laws ───────────
//
// Law 1: NO DELIVERY MAY FLOOD THE CONTEXT IT ANSWERS. Every other
// answer in the machine is budgeted (an exec's output, the wire's
// media, the burst itself); an episode is the one content that can
// outweigh the whole window, and delivered whole it forces the very
// compaction that erases the asking context — the live question
// compacts away mid-turn and the model answers the recalled
// transcript's tail instead of it. The door derives the budget from
// the standing headroom below the compaction threshold; these two
// figures are the law's defaults, one home (the WIRE_MEDIA_BUDGET
// precedent).
export const RECALL_BUDGET = 4096; // one read's worth — the exec-output order of magnitude
export const RECALL_FLOOR = 2048; // a nearly-full context still gets a useful window: it compacts on schedule, never from the delivery
export const ISLAND_REACH = 1; // a hit rides with its neighbors — a reply without its question is unreadable

// Law 3 (applied before any weighing): ADDRESSED CONTENT NEVER RIDES
// TRANSPORT TWICE — the blob-plane law turned on memory itself. A
// recall answer that landed on the trajectory is a COPY of an episode
// memory holds forever; committed into a later episode and re-delivered
// verbatim it snowballs — episodes inherit dumps of episodes and one
// delivery floods the context. At RE-transport the copy renders as its
// address: the bulk collapses to a note naming the exact read that
// brings it back. The trajectory is untouched (§10) — this is a render
// at the delivery seam, so it heals already-bloated journals
// retroactively. Writer and detector live side by side (the mediaLabel
// precedent): deliveryHead is the one line every recall answer opens
// with, DELIVERY_HEAD its one reader.
const deliveryHead = (n: any, mark: string) => `--- recall: episode ${n}, ${mark} ---`;
const DELIVERY_HEAD = /^--- recall: episode (\d+)/;

// A message carrying a past delivery, shadowed to its address. The
// message's OWN blocks survive untouched; only the delivered bulk
// collapses. A shadowed message's ref blocks rode as that delivery's
// riders, so the media() pass skips them too (shadowedRefs below).
function shadowPast(message: any, meter: any = null) {
    if (!Array.isArray(message.content)) return { message, shadowed: false };
    let shadowed = false;
    const content = message.content.map((block: any) => {
        if (block.type !== 'tool_result' || typeof block.content !== 'string') return block;
        const past = DELIVERY_HEAD.exec(block.content);
        if (past === null) return block;
        shadowed = true;
        const weight = meter !== null ? ` (${meter.tokens(block.content)} tok)` : '';
        return { ...block, content: `--- a past recall of episode ${past[1]}${weight}, elided — memory holds it once; recall(episode: ${past[1]}) reads it ---` };
    });
    return shadowed ? { message: { ...message, content }, shadowed } : { message, shadowed };
}

// Law 2: THE BUDGET IS SPENT BY MEANING, NOT ADJACENCY. Relevance in an
// episode lies in islands — the hit is only the best message, and a
// contiguous window around it would silently drop the second and third
// island. Every committed message already carries an address, so the
// same cosine that found the episode scores every message in it
// (Memory.scores) for free; the islands form around the best scores,
// each expanded to its neighbors and kept whole over tool exchanges
// (the compaction cut's two integrity rules, applied at render), and
// admission spends the budget best-first (the rehydrateRequest
// precedent). Every gap is counted and named with the exact read that
// crosses it (§5: a cut is never a silent hole).
const hasToolResult = (message: any) => Array.isArray(message.content) && message.content.some((block: any) => block.type === 'tool_result');
const hasToolUse = (message: any) => Array.isArray(message.content) && message.content.some((block: any) => block.type === 'tool_use');

// The island around a seed (0-based), integrity held: a tool_result
// never parts from its call, an ask never parts from its answer.
function islandOf(seed: number, episode: any[]) {
    let start = Math.max(0, seed - ISLAND_REACH);
    let end = Math.min(episode.length - 1, seed + ISLAND_REACH);
    while (start > 0 && hasToolResult(episode[start])) start--;
    while (end < episode.length - 1 && hasToolUse(episode[end])) end++;
    return { start, end };
}

// The bounded body: the whole episode when it fits the budget, else
// the head (an episode opens with its working notes — orientation)
// plus the meaning islands, gaps named inline. scores drives the
// query path; from (1-based) drives the exact read's pagination; no
// bounds at all (a storeless test, an old caller) delivers whole —
// shadowed either way, Law 3 is not budget's hostage.
function bounded(episode: any[], n: any, bounds: any) {
    const meter = bounds?.meter ?? null;
    const dressed = episode.map((message: any) => shadowPast(message, meter));
    const parts = dressed.map(({ message }: any) => messageText(message));
    const refs = dressed.map(({ message, shadowed }: any) => (shadowed ? [] : refsOf(message)));
    if (meter === null || !Number.isFinite(bounds?.budget)) {
        return { text: parts.join('\n\n'), refs: refs.flat(), trimmed: null };
    }
    const weights = parts.map((part: string) => meter.tokens(part));
    const budget = bounds.budget;
    // the whole-fit check weighs the delivery as the window will: text
    // by the meter, each unique ref by its stamped cost
    const wholeRefs = dedup(refs.flat());
    const whole = weights.reduce((a: number, b: number) => a + b, 0) + wholeRefs.reduce((a: number, block: any) => a + (block.cost ?? 0), 0);
    if (whole <= budget) {
        return { text: parts.join('\n\n'), refs: refs.flat(), trimmed: null };
    }
    // admission — by meaning (scores) or by offset (from); the head
    // rides first on the query path: notes orient the islands
    const admitted = new Array(episode.length).fill(false);
    const seenRefs = new Set<string>();
    let spent = 0;
    const admit = ({ start, end }: any) => {
        const fresh = [];
        for (let i = start; i <= end; i++) if (!admitted[i]) fresh.push(i);
        if (fresh.length === 0) return true;
        let weight = 0;
        for (const i of fresh) {
            weight += weights[i];
            for (const block of refs[i]) if (!seenRefs.has(block.ref)) weight += block.cost ?? 0;
        }
        if (spent + weight > budget) return false;
        for (const i of fresh) {
            admitted[i] = true;
            for (const block of refs[i]) seenRefs.add(block.ref);
        }
        spent += weight;
        return true;
    };
    if (Array.isArray(bounds.scores)) {
        admit(islandOf(0, episode)); // the working notes
        const seeds = bounds.scores
            .map((score: any, i: number) => ({ i, score }))
            .filter(({ score }: any) => score !== null)
            .sort((a: any, b: any) => b.score - a.score);
        for (const { i } of seeds) admit(islandOf(i, episode));
        // the guarantee: when not even the best island fits beside the
        // head, the best message rides alone, clipped to what remains —
        // an answer is never all elision
        if (seeds.length > 0 && admitted.filter(Boolean).length <= islandOf(0, episode).end + 1) {
            const best = seeds[0].i;
            if (!admitted[best]) {
                const room = Math.max(budget - spent, Math.floor(budget / 4));
                const clipped = meter.clip(parts[best], room);
                if (clipped !== null) parts[best] = `${clipped}\n[… message ${best + 1} clipped to the delivery budget — recall(episode: ${n}, from: ${best + 1}) reads it whole …]`;
                admitted[best] = true;
            }
        }
    } else {
        const start = Math.max(1, Math.min(Number(bounds.from ?? 1), episode.length)) - 1;
        for (let i = start; i < episode.length; i++) if (!admit({ start: i, end: i })) break;
        // the guarantee, the offset form: the first asked message rides
        // clipped rather than not at all
        if (!admitted[start]) {
            const clipped = meter.clip(parts[start], budget);
            if (clipped !== null) parts[start] = `${clipped}\n[… message ${start + 1} clipped to the delivery budget — a larger context fits more …]`;
            admitted[start] = true;
        }
    }
    // the render: chronological runs, every gap counted and named
    const out: string[] = [];
    const shownRefs: any[] = [];
    let elidedMessages = 0;
    let i = 0;
    while (i < episode.length) {
        if (!admitted[i]) {
            let j = i;
            let tok = 0;
            while (j < episode.length && !admitted[j]) tok += weights[j++];
            elidedMessages += j - i;
            out.push(`[… ${j - i} message(s) (${tok} tok) elided — recall(episode: ${n}, from: ${i + 1}) reads on from message ${i + 1} …]`);
            i = j;
            continue;
        }
        let j = i;
        while (j < episode.length && admitted[j]) j++;
        out.push(`[messages ${i + 1}–${j} of ${episode.length}]`);
        for (let k = i; k < j; k++) {
            out.push(parts[k]!);
            shownRefs.push(...refs[k]);
        }
        i = j;
    }
    return { text: out.join('\n\n'), refs: shownRefs, trimmed: { messages: elidedMessages, whole } };
}

// The message's citable media — its ref blocks, in order.
function refsOf(message: any) {
    if (!Array.isArray(message.content)) return [];
    return message.content.filter((block: any) => typeof block.ref === 'string');
}

const dedup = (blocks: any[]) => {
    const seen = new Set<string>();
    return blocks.filter((block: any) => (seen.has(block.ref) ? false : (seen.add(block.ref), true)));
};

// The delivery, dressed: header, bounded body, trim note, media riders
// (address labels alongside — record(name, ref) works off a recall),
// the index. One assembler for both paths — the formats cannot drift.
function delivery(call: any, memory: any, n: any, mark: string, bounds: any, notes: string[] = []) {
    const episode = memory.read(n);
    const { text, refs, trimmed } = bounded(episode, n, bounds);
    const riders: any[] = [];
    let count = 0;
    for (const block of dedup(refs)) {
        riders.push(mediaBlock(block.ref, block.media_type));
        riders.push({ type: 'text', text: mediaLabel(modality(block.media_type).kind, block.ref, block.media_type) });
        count += 1;
    }
    const content =
        `${deliveryHead(n, mark)}\n` +
        (trimmed !== null
            ? `[episode ${n} weighs ${trimmed.whole} tok — over this delivery's ${bounds.budget} tok budget; ${Array.isArray(bounds?.scores) ? 'delivered by meaning: the working notes and the island(s) around the best matches' : 'delivered from the asked offset'}, every gap named inline]\n`
            : '') +
        `${text}\n--- end of episode ${n} ---\n` +
        notes.map(note => `${note}\n`).join('') +
        (count > 0 ? `[the episode's ${count} media item(s) ride after this result]\n` : '') +
        memoryIndex(memory);
    return { blocks: [{ type: 'tool_result', tool_use_id: call.id, content }, ...riders], trimmed };
}

// The exact read's page operand (1-based message number), or null —
// a big episode pages by offset (the fetch-url precedent), and every
// trim note names the next `from`.
export function recallFrom(call: any) {
    return Number.isInteger(call.input?.from) && call.input.from > 0 ? call.input.from : null;
}

// The exact-read delivery: episode n by its number, bounded like every
// delivery (from pages it), media riders and the index included. A
// RETRACTED episode still resolves (retraction hides an episode from
// SEARCH, never from a pointer — memory.ts) and NAMES its state, so a
// curator can re-read what was retracted before deciding to restore it.
export function recallExact(memory: any, call: any, n: any, bounds: any = null) {
    const episode = memory.read(n);
    if (episode === undefined) {
        return [
            {
                type: 'tool_result',
                tool_use_id: call.id,
                content: `[no episode ${n} in memory — the numbers come from the index:]\n${memory.count === 0 ? '[memory is empty: nothing has compacted yet]' : memoryIndex(memory)}`,
            },
        ];
    }
    const retracted = memory.retracted.includes(n);
    const notes = retracted ? [`[episode ${n} is RETRACTED — it no longer surfaces in search or the index; recall(restore: ${n}) lifts that]`] : [];
    return delivery(call, memory, n, 'exact read', bounds, notes).blocks;
}

// query is the validated query or null (a cut or malformed call); hit
// is the translation result ({n, message, score} from Memory.nearest)
// or null when memory is empty. cut says whether the burst budget fired
// — only then is a missing query the budget's fault, not the call's.
// The transport unit is the episode, bounded by the delivery wall
// (bounds — the door derives the budget and the per-message scores);
// delivery includes modality: the admitted media ref blocks ride after
// the tool_result (the driver keeps results first — the API's ordering
// rule) and rehydrate at the wire, so the model re-SEES what the
// episode saw where the text alone shows `[image sha256:…]` shadows.
export function recallResponse(memory: any, call: any, query: any, hit: any, cut = false, bounds: any = null) {
    // An empty TRANSLATION is two different truths (§7): memory holds
    // nothing (empty — the whole past is in view), or memory holds
    // episodes whose addresses are missing (committed while the
    // embedder was down / degraded from a foreign space) — readable,
    // listed, but unreachable by meaning until the repair pass
    // re-addresses them. Answering the second as the first would be a
    // lie the model believes.
    const failed =
        query === null
            ? cut
                ? '[recall failed: the burst was cut before the query finished; ask again]'
                : '[recall failed: a non-empty query is required — describe the missing knowledge]'
            : hit === null
              ? memory.count === 0
                  ? '[memory is empty: nothing has compacted yet — the whole conversation is still in view above]'
                  : memory.live === 0
                    ? `[recall reaches nothing: memory holds ${memory.count} episode(s), all retracted — they no longer surface in search. recall(restore: n) lifts a retraction on episode n.]`
                    : `[recall searched nothing: memory holds ${memory.count} episode(s) but none of their messages ` +
                      'are addressed — they committed while the embedder was down; the machine re-addresses them at ' +
                      'its next embedder contact, and until then they are readable only as the index below:]\n' +
                      memoryIndex(memory)
              : null;
    if (failed !== null) return [{ type: 'tool_result', tool_use_id: call.id, content: failed }];
    return delivery(call, memory, hit.n, `similarity ${hit.score.toFixed(2)}`, bounds).blocks;
}

// Memory's table of contents, riding every successful recall — and
// every pin MISS (machine/pin.ts, the lite form of ref
// markers): the semantic search answers the description, the index
// answers "what else exists" — the one question a description cannot
// reach. Without it the model stops at the nearest hit, blind to
// episodes it has no words for. Exported: the format has one home.
export function memoryIndex(memory: any) {
    const lines = memory
        .list()
        .map((entry: any) => `  episode ${entry.n} (${entry.messages} messages${unaddressedMark(entry)}): ${entry.first}`)
        .join('\n');
    return `[memory holds:\n${lines}\nrecall again with a sharper description to reach another episode.]`;
}

// The gap, named where the listing is read (§5/§7: an index that shows
// an unsearchable episode as a plain entry makes every miss over it
// read as coverage). One shared formatter — the machine views mark
// entries the same way.
export function unaddressedMark(entry: any) {
    if (entry.unaddressed === 0 || entry.unaddressed === undefined) return '';
    return entry.unaddressed === entry.messages
        ? ', unaddressed — invisible to meaning search until re-addressed'
        : `, ${entry.unaddressed} unaddressed — invisible to meaning search until re-addressed`;
}
