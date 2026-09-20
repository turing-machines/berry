import type { MediaSession, MediaSessionOptions } from "../world/media-session.ts"

export type MediaSessionLifecycle = Readonly<{ released(): void }>

/** The one law every owner of media sessions shares: at most one session at a time, opened only where the
 * composition offers it and within its duration, held from its start until it ends, closed with the composition,
 * What a session is, a call or a recording, is the
 * subclass's. */
export abstract class MediaSessions<S extends MediaSession, O extends MediaSessionOptions> {
  #active: S | undefined
  #starting: Promise<S> | undefined
  readonly #listeners = new Set<() => void>()

  /** Whether this composition can open one at all. */
  abstract get offered(): boolean
  /** Why one cannot be opened here. */
  protected abstract readonly refusal: string
  protected abstract readonly noun: string
  protected abstract readonly maxDurationMs: number
  protected abstract readonly durationWords: string
  /** Open one: the subclass's own session, which speaks to its owner through the lifecycle when it ends. */
  protected abstract open(options: O, lifecycle: MediaSessionLifecycle): Promise<S>

  get active(): boolean { return this.#active !== undefined || this.#starting !== undefined }
  protected get current(): S | undefined { return this.#active }
  protected get starting(): Promise<S> | undefined { return this.#starting }

  async start(options: O): Promise<S> {
    if (!this.offered) throw new Error(this.refusal)
    if (this.active) throw new Error(`a ${this.noun} is already active`)
    const duration = options.maxDurationMs
    if (duration !== undefined && (!Number.isSafeInteger(duration) || duration < 1 || duration > this.maxDurationMs)) throw new Error(this.durationWords)
    const lifecycle: MediaSessionLifecycle = {
      released: () => { void result.then(session => { if (this.#active === session) this.#active = undefined }, () => undefined) },
    }
    const result = this.open(options, lifecycle)
    this.#starting = result
    try {
      const session = await result
      this.#active = session
      for (const changed of this.#listeners) changed()
      return session
    } finally { this.#starting = undefined }
  }

  /** A routine may request a media resource before its client attaches it. */
  protected attached(accept: (session: S) => boolean, signal?: AbortSignal): Promise<S> {
    signal?.throwIfAborted()
    if (this.#active !== undefined && accept(this.#active)) return Promise.resolve(this.#active)
    return new Promise((resolve, reject) => {
      const finish = (error?: unknown, session?: S): void => {
        clearTimeout(timer)
        this.#listeners.delete(check)
        signal?.removeEventListener("abort", aborted)
        if (session !== undefined) resolve(session); else reject(error)
      }
      const check = (): void => { if (this.#active !== undefined && accept(this.#active)) finish(undefined, this.#active) }
      const aborted = (): void => finish(signal!.reason)
      const timer = setTimeout(() => finish(new Error("media client did not attach within 60 seconds")), 60_000)
      timer.unref()
      this.#listeners.add(check)
      signal?.addEventListener("abort", aborted, { once: true })
      if (signal?.aborted) aborted(); else check()
    })
  }

  async shutdown(): Promise<void> {
    await this.#starting?.catch(() => undefined)
    await this.#active?.close()
  }
}
