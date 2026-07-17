// The log port — telemetry is EXHAUST, never
// evidence: nothing in the machine may depend on a log line
// landing, no correctness lives here, and the machine's own truth
// stays on the journal (CANON §8). The glass (Machine's on(event, d))
// is the one fact stream; a Log adapter is just somewhere for that
// exhaust to condense. Time is stamped by the adapter — the port
// carries facts, not clocks.
//
//   emit(level, event, fields)   level: 'info' | 'warn' | 'error'
//
// The reference implementation is silence: a machine without a log is
// exactly as correct as a machine with one.
export const noopLog = Object.freeze({ emit() {} });
