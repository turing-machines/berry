/** The native connection owns unfinished vendor work after a UI timeout; a late callback still reconciles normally. */
export async function storeResult<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try { return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("The store is taking longer than expected. Use Restore purchases before trying to buy again.")), 45000) })]) }
  finally { clearTimeout(timer) }
}
/** A repeated store callback shares verification. A transaction finishes only after Cloud accepts it. */
export class StorePurchaseFlow<Purchase> {
  readonly #pending = new Map<string, Promise<void>>()
  readonly #verify: (reference: string) => Promise<void>
  readonly #finish: ((purchase: Purchase) => Promise<void>) | undefined
  readonly #current: () => boolean
  constructor(verify: (reference: string) => Promise<void>, finish: ((purchase: Purchase) => Promise<void>) | undefined, current: () => boolean) {
    this.#verify = verify; this.#finish = finish; this.#current = current
  }
  accept(reference: string, purchase: Purchase): Promise<void> {
    const existing = this.#pending.get(reference)
    if (existing) return existing
    const result = (async () => {
      if (!this.#current()) throw new Error("Sign in again to restore this purchase.")
      await this.#verify(reference)
      if (!this.#current()) throw new Error("Sign in again to finish restoring this purchase.")
      if (this.#finish) await storeResult(this.#finish(purchase))
    })().finally(() => this.#pending.delete(reference))
    this.#pending.set(reference, result)
    return result
  }
}
