export type Admission = (resource: Pick<Semaphore, 'ready' | 'tryAcquire'>, signal: AbortSignal) => Promise<() => void>

// A counting semaphore admitted in arrival order. A waiter leaves with a
// permit or, without one, when its signal aborts. A released permit passes
// directly to the earliest waiter, so a later arrival cannot overtake it.
// Waiting has no timeout of its own: holders bound their own use.
export class Semaphore {
  readonly #permits: number
  readonly #waiting = new Set<() => void>()
  #next = this.#waiting.values()
  readonly #ready = new Set<() => void>()
  readonly #aborts = new WeakMap<AbortSignal, {callbacks: Set<() => void>; abort(): void}>()
  #used = 0

  constructor(permits: number) {
    if (permits !== Infinity && (!Number.isSafeInteger(permits) || permits < 1)) throw new Error('Invalid semaphore permits')
    this.#permits = permits
  }

  get used(): number { return this.#used }

  acquire(signal: AbortSignal, admit?: Admission): Promise<() => void> {
    if (admit) return admit(this, signal)
    if (signal.aborted) return Promise.reject(signal.reason)
    const permit = this.tryAcquire()
    if (permit) return Promise.resolve(permit)
    return new Promise((resolve, reject) => {
      const admit = () => {unsubscribe(); resolve(this.occupy())}
      const unsubscribe = this.#onAbort(signal, () => {
        this.#waiting.delete(admit)
        if (!this.#waiting.size) this.#next = this.#waiting.values()
        reject(signal.reason)
      })
      this.#waiting.add(admit)
    })
  }

  tryAcquire(): (() => void) | undefined {
    return !this.#waiting.size && this.#used < this.#permits ? this.occupy() : undefined
  }

  // Readiness is a hint, never a reserved permit. An execution scheduler can
  // claim this resource and its own capacity together without holding either
  // while waiting for the other. Direct FIFO acquisitions retain precedence.
  ready(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(signal.reason)
    if (!this.#waiting.size && this.#used < this.#permits) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const available = () => {unsubscribe(); this.#ready.delete(available); resolve()}
      const unsubscribe = this.#onAbort(signal, () => {this.#ready.delete(available); reject(signal.reason)})
      this.#ready.add(available)
    })
  }

  // Count a use that already exists, even beyond the bound; later arrivals
  // wait until enough uses end.
  occupy(): () => void {
    this.#used++
    let held = true
    return () => {
      if (!held) return
      held = false
      this.#used--
      while (this.#waiting.size && this.#used < this.#permits) {
        const next = this.#next.next().value!
        this.#waiting.delete(next)
        next()
      }
      if (!this.#waiting.size) {
        this.#next = this.#waiting.values()
        if (this.#used < this.#permits) for (const available of this.#ready) available()
      }
    }
  }

  // EventTarget searches its listeners for duplicates at each registration.
  // One listener per lifetime keeps enqueuing a shared burst linear.
  #onAbort(signal: AbortSignal, cancel: () => void): () => void {
    let group = this.#aborts.get(signal)
    if (!group) {
      const callbacks = new Set<() => void>()
      group = {callbacks, abort: () => {
        this.#aborts.delete(signal)
        for (const callback of callbacks) callback()
        callbacks.clear()
      }}
      this.#aborts.set(signal, group)
      signal.addEventListener('abort', group.abort, {once: true})
    }
    group.callbacks.add(cancel)
    return () => {
      group.callbacks.delete(cancel)
      if (!group.callbacks.size) {
        signal.removeEventListener('abort', group.abort)
        this.#aborts.delete(signal)
      }
    }
  }
}
