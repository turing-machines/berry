import type { HeadName } from "../core/names.ts"
import type { HeadActivity, MachineEvent } from "./types.ts"

/**
 * THE LIVE HEAD: everything one Machine holds for one Head that is NOT on
 * the tape.
 *
 * There are two Head concepts and only one of them is a value. `HeadState`
 * (§4) is the durable cursor — tip, epoch, status, queue — folded from the
 * record, and it stays a value precisely because a class would grow methods
 * that mutate what only a commit may change. What this hides is the other
 * one: the mark that says a Head is runnable, the loop currently pumping
 * it, the fence an interrupt trips, the registers a surface mirrors while a
 * pass streams, and the retry ladder a failure is climbing. A restart
 * forgets all of it; recovery re-schedules and live Steps fill it again.
 *
 * It was eight parallel maps keyed by the same name, and the tell was
 * duplication: the three-register clear at the pass boundary appeared in
 * three places, so every new way out of the loop had to remember all three
 * or leak a stale preview onto a reloading surface. State lives with its
 * transitions.
 *
 * THE INVARIANTS:
 * - THE REGISTERS NEVER OUTLIVE THEIR LOOP. Whatever ends a pass — a
 *   settlement, a fault, a tripped fence, a thrown scheduler — leaves this
 *   object saying nothing.
 * - A NEW PASS STREAMS INTO A CLEAN PREVIEW, and the boundary is known
 *   here and nowhere else. Clearing it on a "generating" REPORT once tied
 *   the boundary to a signal that also means "the thinking stretch ended"
 *   — which arrives AFTER the first written word, and wiped exactly that
 *   word from what a re-seeding surface reads.
 * - THE PREVIEW SURVIVES EVERY OTHER STATUS. Only a new pass, a committed
 *   copy, or an idle report retires it.
 * - THE LADDER'S DEBT OUTLIVES THE ATTEMPT. A retry starts a fresh pump
 *   loop, so the reason the machine came back cannot live in that loop's
 *   own variables; only a settled Step clears it.
 */
export class HeadRuntime {
  readonly name: HeadName
  /** Runnable: input arrived, or the last pass asked to continue. */
  private marked = false
  /** The pump loop, while one is running for this Head. */
  private loop: Promise<void> | undefined
  /** The running Step's fence, so an interrupt reaches the stream and the
   * calls — not only the durable epoch bump. */
  private fence: AbortController | undefined
  private phase: Readonly<{ phase: "generating" | "thinking" | "tool"; tool?: string }> | undefined
  private streamed = ""
  private thought = 0
  private produced = 0
  private ladder: { delay: number; owed: boolean; timer?: ReturnType<typeof setTimeout> } | undefined

  constructor(name: HeadName) {
    this.name = name
  }

  // ------------------------------------------------------------ scheduling

  mark(): void {
    this.marked = true
  }

  get isMarked(): boolean {
    return this.marked
  }

  get isRunning(): boolean {
    return this.loop !== undefined
  }

  /** Take the mark for a pass. False means there is nothing to run. */
  claim(): boolean {
    if (!this.marked) return false
    this.marked = false
    return true
  }

  hold(loop: Promise<void>): void {
    this.loop = loop
  }

  release(): void {
    this.loop = undefined
  }

  /** The running loop, for a caller waiting on it to settle. */
  settling(): Promise<void> {
    return this.loop ?? Promise.resolve()
  }

  /** Nothing runnable, nothing running, no debt, nothing to say: the
   * Machine may forget this Head until it is next woken. */
  get isSpent(): boolean {
    return !this.marked && this.loop === undefined && this.ladder === undefined && this.phase === undefined
  }

  // ----------------------------------------------------------- the fence

  /** Open a fence for one pass and clear the preview registers: this is
   * THE PASS BOUNDARY. */
  begin(): AbortSignal {
    const fence = new AbortController()
    this.fence = fence
    this.streamed = ""
    this.thought = 0
    this.produced = 0
    return fence.signal
  }

  end(): void {
    this.fence = undefined
  }

  abort(): void {
    this.fence?.abort()
  }

  // --------------------------------------------------------- the registers

  /** The engine's own reports, mirrored so a reconnecting surface reads
   * the truth a subscribed one accumulated instead of replaying events. */
  report(event: MachineEvent): void {
    if (event.kind === "status") {
      if (event.status === "idle") {
        this.clear()
        return
      }
      this.phase = { phase: event.status, ...(event.tool !== undefined ? { tool: event.tool } : {}) }
      // How much this pass has thought and drafted: a mirror of the
      // heartbeat, so a surface that reloads mid-pass sees the same numbers
      // a subscribed one has been watching move.
      if (event.thought !== undefined) this.thought = event.thought
      if (event.produced !== undefined) this.produced = event.produced
      return
    }
    if (event.kind === "text") {
      this.streamed += event.delta
      return
    }
    if (event.kind === "committed") {
      // The durable copy exists; the preview register has nothing to add.
      this.streamed = ""
    }
  }

  clear(): void {
    this.phase = undefined
    this.streamed = ""
    this.thought = 0
    this.produced = 0
  }

  /** The read view (§7): busy comes from the scheduler's own marks, the
   * rest from what the engine reported. */
  activity(): HeadActivity {
    if (!this.marked && this.loop === undefined) return { busy: false }
    return {
      busy: true,
      ...(this.phase ?? {}),
      ...(this.streamed !== "" ? { streamed: this.streamed } : {}),
      ...(this.thought > 0 ? { thought: this.thought } : {}),
      ...(this.produced > 0 ? { produced: this.produced } : {}),
    }
  }

  // ---------------------------------------------------------- the ladder

  /** What a previous rung was already climbing for, if any. */
  get owed(): boolean {
    return this.ladder?.owed === true
  }

  /** The next delay: the base on the first rung, doubling to the wall
   * after that. */
  nextDelay(base: number, wall: number): number {
    return this.ladder === undefined ? base : Math.min(this.ladder.delay * 2, wall)
  }

  arm(delay: number, owed: boolean, fire: () => void): void {
    if (this.ladder?.timer !== undefined) clearTimeout(this.ladder.timer)
    const timer = setTimeout(() => {
      // The delay survives the firing: it keeps doubling while failures
      // continue, and only a settled Step resets it.
      if (this.ladder !== undefined) this.ladder = { delay: this.ladder.delay, owed: this.ladder.owed }
      fire()
    }, delay)
    timer.unref?.()
    this.ladder = { delay, owed, timer }
  }

  /** A settled Step: the debt is paid and the ladder starts over. */
  settled(): void {
    this.disarm()
    this.ladder = undefined
  }

  disarm(): void {
    if (this.ladder?.timer !== undefined) clearTimeout(this.ladder.timer)
  }
}
