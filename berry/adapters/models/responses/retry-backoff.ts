/** Exponential transport backoff with jitter. Retry-After is a server minimum,
 * not a reason to exceed the caller's remaining retry budget. */
export class RetryBackoff {
  readonly #random: () => number
  readonly #now: () => number
  constructor(random: () => number = Math.random, now: () => number = Date.now) { this.#random = random; this.#now = now }

  delay(attempt: number, headers?: Headers): number {
    if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error("invalid retry attempt")
    const ceiling = Math.min(500 * 2 ** Math.min(attempt - 1, 16), 30000)
    const exponential = Math.round(ceiling * (.8 + .2 * this.#random()))
    const hint = headers?.get("retry-after")?.trim()
    if (!hint) return exponential
    const seconds = /^\d+(?:\.\d+)?$/.test(hint) ? Number(hint) * 1000 : Date.parse(hint) - this.#now()
    return Number.isFinite(seconds) && seconds >= 0 ? Math.max(exponential, Math.ceil(seconds)) : exponential
  }
}
