import type { MediaSession, MediaSessionOptions } from "../world/media-session.ts"

/** The one law every owner of media sessions shares: at most one session at a time, opened only where the
 * composition offers it and within its duration, held from its start until it ends, and closed with the
 * composition. What a session is, a call or a recording, is the subclass's. */
export abstract class MediaSessions<S extends MediaSession, O extends MediaSessionOptions> {
  #active: S | undefined
  #starting: Promise<S> | undefined

  /** Whether this composition can open one at all. */
  abstract get offered(): boolean
  /** Why one cannot be opened here. */
  protected abstract readonly refusal: string
  protected abstract readonly noun: string
  protected abstract readonly maxDurationMs: number
  protected abstract readonly durationWords: string
  /** Open one: the subclass's own session, which calls `released` when it ends on its own. */
  protected abstract open(options: O, released: () => void): Promise<S>

  get active(): boolean { return this.#active !== undefined || this.#starting !== undefined }
  protected get current(): S | undefined { return this.#active }
  protected get starting(): Promise<S> | undefined { return this.#starting }

  async start(options: O): Promise<S> {
    if (!this.offered) throw new Error(this.refusal)
    if (this.active) throw new Error(`a ${this.noun} is already active`)
    const duration = options.maxDurationMs
    if (duration !== undefined && (!Number.isSafeInteger(duration) || duration < 1 || duration > this.maxDurationMs)) throw new Error(this.durationWords)
    const result = this.open(options, () => { void result.then(session => { if (this.#active === session) this.#active = undefined }, () => undefined) })
    this.#starting = result
    try {
      const session = await result
      this.#active = session
      return session
    } finally { this.#starting = undefined }
  }

  async shutdown(): Promise<void> {
    await this.#starting?.catch(() => undefined)
    await this.#active?.close()
  }
}
