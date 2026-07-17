// The feed model: what the chat draws. The machine's wire is a live
// stream (tokens + glass events over SSE); a reopened window first
// receives the look back — 'past' frames replayed off the journal —
// then witnesses the stream, exactly like a terminal with scrollback.
export type BubbleMedia = { readonly ref: string; readonly media_type: string; readonly name?: string };

/**
 * One crossing, drawn as a card in the chat — the SSOT render of the
 * machine's one crossing fact, whoever authored it: a door the MODEL
 * crossed (a tool_use/tool_result pair — call, lookup, spawn…) OR a
 * letter the WORLD landed (a user message wearing the letter
 * meta). Three parameters, read RAW off the trajectory: the crossing's
 * NAME, its INPUT (the arguments a model gave, or the provenance the
 * machine stamped), and the CONTENT. No per-door parsing and no letter
 * branch — every crossing folds the same way and draws the same card,
 * live ('op' event) and replayed (the look back), model or world.
 */
export type Tool = {
    readonly name: string;
    /** The tool_use input, compact JSON — the arguments or the provenance. */
    readonly input: string;
    /** The tool_result content, verbatim. */
    readonly content: string;
    /**
     * A letter's trust, derived from its `via` by the machine's one trustOf
     * and shipped on the frame (never re-decided here). Present only on
     * letters; 'external' means untrusted outside bytes (a daemon relay —
     * the prompt-injection surface), drawn with a caution marker.
     */
    readonly trust?: 'external' | 'peer' | 'self';
    /**
     * A letter's channel and sender, lifted off its provenance as FIELDS so
     * the window branches on structure, never on the input JSON: a MEMBER's
     * letter (via 'member' — an invited seat speaking, actors/server.ts) is
     * the room's dialogue and draws as speech under the sender's name.
     */
    readonly via?: string;
    readonly sender?: string;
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

// A run of the model's OWN door crossings with nothing spoken between them
// — a burst that fired several tools at once, or an agentic stretch of
// call-after-call — is ONE work-stretch to the reader: the agent went off,
// did things, came back. The feed folds such a run to a single quiet row
// (which tools, and how many of each), so a tool storm never buries the
// conversation but stays one tap from the individual cards — each still
// its own two-tap to the whole result. A pure lens over the held bubbles,
// like the detail dial: nothing is dropped and the journal still keeps one
// bubble per crossing; the fold only decides how the run DRAWS.
//
// What folds: the model's own crossings, back to back. What BREAKS a run
// (drawn as its own row): a spoken line, a world letter (the world reaching
// in is not the agent working — a different event at a different detail
// dial), a dim protocol line, and a crossing that named MEDIA (a
// screenshot, an artifact — content the reader wants inline, never folded
// away). A lone crossing is already one compact card and folds to nothing.
export type ToolGroup = {
    readonly kind: 'group';
    readonly key: string;
    /** The folded crossings, in order — each still a full card when opened. */
    readonly tools: readonly Bubble[];
};

// The feed's render unit: a plain bubble, or a folded run of crossings.
export type Row = Bubble | ToolGroup;

export const isGroup = (row: Row): row is ToolGroup => (row as ToolGroup).kind === 'group';

// A crossing that folds into a run: the model's own door (not a world
// letter) whose result carries no media to show inline. Everything else —
// a letter, a media-bearing crossing, any non-crossing bubble — draws as
// itself and breaks the run around it.
const foldable = (b: Bubble): boolean =>
    b.tool !== undefined && b.tool.name !== 'letter' && (b.media?.length ?? 0) === 0;

const GROUP_MIN = 2; // a run of one is already one compact card — nothing to fold

// The fold: consecutive foldable crossings coalesce into one ToolGroup; a
// run shorter than GROUP_MIN, and every non-foldable bubble, passes through
// unchanged. The group keys on its FIRST member: stable as the run grows on
// the live wire (a fresh crossing only ever appends to the END, the first
// member never moving), which holds the row's identity across the stream's
// per-frame rebuilds. An older page landing above CAN merge a run with
// earlier crossings and move its first member, re-keying the row — but the
// reader's fold state does not ride the row (the feed holds it, keyed by the
// crossings' own immutable keys), so that remount costs the reader nothing.
export const rowsOf = (bubbles: readonly Bubble[]): Row[] => {
    const rows: Row[] = [];
    let run: Bubble[] = [];
    const flush = (): void => {
        if (run.length >= GROUP_MIN) rows.push({ kind: 'group', key: `g${run[0]!.key}`, tools: run });
        else rows.push(...run);
        run = [];
    };
    for (const b of bubbles) {
        if (foldable(b)) {
            run.push(b);
            continue;
        }
        flush();
        rows.push(b);
    }
    flush();
    return rows;
};

// The folded run's one-line summary: each tool name once, in first-
// appearance order, with its count — the reader SEES what the agent did
// and how much of it without opening anything. The identical-parallel-calls
// case (one tool fired many times) is just a count above one. A Map keeps
// insertion order, so first-seen leads.
export const tally = (tools: readonly Bubble[]): readonly (readonly [string, number])[] => {
    const counts = new Map<string, number>();
    for (const b of tools) {
        const name = b.tool?.name ?? '';
        counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts.entries()];
};

// The reader's detail dial — what the chat DRAWS, never what the
// machine keeps (the journal holds everything regardless; the dial is
// a lens, and turning it re-reads the same held bubbles):
//   1  messages only — the conversation, bare
//   2  + the crossing cards a door drew (exec, lookup, connect…)
//   3  + the world's letters (resident mail, posts, the clock)
// The dim protocol lines stay the glass toggle's own — physics, not
// content, orthogonal to this dial.
export type Detail = 1 | 2 | 3;
export const DETAIL_DEFAULT: Detail = 2;
export const shown = (bubble: Omit<Bubble, 'key'>, detail: Detail): boolean => {
    if (bubble.tool === undefined) return true;
    // a MEMBER's letter is the room's dialogue — a person speaking, not
    // machine mail: it draws at every detail, like the operator's line.
    // A GUEST letter is the same class in ITS room — the foreign
    // worker's user turn IS that chat's conversation, and a dial that
    // hid it would hide half the dialogue.
    if (bubble.tool.name === 'letter') return bubble.tool.via === 'member' || bubble.tool.via === 'guest' ? true : detail >= 3;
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
// tool or replays it. No per-door parsing, no letter branch.
export const toolOf = (frame: Record<string, unknown>): Tool => {
    const trust = frame.trust;
    // a letter's channel and sender ride as fields (the provenance the
    // machine stamped — via, then name over from for the display)
    const letter =
        String(frame.name ?? '') === 'letter' && frame.input != null && typeof frame.input === 'object'
            ? (frame.input as { via?: unknown; from?: unknown; name?: unknown })
            : null;
    const sender = letter === null ? null : typeof letter.name === 'string' && letter.name !== '' ? letter.name : typeof letter.from === 'string' ? letter.from : null;
    return {
        name: String(frame.name ?? ''),
        input: frame.input != null && typeof frame.input === 'object' ? JSON.stringify(frame.input) : String(frame.input ?? ''),
        content: String(frame.content ?? ''),
        ...(trust === 'external' || trust === 'peer' || trust === 'self' ? { trust } : {}),
        ...(letter !== null && typeof letter.via === 'string' ? { via: letter.via } : {}),
        ...(sender !== null ? { sender } : {}),
    };
};

// One past frame -> the bubble the live wire would have drawn: a
// crossing card (role 'op' — a door the model crossed OR a letter the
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
    // agent speaking. Every other sender rode a letter and drew as a pair
    // card above (role 'op'), never here. A WORDLESS attachment line is a
    // real bubble: no text, its media tiles are the whole rendering.
    const text = String(frame.text ?? '');
    const media = frameMedia(frame);
    if (text.length === 0 && media.length === 0) return null;
    return { who: frame.role === 'user' ? 'you' : 'main', text, ...(media.length > 0 ? { media } : {}) };
};
