/**
 * A deadline that measures SILENCE, not duration.
 *
 * `AbortSignal.timeout(ms)` created once before a request is a whole-call
 * deadline: it fires while the provider is streaming perfectly well, so a
 * long healthy generation dies for being long. A live tape paid for the
 * difference — a card spec that took over the wall never landed, and the
 * step read as a provider failure.
 *
 * Every arriving chunk refreshes the wait. Nothing bounds a generation
 * that keeps producing: output is work, and only silence is a fault.
 */
export class StallGuard {
  private readonly controller = new AbortController()
  private readonly ms: number
  private timer: ReturnType<typeof setTimeout> | undefined
  private fired = false

  constructor(ms: number) {
    this.ms = ms
    this.refresh()
  }

  /** The signal that trips after `ms` of silence. */
  get signal(): AbortSignal {
    return this.controller.signal
  }

  /** True only when THIS guard tripped: an outer abort is not a stall, and
   * the two must never be reported as one. */
  get stalled(): boolean {
    return this.fired
  }

  /** A byte arrived: the wait starts over. */
  refresh(): void {
    if (this.fired) return
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.fired = true
      this.controller.abort()
    }, this.ms)
    this.timer.unref?.()
  }

  /** The call ended, one way or another; the timer never outlives it. */
  dispose(): void {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
  }
}
