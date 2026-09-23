import type { AccountProfileSource } from "../world/account-profile.ts"
import type { Understanding } from "../world/understanding.ts"
import type { Logger } from "../utils/log.ts"

/** Refresh one authoritative value, independently of generations. Failure keeps the last committed profile;
 * shutdown cancels both the request and its next refresh. Equal reads publish nothing. */
export class AccountProfileSync {
  readonly #abort = new AbortController()
  #timer: ReturnType<typeof setTimeout> | undefined
  #running: Promise<void> | undefined
  readonly #source: AccountProfileSource
  readonly #understanding: Understanding
  readonly #logger: Logger | undefined
  readonly #intervalMs: number
  readonly #timeoutMs: number
  constructor(source: AccountProfileSource, understanding: Understanding, logger?: Logger, intervalMs = 30_000, timeoutMs = 5000) {
    for (const value of [intervalMs, timeoutMs]) if (!Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647) throw new Error("invalid account profile refresh bound")
    this.#source = source
    this.#understanding = understanding
    this.#logger = logger
    this.#intervalMs = intervalMs
    this.#timeoutMs = timeoutMs
  }

  start(): Promise<void> {
    if (this.#abort.signal.aborted) return Promise.resolve()
    if (this.#running) return this.#running
    clearTimeout(this.#timer)
    const signal = AbortSignal.any([this.#abort.signal, AbortSignal.timeout(this.#timeoutMs)])
    this.#running = Promise.resolve().then(async () => {
      try {
        const profile = await this.#source.read(signal)
        signal.throwIfAborted()
        await this.#understanding.syncAccount(profile, signal)
      } catch {
        if (!this.#abort.signal.aborted) this.#logger?.warn("account.profile.unavailable", {})
      } finally {
        this.#running = undefined
        if (!this.#abort.signal.aborted) {
          this.#timer = setTimeout(() => { void this.start() }, this.#intervalMs)
          this.#timer.unref()
        }
      }
    })
    return this.#running
  }

  async close(): Promise<void> {
    this.#abort.abort()
    clearTimeout(this.#timer)
    await this.#running
  }
}
