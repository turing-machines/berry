// The browser pane's state machine — the window's half of the doors
// story (docs/INGRESS.md). The machine composes a standing service's
// public link and says it as STRUCTURE twice: live on the glass
// (resident-bind at the observed bind, resident-link when a late
// print refines the spelling — both carry links: [url]) and at rest
// on the /doors read. This hook listens to the structure and never
// parses prose: a fresh link opens the pane — or badges it after a
// manual collapse, the reader's own gesture outranking automation —
// a dead resident drops its chip, and a reloaded window re-seeds
// from /doors so a dashboard that still serves is never lost with
// the ephemeral events.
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
// reopens on the seed, 'closed' keeps fresh links to a badge, absent
// means the pane was never shown and the next link opens it.
const HELD = 'ratchet.pane';

export function useBrowserPane(): Pane {
    const [doors, setDoors] = useState<Door[]>([]);
    const [activeName, setActiveName] = useState<string | null>(null);
    const [open, setOpen] = useState(false);
    const [badge, setBadge] = useState(false);
    const [epoch, setEpoch] = useState(0);
    // The reader's collapse — a ref, not state: onEvent must read the
    // CURRENT gesture without re-subscribing the stream tap.
    const dismissed = useRef(recall(HELD, '') === 'closed');
    const openRef = useRef(false);
    openRef.current = open;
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
            // the live moment "something landed": open, unless the reader
            // collapsed the pane by hand — then the dot says it instead
            if (dismissed.current) setBadge(true);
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
            // the dead door's page is a dead iframe — close over it
            // honestly (the machine's act, so the reader's remembered
            // choice is untouched); another door left standing takes over
            if (rest.length === 0) setOpen(false);
        },
        [place],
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
            if (event === 'resident-exit' && typeof frame.name === 'string') drop(frame.name);
        },
        [upsert, drop],
    );

    const seed = useCallback(
        (listed: readonly { name: string; links: readonly string[] }[]): void => {
            if (!Array.isArray(listed)) return; // an older machine answered nothing door-shaped
            const found = listed
                .filter(entry => typeof entry?.name === 'string' && typeof entry.links?.[0] === 'string')
                .map(entry => ({ name: entry.name, url: entry.links[0]! }));
            setDoors(found);
            setActiveName(current => (found.some(door => door.name === current) ? current : (found[found.length - 1]?.name ?? null)));
            // seeded doors are OLD news — the bind moment has passed, so
            // nothing pops and nothing badges; only a pane the reader
            // left open reopens where they left it
            if (found.length === 0) setOpen(false);
            else if (recall(HELD, '') === 'open') setOpen(true);
        },
        [],
    );

    const show = useCallback((name?: string): void => {
        if (name !== undefined) setActiveName(name);
        setOpen(true);
        setBadge(false);
        dismissed.current = false;
        remember(HELD, 'open');
    }, []);

    const hide = useCallback((): void => {
        setOpen(false);
        dismissed.current = true;
        remember(HELD, 'closed');
    }, []);

    const reload = useCallback((): void => setEpoch(prev => prev + 1), []);

    const reset = useCallback((): void => {
        setDoors([]);
        setActiveName(null);
        setOpen(false);
        setBadge(false);
    }, []);

    const active = useMemo(
        () => doors.find(door => door.name === activeName) ?? doors[doors.length - 1] ?? null,
        [doors, activeName],
    );

    return { doors, active, open, badge, epoch, show, hide, reload, onEvent, seed, reset };
}
