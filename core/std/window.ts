// A sliding-window counter — the rate-limit primitive, purified. It owns
// the timestamps and the window arithmetic; it never owns the clock
// (CANON §1 — `now` is always an argument) nor the limit (policy the
// caller sets per call). Two walls reach for it — the resident flood wall
// (a resident that out-talks its author) and the notifier's hourly quota
// — and each spelling the boundary itself would diverge by a tick no
// reader could see and no test could
// catch. One home, one boundary: the window is half-open, a stamp AT the
// edge has aged OUT (`now - at >= windowMs` expires), so the edge is
// never double-counted.
export function windowCounter(windowMs: any) {
    let stamps: any[] = [];
    return {
        // Admit an event at `now` under `limit`: records the stamp and
        // returns true when there was room, or leaves the window
        // untouched and returns false when it is already full. The check
        // and the record are ONE step, so the wall and its ledger can
        // never disagree — expire, test, and stamp cannot be reordered.
        admit(now: any, limit: any) {
            stamps = stamps.filter(at => now - at < windowMs);
            if (stamps.length >= limit) return false;
            stamps.push(now);
            return true;
        },
    };
}

// One hour in milliseconds — the window both walls stand at (epoch-ms is
// the machine's one time unit, core/clock). Named so the size is read,
// never miscounted from a bare 3_600_000 at the call site.
export const HOUR = 3_600_000;
