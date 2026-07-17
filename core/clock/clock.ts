// The pure clock — the port's reference implementation: a clock that
// answers a chosen moment, forever. Determinism is the point: a test
// injects fixedClock(at) and every timestamp the run writes is exactly
// `at` — replayable byte-for-byte, the property the real clock can
// never give.
export const fixedClock = (at: any) => ({ id: 'fixed', now: () => at });
