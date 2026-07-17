// The browser pane's state machine — the window's half of the doors
// story (docs/INGRESS.md). The machine composes a standing service's
// public link and says it as STRUCTURE twice: live on the glass
// (resident-bind at the observed bind, resident-link when a late
// print refines the spelling — both carry links: [url]) and at rest
// on the /doors read. This hook listens to the structure and never
// parses prose: a fresh link opens the pane — or badges it when the
// reader's own collapse dismissed THAT door, the gesture outranking
// automation exactly as far as the gesture saw — a dead resident
// drops its chip, and a reloaded window re-seeds from /doors so a
// dashboard that still serves is never lost with the ephemeral
// events. The pane also re-reads the page it shows when the machine
// says the computer was acted on (the 'exec' fact) and the burst
// rests: the world behind a door changes without any rebind — a file
// rewritten under a static server — and the reader must see what
// stands, not what stood when the iframe last navigated.
import { useCallback, useMemo, useRef, useState } from 'react';
import { recall, remember } from '../lib/storage';

export type Door = { readonly name: string; readonly url: string };

export type Pane = {
    readonly doors: readonly Door[];
    readonly active: Door | null;
    readonly open: boolean;
    /** a link landed while the pane was collapsed — the toggle's dot */
    readonly badge: boolean;
    /** the iframe's remount key — reload() bumps it */
    readonly epoch: number;
    show(name?: string): void;
    hide(): void;
    reload(): void;
    /** the glass tap — useChat hands every event frame through here */
    onEvent(frame: Record<string, unknown>): void;
    /** the /doors seed at connect — chips repopulate; only a REMEMBERED open pane reopens */
    seed(listed: readonly { name: string; links: readonly string[] }[]): void;
    /** sign-out: the pane forgets with the session */
    reset(): void;
};

// The collapse choice survives reloads (the theme precedent): 'open'
// reopens on the seed, 'closed' keeps the seed from reopening it.
const HELD = 'ratchet.pane';

// The doors the reader's collapse dismissed — NAMES, never a global
// veto: the gesture said "not these, not now" about the doors it could
// see, so only those badge instead of opening, and a door born after
// the collapse is fresh news that pops. A bare 'closed' flag used to
// veto every future bind forever — a collapse from a machine's past
// life silenced its next deliverable — which is exactly the reach a
// gesture does not have. The names persist beside the collapse and are
// pruned against the standing truth (drop, seed), so nothing stale can
// outlive the doors it dismissed.
const DISMISSED = 'ratchet.pane.dismissed';

const recallDismissed = (): Set<string> => {
    try {
        const parsed: unknown = JSON.parse(recall(DISMISSED, '[]'));
        return new Set(Array.isArray(parsed) ? parsed.filter((name): name is string => typeof name === 'string') : []);
    } catch {
        return new Set();
    }
};

// The rest vocabulary — the same events the typing indicator trusts to
// mean "the burst ended" (useChat): the moment the touched world is
// what the agent just said it is. stall is NOT here — it fires only
// inside a driving loop (direct reclaim: the burst waits on the seed to
// continue THIS turn), and a re-read there shows a half-written world.
const REST = ['park', 'turns', 'closed', 'exit', 'burst-fault'];

export function useBrowserPane(): Pane {
    const [doors, setDoors] = useState<Door[]>([]);
    const [activeName, setActiveName] = useState<string | null>(null);
    const [open, setOpen] = useState(false);
    const [badge, setBadge] = useState(false);
    const [epoch, setEpoch] = useState(0);
    // The reader's dismissals — a ref, not state: onEvent must read the
    // CURRENT gesture without re-subscribing the stream tap.
    const dismissed = useRef<Set<string>>(recallDismissed());
    const dismiss = useCallback((next: Set<string>): void => {
        dismissed.current = next;
        remember(DISMISSED, JSON.stringify([...next]));
    }, []);
    const openRef = useRef(false);
    openRef.current = open;
    // The computer was acted on since the pane last (re)read its page —
    // armed by the 'exec' fact, remembered per AUTHOR (the frame's
    // agent), spent by that author's own rest: a sibling parking must
    // not spend the foreground's touch (its burst may still be writing
    // the world the re-read would show half-done). -1 holds an
    // authorless act; an authorless rest (the machine closing) spends
    // everything.
    const touched = useRef(new Set<number>());
    // The machine's computer-act counter, as last acted on — events are
    // ephemeral (a torn stream drops a stretch; a missed rest is a
    // missed re-read), the counter on the subscribe marker is standing:
    // a gap between the marker's count and this one means acts happened
    // that this window never saw — catch up. null until the first
    // marker (a fresh window loads fresh pages; nothing to catch up).
    const acted = useRef<number | null>(null);
    // The doors' synchronous mirror: onEvent computes the next list
    // OUTSIDE any setState updater (updaters must stay pure — the
    // sibling setOpen/setActiveName calls are side effects there).
    const doorsRef = useRef<Door[]>([]);
    const place = useCallback((next: Door[]): void => {
        doorsRef.current = next;
        setDoors(next);
    }, []);

    const upsert = useCallback(
        (name: string, url: string, live: boolean): void => {
            const held = doorsRef.current.find(door => door.name === name);
            if (held?.url !== url) {
                place(held ? doorsRef.current.map(door => (door.name === name ? { name, url } : door)) : [...doorsRef.current, { name, url }]);
            } else if (live) {
                // a re-bind of a door the pane already shows is a NEW
                // server life behind the same address (a stop/start, a
                // restore): the held page is the dead life's render —
                // re-navigate from structure, the reader presses nothing
                setEpoch(prev => prev + 1);
            }
            setActiveName(name);
            if (!live || openRef.current) return;
            // the live moment "something landed": open — unless the
            // reader's collapse dismissed THIS door; then the dot says
            // it instead
            if (dismissed.current.has(name)) setBadge(true);
            else {
                setOpen(true);
                remember(HELD, 'open');
            }
        },
        [place],
    );

    const drop = useCallback(
        (name: string): void => {
            if (!doorsRef.current.some(door => door.name === name)) return;
            const rest = doorsRef.current.filter(door => door.name !== name);
            place(rest);
            setActiveName(current => (current === name ? (rest[rest.length - 1]?.name ?? null) : current));
            // a dead door's dismissal dies with it — what stands anew
            // under the name is a new life and announces itself
            if (dismissed.current.has(name)) dismiss(new Set([...dismissed.current].filter(held => held !== name)));
            // the dead door's page is a dead iframe — close over it
            // honestly (the machine's act, so the reader's remembered
            // choice is untouched); another door left standing takes over
            if (rest.length === 0) setOpen(false);
        },
        [place, dismiss],
    );

    const onEvent = useCallback(
        (frame: Record<string, unknown>): void => {
            const event = String(frame.event ?? '');
            if (event === 'resident-bind' || event === 'resident-link') {
                const links = frame.links;
                const url = Array.isArray(links) && typeof links[0] === 'string' ? links[0] : null;
                if (url !== null && typeof frame.name === 'string') upsert(frame.name, url, true);
                return;
            }
            if (event === 'resident-exit' && typeof frame.name === 'string') {
                drop(frame.name);
                return;
            }
            // The re-read law. 'exec' is the machine's ONE fact that an
            // act ran ON the computer (machine/door-computer.ts, machine/
            // tools.ts — the direct command and the recorded body alike):
            // the jail behind a standing door may serve something new with
            // no rebind to say so. The page re-reads at the REST that
            // follows, not per act — mid-burst the files are half-written
            // and a reload per call flashes the page into unreadability —
            // and a burst that never touched the computer moves nothing:
            // a standing dashboard keeps its scroll and its forms through
            // pure conversation.
            if (event === 'exec') {
                if (doorsRef.current.length > 0) touched.current.add(typeof frame.agent === 'number' ? frame.agent : -1);
                if (acted.current !== null) acted.current += 1; // the live act is seen — the marker's next count is no news
                return;
            }
            // The subscribe marker: the catch-up seam. A resubscribe
            // means a gap — acts and rests the torn stream dropped. The
            // marker carries the machine's act COUNTER and who runs NOW:
            // a counter gap becomes an authorless touch (the next rest,
            // anyone's, re-reads), and a held touch whose author no
            // longer runs rested inside the gap — it spends here. A
            // touch whose author still runs waits for that author's own
            // rest: the world it writes is not to be shown half-done.
            if (event === 'running') {
                const count = typeof frame.acts === 'number' ? frame.acts : null;
                const running = new Set(Array.isArray(frame.agents) ? (frame.agents as number[]) : []);
                if (count !== null) {
                    if (acted.current !== null && count > acted.current) touched.current.add(-1);
                    acted.current = count;
                }
                let due = false;
                for (const author of [...touched.current]) {
                    if (author !== -1 && running.has(author)) continue;
                    if (author === -1 && running.size > 0) continue; // authorless acts wait out the standing burst
                    touched.current.delete(author);
                    due = true;
                }
                if (due && doorsRef.current.length > 0 && openRef.current) setEpoch(prev => prev + 1);
                return;
            }
            if (REST.includes(event)) {
                const agent = typeof frame.agent === 'number' ? frame.agent : null;
                let spent = false;
                if (agent === null) {
                    spent = touched.current.size > 0;
                    touched.current.clear();
                } else {
                    spent = touched.current.delete(agent) || touched.current.delete(-1);
                }
                // a collapsed pane holds no page — reopening remounts fresh
                if (spent && openRef.current) setEpoch(prev => prev + 1);
            }
        },
        [upsert, drop],
    );

    const seed = useCallback(
        (listed: readonly { name: string; links: readonly string[] }[]): void => {
            if (!Array.isArray(listed)) return; // an older machine answered nothing door-shaped
            const found = listed
                .filter(entry => typeof entry?.name === 'string' && typeof entry.links?.[0] === 'string')
                .map(entry => ({ name: entry.name, url: entry.links[0]! }));
            // through place(), never setDoors directly — the list has ONE
            // writer, so the synchronous mirror onEvent reads (the exec
            // touch asks "does a door stand?") holds seeded doors too; a
            // seed past the mirror leaves a reloaded window blind to
            // every computer act until the next live bind
            place(found);
            setActiveName(current => (found.some(door => door.name === current) ? current : (found[found.length - 1]?.name ?? null)));
            // the seed is the standing truth — dismissals of doors that no
            // longer stand (a reset machine, a life the window slept through)
            // are pruned with it
            const standing = new Set(found.map(door => door.name));
            const kept = new Set([...dismissed.current].filter(name => standing.has(name)));
            if (kept.size !== dismissed.current.size) dismiss(kept);
            // seeded doors are OLD news — the bind moment has passed, so
            // nothing pops and nothing badges; only a pane the reader
            // left open reopens where they left it
            if (found.length === 0) setOpen(false);
            else if (recall(HELD, '') === 'open') setOpen(true);
        },
        [dismiss, place],
    );

    const show = useCallback(
        (name?: string): void => {
            if (name !== undefined) setActiveName(name);
            setOpen(true);
            setBadge(false);
            // looking again withdraws the collapse whole — every door
            // may open the pane once more
            if (dismissed.current.size > 0) dismiss(new Set());
            remember(HELD, 'open');
        },
        [dismiss],
    );

    const hide = useCallback((): void => {
        setOpen(false);
        // the collapse dismisses what the reader could see — the doors
        // standing NOW, by name; a door born later is not among them
        dismiss(new Set(doorsRef.current.map(door => door.name)));
        remember(HELD, 'closed');
    }, [dismiss]);

    const reload = useCallback((): void => setEpoch(prev => prev + 1), []);

    const reset = useCallback((): void => {
        place([]);
        setActiveName(null);
        setOpen(false);
        setBadge(false);
        touched.current.clear();
        if (dismissed.current.size > 0) dismiss(new Set());
    }, [dismiss, place]);

    const active = useMemo(
        () => doors.find(door => door.name === activeName) ?? doors[doors.length - 1] ?? null,
        [doors, activeName],
    );

    return { doors, active, open, badge, epoch, show, hide, reload, onEvent, seed, reset };
}
