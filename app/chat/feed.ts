// The feed model: what the chat draws. The machine's wire is a live
// stream (tokens + glass events over SSE); a reopened window first
// receives the look back — 'past' frames replayed off the journal —
// then witnesses the stream, exactly like a terminal with scrollback.
export type BubbleMedia = { readonly ref: string; readonly media_type: string; readonly name?: string };

/**
 * One crossing, drawn as a card in the chat — the SSOT render of a
 * tool_use/tool_result pair, whoever authored it: a door the MODEL
 * crossed (call, lookup, spawn…) OR a percept the WORLD landed on the percept
 * door. Three parameters, read RAW off the trajectory: the tool's NAME,
 * its INPUT (the arguments a model gave, or the provenance the world
 * stamped), and the RESULT content. No per-door parsing and no percept
 * branch — every pair folds the same way and draws the same card, live
 * ('op' event) and replayed (the look back), model or world.
 */
export type Tool = {
    readonly name: string;
    /** The tool_use input, compact JSON — the arguments or the provenance. */
    readonly input: string;
    /** The tool_result content, verbatim. */
    readonly content: string;
    /**
     * A percept's trust, derived from its `via` by the machine's one trustOf
     * and shipped on the frame (never re-decided here). Present only on
     * percepts; 'external' means untrusted outside bytes (a daemon relay —
     * the prompt-injection surface), drawn with a caution marker.
     */
    readonly trust?: 'external' | 'peer' | 'self';
};

export type Bubble = {
    readonly key: string;
    /** you — the operator's own line (the only sender that rides bare); main — the machine speaking; glass — a crossing card (tool set) OR a dim protocol line; system — the app's own note. Every non-operator sender is a crossing, drawn through tool. */
    readonly who: 'you' | 'main' | 'glass' | 'system';
    readonly text: string;
    readonly media?: readonly BubbleMedia[];
    readonly tool?: Tool;
    readonly streaming?: boolean;
};

// The reader's detail dial — what the chat DRAWS, never what the
// machine keeps (the journal holds everything regardless; the dial is
// a lens, and turning it re-reads the same held bubbles):
//   1  messages only — the conversation, bare
//   2  + the crossing cards a door drew (exec, lookup, connect…)
//   3  + the world's percepts (resident mail, posts, the clock)
// The dim protocol lines stay the glass toggle's own — physics, not
// content, orthogonal to this dial.
export type Detail = 1 | 2 | 3;
export const DETAIL_DEFAULT: Detail = 2;
export const shown = (bubble: Omit<Bubble, 'key'>, detail: Detail): boolean => {
    if (bubble.tool === undefined) return true;
    if (bubble.tool.name === 'percept') return detail >= 3;
    return detail >= 2;
};

// The media a frame NAMES — read as STRUCTURE off the frame the machine
// ships (machine/#on('op'|'boundary'), session.backlog → parseLabels), never
// re-parsed from the machine's own label text here. The machine owns the
// label FORMAT and its one INVERSE, co-located in core/blob (mediaLabel /
// parseLabels); this window trusts the result. The mirror this replaces —
// a LABEL regex, a NOTE regex and a SEED regex, each a copy of a machine
// signature kept in sync by hand — had already drifted (the NOTE copy fell
// behind the machine's, so an echoed miss-note drew as speech): a fact known
// at its source, thrown into text, and reconstructed downstream by a parser
// that could rot. Now the source ships the fact; nothing downstream re-derives.
export const frameMedia = (frame: Record<string, unknown>): BubbleMedia[] => {
    const raw = frame.media;
    if (!Array.isArray(raw)) return [];
    const media: BubbleMedia[] = [];
    const seen = new Set<string>();
    for (const m of raw) {
        if (m === null || typeof m !== 'object') continue;
        const ref = (m as { ref?: unknown }).ref;
        const type = (m as { media_type?: unknown }).media_type;
        const name = (m as { name?: unknown }).name;
        if (typeof ref !== 'string' || typeof type !== 'string' || seen.has(ref)) continue;
        seen.add(ref);
        media.push({ ref, media_type: type, ...(typeof name === 'string' && name !== '' ? { name } : {}) });
    }
    return media;
};

// The glass fold: one event frame -> what the feed shows for it.
// Crossings are NOT here — they ride the 'op' event and draw as tool
// cards in the chat itself; the glass keeps the machine's physics
// (compactions, parks, wakes, faults) as dim lines, and the noisy kinds
// (per-token seeds are already off the wire) pass unseen.
const QUIET = new Set([
    'backlog',
    'compact', 'begin', 'focus', 'echo',
    'park', 'wake', 'restore', 'flush',
    'intent-fired', 'seed-loss', 'task', 'task-done', 'store-down', 'embed-down', 'door-fault', 'compact-fault',
    'dangling', 'exhausted', 'cut', 'preempted', 'stall',
    'daemon-exit', 'daemon-down',
]);

export const glassOf = (frame: Record<string, unknown>): string | null => {
    const event = String(frame.event ?? '');
    if (!QUIET.has(event)) return null;
    // The binding fact rides as an object (load and bind name WHAT was
    // crossed in it); the flat filter below would drop it, so it is dug
    // out first — name@v9, a bare name for the machine views (version 0).
    const binding = frame.binding as { name?: unknown; version?: unknown } | null | undefined;
    const named =
        binding != null && typeof binding.name === 'string'
            ? `${binding.name}${typeof binding.version === 'number' && binding.version > 0 ? `@v${binding.version}` : ''}`
            : null;
    const bits = Object.entries(frame)
        .filter(([k, v]) => k !== 'type' && k !== 'event' && k !== 'role' && k !== 'seq' && v !== null && typeof v !== 'object')
        .map(([k, v]) => `${k}=${String(v).slice(0, 60)}`)
        .join(' ');
    return `· ${event}${named !== null ? ' ' + named : ''}${bits.length > 0 ? ' ' + bits : ''}`;
};

// The glass frame fold, whole: a burst fault is the ONE machine line a
// reader must not miss — the model refused the turn (a spent cap, a dead
// gateway) and the agent now WAITS for the world. It draws as the app's
// own note with the machine's message WHOLE (the cure rides inside it:
// "a top-up raises it today"), never as a dim truncated line; everything
// else folds through glassOf. Used on the live wire and the look back
// alike — the two views stay one.
export const bubbleOfGlass = (frame: Record<string, unknown>): Omit<Bubble, 'key'> | null => {
    if (String(frame.event ?? '') === 'burst-fault') {
        return { who: 'system', text: `the model refused this turn — ${String(frame.message ?? 'unknown fault')}. The machine is waiting; your next message retries.` };
    }
    const line = glassOf(frame);
    return line === null ? null : { who: 'glass', text: line };
};

// One crossing frame -> the card's three parameters. The frame IS the
// tool — a tool_use/tool_result atom, model or world — read straight off
// M: the tool's NAME, its INPUT (arguments/provenance), the RESULT
// content. The live 'op' event and the replayed 'op' past frame carry
// the identical fields by construction (machine/#on('op'), session
// backlog), so a window draws the same card whether it witnessed the
// tool or replays it. No per-door parsing, no percept branch.
export const toolOf = (frame: Record<string, unknown>): Tool => {
    const trust = frame.trust;
    return {
        name: String(frame.name ?? ''),
        input: frame.input != null && typeof frame.input === 'object' ? JSON.stringify(frame.input) : String(frame.input ?? ''),
        content: String(frame.content ?? ''),
        ...(trust === 'external' || trust === 'peer' || trust === 'self' ? { trust } : {}),
    };
};

// One past frame -> the bubble the live wire would have drawn: a
// crossing card (role 'op' — a door the model crossed OR a percept the
// world landed, both through the same toolOf), a glass line (through the
// same glassOf), or a settled speech bubble — no streaming, media parsed
// at once. null draws nothing. One function because the past arrives
// through two doors — the /stream replay appends it, an infinite-scroll
// page prepends it — and both must draw identically.
export const bubbleOfPast = (frame: Record<string, unknown>): Omit<Bubble, 'key'> | null => {
    if (frame.role === 'op') {
        const tool = toolOf(frame);
        // a pair's content may name media (the blob door's label): the
        // card shows the content, the bubble shows what it names. The
        // machine already named it as structure on the frame (parseLabels) —
        // the window reads the field, not the label text.
        const media = frameMedia(frame);
        return { who: 'glass', text: '', tool, ...(media.length > 0 ? { media } : {}) };
    }
    if (frame.role === 'glass') return bubbleOfGlass(frame);
    // The operator's own line is the ONLY thing that is not a pair — a
    // bare user-role text line draws as 'you', an assistant line as the
    // agent speaking. Every other sender rode a percept and drew as a pair
    // card above (role 'op'), never here. A WORDLESS attachment line is a
    // real bubble: no text, its media tiles are the whole rendering.
    const text = String(frame.text ?? '');
    const media = frameMedia(frame);
    if (text.length === 0 && media.length === 0) return null;
    return { who: frame.role === 'user' ? 'you' : 'main', text, ...(media.length > 0 ? { media } : {}) };
};
