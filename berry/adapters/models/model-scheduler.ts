import type { Context, Generation, Model, GenerationOptions } from "../../model.ts"
import type { Logger } from "../../utils/log.ts"

/** One factory owns admission to its provider pool, including queued cancellation. */
export class ModelScheduler {
  readonly #limit: number
  readonly #log: Logger | undefined
  #active = 0
  readonly #waiting = new Set<() => void>()

  constructor(limit: number, log?: Logger) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("model concurrency must be a positive integer")
    this.#limit = limit
    this.#log = log
  }

  async generate(model: Model, context: Context, signal?: AbortSignal, options?: GenerationOptions): Promise<Generation> {
    signal?.throwIfAborted()
    const started = performance.now()
    const log = this.#log?.with({ request: context.request, turn: context.messages.length })
    await new Promise<void>((resolve, reject) => {
      const grant = () => {
        signal?.removeEventListener("abort", abort)
        this.#active += 1
        log?.debug("model.queue.admit", { active: this.#active, waiting: this.#waiting.size, waitMs: performance.now() - started })
        resolve()
      }
      const abort = () => {
        this.#waiting.delete(grant)
        log?.debug("model.queue.cancelled", { active: this.#active, waiting: this.#waiting.size, waitMs: performance.now() - started })
        reject(signal?.reason)
      }
      if (this.#active < this.#limit) grant()
      else {
        this.#waiting.add(grant)
        log?.debug("model.queue.wait", { active: this.#active, waiting: this.#waiting.size })
        signal?.addEventListener("abort", abort, { once: true })
      }
    })
    try {
      signal?.throwIfAborted()
      return await model.generate(context, signal, options)
    } finally {
      this.#active -= 1
      const next = this.#waiting.values().next().value
      if (next !== undefined) {
        this.#waiting.delete(next)
        next()
      }
    }
  }
}
