import type { Content, Output } from "../memory/block.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import { Quote } from "../memory/quote.ts"

type BudgetCall = "bearing" | "loop" | "convergence"

export type DeadlineMonitorOptions = Readonly<{
  /** The task's whole wall-clock budget, in milliseconds. */
  budgetMs: number
  /** The staged door of the world: wakes an idle machine, lands behind the
   * pass in flight. */
  deliver: (content: Content) => void
  /** THE WALL: the budget itself, once — the deadline exhausted. Absent,
   * the monitor speaks its marks and the wall belongs to the outside. */
  wall?: () => void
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
  readonly #wall: (() => void) | undefined
  readonly #timers: NodeJS.Timeout[] = []
  #armed = false

  constructor(options: DeadlineMonitorOptions) {
    if (!Number.isFinite(options.budgetMs) || options.budgetMs <= 0) throw new Error("budgetMs must be a positive number")
    this.#budgetMs = options.budgetMs
    this.#deliver = options.deliver
    this.#wall = options.wall
  }

  /** The convergence margin: enough to write deliverables, never the whole task. */
  static margin(budgetMs: number): number {
    return Math.min(Math.max(60_000, budgetMs * 0.15), budgetMs / 2)
  }

  /** The schedule: the half bearing; the loop call at two thirds, present
   * only when it lands before the convergence call; the convergence call one
   * margin before the wall. The final third belongs to the measure-refine
   * loop on a standing candidate — the phase where a task is won. */
  static schedule(budgetMs: number): readonly Readonly<{ at: number; call: BudgetCall }>[] {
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
    const phrases: Record<BudgetCall, (remainingS: number) => string> = {
      bearing: (remainingS) =>
        `Half of the wall-clock budget is spent: about ${remainingS}s remain. Keep the remaining plan sized to that.`,
      loop: (remainingS) =>
        `Two thirds of the wall-clock budget are spent: about ${remainingS}s remain, and they belong to the measure-refine loop. If no complete candidate stands at its required destination, materialize the smallest one now. Then loop on the standing candidate: run the acceptance observation, read its verdict, make the smallest causal change, run it again — many short cycles win this phase, and a cycle that skips the observation is a wasted cycle.`,
      convergence: (remainingS) =>
        `About ${remainingS}s of wall-clock remain. Converge now: deliver the best available result — at its required path when the task names one, otherwise in your answer — before continuing any exploration. Continue in the current frame with targeted edits — do not open new calls.`,
    }
    for (const mark of DeadlineMonitor.schedule(this.#budgetMs)) this.#mark(mark.at, phrases[mark.call])
    const wall = this.#wall
    if (wall !== undefined) {
      const timer = setTimeout(wall, this.#budgetMs)
      timer.unref?.()
      this.#timers.push(timer)
    }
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
    if (!Number.isSafeInteger(spentSteps) || spentSteps < 0 || spentSteps > budgetSteps) throw new Error("spentSteps must be within the step budget")
    const mark = StepMonitor.schedule(budgetSteps).find((held) => held.at === spentSteps)
    if (mark === undefined) return []
    const remaining = budgetSteps - spentSteps
    const phrases: Record<BudgetCall, string> = {
      bearing: `Half of the model-cycle budget is spent: ${remaining} steps remain. Keep the remaining plan sized to that.`,
      loop: `Two thirds of the model-cycle budget are spent: ${remaining} steps remain, and they belong to the measure-refine loop. If no complete candidate stands at its required destination, materialize the smallest one now. Then run the acceptance observation, make the smallest causal change, and observe again.`,
      convergence: `${remaining} model steps remain. Converge now: deliver the best available result — at its required path when the task names one, otherwise in your answer — before continuing exploration. Continue in the current frame with targeted edits and verification; do not open new calls.`,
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

/** THE TOKEN MONITOR — the continuous counterpart of StepMonitor over the
 * standing contract's token spend. The sum is sampled at each cycle commit
 * (the record's own fold), and a mark is crossed on the first commit whose
 * sum reaches it. The margin before the wall is at least one output window
 * — the most one cycle can spend — so the convergence call arrives a whole
 * cycle before the wall, never after it. */
export class TokenMonitor {
  static margin(budget: number, outputWindow: number): number {
    TokenMonitor.#assert(budget, outputWindow)
    return Math.min(Math.max(Math.ceil(budget * 0.15), outputWindow), Math.floor(budget / 2))
  }

  /** The same three phases as every budget: when they collide on a small
   * contract, the stronger later phase owns the mark. */
  static schedule(budget: number, outputWindow: number): readonly Readonly<{ at: number; call: BudgetCall }>[] {
    const convergence = budget - TokenMonitor.margin(budget, outputWindow)
    const candidates: readonly Readonly<{ at: number; call: BudgetCall }>[] = [
      { at: Math.ceil(budget / 2), call: "bearing" },
      ...(Math.ceil((budget * 2) / 3) < convergence ? [{ at: Math.ceil((budget * 2) / 3), call: "loop" as const }] : []),
      { at: convergence, call: "convergence" },
    ]
    const byMark = new Map<number, BudgetCall>()
    for (const mark of candidates) if (mark.at > 0 && mark.at < budget) byMark.set(mark.at, mark.call)
    return [...byMark].sort(([left], [right]) => left - right).map(([at, call]) => ({ at, call }))
  }

  /** The words owed when the sum moved from `before` to `after`: every mark
   * in (before, after], in order — a large cycle may cross two at once. */
  static crossed(budget: number, outputWindow: number, before: number, after: number): readonly Content[] {
    if (!Number.isSafeInteger(before) || before < 0 || !Number.isSafeInteger(after) || after < before) throw new Error("token spend must be a non-decreasing non-negative integer")
    const remaining = Math.max(0, budget - after)
    const phrases: Record<BudgetCall, string> = {
      bearing: `Half of the token contract is spent: ${remaining} tokens remain of ${budget}. Keep the remaining plan sized to that.`,
      loop: `Two thirds of the token contract are spent: ${remaining} tokens remain, and they belong to the measure-refine loop. If no complete candidate stands at its required destination, materialize the smallest one now. Then run the acceptance observation, make the smallest causal change, and observe again.`,
      convergence: `${remaining} tokens remain before the contract's wall, and one cycle may spend up to ${outputWindow}. Converge now: deliver the best available result — at its required path when the task names one, otherwise in your answer — and state what remains undone before continuing exploration. Continue in the current frame with targeted edits; do not open new calls. The operator may raise the contract; until then the wall stands.`,
    }
    return TokenMonitor.schedule(budget, outputWindow)
      .filter((mark) => before < mark.at && mark.at <= after)
      .map((mark): Content => [
        { kind: "text", text: phrases[mark.call] },
        { kind: "json", value: { monitor: "tokens", phase: mark.call, spent_tokens: after, remaining_tokens: remaining, budget_tokens: budget } },
      ])
  }

  static #assert(budget: number, outputWindow: number): void {
    if (!Number.isSafeInteger(budget) || budget <= 0) throw new Error("token budget must be a positive integer")
    if (!Number.isSafeInteger(outputWindow) || outputWindow <= 0) throw new Error("outputWindow must be a positive integer")
  }
}

/** THE PROGRESS GUARD: repeated model outputs — the same status, words
 * and calls, coming round again with a period of one, two or three — are
 * the record's own sign of a loop (an output's address differs only by
 * its lead, so the guard compares the body the model wrote; Brent's
 * cycle detection over the trailing window). Three outputs inside a loop
 * speak a word; six are the wall. Only committed model outputs count:
 * the results and words between them neither break nor extend the run,
 * and a line parked on open slots is waiting, not looping. */
export class ProgressMonitor {
  static readonly WORD = 3
  static readonly WALL = 6
  static readonly PERIOD = 3

  /** The trailing outputs that repeat with some period of at most three,
   * given newest first: the run's length in outputs, or zero when the
   * newest output has not yet come round twice. */
  static repeats(outputs: readonly Output[]): number {
    const codec = new CanonicalCodec()
    const written = outputs.map((output) => codec.stringify(Quote.outputJson(output)))
    let longest = 0
    for (let period = 1; period <= ProgressMonitor.PERIOD; period += 1) {
      let run = 0
      while (run < written.length && written[run] === written[run % period]) run += 1
      // a period is a loop only once its block has come round whole a second time
      if (run >= 2 * period && run > longest) longest = run
    }
    return longest
  }

  /** The word owed at this run length: from the first threshold to the
   * wall, so the model hears it on every repeated cycle. */
  static at(repeats: number): Content | undefined {
    if (repeats < ProgressMonitor.WORD || repeats >= ProgressMonitor.WALL) return undefined
    return [
      { kind: "text", text: `No progress: the last ${repeats} model outputs repeat, word for word. The record already holds their results; repeating the same act yields the same fact. Change the act — answer from the standing result, take a different step, or wait on the process with an explicit wall — or state what blocks you. At ${ProgressMonitor.WALL} repeated outputs the run ends.` },
      { kind: "json", value: { monitor: "progress", repeats, wall: ProgressMonitor.WALL } },
    ]
  }
}
