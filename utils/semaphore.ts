// A counting semaphore admitted in arrival order. A waiter leaves with a
// permit or, without one, when its signal aborts. A released permit passes
// directly to the earliest waiter, so a later arrival cannot overtake it.
// Waiting has no timeout of its own: holders bound their own use.
export class Semaphore {
  readonly #permits: number
  readonly #waiting: (() => void)[] = []
  #used = 0

  constructor(permits: number) {
    if (!Number.isSafeInteger(permits) || permits < 1) throw new Error('Invalid semaphore permits')
    this.#permits = permits
  }

  get used(): number { return this.#used }

  acquire(signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) return Promise.reject(signal.reason)
    if (!this.#waiting.length && this.#used < this.#permits) return Promise.resolve(this.occupy())
    return new Promise((resolve, reject) => {
      const admit = () => { signal.removeEventListener('abort', cancel); resolve(this.occupy()) }
      const cancel = () => {
        const index = this.#waiting.indexOf(admit)
        if (index >= 0) this.#waiting.splice(index, 1)
        reject(signal.reason)
      }
      this.#waiting.push(admit)
      signal.addEventListener('abort', cancel, { once: true })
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
      while (this.#waiting.length && this.#used < this.#permits) this.#waiting.shift()!()
    }
  }
}
