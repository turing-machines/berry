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
import { bubbleOfPast, bubbleOfGlass, frameMedia, toolOf, type Bubble, type BubbleMedia } from './feed';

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
};

export type Chat = {
    readonly client: Client | null;
    readonly online: 'off' | 'checking' | 'on';
    readonly bubbles: readonly Bubble[];
    /**
     * The foreground agent is mid-computation — the typing indicator's
     * truth. Armed optimistically at send (a line is mail; the machine
     * WILL burst on it) and by any activity frame inside the isolation
     * wall; cleared when the agent rests (park / a wall) or the wire
     * rebuilds. A long silent tool run stays armed — no frame arrives,
     * and none is needed: only the park says the work ended.
     */
    readonly working: boolean;
    /** Who runs now — the agents rail's truth, refreshed off the glass events. */
    readonly agents: readonly AgentInfo[];
    readonly pending: readonly PendingAttachment[];
    readonly uploading: string | null;
    /** The feed list handle — ChatFeed binds it. */
    readonly list: React.RefObject<FlatList<Bubble> | null>;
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
    const list = useRef<FlatList<Bubble>>(null);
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

    // The rail refreshes off frequent glass events (spawn, park, wake) —
    // an unchanged answer must not become a new array identity and a
    // whole-window re-render (the "everything twitches" tax, paid on
    // every park). The serialized answer is the cheap equality.
    const agentsSeen = useRef('');
    const refreshAgents = useCallback(async (): Promise<void> => {
        try {
            const list = await clientRef.current?.agents();
            if (list) {
                fg.current = (list as AgentInfo[]).find(agent => agent.focused)?.agent ?? fg.current;
                const seen = JSON.stringify(list);
                if (seen !== agentsSeen.current) {
                    agentsSeen.current = seen;
                    setAgents(list as AgentInfo[]);
                }
            }
        } catch {
            /* the rail is a courtesy; the stream is the truth */
        }
    }, []);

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
            if (['spawn', 'park', 'wake', 'begin', 'restore'].includes(event)) void refreshAgents();
            // The isolation wall: a background sibling's glass never
            // draws into this agent's chat — and never settles its live
            // bubble. A finished child's answer needs no exception: it
            // arrives as the AUTHOR's own mail event, inside the wall.
            if (typeof frame.agent === 'number' && fg.current !== null && frame.agent !== fg.current) return;
            // The typing indicator's truth — decided INSIDE the wall, so a
            // sibling's park never silences the foreground's dots. Rest
            // clears it (park, a wall the burst hit, the machine closing);
            // arming is a WHITELIST of burst evidence, never "anything
            // else": the wire also carries neutral protocol frames — the
            // replay marker every (re)subscribe sends (event 'backlog',
            // which armed the dots on every refresh of an idle chat),
            // background compaction of a PARKED agent (begin/compact/cut),
            // plane heartbeats (store-up, task, intent-fired) — none of
            // which mean "the agent is computing for you right now".
            // burst-fault clears too: the model refused the turn and the
            // agent WAITS for the world — spinning dots over a refusal
            // read as an answer that never comes.
            if (['park', 'stall', 'turns', 'closed', 'exit', 'burst-fault'].includes(event)) setWorking(false);
            else if (['op', 'exec', 'boundary', 'preempted', 'retry'].includes(event)) setWorking(true);
            // The boundary carries the machine's own verdict on the line it
            // just spoke — `note` (echo/seed/dialogue) and the media it named,
            // both as structure; the window settles on the field, never a
            // regex. park/begin/closed settle plain (the boundary already ran).
            if (event === 'boundary') settle(frame.note as { kind?: unknown } | null, frameMedia(frame));
            else if (['park', 'begin', 'closed', 'burst-fault'].includes(event)) settle();
            // The op event — the machine's ONE fact per tool_use/tool_result
            // pair — a tool — (machine/#on('op'), fired at the dispatch seam for a door
            // the model crossed AND at #landPercept for a percept the world
            // landed). Drawn as ONE card in the chat, the same card the look
            // back replays — model or world, no branch. The finer per-door
            // events stay glass.
            if (event === 'op') {
                settle();
                const tool = toolOf(frame);
                const media = frameMedia(frame);
                push({ who: 'glass', text: '', tool, ...(media.length > 0 ? { media } : {}) });
                return;
            }
            const bubble = bubbleOfGlass(frame);
            if (bubble !== null) push(bubble);
        },
        [push, grow, settle, refreshAgents, setWorking],
    );

    const connect = useCallback(
        async (urlOverride?: string, tokenOverride?: string) => {
            const apiUrl = urlOverride ?? baseUrl;
            const bearer = tokenOverride ?? token;
            remember('ratchet.baseUrl', apiUrl);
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
            follow.current = true;
            // a rebuilt wire starts at rest — the agents() answer carries no
            // run state, so the next activity frame re-arms the indicator
            setWorking(false);
            // a rebuilt feed re-arms the infinite scroll from its own look back
            oldest.current = null;
            exhausted.current = false;
            // Native streams through expo/fetch (WinterCG fetch whose body
            // exposes getReader()); web keeps the platform's own.
            const ratchet = client(apiUrl, bearer, Platform.OS === 'web' ? {} : { fetch: expoFetch as unknown as typeof globalThis.fetch });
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
            void refreshAgents();
            // The heartbeat: a dropped SSE ends silently (the truth stays on
            // the journal); when the machine answers /healthz again the
            // window simply re-streams.
            beat.current = setInterval(async () => {
                if (!(await ratchet.healthy())) {
                    setOnline('off');
                    off.current?.();
                    if (beat.current !== null) clearInterval(beat.current);
                    void connect(apiUrl, bearer);
                }
            }, 5000);
        },
        [baseUrl, token, onFrame, push, refreshAgents, setWorking],
    );
    // onFrame reaches the latest connect through the ref — a focus event
    // must re-stream without re-subscribing machinery.
    reconnect.current = connect;

    // The visibility law: an invisible window observes nothing, so it
    // holds nothing — the stream AND the knocker drop when the tab
    // hides, and the look back rebuilds the feed on return (§8: the
    // journal is the truth, a stream is a window). The scarce thing is
    // the browser's pool — six wires per host:port for the WHOLE
    // profile — and it was poisoned live: background ratchet tabs each
    // holding an eternal SSE (or a knocker's probes) starved every new
    // connect on the origin, healthz included, until even a fresh tab
    // read as "no machine" against a healthy one.
    useEffect(() => {
        if (Platform.OS !== 'web' || typeof document === 'undefined') return;
        const onVisibility = () => {
            if (document.hidden) {
                if (off.current === null && beat.current === null) return; // nothing held — nothing to drop
                heldWire.current = true;
                era.current += 1; // any in-flight attempt is stale now
                off.current?.();
                off.current = null;
                if (beat.current !== null) {
                    clearInterval(beat.current);
                    beat.current = null;
                }
                setOnline('off');
            } else if (heldWire.current) {
                heldWire.current = false;
                void reconnect.current?.();
            }
        };
        document.addEventListener('visibilitychange', onVisibility);
        return () => document.removeEventListener('visibilitychange', onVisibility);
    }, []);

    const focusAgent = useCallback(async (agent: number): Promise<void> => {
        try {
            await clientRef.current?.focus(agent);
            // the machine answers with a focus event; the feed follows it
        } catch {
            /* a vanished agent refuses the move; the rail refreshes on the next event */
        }
    }, []);

    // The infinite scroll's pull: one older page off the journal,
    // prepended above what the feed holds. The page's own oldest seq
    // becomes the next cursor; an empty page is the journal's beginning
    // and ends the pulls for this feed's life (a reconnect re-arms).
    const older = useCallback(async (): Promise<boolean> => {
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
    }, []);

    const reset = useCallback(() => {
        off.current?.();
        if (beat.current !== null) clearInterval(beat.current);
        setWire(null);
        clientRef.current = null;
        setOnline('off');
        setBubbles([]);
        setPending([]);
        setAgents([]);
        setWorking(false);
    }, [setWorking]);

    useEffect(() => () => reset(), [reset]);

    const send = useCallback(
        async (text: string) => {
            if (wire === null) return;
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

    return { client: wire, online, bubbles, working, agents, pending, uploading, list, follow, connect, focusAgent, older, reset, send, attach, notify };
}
