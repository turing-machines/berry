/** A bounded PCM16 ring and a continuous 20 ms playout clock. Opus owns DSP. */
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

  next(now: number): Readonly<{ data: Uint8Array; sequence: number; timestamp: number }> | undefined {
    this.#due ??= now
    if (now < this.#due) return undefined
    // Missed wall time advances RTP time, never a burst of accelerated speech.
    const slots = Math.floor((now - this.#due) / 20) + 1
    this.#due += slots * 20
    this.#timestamp = (this.#timestamp + (slots - 1) * 960) >>> 0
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
    }
    const frame = { data, sequence: this.#sequence, timestamp: this.#timestamp }
    this.#sequence = (this.#sequence + 1) & 0xffff
    this.#timestamp = (this.#timestamp + 960) >>> 0
    return frame
  }

  cut(): void { this.#size = 0; this.#head = 0; this.#playing = false }
}
