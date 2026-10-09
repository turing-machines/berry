import type {ACPTimeouts} from './configuration.ts'

// One opened ACP use owns these remaining phase budgets. Switching questions
// cannot renew a budget; the Computer also keeps the fixed total wall deadline.
export class ACPDeadline {
  readonly #remaining: Record<keyof ACPTimeouts, number>
  readonly #now: () => number
  readonly #end = new AbortController()
  #phase: keyof ACPTimeouts = 'setup'
  #at: number
  #timer: ReturnType<typeof setTimeout> | undefined
  #closed = false
  constructor(seconds: ACPTimeouts, now: () => number) {
    this.#remaining = {setup: seconds.setup * 1000, work: seconds.work * 1000, human: seconds.human * 1000}
    if (Object.values(this.#remaining).some(value => !Number.isFinite(value) || value <= 0)) throw new Error('ACP phase budgets must be finite and positive')
    this.#now = now; this.#at = now()
    this.enter('setup')
  }
  get signal(): AbortSignal {return this.#end.signal}
  enter(phase: keyof ACPTimeouts): void {
    if (this.#closed || this.#end.signal.aborted) return
    clearTimeout(this.#timer)
    const now = this.#now(), elapsed = now - this.#at
    if (!Number.isFinite(elapsed) || elapsed < 0) {this.#end.abort(new Error('ACP monotonic clock is unavailable')); return}
    this.#remaining[this.#phase] -= elapsed
    if (this.#remaining[this.#phase] <= 0) {this.#expire(); return}
    this.#phase = phase; this.#at = now
    if (this.#remaining[phase] <= 0) {this.#expire(); return}
    this.#timer = setTimeout(() => this.#expire(), this.#remaining[phase])
    this.#timer.unref()
  }
  #expire(): void {if (!this.#closed) this.#end.abort(new Error('ACP ' + this.#phase + ' allowance expired'))}
  close(): void {this.#closed = true; clearTimeout(this.#timer)}
}
