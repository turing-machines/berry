// log-console — structured lines on stderr, one JSON object per event
// (the 12-factor form: everything past the pipe is the collector's
// business). stderr, deliberately: stdout is the machine's TX — the
// model's own tokens — and exhaust must never interleave with the
// spoken stream. The timestamp is stamped here, at the adapter: the
// port carries facts, the wire format carries the clock.
export class ConsoleLog {
    emit(level: any, event: any, fields = {}) {
        process.stderr.write(`${JSON.stringify({ ts: new Date().toISOString(), level, event, ...fields })}\n`);
    }
}
