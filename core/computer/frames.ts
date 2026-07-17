// The streaming line framer — the ONE decode both Transport adapters
// share (docs/TRANSPORT.md). A transport arrives as a byte STREAM in
// chunks whose boundaries fall wherever the OS pipe or the socket cut
// them — never on a message edge. Two truths every medium needs, hoisted
// here so one decode serves both adapters — written once per medium
// they diverge:
//
//   1. A multibyte character (any non-ASCII — Cyrillic, an emoji) split
//      across a chunk boundary must be HELD, not decoded to replacement
//      bytes. Per-chunk `String(buf)`/`buf.toString()` decodes each chunk
//      alone, so a character straddling the cut becomes U+FFFD on both
//      sides — silent corruption of a resident's own words. A TextDecoder
//      in `stream: true` mode keeps the trailing partial sequence until
//      its continuation arrives.
//   2. A line is what ends at '\n', with a '\r' before it trimmed (CRLF).
//
// stdio parses each line as one JSON-RPC message; SSE parses each as one
// event field. Empty lines are EMITTED, not skipped — SSE dispatches its
// accumulated event on a blank line, stdio has nothing to parse in one:
// the framer draws lines, the caller reads meaning.
export function lineDecoder() {
    const decoder = new TextDecoder();
    let buffer = '';
    return {
        // Feed one chunk off the wire (a Uint8Array — a Node Buffer is
        // one), take the complete lines it finished, '\r' trimmed; the
        // unterminated remainder is held for the next chunk, and so is any
        // partial multibyte sequence at the chunk's tail.
        push(chunk: Uint8Array): string[] {
            buffer += decoder.decode(chunk, { stream: true });
            const lines: string[] = [];
            for (;;) {
                const cut = buffer.indexOf('\n');
                if (cut < 0) break;
                const line = buffer.slice(0, cut);
                buffer = buffer.slice(cut + 1);
                lines.push(line.endsWith('\r') ? line.slice(0, -1) : line);
            }
            return lines;
        },
        // The unterminated frame's size — the overflow guard's gauge: an
        // unterminated frame past a cap is a faulting server, and reset
        // drops it so a stuck stream cannot grow memory without bound.
        get pending(): number {
            return buffer.length;
        },
        reset(): void {
            buffer = '';
        },
    };
}
