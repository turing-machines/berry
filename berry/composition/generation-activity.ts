import type { GenerationProgress } from "../model.ts"

/** A session's generation as the people watching read it: what it is making, or that it has ended. */
export type SessionProgress = Readonly<{ session: string; at: string } & (GenerationProgress | { done: true })>

/** What each session's generation is making right now, for the people watching: the note before its calls and each
 * call the stream has named, by its tool, while its argument comes. Disposable and never the record: a projection over
 * the model's stream that no run depends on. A call that appears, or the note, is told at once; the growth of the same
 * thing is told at most once in `everyMs`, since a stream brings a delta many times a second and a watcher wants a
 * number that moves, not every step of it. A listener's fault is its own. */
export class GenerationActivity {
  readonly #now: () => number
  readonly #everyMs: number
  readonly #listeners = new Set<(progress: SessionProgress) => void>()
  readonly #current = new Map<string, { at: string; progress: GenerationProgress; toldAt: number }>()

  constructor(now: () => number, everyMs = 500) { this.#now = now; this.#everyMs = everyMs }

  report(session: string, at: string, progress: GenerationProgress): void {
    const held = this.#current.get(session), now = this.#now()
    const appeared = held === undefined || held.at !== at || held.progress.calls.length !== progress.calls.length || (held.progress.text === undefined) !== (progress.text === undefined)
    if (!appeared && now - held.toldAt < this.#everyMs) { held.progress = progress; return }
    this.#current.set(session, { at, progress, toldAt: now })
    this.#tell({ session, at, ...progress })
  }

  /** The generation ended, however it ended: nothing is being made on that session now. */
  done(session: string): void {
    const held = this.#current.get(session)
    if (held && this.#current.delete(session)) this.#tell({ session, at: held.at, done: true })
  }

  /** What stands now, for a watcher that arrives in the middle of a generation. */
  current(): readonly SessionProgress[] { return [...this.#current].map(([session, held]) => ({ session, at: held.at, ...held.progress })) }

  subscribe(listener: (progress: SessionProgress) => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  #tell(progress: SessionProgress): void {
    for (const listener of this.#listeners) { try { listener(progress) } catch { /* A watcher's failure is its own. */ } }
  }
}
