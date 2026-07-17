// The chat state machine, extracted from the screen (the reference's
// shape): connection, the bubble feed, the live stream, attachments.
// The component tree only renders what this hook holds — a new surface
// (or a redesign) reuses the machine untouched.
//
// The wire is the machine's: SSE tokens + glass events in, POST /input
// out. A line is MAIL — the machine answers on its own clock, and the
// window never blocks on it (no turns, no busy lock: the conversation
// is persistent and many lines batch honestly as mail).
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, type FlatList } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { fetch as expoFetch } from 'expo/fetch';
import { client } from 'ratchet-sdk';
import { remember } from '../lib/storage';
import { bubbleOfPast, bubbleOfGlass, frameMedia, toolOf, type Bubble, type BubbleMedia, type Row } from './feed';

type Client = ReturnType<typeof client>;

export type PendingAttachment = {
    readonly ref: string;
    readonly media_type: string;
    readonly name: string;
};

export type AgentInfo = {
    readonly agent: number;
    readonly system: string;
    readonly episode: number;
    readonly size: number;
    readonly focused: boolean;
    /** true while the agent waits for mail at a rest (the park, the turn wall, a burst-fault); absent on an older machine */
    readonly resting?: boolean;
};

// THE ROSTER — the one list (/roster): every life on the machine as one
// shape, no kind field. What an entry "is" is read off its facts:
// `agent` present = the native table drives it (focus/kill reach it);
// `plane` = the journal lane its chat reads from; `ear` = a wire
// accepts typed lines right now; `standing` = a body is up.
export type RosterVisit = {
    readonly visit: number;
    readonly messages: number;
    readonly at: number;
    readonly label: string | null;
    /** a side computation (a toolless one-turn call — a titler, a probe), kept off the chat list */
    readonly aside?: boolean;
};

export type RosterEntry = {
    readonly name: string | null;
    readonly agent?: number;
    readonly plane: number | null;
    readonly system?: string;
    readonly episode?: number;
    readonly size?: number;
    readonly focused?: boolean;
    readonly resting?: boolean;
    readonly standing?: boolean;
    readonly ear?: boolean;
    readonly messages?: number;
    readonly at?: number;
    readonly since?: number | null;
    readonly visits?: readonly RosterVisit[];
};

/** the reader's lens on a foreign lane — one visit of one plane; null = the native chat */
export type Watching = { readonly plane: number; readonly visit: number };

export type Chat = {
    readonly client: Client | null;
    readonly online: 'off' | 'checking' | 'on';
    readonly bubbles: readonly Bubble[];
    /**
     * The foreground agent is mid-computation — a MIRROR of the
     * machine's own run-state, not a fold over activity events. The
     * machine says every transition: rest begins (park / a wall / a
     * fault), rest ends ('resume'), and the 'running' marker at every
     * (re)subscribe carries the standing snapshot — a reloaded window
     * over an agent deep in a silent call learns the work is in
     * flight from the marker, never by waiting for a frame. send()
     * arms optimistically (a line is mail; the machine will burst);
     * tokens arm as the self-evident witness. A long silent tool run
     * stays armed: only the rest says the work ended.
     */
    readonly working: boolean;
    /**
     * The doors the foreground agent is crossing RIGHT NOW — armed by
     * the machine's 'ask' (the tool_use forming on the stream, and the
     * dispatch seam), disarmed per pair by 'op' / 'door-fault', cleared
     * whole at every rest. The typing indicator names them, so a long
     * silent input or a long tool run never reads as frozen.
     */
    readonly calls: readonly string[];
    /**
     * The running burst's own liveness — the machine's `working` pulse
     * (driver.ts, ~5s cadence while a burst runs): elapsed wall-clock
     * and the stream's counters (answer text, model reasoning), so a
     * reasoning model's long quiet stretch draws as visible work —
     * "thinking 5.2k · 1:43" — never as a frozen window. null between
     * bursts.
     */
    readonly pulse: { ms: number; text: number; thinking: number } | null;
    /** Who runs now — the agents rail's truth, refreshed off the glass events. */
    readonly agents: readonly AgentInfo[];
    /** THE ROSTER — the one list every rail draws from (/roster), refreshed off the glass. */
    readonly roster: readonly RosterEntry[];
    /** The foreign lane under the reader's eyes, or null (the native chat). */
    readonly watching: Watching | null;
    /** the watched roster entry (name, ear, standing) — null when nothing is watched */
    readonly watched: RosterEntry | null;
    /** watch one visit of a foreign lane — the feed rebuilds from its journal pages */
    watch(plane: number, visit: number): void;
    /** back to the native chat */
    unwatch(): void;
    /**
     * The caller's own seat — /whoami's mirror, read at every connect:
     * the principal, the role (admin | member | viewer), the display
     * name when the machine's book holds one. null when the machine has
     * no mirror (fail-open: the window hides nothing it cannot know).
     * The window draws by it: a viewer loses the composer, the operator
     * panels follow the role, and the caller's own letters draw as 'you'.
     */
    readonly who: { principal: string; role: string; name?: string } | null;
    readonly pending: readonly PendingAttachment[];
    readonly uploading: string | null;
    /** The feed list handle — ChatFeed binds it. The list draws Rows (a
     * plain bubble, or a folded run of crossings); the ref is item-generic
     * only for the platform's own typing, never touched but for scrolling. */
    readonly list: React.RefObject<FlatList<Row> | null>;
    /** Follow the stream only while the reader is at the bottom. */
    readonly follow: React.MutableRefObject<boolean>;
    connect(urlOverride?: string, tokenOverride?: string): Promise<void>;
    /** Job control (the TUI's /fg): move the foreground; the feed follows via the focus event. */
    focusAgent(agent: number): Promise<void>;
    /** One older page off the journal, prepended — true when anything landed. */
    older(): Promise<boolean>;
    reset(): void;
    send(text: string): Promise<void>;
    attach(): void;
    notify(text: string): void;
};

export function useChat(baseUrl: string, token: string, tap?: (frame: Record<string, unknown>) => void): Chat {
    const [wire, setWire] = useState<Client | null>(null);
    const [online, setOnline] = useState<'off' | 'checking' | 'on'>('off');
    const [bubbles, setBubbles] = useState<Bubble[]>([]);
    const [pending, setPending] = useState<PendingAttachment[]>([]);
    const [uploading, setUploading] = useState<string | null>(null);
    const [agents, setAgents] = useState<AgentInfo[]>([]);
    const [roster, setRoster] = useState<RosterEntry[]>([]);
    const rosterRef = useRef<RosterEntry[]>([]);
    rosterRef.current = roster;
    const [calls, setCalls] = useState<string[]>([]);
    // The watched foreign lane (one visit of one plane) and its feed —
    // read off the same journal pages the native look back rides
    // (backlog?plane=&visit=), folded by the same feed model. The
    // machine witnessed everything drawn here; the window only reads.
    const [watching, setWatchingState] = useState<Watching | null>(null);
    const watchingRef = useRef<Watching | null>(null);
    const [laneBubbles, setLaneBubbles] = useState<Bubble[]>([]);
    // local echoes of lines typed into the lane, not yet witnessed back —
    // plus the app's own refusal notes
    const [laneSpoken, setLaneSpoken] = useState<{ key: string; text: string; who: 'you' | 'system' }[]>([]);
    const laneOldest = useRef<number | null>(null);
    const laneExhausted = useRef(false);
    const laneSeq = useRef(0);
    const [pulse, setPulse] = useState<{ ms: number; text: number; thinking: number } | null>(null);
    // The caller's seat (/whoami) — state for the window's role-aware
    // glass, and a ref so onFrame folds the caller's OWN letters into
    // 'you' bubbles without re-subscribing the stream.
    const [who, setWho] = useState<{ principal: string; role: string; name?: string } | null>(null);
    const selfRef = useRef<{ principal: string; role: string; name?: string } | null>(null);
    // Latest client/connect as refs: onFrame is a stable callback and
    // must reach them without re-subscribing the stream.
    const clientRef = useRef<Client | null>(null);
    const reconnect = useRef<(() => Promise<void>) | null>(null);
    // The glass tap — a sibling surface (the browser pane) reads the
    // machine-level events off the one stream; a ref, so the tap
    // changing never re-subscribes the wire.
    const tapRef = useRef(tap);
    tapRef.current = tap;
    // The foreground agent — the window's isolation wall: this feed is a
    // CHAT view of ONE agent (the TUI law); another agent's glass (its
    // calls, compactions, parks) stays off it. null until the rail answers —
    // fail-open, a machine-level event still draws.
    const fg = useRef<number | null>(null);
    const list = useRef<FlatList<Row>>(null);
    const follow = useRef(true);
    const seq = useRef(0);
    const off = useRef<(() => void) | null>(null);
    const beat = useRef<ReturnType<typeof setInterval> | null>(null);
    // The connect era — every attempt takes a number; only the newest
    // may touch state (connects overlap: boot, button, heartbeat, knocker).
    const era = useRef(0);
    // Whether the tab held (or was knocking for) a wire when it hid —
    // what the visibility law resumes on return.
    const heldWire = useRef(false);
    // The live bubble tokens accumulate into — a ref, not state: tokens
    // arrive faster than render commits.
    const live = useRef<string | null>(null);
    // The infinite scroll's cursor — the oldest trajectory coordinate
    // the feed holds; the next page asks for everything before it.
    // exhausted marks the journal's beginning (the scroll's end);
    // digging keeps the pulls one at a time.
    const oldest = useRef<number | null>(null);
    const exhausted = useRef(false);
    const digging = useRef(false);

    // The working flag rides a ref beside its state: tokens arrive many
    // times a second and each would otherwise pay a setState — the ref
    // makes re-arming an already-armed flag free.
    const workingRef = useRef(false);
    const [working, setWorkingState] = useState(false);
    const setWorking = useCallback((on: boolean): void => {
        if (workingRef.current === on) return;
        workingRef.current = on;
        setWorkingState(on);
    }, []);

    const push = useCallback((bubble: Omit<Bubble, 'key'>): string => {
        const key = `b${(seq.current += 1)}`;
        setBubbles(prev => [...prev, { ...bubble, key }]);
        return key;
    }, []);
    const patch = useCallback((key: string, partial: Partial<Omit<Bubble, 'key'>>): void => {
        setBubbles(prev => prev.map(b => (b.key === key ? { ...b, ...partial } : b)));
    }, []);
    // Tokens batch per FRAME, not per arrival: each SSE token used to be
    // its own setState → its own render of the whole feed — at streaming
    // speed the window repainted dozens of times a second and read as
    // "the app keeps redrawing itself". Tokens accumulate in a ref and
    // flush once per animation frame; the boundary (settle) flushes
    // synchronously first, so no token is ever lost to the seam.
    const growBuffer = useRef(new Map<string, string>());
    const growQueued = useRef(false);
    const flushGrow = useCallback((): void => {
        if (growBuffer.current.size === 0) return;
        const batch = growBuffer.current;
        growBuffer.current = new Map();
        setBubbles(prev => prev.map(b => (batch.has(b.key) ? { ...b, text: b.text + batch.get(b.key)! } : b)));
    }, []);
    const grow = useCallback(
        (key: string, token: string): void => {
            growBuffer.current.set(key, (growBuffer.current.get(key) ?? '') + token);
            if (growQueued.current) return;
            growQueued.current = true;
            requestAnimationFrame(() => {
                growQueued.current = false;
                flushGrow();
            });
        },
        [flushGrow],
    );

    // A boundary settles the live bubble: streaming ends, and the media the
    // line named (shipped as STRUCTURE on the boundary frame — parseLabels,
    // not re-parsed here) becomes the players it names. Two kinds of context
    // wearing the assistant tag settle into a glass line instead of a speech
    // bubble — internal state spoken aloud, not an answer: a PIN-note ECHO
    // (the model re-typed the ephemeral memory rider) and a compaction-SEED
    // echo (the model re-typed its own working notes, atop its fresh context
    // after a swap). The machine CLASSIFIES the line once, at the boundary
    // (noteOf), and ships the verdict as `note` — the look back classifies
    // the identical line the identical way (session.backlog → noteOf), so the
    // two views agree by construction, no mirrored regex to drift.
    const settle = useCallback((note?: { kind?: unknown } | null, media?: BubbleMedia[]): void => {
        const key = live.current;
        if (key === null) return;
        live.current = null;
        // buffered tokens land BEFORE the boundary transforms the bubble —
        // functional updates run in order, so the text is whole when the
        // classification below reads it
        flushGrow();
        const kind = note != null && typeof note === 'object' ? note.kind : null;
        setBubbles(prev =>
            prev.flatMap(b => {
                if (b.key !== key) return [b];
                if (b.text.length === 0) return []; // an empty emission draws nothing
                if (kind === 'echo') return [{ key: b.key, who: 'glass' as const, text: '· echo — the model repeated its memory note; not an answer' }];
                if (kind === 'seed') return [{ key: b.key, who: 'glass' as const, text: '· compact — the model repeated its compaction notes; not an answer' }];
                return [{ ...b, streaming: false, ...(media && media.length > 0 ? { media } : {}) }];
            }),
        );
    }, [flushGrow]);

    // The rail refreshes off frequent glass events (spawn, park, wake,
    // a guest pulse) — an unchanged answer must not become a new array
    // identity and a whole-window re-render (the "everything twitches"
    // tax, paid on every park). The serialized answer is the cheap
    // equality. ONE read serves the whole rail: /roster is the one
    // list, and the legacy agents view derives from its native entries.
    const rosterSeen = useRef('');
    const refreshRoster = useCallback(async (): Promise<void> => {
        try {
            const listed = (await clientRef.current?.roster()) as RosterEntry[] | undefined;
            if (!listed) return;
            const natives = listed.filter(entry => typeof entry.agent === 'number');
            fg.current = natives.find(entry => entry.focused)?.agent ?? fg.current;
            const seen = JSON.stringify(listed);
            if (seen !== rosterSeen.current) {
                rosterSeen.current = seen;
                setRoster(listed);
                setAgents(
                    natives.map(entry => ({
                        agent: entry.agent!,
                        system: entry.system ?? '',
                        episode: entry.episode ?? 0,
                        size: entry.size ?? 0,
                        focused: entry.focused === true,
                        ...(entry.resting !== undefined ? { resting: entry.resting } : {}),
                    })),
                );
            }
        } catch {
            /* the rail is a courtesy; the stream is the truth */
        }
    }, []);

    // Deterministic lane-bubble keys off the trajectory itself (seq +
    // the frame's place within its record): a refetch rebuilds the same
    // keys for the same records, so open cards and list identity
    // survive the replacement instead of refolding under the reader.
    const laneFold = useCallback((page: Record<string, unknown>[]): Bubble[] => {
        const out: Bubble[] = [];
        let lastSeq: number | null = null;
        let within = 0;
        for (const frame of page) {
            const seq = typeof frame.seq === 'number' ? frame.seq : -1;
            within = seq === lastSeq ? within + 1 : 0;
            lastSeq = seq;
            const bubble = bubbleOfPast(frame);
            if (bubble !== null) out.push({ ...bubble, key: `ln${seq}.${within}` });
        }
        return out;
    }, []);

    // The watched lane's (re)read: the visit's whole recent page,
    // replacing what the window held. Guarded by the watching ref so a
    // slow answer for a chat the reader already left never lands.
    const refreshLane = useCallback(async (target: Watching): Promise<void> => {
        const wire = clientRef.current;
        if (wire === null) return;
        try {
            const page = (await wire.backlog(undefined, 200, target.plane, target.visit)) as Record<string, unknown>[];
            const held = watchingRef.current;
            if (held === null || held.plane !== target.plane || held.visit !== target.visit) return;
            const first = page[0];
            laneOldest.current = typeof first?.seq === 'number' ? first.seq : null;
            setLaneBubbles(laneFold(page));
            // an echo the journal has since witnessed dissolves into its
            // own record — keep only the still-unseen ones (the app's
            // own notes are not the journal's to dissolve)
            setLaneSpoken(prev => prev.filter(echo => echo.who === 'system' || !page.some(frame => String(frame.content ?? frame.text ?? '') === echo.text)));
        } catch {
            /* the feed is a read; the next pulse retries */
        }
    }, [laneFold]);

    const onFrame = useCallback(
        (frame: Record<string, unknown>): void => {
            // The look back: journal lines arrive settled — no
            // streaming, media parsed at once (the same fold a live
            // bubble passes at its boundary). The oldest coordinate
            // seen becomes the infinite scroll's cursor.
            if (frame.type === 'past') {
                if (typeof frame.seq === 'number') {
                    oldest.current = oldest.current === null ? frame.seq : Math.min(oldest.current, frame.seq);
                }
                // The caller's OWN letters replay as their own line ('you'),
                // never as mail from a stranger — the /whoami mirror is read
                // before the stream subscribes, exactly for this fold.
                const letter =
                    frame.role === 'op' && frame.name === 'letter' && frame.input != null && typeof frame.input === 'object'
                        ? (frame.input as { via?: unknown; from?: unknown })
                        : null;
                if (letter?.via === 'member' && letter.from === selfRef.current?.principal) {
                    const media = frameMedia(frame);
                    const text = String(frame.content ?? '');
                    if (text.length > 0 || media.length > 0) push({ who: 'you', text, ...(media.length > 0 ? { media } : {}) });
                    return;
                }
                const bubble = bubbleOfPast(frame);
                if (bubble !== null) push(bubble);
                return;
            }
            if (frame.type === 'token') {
                setWorking(true); // the stream is the foreground agent's own voice — activity by definition
                if (live.current === null) live.current = push({ who: 'main', text: '', streaming: true });
                grow(live.current, String(frame.token ?? ''));
                return;
            }
            if (frame.type !== 'event') return;
            // the tap sees every event BEFORE the chat's own walls — the
            // pane's events (resident-bind, resident-exit) are
            // machine-level and carry no agent to be walled on
            tapRef.current?.(frame);
            const event = String(frame.event ?? '');
            if (event === 'focus') {
                // The chat follows the foreground (the TUI law): the
                // feed rebuilds from the new agent's own look back.
                if (typeof frame.agent === 'number') fg.current = frame.agent;
                void reconnect.current?.();
                return;
            }
            // The run-state marker — the machine's own "who runs NOW",
            // written at every (re)subscribe in stream order: frames
            // before it are older than the sample, frames after it are
            // newer, so applying it as it arrives is always right. This
            // is what a reloaded window arms the indicator from when the
            // agent is deep in a long silent call and no frame will come
            // for minutes. It also seeds the isolation wall's foreground
            // before the rail's slower answer lands.
            if (event === 'running') {
                if (typeof frame.fg === 'number') fg.current = frame.fg;
                setWorking(typeof frame.fg === 'number' && Array.isArray(frame.agents) && frame.agents.includes(frame.fg));
                return;
            }
            // A guest pulse — a completion on some foreign lane: the one
            // rail refreshes, and the watched lane's feed re-reads when
            // the pulse names it. No second wire, no polling loop.
            if (event === 'guest') {
                void refreshRoster();
                const held = watchingRef.current;
                if (held !== null && frame.plane === held.plane && frame.visit === held.visit) void refreshLane(held);
                return;
            }
            // a resident standing or leaving moves the one list too
            if (['spawn', 'park', 'wake', 'begin', 'restore', 'connect', 'resident-exit'].includes(event)) void refreshRoster();
            // The isolation wall: a background sibling's glass never
            // draws into this agent's chat — and never settles its live
            // bubble. A finished child's answer needs no exception: it
            // arrives as the AUTHOR's own mail event, inside the wall.
            if (typeof frame.agent === 'number' && fg.current !== null && frame.agent !== fg.current) return;
            // The ask chip: the machine says a door crossing is FORMING
            // or RUNNING ('ask' fires at the composing stream and again
            // at the dispatch seam — dedupe by name); 'op' ends the
            // pair, 'door-fault' ends a faulted one, and every rest
            // clears the set whole. This is what lets the window name
            // the tool the moment it is called, instead of going quiet
            // for the whole compose-and-run stretch.
            // The burst's own liveness — the machine's pulse while the
            // wire is otherwise quiet: elapsed wall and stream counters
            // (a reasoning model thinks for minutes before its first
            // visible token; the pulse is what keeps that stretch from
            // reading as a dead window).
            if (event === 'working') {
                setWorking(true);
                setPulse({ ms: Number(frame.ms ?? 0), text: Number(frame.text ?? 0), thinking: Number(frame.thinking ?? 0) });
                return;
            }
            if (event === 'ask') {
                if (typeof frame.name === 'string') {
                    const name = frame.name;
                    setWorking(true); // a forming ask IS work, whatever armed before
                    setCalls(prev => (prev.includes(name) ? prev : [...prev, name]));
                }
                return;
            }
            if (event === 'op' && typeof frame.name === 'string') {
                const name = frame.name;
                setCalls(prev => {
                    const at = prev.indexOf(name);
                    return at < 0 ? prev : [...prev.slice(0, at), ...prev.slice(at + 1)];
                });
            }
            if (event === 'door-fault' && typeof frame.door === 'string') {
                const name = frame.door;
                setCalls(prev => {
                    const at = prev.indexOf(name);
                    return at < 0 ? prev : [...prev.slice(0, at), ...prev.slice(at + 1)];
                });
            }
            // The typing indicator MIRRORS the machine's run-state —
            // decided INSIDE the wall, so a sibling's transitions never
            // touch the foreground's dots. The machine says BOTH
            // transitions itself (driver.ts, beside its resting flag):
            // rest begins (park, the turn wall, a burst-fault — and
            // closed/exit end the life) and rest ends ('resume', mail
            // waking the loop). Nothing else moves the flag — no
            // activity whitelist to misfile events into: op, exec,
            // boundary, stall, compaction beats and plane heartbeats
            // all ride through without touching it, because between
            // resume and the next rest the agent is computing BY
            // CONSTRUCTION. Tokens still arm as the self-evident
            // witness (words are arriving), and send() arms
            // optimistically (a line is mail; the machine will burst).
            if (['park', 'turns', 'closed', 'exit', 'burst-fault'].includes(event)) {
                setWorking(false);
                setCalls(prev => (prev.length > 0 ? [] : prev)); // the rest ends every crossing the glass still held
                setPulse(null);
            } else if (event === 'resume') setWorking(true);
            if (event === 'boundary') setPulse(null); // the burst ended — its pulse dies with it
            // The boundary carries the machine's own verdict on the line it
            // just spoke — `note` (echo/seed/dialogue) and the media it named,
            // both as structure; the window settles on the field, never a
            // regex. park/begin/closed settle plain (the boundary already ran).
            if (event === 'boundary') settle(frame.note as { kind?: unknown } | null, frameMedia(frame));
            else if (['park', 'begin', 'closed', 'burst-fault'].includes(event)) settle();
            // The op event — the machine's ONE fact per crossing
            // (machine/#on('op'), fired at the dispatch seam for a door
            // the model crossed AND at mail.ts landLetter for a letter
            // the world landed). Drawn as ONE card in the chat, the same
            // card the look back replays — model or world, no branch. The
            // finer per-door events stay glass.
            if (event === 'op') {
                settle();
                // the caller's own letter already drew at send() (the local
                // echo) — the live crossing would say the same words twice
                const input =
                    frame.name === 'letter' && frame.input != null && typeof frame.input === 'object'
                        ? (frame.input as { via?: unknown; from?: unknown })
                        : null;
                if (input?.via === 'member' && input.from === selfRef.current?.principal) return;
                const tool = toolOf(frame);
                const media = frameMedia(frame);
                push({ who: 'glass', text: '', tool, ...(media.length > 0 ? { media } : {}) });
                return;
            }
            const bubble = bubbleOfGlass(frame);
            if (bubble !== null) push(bubble);
        },
        [push, grow, settle, refreshRoster, setWorking],
    );

    const connect = useCallback(
        async (urlOverride?: string, tokenOverride?: string) => {
            const apiUrl = urlOverride ?? baseUrl;
            const bearer = tokenOverride ?? token;
            // the remembered base is the EDGE, never a named machine: the
            // /m/<address> selection is the URL bar's business (App reads
            // it off the path) — storing it would boot every later
            // session into somebody's shared room
            remember('ratchet.baseUrl', apiUrl.replace(/\/m\/[a-z0-9-]{1,64}\/?$/, ''));
            remember('ratchet.token', bearer);
            // The era guard: connects overlap (the boot effect, the
            // button, the heartbeat, the knocker below) — only the
            // NEWEST attempt may speak state, and a stale stream that
            // lands late is unsubscribed, never adopted. Without it a
            // hung attempt could overwrite a live connection's state.
            const attempt = (era.current += 1);
            setOnline('checking');
            off.current?.();
            off.current = null;
            if (beat.current !== null) clearInterval(beat.current);
            // A (re)connect rebuilds the feed from the wire's own look
            // back — clearing first keeps the journal's replay from
            // doubling what the window already drew. A rebuilt feed
            // OPENS at the present (ChatFeed lands it invisibly), so
            // follow re-arms no matter where the last reader stood.
            setBubbles([]);
            setCalls([]);
            // a rebuilt wire opens on the native chat — the lens resets
            // (the roster it pointed into may be another machine's)
            watchingRef.current = null;
            setWatchingState(null);
            setLaneBubbles([]);
            setLaneSpoken([]);
            follow.current = true;
            // a rebuilt wire starts at rest; the stream's own 'running'
            // marker (written at the subscribe, in stream order) re-arms
            // the indicator when work is in flight
            setWorking(false);
            // a rebuilt feed re-arms the infinite scroll from its own look back
            oldest.current = null;
            exhausted.current = false;
            // Native streams through expo/fetch (WinterCG fetch whose body
            // exposes getReader()); web keeps the platform's own.
            const ratchet = client(apiUrl, bearer, Platform.OS === 'web' ? {} : { fetch: expoFetch as unknown as typeof globalThis.fetch });
            // The seat is read BEFORE the stream subscribes: the look back
            // replays at the subscribe, and the caller's own letters can
            // only fold into 'you' bubbles if "self" is already known. A
            // machine without the mirror leaves it null — fail-open, the
            // window hides nothing it cannot know.
            let seat: { principal: string; role: string; name?: string } | null = null;
            try {
                const mirrored = (await ratchet.whoami()) as { principal?: unknown; role?: unknown; name?: unknown };
                if (typeof mirrored?.principal === 'string' && typeof mirrored?.role === 'string') {
                    seat = { principal: mirrored.principal, role: mirrored.role, ...(typeof mirrored.name === 'string' ? { name: mirrored.name } : {}) };
                }
            } catch {
                /* no mirror on this machine — the connect proceeds seatless */
            }
            if (era.current !== attempt) return;
            selfRef.current = seat;
            setWho(seat);
            try {
                const unsubscribe = await ratchet.stream(onFrame);
                if (era.current !== attempt) {
                    unsubscribe();
                    return;
                }
                off.current = unsubscribe;
            } catch (e: any) {
                if (era.current !== attempt) return;
                setOnline('off');
                const denied = String(e).includes(' 401 ');
                push({
                    who: 'system',
                    // the raw reason rides in the bubble: a hidden cause
                    // was observed costing whole debugging rounds —
                    // TypeError (network/CORS), AbortError (deadline) and
                    // a 5xx all drew the same words. "no answer", never
                    // "no machine": a wedged zombie on the port and an
                    // absent listener draw differently now (the SDK names
                    // which), and a 503 is the machine itself saying its
                    // auth link is down — knocking heals all three.
                    text: denied
                        ? '[that token did not open the door]'
                        : `[no answer from ${apiUrl} — ${String(e).slice(0, 160)}; knocking until it answers]`,
                });
                // The knocker: a restarting machine answers /healthz
                // before long — keep probing and re-enter when it does
                // (observed live: a dev restart left the spinner forever;
                // nothing retried). A 401 is a human problem — no amount
                // of knocking fixes a wrong token.
                if (!denied) {
                    beat.current = setInterval(async () => {
                        if (era.current !== attempt) return; // a newer connect owns the wire now
                        if (await ratchet.healthy()) {
                            if (beat.current !== null) clearInterval(beat.current);
                            void connect(apiUrl, bearer);
                        }
                    }, 3000);
                }
                return;
            }
            setWire(() => ratchet);
            clientRef.current = ratchet;
            setOnline('on');
            push({ who: 'system', text: `[connected to ${apiUrl} — the stream is live]` });
            void refreshRoster();
            // The heartbeat: a dropped SSE ends silently (the truth stays
            // on the journal). The WIRE's own pulse is the first witness —
            // the pulse counter moves on every stream read (frames and the
            // server's 30s :hb keepalive alike), so a pulse frozen across
            // nine 5s ticks is a dead wire whatever /healthz says (a
            // silently cut socket over a healthy machine), and a pulse
            // that moved is a live wire whatever the probe says: a jail
            // pegging every core (a build) slows one healthz past its
            // fuse, and tearing a live stream on that one slow probe
            // loses the unfinished burst and reads as "everything
            // flickers". Down needs BOTH: a failed probe AND a wire
            // quiet for two ticks and counting.
            const rebuild = () => {
                setOnline('off');
                off.current?.();
                if (beat.current !== null) clearInterval(beat.current);
                void connect(apiUrl, bearer);
            };
            let lastPulse = -1;
            let quietTicks = 0;
            beat.current = setInterval(async () => {
                const pulse = ratchet.pulse();
                if (pulse !== lastPulse) {
                    lastPulse = pulse;
                    quietTicks = 0;
                    return; // the wire spoke since the last tick — alive, no probe spent
                }
                quietTicks += 1;
                if (quietTicks >= 9) return rebuild(); // 45s of silence — one and a half server beats missed
                if (quietTicks >= 2 && !(await ratchet.healthy()) && ratchet.pulse() === pulse) rebuild();
            }, 5000);
        },
        [baseUrl, token, onFrame, push, refreshRoster, setWorking],
    );
    // onFrame reaches the latest connect through the ref — a focus event
    // must re-stream without re-subscribing machinery.
    reconnect.current = connect;

    // The visibility law: a hidden window KEEPS its wire. The wire is
    // the window's ONE ear on the machine — unplug it on every focus
    // switch and the reader pays twice (both observed live): a
    // resident-bind fired while they glanced at another window never
    // reaches the pane (the door button appears only when the return's
    // /doors seed happens to run), and every return reconnects — the
    // feed rebuilt from the look back under FRESH keys, so every card
    // the reader had opened refolds and the scroll teleports. State
    // the reader is looking at must not depend on where their focus
    // is; the stream stays plugged and events land while hidden — the
    // pane opens in the background and is simply THERE on return.
    //
    // What a hidden tab must still not do is hold the origin's pool
    // forever (six wires per host:port for the whole profile — many
    // forgotten background tabs each holding an eternal SSE starved
    // every new connect, observed live): after a LONG hide the wire
    // is released, and the return reconnects honestly — the look back
    // and the /doors seed converge a window that was away for hours.
    // The everyday alt-tab never hits the linger.
    const linger = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => {
        if (Platform.OS !== 'web' || typeof document === 'undefined') return;
        const LINGER_MS = 600_000; // 10 min hidden — a forgotten tab, not a window switch
        const onVisibility = () => {
            if (document.hidden) {
                if (off.current === null && beat.current === null) return; // nothing held — nothing to release
                if (linger.current !== null) return;
                linger.current = setTimeout(() => {
                    linger.current = null;
                    heldWire.current = true;
                    era.current += 1; // any in-flight attempt is stale now
                    off.current?.();
                    off.current = null;
                    if (beat.current !== null) {
                        clearInterval(beat.current);
                        beat.current = null;
                    }
                    setOnline('off');
                }, LINGER_MS);
            } else {
                if (linger.current !== null) {
                    clearTimeout(linger.current);
                    linger.current = null;
                }
                if (heldWire.current) {
                    heldWire.current = false;
                    void reconnect.current?.();
                }
            }
        };
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            if (linger.current !== null) clearTimeout(linger.current);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, []);

    const focusAgent = useCallback(async (agent: number): Promise<void> => {
        try {
            await clientRef.current?.focus(agent);
            // the machine answers with a focus event; the feed follows it
        } catch {
            /* a vanished agent refuses the move; the rail refreshes on the next event */
        }
    }, []);

    // The lens moves: watching a foreign lane is a LENS, never a focus
    // move — the machine's foreground is untouched; the window reads a
    // different journal lane through the same feed model.
    const watch = useCallback(
        (plane: number, visit: number): void => {
            const target = { plane, visit };
            watchingRef.current = target;
            setWatchingState(target);
            setLaneBubbles([]);
            setLaneSpoken([]);
            follow.current = true;
            laneOldest.current = null;
            laneExhausted.current = false;
            void refreshLane(target);
        },
        [refreshLane],
    );
    const unwatch = useCallback((): void => {
        watchingRef.current = null;
        setWatchingState(null);
        setLaneBubbles([]);
        setLaneSpoken([]);
        follow.current = true;
    }, []);

    // The infinite scroll's pull: one older page off the journal,
    // prepended above what the feed holds. The page's own oldest seq
    // becomes the next cursor; an empty page is the journal's beginning
    // and ends the pulls for this feed's life (a reconnect re-arms).
    const older = useCallback(async (): Promise<boolean> => {
        // the watched lane pages its own journal coordinates
        const held = watchingRef.current;
        if (held !== null) {
            const wire = clientRef.current;
            if (wire === null || laneExhausted.current || laneOldest.current === null) return false;
            try {
                const page = (await wire.backlog(laneOldest.current, 50, held.plane, held.visit)) as Record<string, unknown>[];
                if (watchingRef.current !== held) return false;
                if (page.length === 0) {
                    laneExhausted.current = true;
                    return false;
                }
                const first = page[0];
                if (typeof first?.seq === 'number') laneOldest.current = first.seq;
                const above = laneFold(page);
                if (above.length === 0) return false;
                setLaneBubbles(prev => [...above, ...prev]);
                return true;
            } catch {
                return false;
            }
        }
        if (digging.current || exhausted.current || oldest.current === null || clientRef.current === null) return false;
        digging.current = true;
        try {
            const page = (await clientRef.current.backlog(oldest.current)) as Record<string, unknown>[];
            if (page.length === 0) {
                exhausted.current = true;
                return false;
            }
            const first = page[0];
            if (typeof first?.seq === 'number') oldest.current = first.seq;
            const above = page
                .map(bubbleOfPast)
                .filter((b): b is Omit<Bubble, 'key'> => b !== null)
                .map(b => ({ ...b, key: `b${(seq.current += 1)}` }));
            if (above.length === 0) return false;
            setBubbles(prev => [...above, ...prev]);
            return true;
        } catch {
            return false; // the page is a courtesy; the reader scrolls on
        } finally {
            digging.current = false;
        }
    }, [laneFold]);

    const reset = useCallback(() => {
        off.current?.();
        if (beat.current !== null) clearInterval(beat.current);
        setWire(null);
        clientRef.current = null;
        setOnline('off');
        setBubbles([]);
        setPending([]);
        setAgents([]);
        setRoster([]);
        rosterSeen.current = '';
        watchingRef.current = null;
        setWatchingState(null);
        setLaneBubbles([]);
        setLaneSpoken([]);
        setCalls([]);
        setWho(null);
        selfRef.current = null;
        setWorking(false);
    }, [setWorking]);

    useEffect(() => () => reset(), [reset]);

    const send = useCallback(
        async (text: string) => {
            if (wire === null) return;
            // A line typed while watching a foreign lane rides ONE
            // channel in — the same send verb, the lane's name as the
            // addressee (the session door branches, never the wire).
            // It echoes locally until the journal witnesses it back
            // (refreshLane dissolves the echo); a refusal is the door's
            // honest verdict, said right in the feed.
            const held = watchingRef.current;
            if (held !== null) {
                if (text.length === 0) return;
                const entry = rosterRef.current.find(e => e.plane === held.plane);
                if (entry?.name == null || entry.ear !== true) return;
                try {
                    await wire.send(text, undefined, entry.name);
                    setLaneSpoken(prev => [...prev, { key: `sp${(laneSeq.current += 1)}`, text, who: 'you' }]);
                } catch (e: any) {
                    setLaneSpoken(prev => [...prev, { key: `sp${(laneSeq.current += 1)}`, text: `[send failed: ${String(e)}]`, who: 'system' }]);
                }
                return;
            }
            if (text.length === 0 && pending.length === 0) return;
            // The NAME rides with the ref: the machine puts it on the line
            // (the label the model reads, the media field windows chip) —
            // "Q3-report.pdf" is context a hash cannot carry.
            const attachments = pending.map(({ ref, media_type, name }) => ({ ref, media_type, name }));
            // The local echo carries EVERY attachment as media — MediaItem
            // draws the player for what it plays (image, audio, video) and a
            // chip for the rest (a pdf). An image-only filter lived here and
            // was measured live: an uploaded video drew as bare text while
            // the machine held and forwarded it fine — the sender's own
            // screen was the one place the attachment went missing.
            const media = pending.map(({ ref, media_type, name }) => ({ ref, media_type, name }));
            setPending([]);
            follow.current = true; // sending returns the reader to the present
            // A wordless attachment sends NO words: the labels the machine
            // composes already name the files (kind, address, filename) — a
            // placeholder here ("(see the attachment)") was text the sender
            // never typed, drawn in their bubble and journaled in their voice.
            push({
                who: 'you',
                text,
                ...(media.length > 0 ? { media } : {}),
            });
            // Optimistic: a line is mail and the machine WILL burst on it —
            // the dots show from the send, not from the first frame back
            // (the model's own first token can be seconds away).
            setWorking(true);
            try {
                // The door answers what its intake caught: a pasted
                // credential went to the sender's vault (or quarantine),
                // never to the journal — say so right in the feed. The
                // local echo above keeps the raw text (it is the
                // sender's own screen); the look back replays the
                // REDACTED line the machine actually received.
                const answer = (await wire.send(text, attachments)) as {
                    sealed?: string[];
                    quarantined?: { id: string; hint: string }[];
                };
                for (const name of answer?.sealed ?? []) {
                    push({ who: 'system', text: `[🔑 sealed to your vault as ${name} — tools read $${name}]` });
                }
                for (const kept of answer?.quarantined ?? []) {
                    push({ who: 'system', text: `[🔑 credential quarantined as ${kept.id} (${kept.hint}) — name it in the vault to seal]` });
                }
            } catch (e: any) {
                // the line never landed — no burst is coming for it; a
                // computation already running re-arms on its own frames
                setWorking(false);
                push({ who: 'system', text: `[send failed: ${String(e)}]` });
            }
        },
        [wire, pending, push, setWorking],
    );

    // Attach (both halves of the reference's move): the DOM file input on
    // web, the Expo document picker + File.bytes() on native — one upload
    // door either way; the server may downgrade the declared type (the
    // magic-byte wall), so the chip shows what came BACK.
    const sendAttachment = useCallback(
        async (bytes: Uint8Array | globalThis.Blob, name: string, declared: string) => {
            if (wire === null) return;
            setUploading(name);
            try {
                const minted = await wire.upload(bytes, declared);
                setPending(prev => [...prev, { ...minted, name }]);
            } catch (e: any) {
                push({ who: 'system', text: `[attach refused: ${String(e)}]` });
            } finally {
                setUploading(null);
            }
        },
        [wire, push],
    );
    const attach = useCallback(() => {
        if (wire === null) return;
        if (Platform.OS === 'web') {
            const input = document.createElement('input');
            input.type = 'file';
            input.onchange = async () => {
                const file = input.files?.[0];
                if (file == null) return;
                await sendAttachment(file, file.name, file.type.length > 0 ? file.type : 'application/octet-stream');
            };
            input.click();
            return;
        }
        void (async () => {
            const picked = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
            if (picked.canceled) return;
            const asset = picked.assets[0];
            if (asset === undefined) return;
            const bytes = await new File(asset.uri).bytes();
            await sendAttachment(bytes, asset.name, asset.mimeType ?? 'application/octet-stream');
        })().catch(e => push({ who: 'system', text: `[attach: ${String(e)}]` }));
    }, [wire, push, sendAttachment]);

    const notify = useCallback((text: string) => void push({ who: 'system', text }), [push]);

    // ONE feed surface, whichever lane the lens reads: the native chat's
    // live bubbles, or the watched lane's journal pages plus the local
    // echoes of lines typed into it. The run-state affordances go dark
    // on a foreign lane — its computation is its harness's business,
    // the machine only witnessed the trajectory.
    const lensed = watching === null ? bubbles : [...laneBubbles, ...laneSpoken.map(echo => ({ key: echo.key, who: echo.who, text: echo.text }) as Bubble)];
    const watched = watching === null ? null : (roster.find(entry => entry.plane === watching.plane) ?? null);

    return {
        client: wire,
        online,
        bubbles: lensed,
        working: watching === null ? working : false,
        calls: watching === null ? calls : [],
        pulse: watching === null ? pulse : null,
        agents,
        roster,
        watching,
        watched,
        watch,
        unwatch,
        who,
        pending,
        uploading,
        list,
        follow,
        connect,
        focusAgent,
        older,
        reset,
        send,
        attach,
        notify,
    };
}
