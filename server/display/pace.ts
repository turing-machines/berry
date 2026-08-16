// THE PACER KERNEL (docs/LIVE.md; harvested verbatim from the
// ratchet-machine rendering — every law below is a repaired live
// failure) — the pure half of an outbound paced-media edge: WHICH 20 ms frames are due at a given wall
// instant, and the RTP coordinates each one carries. The I/O shell
// (adapters/media-werift) only encodes and writes what this hands it —
// timers, sockets and codecs stay outside, so the pacing laws are
// testable on a fake clock and port as arithmetic.
//
// THE ONE LAW, from which the rest follows: A STANDING LINE IS A
// CONTINUOUS STREAM. Once the clock starts, every 20 ms of wall time
// puts exactly ONE packet on the wire with the timestamp advanced by
// exactly one frame — speech when there is speech, silence when there
// is not. The wire never stops.
//
// This is the law because the machine CANNOT TELL a pause from a late
// delivery, and the previous kernel had to guess. It guessed by the
// queue: a dry queue ended the talkspurt, and the next chunk opened a
// new one with the RTP marker set and the timestamp jumped by the real
// gap. But a vendor speaks over a websocket — the gaps in DELIVERY are
// not gaps in SPEECH, and every one of them was published to the far
// end as a genuine pause. Measured against a vendor delivering a
// six-second utterance a hair slower than realtime, one sentence became
// TWELVE talkspurts with 920 ms of silence injected into it, each
// talkspurt resetting the far end's playout buffer — which is heard,
// exactly, as a chopped metallic voice whose word starts are eaten
// while the buffer re-acquires. A guess that wrong is not a threshold
// to tune; it is a question that must stop being asked.
//
// So it stops being asked. There is no talkspurt bookkeeping here, no
// grace window, no gap arithmetic and no re-marking: silence is DATA
// like any other frame, the timeline is the wire itself, and the far
// end's jitter buffer — warm from the first packet of the call to the
// last — never re-acquires at all. The marker rides the first frame of
// the line and never again.
//
// What remains, each still a repaired live failure:
//
//   THE HEAD IS PREBUFFERED, AND THE RESERVE IS LEARNED. An utterance's
//   first chunk alone barely covers a frame; drained instantly it
//   underruns before the next chunk lands — the head stutter. An
//   utterance starts draining once a reserve stands (or its head has
//   waited that reserve's worth — a clip shorter than the reserve still
//   speaks). The reserve is not a constant guessed here: every underrun
//   the line actually suffers raises it by one frame, to a bounded
//   ceiling, so a jittery line teaches its own cushion and a clean one
//   is never made to pay for it.
//
//   DUE FRAMES CATCH UP, BOUNDED. One frame per timer tick meant every
//   late tick (the process shares its loop with real work) slipped the
//   send rate behind real time for good. Here the drive asks "what is
//   due by NOW" and the kernel answers up to `catchup` frames per ask —
//   a stall becomes a small burst the far end's buffer absorbs. A stall
//   longer than the catch-up can carry is skipped rather than replayed
//   when nothing is queued: silence has no content to preserve, and the
//   timestamp advances over the skipped slots so the timeline stays
//   wall-aligned either way.
//
//   THE WATERMARK STAYS HONEST (I2): delivered milliseconds are counted
//   per item as its frames leave, and `cut` drops the queued tail and
//   answers what was actually paced — unchanged from the proven law.
//   Silence belongs to no item and accrues to nothing.
export type PacedFrame = {
    /** the utterance this frame carries — null for the line's own silence, which belongs to nobody and accrues to nothing */
    item: string | null;
    data: Uint8Array;
    /** RTP sequence number, 16-bit wrap */
    seq: number;
    /** RTP timestamp in samples at the kernel's rate, 32-bit wrap */
    ts: number;
    /** true on the FIRST frame of the line — the far end sets its playout point once, and a continuous stream never asks it to again */
    marker: boolean;
};

export class Pacer {
    #frameMs: number;
    #frameBytes: number;
    #frameSamples: number;
    #silence: Uint8Array;
    #reserveFrames: number;
    #reserveCeiling: number;
    #catchup: number;
    #chunks: Array<{ item: string; data: Uint8Array; at: number }> = [];
    #bytes = 0;
    #paced = new Map<string, number>(); // delivered ms per item — the watermark's source
    #seq = 0;
    #ts = 0;
    #due: number | null = null; // wall-clock ms the next frame is due; null = the clock has not started
    #marker = true; // the line's one marker, spent on its first frame
    #draining = false; // an utterance is flowing — the reserve gates its START, never its middle
    #short: number | null = null; // the instant a sub-frame remainder began waiting for the burst behind it

    constructor({
        rate = 48000,
        frameMs = 20,
        prebufferFrames = 3,
        catchup = 5,
        reserveCeiling = 6,
    }: { rate?: number; frameMs?: number; prebufferFrames?: number; catchup?: number; reserveCeiling?: number } = {}) {
        this.#frameMs = frameMs;
        this.#frameSamples = Math.round((rate * frameMs) / 1000);
        this.#frameBytes = this.#frameSamples * 2;
        this.#silence = new Uint8Array(this.#frameBytes); // PCM16 digital silence, minted once
        this.#reserveFrames = Math.max(1, prebufferFrames);
        this.#reserveCeiling = Math.max(this.#reserveFrames, reserveCeiling);
        this.#catchup = Math.max(1, catchup);
    }

    /** queue one PCM16 chunk of `item`; `now` is the arrival instant (the reserve's age base) */
    push(item: string, data: Uint8Array, now: number): void {
        if (data.byteLength === 0) return;
        this.#chunks.push({ item, data, at: now });
        this.#bytes += data.byteLength;
    }

    /** bytes still queued — the drive's idle test */
    get held(): number {
        return this.#bytes;
    }

    /** the cushion the line has taught itself, in frames — glass, and the law's own witness under test */
    get reserve(): number {
        return this.#reserveFrames;
    }

    /**
     * Every frame due by wall instant `now`, at most `catchup` per ask —
     * speech when speech is queued, the line's own silence when it is
     * not. The stream is continuous by construction: the timestamp
     * advances one frame per frame, forever, so a delivery gap can never
     * reach the far end dressed as a pause.
     */
    frames(now: number): PacedFrame[] {
        const out: PacedFrame[] = [];
        if (this.#due === null) this.#due = now; // the clock starts at the first ask — the line's own t0
        // THE CLOCK NEVER LAGS PAST WHAT ONE ASK CAN CARRY. A stall
        // longer than the catch-up window is a hole in TIME, not in the
        // signal: the timeline jumps over it — the timestamp advancing by
        // exactly the skipped span, so the wire stays wall-aligned — and
        // whatever is queued then plays from NOW. Emitting it against the
        // stale clock instead would hand the far end speech timestamped
        // into its own past, which it discards as late: the very lag that
        // time-compresses a voice into a robot. The jump is BEFORE the
        // send, always: an order this kernel got wrong once already.
        const window = this.#catchup * this.#frameMs;
        if (now - this.#due > window) {
            const skipped = Math.floor((now - this.#due - window) / this.#frameMs) + 1;
            this.#ts = (this.#ts + skipped * this.#frameSamples) >>> 0;
            this.#due += skipped * this.#frameMs;
        }
        while (this.#due <= now && out.length < this.#catchup) {
            out.push(this.#emit(this.#next(now)));
            this.#due += this.#frameMs;
        }
        return out;
    }

    // WHAT GOES IN THE NEXT SLOT — the kernel's one decision, and the
    // only place the queue's state is read.
    #next(now: number): { item: string | null; data: Uint8Array } {
        if (this.#bytes >= this.#frameBytes) {
            // mid-utterance frames never re-ask the reserve: it gates a
            // START, and re-arming it at every dip would stutter exactly
            // the speech it exists to protect
            if (this.#draining || this.#ready(now)) {
                this.#draining = true;
                this.#short = null;
                return this.#take();
            }
            return { item: null, data: this.#silence }; // the reserve is still filling — the line carries silence meanwhile
        }
        // THE STARVED LINE. Whatever the cause, this slot has no full
        // frame to carry and the wire still owes the far end a packet:
        // it carries silence. What differs is what happens to the
        // REMAINDER — a sub-frame tail waits for the burst behind it, so
        // a vendor's chunk boundary rejoins its own utterance seamlessly
        // instead of being padded mid-word; only a remainder that has
        // waited past the grace is a true tail, and goes out padded so
        // nothing is ever stranded or stitched into the next utterance.
        if (this.#bytes > 0) {
            this.#short ??= now;
            if (now - this.#short >= this.#frameMs * 2) {
                this.#short = null;
                this.#draining = false;
                return this.#drain();
            }
            return { item: null, data: this.#silence };
        }
        // a DRY queue mid-utterance is the underrun proper: the line
        // teaches its reserve one frame, so the next utterance starts
        // behind a deeper cushion and this stops happening (bounded — a
        // line cannot teach itself unbounded latency)
        this.#short = null;
        if (this.#draining) {
            this.#draining = false;
            if (this.#reserveFrames < this.#reserveCeiling) this.#reserveFrames += 1;
        }
        return { item: null, data: this.#silence };
    }

    // the head's gate: a standing reserve, or a head that has already
    // waited the reserve's own worth (a clip shorter than the cushion
    // still speaks — it never waits forever)
    #ready(now: number): boolean {
        return this.#bytes >= this.#reserveFrames * this.#frameBytes || now - this.#chunks[0]!.at >= this.#reserveFrames * this.#frameMs;
    }

    // stamp one frame's RTP coordinates and account its delivered ms —
    // the one exit every paced frame leaves through
    #emit(frame: { item: string | null; data: Uint8Array }): PacedFrame {
        if (frame.item !== null) this.#paced.set(frame.item, (this.#paced.get(frame.item) ?? 0) + this.#frameMs);
        this.#seq = (this.#seq + 1) & 0xffff;
        const paced = { item: frame.item, data: frame.data, seq: this.#seq, ts: this.#ts, marker: this.#marker };
        this.#marker = false;
        this.#ts = (this.#ts + this.#frameSamples) >>> 0;
        return paced;
    }

    // one FULL frame off the front (the queue holds at least one),
    // spanning chunk boundaries; attribution is the head byte's item —
    // 20 ms granularity, the watermark's honest resolution on a paced wire
    #take(): { item: string; data: Uint8Array } {
        const head = this.#chunks[0]!;
        const item = head.item;
        if (head.data.byteLength >= this.#frameBytes) {
            const data = head.data.subarray(0, this.#frameBytes);
            if (head.data.byteLength === this.#frameBytes) this.#chunks.shift();
            else this.#chunks[0] = { item, data: head.data.subarray(this.#frameBytes), at: head.at };
            this.#bytes -= this.#frameBytes;
            return { item, data };
        }
        const data = new Uint8Array(this.#frameBytes);
        let off = 0;
        while (off < this.#frameBytes) {
            const chunk = this.#chunks[0]!;
            const need = this.#frameBytes - off;
            if (chunk.data.byteLength <= need) {
                data.set(chunk.data, off);
                off += chunk.data.byteLength;
                this.#chunks.shift();
            } else {
                data.set(chunk.data.subarray(0, need), off);
                this.#chunks[0] = { item: chunk.item, data: chunk.data.subarray(need), at: chunk.at };
                off += need;
            }
        }
        this.#bytes -= this.#frameBytes;
        return { item, data };
    }

    // the whole sub-frame remainder, silence-padded to one frame — an
    // utterance's closing frame
    #drain(): { item: string; data: Uint8Array } {
        const item = this.#chunks[0]!.item;
        const data = new Uint8Array(this.#frameBytes); // zero-filled — the silent pad is free
        let off = 0;
        while (this.#chunks.length > 0) {
            const chunk = this.#chunks[0]!;
            data.set(chunk.data.subarray(0, Math.min(chunk.data.byteLength, this.#frameBytes - off)), off);
            off += chunk.data.byteLength;
            this.#chunks.shift();
        }
        this.#bytes = 0;
        return { item, data };
    }

    /** barge-in: the item's queued tail dies NOW; what was paced is the delivered watermark, and it stops accruing */
    cut(item: string): number {
        this.#chunks = this.#chunks.filter(chunk => {
            if (chunk.item !== item) return true;
            this.#bytes -= chunk.data.byteLength;
            return false;
        });
        if (this.#bytes === 0) {
            // the cut emptied the line — the next utterance earns its
            // reserve afresh, and a barge-in is NOT an underrun (it must
            // never teach the cushion to grow)
            this.#draining = false;
            this.#short = null;
        }
        return Math.round(this.#paced.get(item) ?? 0);
    }
}
