import type { Content } from "../memory/block.ts"

type BudgetCall = "bearing" | "loop" | "convergence"

export type DeadlineMonitorOptions = Readonly<{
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
export class DeadlineMonitor {
  readonly #budgetMs: number
  readonly #deliver: (content: Content) => void
  readonly #timers: NodeJS.Timeout[] = []
  #armed = false

  constructor(options: DeadlineMonitorOptions) {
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
    const margin = DeadlineMonitor.margin(budgetMs)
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
    for (const mark of DeadlineMonitor.schedule(this.#budgetMs)) this.#mark(mark.at, phrases[mark.call])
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
        { kind: "json", value: { monitor: "deadline", remaining_s: remainingS, budget_s: Math.round(this.#budgetMs / 1000) } },
      ])
    }, atMs)
    timer.unref?.()
    this.#timers.push(timer)
  }
}

/** The discrete counterpart of DeadlineMonitor. The counter belongs to the running
 * pass and is therefore ephemeral; crossing one scheduled boundary emits a
 * monitor word through World, where the observation becomes an ordinary
 * durable input Block. No second budget register or checkpoint exists. */
export class StepMonitor {
  /** Leave at least eight cycles for convergence on a useful run, 15% on a
   * larger one, and never reserve more than half of a small budget. */
  static margin(budgetSteps: number): number {
    StepMonitor.#assertBudget(budgetSteps)
    return Math.min(Math.max(8, Math.ceil(budgetSteps * 0.15)), Math.floor(budgetSteps / 2))
  }

  /** Integer instruction boundaries. When phases collide on a small budget,
   * the stronger later phase owns that boundary, so one cycle receives one
   * budget observation. */
  static schedule(budgetSteps: number): readonly Readonly<{ at: number; call: BudgetCall }>[] {
    StepMonitor.#assertBudget(budgetSteps)
    const convergence = budgetSteps - StepMonitor.margin(budgetSteps)
    const candidates: readonly Readonly<{ at: number; call: BudgetCall }>[] = [
      { at: Math.ceil(budgetSteps / 2), call: "bearing" },
      ...(Math.ceil((budgetSteps * 2) / 3) < convergence
        ? [{ at: Math.ceil((budgetSteps * 2) / 3), call: "loop" as const }]
        : []),
      { at: convergence, call: "convergence" },
    ]
    const byBoundary = new Map<number, BudgetCall>()
    for (const mark of candidates) if (mark.at > 0 && mark.at < budgetSteps) byBoundary.set(mark.at, mark.call)
    return [...byBoundary].sort(([left], [right]) => left - right).map(([at, call]) => ({ at, call }))
  }

  /** Zero or one durable observations owed after this committed model cycle. */
  static at(budgetSteps: number, spentSteps: number): readonly Content[] {
    StepMonitor.#assertBudget(budgetSteps)
    if (!Number.isSafeInteger(spentSteps) || spentSteps < 0 || spentSteps > budgetSteps) throw new Error("spentSteps must be within the step budget")
    const mark = StepMonitor.schedule(budgetSteps).find((held) => held.at === spentSteps)
    if (mark === undefined) return []
    const remaining = budgetSteps - spentSteps
    const phrases: Record<BudgetCall, string> = {
      bearing: `Half of the model-cycle budget is spent: ${remaining} steps remain. Keep the remaining plan sized to that.`,
      loop: `Two thirds of the model-cycle budget are spent: ${remaining} steps remain, and they belong to the measure-refine loop. If no complete candidate stands at its required destination, materialize the smallest one now. Then run the acceptance observation, make the smallest causal change, and observe again.`,
      convergence: `${remaining} model steps remain. Converge now: write the best available deliverables to their required paths before continuing exploration. Continue in the current frame with targeted edits and verification; do not open new calls.`,
    }
    return [[
      { kind: "text", text: phrases[mark.call] },
      { kind: "json", value: { monitor: "steps", phase: mark.call, spent_steps: spentSteps, remaining_steps: remaining, budget_steps: budgetSteps } },
    ]]
  }

  static #assertBudget(budgetSteps: number): void {
    if (!Number.isSafeInteger(budgetSteps) || budgetSteps <= 0) throw new Error("budgetSteps must be a positive integer")
  }
}
