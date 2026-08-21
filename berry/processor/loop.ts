import type { Hash, Json } from "../tape/hash.ts"
import type { Block, Draft } from "../tape/block.ts"
import { watchdogOf } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import { cyclesOf, walkWindow } from "./chain.ts"
import { ContextOverflow, TurnAborted, WriteConflict } from "./exceptions.ts"
import { faultOf } from "./handler.ts"
import type { Policy } from "./policy.ts"
import type { RegisterWrite } from "./registers.ts"
import type { State } from "./state.ts"

/**
 * THE LOOP (§6) — the LLM era's agent loop, and in von Neumann's frame
 * the sequencing role of his CC: WHEN to step, never how. Each look
 * refolds whether the machine has a runnable cycle, so no worklist exists
 * and power-on resumption is simply a fact the first look reads; the step
 * receives the state the look derived (§10.4: the step never chooses, the
 * loop never steps). The per-instruction control of the textbook — which
 * signal when, inside one cycle — is NOT here: it is hardwired in the
 * step's order and microcoded in the compiler. The loop drives the
 * datapath through the operations below and nothing else, and it writes
 * only through the datapath's commit (a preemption, an idle act) and
 * register writes (the cursor). At its points of choice the POLICY speaks
 * (processor/policy.ts): the slice — past it the preemption is the
 * machine's own watchdog output (§13, 1964), the idle act (OS/360
 * end-of-task), the backoff; the page fault's answer is the mechanism's
 * own (the window truncation). The wait state is idle; the tape's append
 * is the wake.
 */

/** The datapath as the loop drives it (Patterson–Hennessy: the control
 * drives the datapath, the datapath answers with status) — the mechanism's
 * operations and no more: read the tape, derive the state, judge
 * runnability, run one step, commit, write registers. The processor
 * implements this; the loop never sees the class. */
export type Datapath = Readonly<{
  read: BlockReader
  state: () => State
  window: (state: State) => ReadonlySet<Hash> | undefined
  runnable: (state: State) => boolean
  step: (state: State) => Promise<void>
  commit: (drafts: readonly Draft[], expect?: Readonly<{ tip: Hash | undefined }>) => readonly Block[]
  writeRegisters: (writes: readonly RegisterWrite[]) => void
}>

export class Loop {
  private readonly datapath: Datapath
  private readonly policy: Policy
  /** The supervisor's slice in cycles, and the carrier backoff's floor. */
  private readonly budget: number
  private readonly backoffFloor: number
  /** The backoff in force — doubles to a cap, resets on a served cycle. */
  private backoff: number
  /** The run in flight, joined by every call while it lasts; `active` is
   * its synchronous truth, so a run that ends clears itself before any
   * caller can hold a finished promise. */
  private running: Promise<void> | undefined
  private active = false
  /** The reschedule flag (Linux's need_resched): a drain that met a run in
   * flight makes it look once more before it idles, so a write that landed
   * mid-look is served. */
  private resched = false

  constructor(datapath: Datapath, policy: Policy) {
    this.datapath = datapath
    this.policy = policy
    this.budget = policy.budget !== undefined && Number.isFinite(policy.budget) ? Math.max(1, Math.floor(policy.budget)) : 64
    this.backoffFloor = Math.max(1, policy.backoffMs ?? 1000)
    this.backoff = this.backoffFloor
  }

  /** The supervisor's own boundary output, stated once (§4 watchdog: an
   * external counter expired — the budget's or the window's): a machine-
   * provenance preemption on the tip, consuming nothing. */
  private preempt(state: State, fault: string, detail: { readonly [key: string]: Json }): void {
    this.datapath.commit([watchdogOf(faultOf(fault, detail).content, "processor", state.chain.tip)], { tip: state.chain.tip })
  }

  /** The page fault's answer (§4 family): the model refused the compiled
   * context as larger than its window, so the visibility cursor advances
   * to the middle of the current window and a machine watchdog output
   * records the act — the window was the external counter that expired.
   * The truncation consumes nothing; the turn retries smaller; repeated
   * overflows halve again until the window fits. The tape keeps
   * everything: a load by address reaches behind the cursor. Returns
   * false when nothing is left to truncate. */
  private truncateWindow(state: State): boolean {
    // the window IS the compiler's walk: the watchdog commits on a chain
    // block the next compile will meet — never on material the walk skips
    const selected = this.datapath.window(state)
    const walk = [...walkWindow(this.datapath.read, state.chain.tip, state.registers.after)]
      .filter((frame) => selected === undefined || selected.has(frame.block.id))
      .map((frame) => frame.block.id)
    const half = walk[Math.floor(walk.length / 2)]
    if (half === undefined) return false // an empty walk: irreducible, the caller backs off
    this.preempt(state, "context_overflow", {
      after: half as string,
      hint: "the compiled context exceeded the model's window; the visibility cursor advanced — the window now starts here, the tape keeps everything (a load by address reaches behind the cursor), and bind after moves it further",
    })
    this.datapath.writeRegisters([{ name: "after", block: half }])
    return true
  }

  /** The loop proper: look, and step while a cycle is runnable. */
  private async run(): Promise<void> {
    this.active = true
    try {
      for (;;) {
        this.resched = false
        const state = this.datapath.state()
        if (!this.datapath.runnable(state)) {
          // the supervisor's end-of-task look: a configured idle act may
          // rule the idle unearned and act once — its commit changes what
          // the next look derives, so a fire cannot repeat itself
          const act = await this.policy.idle?.({ read: this.datapath.read, ...state })
          if (act === undefined) {
            if (this.resched) continue // a write landed while the hook looked: look again
            return
          }
          this.datapath.commit(act.appends, { tip: state.chain.tip })
          this.datapath.writeRegisters(act.writes ?? [])
          continue
        }
        try {
          const cycles = cyclesOf(this.datapath.read, state.chain)
          if (cycles >= this.budget) {
            // the slice's preemption: the machine's own output ends the
            // slice — it consumes nothing, so the world's messages stay
            // queued, and it stands as the next slice's boundary, so
            // outstanding work buys a fresh slice while a pure trap loop
            // goes honestly idle. The model knows nothing at the
            // preemption; the trace tells it on its next compile.
            this.preempt(state, "budget_exhausted", {
              cycles,
              hint: "the turn spent its whole slice without a halt; the machine idles until the world writes — next slice, conclude with what stands",
            })
            continue
          }
          await this.datapath.step(state)
          this.backoff = this.backoffFloor // a served cycle resets the ladder
        } catch (error) {
          // §5 advancement law: the arbiter chose another writer — the
          // loser re-reads the tape, and this look is the re-read
          if (error instanceof WriteConflict) continue
          // the console interrupt: the operator pulled the wire — the
          // turn is discarded, the next look reads the watchdog the port committed
          if (error instanceof TurnAborted) {
            this.policy.telemetry?.("turn_interrupted", {})
            continue
          }
          // the page fault: answered with the window truncation; an
          // irreducible overflow falls through to the carrier backoff so
          // nothing hot-loops
          if (error instanceof ContextOverflow && this.truncateWindow(state)) continue
          // the machine check: the carrier failed or hung — no completion
          // exists, so nothing commits on the tape (transport noise never
          // pollutes the record); the machine always runs — the retry
          // backs off to a cap and the log says why
          this.policy.telemetry?.(error instanceof ContextOverflow ? "context_overflow_irreducible" : "carrier_fault", {
            hint: String(error).slice(0, 200),
            backoffMs: this.backoff,
          })
          await new Promise<void>((wake) => setTimeout(wake, this.backoff))
          this.backoff = Math.min(this.backoff * 2, 60_000)
        }
      }
    } finally {
      // cleared on the way out, synchronously with the return — no caller
      // can hold a finished run as the one in flight
      this.active = false
      this.running = undefined
    }
  }

  /** Run the machine until it idles: step while a cycle is runnable,
   * preempt past the slice, answer the page fault, back off the carrier,
   * let the idle act act once. A call during a run joins the run in
   * flight and flags one more look — one run at a time, and no wake is
   * lost. */
  drain(): Promise<void> {
    if (this.running !== undefined) {
      this.resched = true
      return this.running
    }
    const run = this.run()
    if (this.active) this.running = run
    return run
  }
}
