/** A late tick sends every frame that fell due within this bound, in step; a stall past it skips the RTP time it lost. */
export const CATCHUP_MS = 200

export type PacerStats = Readonly<{
  /** Frames of speech sent, frames of silence sent, and silence sent while speech was queued but short of a frame. */
  frames: number; silence: number; underruns: number
  /** Frames sent 20 ms or more after they fell due, the worst lateness seen, and the 20 ms slots a long stall skipped. */
  late: number; maxLateMs: number; skipped: number
  cuts: number
}>

/** A bounded PCM16 ring and a continuous 20 ms playout clock. Opus owns DSP.
 * The clock is the audio's own: a frame falls due every 20 ms, and a tick that comes late finds every frame that
 * fell due since, so a stalled event loop costs the listener jitter the receiver's buffer absorbs, never a hole in
 * the stream it must conceal (desktop 2026-09-15: speech came back watery and reverberant, the sound of concealed
 * loss, on a quiet network; the clock skipped RTP time on every late tick and left the frame behind it). Only a
 * stall past the catch-up bound skips time, so a long pause never returns as a burst the receiver must squeeze. */
export class PcmPacer {
  readonly frameSamples: number
  readonly #frameBytes: number
  readonly #buffer: Uint8Array
  readonly #silence: Uint8Array
  #head = 0
  #size = 0
  #firstAt = 0
  #lastAt = 0
  #playing = false
  #due: number | undefined
  #timestamp = 0
  #sequence = 0
  #frames = 0
  #silent = 0
  #underruns = 0
  #late = 0
  #maxLate = 0
  #skipped = 0
  #cuts = 0

  constructor(rate: number, seconds = 30) {
    if (!Number.isSafeInteger(rate) || rate < 8000 || rate > 48000 || rate % 50 !== 0) throw new Error("unsupported PCM frame rate")
    if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 30) throw new Error("PCM queue must hold between 1 and 30 seconds")
    this.frameSamples = rate / 50
    this.#frameBytes = this.frameSamples * 2
    this.#buffer = new Uint8Array(rate * 2 * seconds)
    this.#silence = new Uint8Array(this.#frameBytes)
  }

  get held(): number { return this.#size }

  push(data: Uint8Array, now: number): void {
    if (data.byteLength % 2) throw new Error("PCM16 requires complete samples")
    if (data.byteLength > this.#buffer.byteLength - this.#size) throw new Error("audio playback queue exceeded")
    if (!data.byteLength) return
    if (this.#size === 0) this.#firstAt = now
    this.#lastAt = now
    const tail = (this.#head + this.#size) % this.#buffer.byteLength
    const first = Math.min(data.byteLength, this.#buffer.byteLength - tail)
    this.#buffer.set(data.subarray(0, first), tail)
    this.#buffer.set(data.subarray(first), 0)
    this.#size += data.byteLength
  }

  /** The next frame due at `now`, or nothing; asked again until nothing, a late tick sends what fell due meanwhile. */
  next(now: number): Readonly<{ data: Uint8Array; sequence: number; timestamp: number }> | undefined {
    this.#due ??= now
    if (now < this.#due) return undefined
    const behind = now - this.#due
    if (behind >= 20) { this.#late += 1; this.#maxLate = Math.max(this.#maxLate, behind) }
    if (behind > CATCHUP_MS) {
      // Time lost past the bound is skipped, not sent: what remains behind is at most the bound, sent in step.
      const slots = Math.ceil((behind - CATCHUP_MS) / 20)
      this.#due += slots * 20
      this.#timestamp = (this.#timestamp + slots * 960) >>> 0
      this.#skipped += slots
    }
    this.#due += 20
    let data = this.#silence
    if (this.#size > 0 && (this.#playing || this.#size >= this.#frameBytes * 3 || now - this.#firstAt >= 60)
      && (this.#size >= this.#frameBytes || now - this.#lastAt >= 40)) {
      data = new Uint8Array(this.#frameBytes)
      const count = Math.min(this.#size, data.byteLength)
      const first = Math.min(count, this.#buffer.byteLength - this.#head)
      data.set(this.#buffer.subarray(this.#head, this.#head + first))
      data.set(this.#buffer.subarray(0, count - first), first)
      this.#head = (this.#head + count) % this.#buffer.byteLength
      this.#size -= count
      this.#playing = this.#size > 0
      this.#frames += 1
    } else {
      this.#silent += 1
      if (this.#playing) this.#underruns += 1
    }
    const frame = { data, sequence: this.#sequence, timestamp: this.#timestamp }
    this.#sequence = (this.#sequence + 1) & 0xffff
    this.#timestamp = (this.#timestamp + 960) >>> 0
    return frame
  }

  cut(): void { this.#size = 0; this.#head = 0; this.#playing = false; this.#cuts += 1 }

  stats(): PacerStats {
    return { frames: this.#frames, silence: this.#silent, underruns: this.#underruns, late: this.#late, maxLateMs: Math.round(this.#maxLate), skipped: this.#skipped, cuts: this.#cuts }
  }
}
