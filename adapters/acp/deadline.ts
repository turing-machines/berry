import type {ACPTimeouts} from './configuration.ts'

// One opened ACP use. Setup is one cumulative allowance. Native work is bounded
// by inactivity: every native observation proves the agent alive and renews it,
// so an agent that keeps reporting is never cut by a wall budget. Being alive
// is not progress: whether work advances is the runtime's to observe from what
// it records (progressRemaining in runtime/control/execution.ts). Each human
// question has its own allowance; expiry closes only that question while the
// agent clock waits.
// The process wall deadline and the caller's deadline still bound the whole use.
export class ACPDeadline {
  readonly #allowance: Record<keyof ACPTimeouts, number>
  readonly #now: () => number
  readonly #end = new AbortController()
  #setup: number
  #phase: 'setup' | 'work' | 'human' = 'setup'
  #at: number
  #timer: ReturnType<typeof setTimeout> | undefined
  #closed = false
  constructor(seconds: ACPTimeouts, now: () => number) {
    this.#allowance = {setup: seconds.setup * 1000, work: seconds.work * 1000, human: seconds.human * 1000}
    if (Object.values(this.#allowance).some(value => !Number.isFinite(value) || value <= 0)) throw new Error('ACP phase budgets must be finite and positive')
    this.#setup = this.#allowance.setup
    this.#now = now; this.#at = now()
    this.#arm(this.#setup)
  }
  get signal(): AbortSignal {return this.#end.signal}
  // Setup resumes its remaining allowance; work starts a fresh window.
  enter(phase: 'setup' | 'work'): void {
    if (this.#closed || this.#end.signal.aborted || !this.#charge()) return
    this.#phase = phase
    this.#arm(phase === 'setup' ? this.#setup : this.#allowance.work)
  }
  // A native observation proves the agent is alive and renews its window.
  alive(): void {
    if (this.#closed || this.#end.signal.aborted || this.#phase !== 'work') return
    this.#at = this.#now()
    this.#arm(this.#allowance.work)
  }
  // The returned signal ends this question alone. The caller returns to its
  // phase with enter() after the answer, expiry or withdrawal.
  question(): AbortSignal {
    const question = new AbortController()
    if (this.#closed || this.#end.signal.aborted || !this.#charge()) {question.abort(new Error('ACP use ended')); return question.signal}
    this.#phase = 'human'
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => question.abort(new Error('ACP question allowance expired')), this.#allowance.human)
    this.#timer.unref()
    return question.signal
  }
  #charge(): boolean {
    const now = this.#now(), elapsed = now - this.#at
    if (!Number.isFinite(elapsed) || elapsed < 0) {this.#end.abort(new Error('ACP monotonic clock is unavailable')); return false}
    if (this.#phase === 'setup') this.#setup -= elapsed
    this.#at = now
    if (this.#phase === 'setup' && this.#setup <= 0) {this.#expire(); return false}
    return true
  }
  #arm(milliseconds: number): void {
    clearTimeout(this.#timer)
    if (milliseconds <= 0) {this.#expire(); return}
    this.#timer = setTimeout(() => this.#expire(), milliseconds)
    this.#timer.unref()
  }
  #expire(): void {
    if (this.#closed) return
    this.#end.abort(new Error(this.#phase === 'work' ? 'ACP work went silent beyond its allowance' : 'ACP setup allowance expired'))
  }
  close(): void {this.#closed = true; clearTimeout(this.#timer)}
}
