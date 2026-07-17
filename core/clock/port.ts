// The clock PORT — time as a capability, never ambient (CANON §9: a
// future Rust trait). Core never reads the host's time — arch-check makes that
// unwritable; `now` is always an argument (core/schedule) or an
// injected Clock (the machine's WAL). The
// machine's dialect is EPOCH MILLISECONDS UTC — never ISO strings — the
// unit the journal's
// `at`, the schedule grid and every timeout already compute in. One
// unit everywhere; rendering is a window's business.
//
// The line this port draws: a timestamp that LANDS ON A LOG — the
// machine's journal, an actor's little log, a webhook body — comes
// from a Clock; an ephemeral stopwatch inside an adapter (a call's ms,
// a retry backoff) is the adapter's own hardware and may stay ambient.
//
// Implementations: core/clock/clock.ts fixedClock (pure, the tests'
// reference), adapters/clock-system (the host's real time).
//
export interface Clock {
    /** which clock this is — 'fixed', 'system' */
    id: string;
    /** epoch milliseconds, UTC */
    now(): number;
}
