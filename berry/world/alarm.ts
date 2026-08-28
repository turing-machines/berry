import type { Content } from "../memory/block.ts"

export type AlarmOptions = Readonly<{
  /** The task's whole wall-clock budget, in milliseconds. */
  budgetMs: number
  /** The staged door of the world: wakes an idle machine, lands behind the
   * pass in flight. */
  deliver: (content: Content) => void
}>

/** The mortality organ (Atlas interrupt canon: the clock line is serviced at
 * the instruction boundary). Armed once with the task budget, it speaks the
 * monitor words of its schedule: the half-time bearing, the loop call at two
 * thirds, and the convergence call near the end. The processor stays
 * timeless — each word reaches it as an ordinary input with the world's
 * stamp. */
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

  /** The schedule: the half bearing; the loop call at two thirds, present
   * only when it lands before the convergence call; the convergence call one
   * margin before the wall. The final third belongs to the measure-refine
   * loop on a standing candidate — the phase where a task is won. */
  static schedule(budgetMs: number): readonly Readonly<{ at: number; call: "bearing" | "loop" | "convergence" }>[] {
    const margin = Alarm.margin(budgetMs)
    const loop = Math.round((budgetMs * 2) / 3)
    const convergence = budgetMs - margin
    return [
      { at: budgetMs / 2, call: "bearing" },
      ...(loop < convergence ? [{ at: loop, call: "loop" as const }] : []),
      { at: convergence, call: "convergence" },
    ]
  }

  arm(): void {
    if (this.#armed) throw new Error("the alarm is already armed")
    this.#armed = true
    const phrases: Record<"bearing" | "loop" | "convergence", (remainingS: number) => string> = {
      bearing: (remainingS) =>
        `Half of the wall-clock budget is spent: about ${remainingS}s remain. Keep the remaining plan sized to that.`,
      loop: (remainingS) =>
        `Two thirds of the wall-clock budget are spent: about ${remainingS}s remain, and they belong to the measure-refine loop. If no complete candidate stands at its required destination, materialize the smallest one now. Then loop on the standing candidate: run the acceptance observation, read its verdict, make the smallest causal change, run it again — many short cycles win this phase, and a cycle that skips the observation is a wasted cycle.`,
      convergence: (remainingS) =>
        `About ${remainingS}s of wall-clock remain. Converge now: write the best available deliverables to their required paths before continuing any exploration. Continue in the current frame with targeted edits — do not open new calls.`,
    }
    for (const mark of Alarm.schedule(this.#budgetMs)) this.#mark(mark.at, phrases[mark.call])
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
