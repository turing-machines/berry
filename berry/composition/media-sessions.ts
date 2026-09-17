import type { Address } from "../memory/address.ts"
import type { MediaSession, MediaSessionOptions } from "../world/media-session.ts"

/** What a session leaves when it ends with words in it: the fixed source its summary names, the exact link target
 * the summary opens with (`recording:` or `session:` and the reference, copied and never composed), what was said
 * as lines, when it began, and whatever else the summary names. */
export type SessionEnding = Readonly<{ source: Address; link: string; transcript: readonly string[]; began?: string; named?: Readonly<Record<string, string>> }>
/** The summary a kind of session asks for when it ends: launched on the ending as a session of the routine's own. */
export type SummaryRequest = (ending: SessionEnding) => Promise<void>
/** The two words a bound session says to its owner: the resource is free, and what the session left. */
export type MediaSessionLifecycle = Readonly<{ released(): void; ended(ending: SessionEnding): void }>

/** The one law every owner of media sessions shares: at most one session at a time, opened only where the
 * composition offers it and within its duration, held from its start until it ends, closed with the composition,
 * and followed by its summary when it ends with words in it. What a session is, a call or a recording, is the
 * subclass's. */
export abstract class MediaSessions<S extends MediaSession, O extends MediaSessionOptions> {
  #active: S | undefined
  #starting: Promise<S> | undefined
  readonly #summarize: SummaryRequest | undefined

  protected constructor(summarize?: SummaryRequest) { this.#summarize = summarize }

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
      // A session that ends with words in it is followed by its summary, a session of the routine's own whose words
      // come back to the parent line; one that ends with nothing said is followed by nothing.
      ended: ending => { if (ending.transcript.length > 0 && this.#summarize !== undefined) void this.#summarize(ending).catch(() => undefined) },
    }
    const result = this.open(options, lifecycle)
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
