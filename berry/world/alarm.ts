import type { Content } from "../memory/block.ts"

export type AlarmOptions = Readonly<{
  /** The task's whole wall-clock budget, in milliseconds. */
  budgetMs: number
  /** The staged door of the world: wakes an idle machine, lands behind the
   * pass in flight. */
  deliver: (content: Content) => void
}>

/** The mortality organ (Atlas interrupt canon: the clock line is serviced at
 * the instruction boundary). Armed once with the task budget, it speaks two
 * monitor words: the half-time bearing and the convergence call near the end.
 * The processor stays timeless — each word reaches it as an ordinary input
 * with the world's stamp. */
export class Alarm {
  readonly #budgetMs: number
  readonly #deliver: (content: Content) => void
  readonly #timers: NodeJS.Timeout[] = []
  #armed = false

  constructor(options: AlarmOptions) {
    if (!Number.isFinite(options.budgetMs) || options.budgetMs <= 0) throw new Error("budgetMs must be a positive number")
    this.#budgetMs = options.budgetMs
    this.#deliver = options.deliver
  }

  /** The convergence margin: enough to write deliverables, never the whole task. */
  static margin(budgetMs: number): number {
    return Math.min(Math.max(60_000, budgetMs * 0.15), budgetMs / 2)
  }

  arm(): void {
    if (this.#armed) throw new Error("the alarm is already armed")
    this.#armed = true
    const margin = Alarm.margin(this.#budgetMs)
    this.#mark(this.#budgetMs / 2, (remainingS) =>
      `Half of the wall-clock budget is spent: about ${remainingS}s remain. Keep the remaining plan sized to that.`)
    this.#mark(this.#budgetMs - margin, (remainingS) =>
      `About ${remainingS}s of wall-clock remain. Converge now: write the best available deliverables to their required paths before continuing any exploration. Continue in the current frame with targeted edits — do not open new calls.`)
  }

  disarm(): void {
    for (const timer of this.#timers) clearTimeout(timer)
    this.#timers.length = 0
  }

  #mark(atMs: number, phrase: (remainingS: number) => string): void {
    const remainingS = Math.round((this.#budgetMs - atMs) / 1000)
    const timer = setTimeout(() => {
      this.#deliver([
        { kind: "text", text: phrase(remainingS) },
        { kind: "json", value: { alarm: "deadline", remaining_s: remainingS, budget_s: Math.round(this.#budgetMs / 1000) } },
      ])
    }, atMs)
    timer.unref?.()
    this.#timers.push(timer)
  }
}
