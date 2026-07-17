import { MESSAGE, PLANE } from '../store/index.ts';
import type { Clock } from '../clock/index.ts';

// The lane ledger — the ONE allocator of foreign planes (docs/RESIDENT.md
// §F: the plane coordinate is a journal fact, never an identity). Every
// writer that lands witnessed trajectory outside the native agent table —
// the harness socket journaling a guest's model calls, the residents
// organ landing a standing body's voice and typed lines — shares this
// object, so one name always answers one plane id and one plane always
// counts one seq line, whoever appends.
//
// Grants are journaled as PLANE records ({kind, plane, name, at}): the
// name→id map is recorded state, not a convention two readers could
// derive apart, and a restart re-reads it instead of re-minting. Named
// planes are NEGATIVE ids — a space disjoint from the native agent table
// (positive, spawned), so a foreign name can never alias a native agent.
// Plane 0 is the anonymous foreign plane (back-compat, never granted).
//
// Warm is lazy and memoized: the first grant or append replays the
// journal once — PLANE records rebuild the allocator, guest MESSAGE
// records rebuild each plane's seq high-water. A reader that needs the
// same pass for its own state (the harness socket's visit transcripts)
// registers a tap BEFORE the first warm; the ledger replays once for
// everyone. A store fault degrades to a cold start (the archive canon
// §5 — the ledger still serves; duplicates are the honest price).
export interface Lanes {
    warm(): Promise<void>;
    /** one name, one negative id, forever; `prefer` is honored while free */
    grant(name: string, prefer?: number | null): Promise<number>;
    /** the granted id, when the ledger already holds the name */
    id(name: string): number | null;
    /** every guest MESSAGE record seen during warm — register before the first warm */
    tap(listener: (record: any) => void): void;
    /** one witnessed line onto a plane: kind/agent/seq/at/guest stamped here, fields ride verbatim */
    append(plane: number, fields: Record<string, any>): Promise<void>;
}

export function openLanes({ store, clock, warn }: { store?: any; clock: Clock; warn?: (what: string) => void }): Lanes {
    const seqs = new Map<number, number>(); // plane -> seq high-water
    const names = new Map<string, number>(); // plane name -> its granted id
    const taken = new Set<number>(); // every granted negative id — a grant is forever
    const taps: Array<(record: any) => void> = [];
    let warmed: Promise<void> | null = null;
    const warm = () =>
        (warmed ??= (async () => {
            if (!store?.replay) return;
            try {
                for await (const record of store.replay()) {
                    if (record.kind === PLANE && typeof record.plane === 'number' && typeof record.name === 'string') {
                        names.set(record.name, record.plane);
                        taken.add(record.plane);
                        continue;
                    }
                    if (record.kind !== MESSAGE || record.guest !== true) continue;
                    if (typeof record.seq === 'number' && record.seq > (seqs.get(record.agent) ?? 0)) seqs.set(record.agent, record.seq);
                    if (record.agent < 0) taken.add(record.agent);
                    for (const listener of taps) listener(record);
                }
            } catch {
                warn?.('warmup');
            }
        })());

    return {
        warm,
        async grant(name, prefer = null) {
            await warm();
            const held = names.get(name);
            if (held !== undefined) return held;
            let id = prefer !== null && !taken.has(prefer) ? prefer : -1;
            while (taken.has(id)) id -= 1;
            names.set(name, id);
            taken.add(id);
            await store?.append({ kind: PLANE, plane: id, name, at: clock.now() }).catch(() => warn?.(PLANE));
            return id;
        },
        id(name) {
            return names.get(name) ?? null;
        },
        tap(listener) {
            taps.push(listener);
        },
        async append(plane, fields) {
            await warm();
            const seq = (seqs.get(plane) ?? 0) + 1;
            seqs.set(plane, seq);
            await store?.append({ kind: MESSAGE, agent: plane, seq, at: clock.now(), guest: true, ...fields }).catch(() => warn?.(MESSAGE));
        },
    };
}
