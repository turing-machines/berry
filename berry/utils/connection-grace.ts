/** A transient transport loss has one non-extending deadline; recovery cancels it. */
export class ConnectionGrace {
  readonly #fail: () => void
  readonly #delay: number
  #timer: ReturnType<typeof setTimeout> | undefined
  #closed = false
  constructor(fail: () => void, delay = 10_000) {
    if (!Number.isSafeInteger(delay) || delay < 1 || delay > 60_000) throw new Error("invalid connection grace")
    this.#fail = fail
    this.#delay = delay
  }
  observe(state: string): void {
    if (this.#closed) return
    if (state === "connected") { clearTimeout(this.#timer); this.#timer = undefined }
    else if (state === "failed" || state === "closed") this.#expire()
    else if (state === "disconnected" && this.#timer === undefined) this.#timer = setTimeout(() => this.#expire(), this.#delay)
  }
  close(): void { this.#closed = true; clearTimeout(this.#timer); this.#timer = undefined }
  #expire(): void { if (this.#closed) return; this.close(); this.#fail() }
}
