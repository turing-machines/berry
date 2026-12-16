// Owns only the evaluator's polling timer. Values and accounting remain with the
// observed runtime resource. A failed read never advances its success timestamp.
export class Observation {
  #timer: ReturnType<typeof setTimeout> | undefined
  #pending: Promise<void> = Promise.resolve()
  #stopped = false
  readonly #read: () => Promise<void>
  readonly #error: (error: unknown) => void
  readonly #interval: number
  constructor(read: () => Promise<void>, error: (error: unknown) => void, interval = 1000) {
    this.#read = read; this.#error = error; this.#interval = interval
  }
  async start() {await this.#poll()}
  #poll(): Promise<void> {
    this.#pending = (async () => {
      try {await this.#read()} catch (error) {this.#error(error)}
      finally {
        if (!this.#stopped) {
          this.#timer = setTimeout(() => {void this.#poll()}, this.#interval)
          this.#timer.unref()
        }
      }
    })()
    return this.#pending
  }
  async close() {this.#stopped = true; clearTimeout(this.#timer); await this.#pending}
}
