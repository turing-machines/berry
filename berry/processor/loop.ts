import type { Json } from "../tape/hash.ts"
import type { Draft } from "../tape/block.ts"
import { draftOf } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { WatchableTape } from "../tape/watch.ts"
import { cyclesOf, walkWindow } from "./chain.ts"
import { faultOf } from "./handler.ts"
import type { RegisterWrite } from "./registers.ts"
import type { Processor, State } from "./processor.ts"
import { ContextOverflow, TurnAborted, WriteConflict } from "./processor.ts"

/**
 * THE LOOP (§6): policy — WHEN to step, never how. The step (the
 * processor's mechanics) receives the state the loop derived; the loop
 * reads folds: each look refolds whether the machine has a runnable
 * cycle, so no worklist exists and power-on resumption is simply a fact
 * the first look reads. The step never chooses; the scheduler never steps
 * (§10.4). What rides here beside the scheduler is the rest of policy:
 * the supervisor's slice (§13, 1964 — a budget in cycles, the preemption
 * its own watchdog output), the page fault's answer (the window
 * truncation), the carrier backoff, and the idle hook (OS/360
 * end-of-task). The loop writes only through the processor's commit (a
 * preemption) and its register writes (the cursor, an idle act).
 *
 * THE TAPE ACTIVATES (§6, §12.5) is the loop's own subscription: `activate`
 * rides the append, so every committed write pumps one look and no
 * writer — no route, no program — remembers to wake the machine. A kick
 * during a running drain is never lost: it latches, and the drain looks
 * once more before it idles.
 */

/** The supervisor's idle hook (§13; OS/360 end-of-task, 1964): when
 * the loop finds no pending work, the configured program may rule the idle
 * unearned and act — the classical exit routine that runs when a program
 * falls off its end. It derives from what the machine already shows and
 * returns one commit's worth of drafts and register writes; undefined
 * is true idle. The machine knows nothing of its reasons. */
export type IdleAct = Readonly<{ appends: readonly Draft[]; writes?: readonly RegisterWrite[] }>
export type IdleHook = (view: Readonly<{ read: BlockReader }> & State) => IdleAct | undefined | Promise<IdleAct | undefined>

/** Several idle hooks, one seam: the first that rules the idle
 * unearned acts; its commit changes what the next look derives, so the
 * others get their look then. */
export const idleHooks =
  (...programs: readonly IdleHook[]): IdleHook =>
  async (view) => {
    for (const program of programs) {
      const act = await program(view)
      if (act !== undefined) return act
    }
    return undefined
  }

/** The diagnostics tap: what the tape must not carry (transport noise,
 * irreducible faults, a drain that threw) still reaches the log — the
 * composition hands a logger here; the core stays layer-clean. */
export type Tap = (fault: string, detail: { readonly [key: string]: Json }) => void

/** The loop's policy, configured by the composition — the monitor's
 * numbers and programs, never the processor's. */
export type Policy = Readonly<{
  /** The supervisor's slice: the most cycles one turn may spend before
   * the loop preempts it (default 64). */
  budget?: number
  /** The idle hook — the monitor's, or none. */
  idle?: IdleHook
  tap?: Tap
  /** The carrier backoff's floor (the legacy failure ladder's redo rung):
   * doubles to a cap, resets on a served cycle (default 1000 ms). */
  backoffMs?: number
}>

export type Loop = Readonly<{
  /** Run the machine until it idles: step while a cycle is runnable,
   * preempt past the budget, answer the page fault, back off the carrier,
   * let the idle hook act once. A call during a run joins the run in
   * flight and latches one more look — one loop runs at a time, and no
   * kick is lost. */
  drain: () => Promise<void>
  /** THE TAPE ACTIVATES: subscribe the loop to a watchable tape — every
   * committed write pumps one look, deferred a microtask so a multi-record
   * act commits whole before the loop looks; a drain that throws reports
   * through the tap. Returns the unsubscribe. */
  activate: (tape: Pick<WatchableTape, "watch">) => () => void
}>

export const loopOf = (processor: Processor, policy: Policy = {}): Loop => {
  const budget = policy.budget !== undefined && Number.isFinite(policy.budget) ? Math.max(1, Math.floor(policy.budget)) : 64
  const backoffFloor = Math.max(1, policy.backoffMs ?? 1000)
  let backoff = backoffFloor
  /** The run in flight, joined by every call while it lasts; `active` is
   * its synchronous truth, so a run that ends clears itself before any
   * caller can hold a finished promise. */
  let inflight: Promise<void> | undefined
  let active = false
  /** The wake latch: a kick that met a running drain — the drain looks
   * once more before it idles, so a write that landed mid-look is served. */
  let kicked = false

  /** The supervisor's own boundary output, stated once (§4 watchdog: an
   * external counter expired — the budget's or the window's): a machine-
   * provenance preemption on the tip, consuming nothing. */
  const preempt = (state: State, fault: string, detail: { readonly [key: string]: Json }): void => {
    const watchdog = draftOf(
      { kind: "output", completion: { stop: "watchdog", content: faultOf(fault, detail).content } },
      "processor",
      ...(state.chain.tip === undefined ? [] : [state.chain.tip]),
    )
    processor.commit([watchdog], { tip: state.chain.tip })
  }

  /** The page fault's answer (§4 family): the model refused the compiled
   * context as larger than its window, so the visibility cursor advances
   * to the middle of the current window and a machine watchdog output
   * records the act — the window was the external counter that expired.
   * The truncation consumes nothing; the turn retries smaller; repeated
   * overflows halve again until the window fits. The tape keeps
   * everything: a load by address reaches behind the cursor. Returns
   * false when nothing is left to truncate. */
  const truncateWindow = (state: State): boolean => {
    // the window IS the compiler's walk: the watchdog commits on a chain
    // block the next compile will meet — never on material the walk skips
    const walk = [...walkWindow(processor.read, state.chain.tip, state.registers.after)].map((frame) => frame.block.id)
    const half = walk[Math.floor(walk.length / 2)]
    if (half === undefined || state.chain.tip === undefined) return false // irreducible: the caller backs off
    preempt(state, "context_overflow", {
      after: half as string,
      hint: "the compiled context exceeded the model's window; the visibility cursor advanced — the window now starts here, the tape keeps everything (a load by address reaches behind the cursor), and bind after moves it further",
    })
    processor.writeRegisters([{ name: "after", block: half }])
    return true
  }

  const run = async (): Promise<void> => {
    active = true
    try {
      for (;;) {
        kicked = false
        const state = processor.state()
        if (!processor.runnable(state)) {
          // the supervisor's end-of-task look: a configured idle hook may
          // rule the idle unearned and act once — its commit changes what
          // the next look derives, so a fire cannot repeat itself
          const act = await policy.idle?.({ read: processor.read, ...state })
          if (act === undefined) {
            if (kicked) continue // a write landed while the hook looked: look again
            return
          }
          processor.commit(act.appends, { tip: state.chain.tip })
          processor.writeRegisters(act.writes ?? [])
          continue
        }
        try {
          const cycles = cyclesOf(processor.read, state.chain)
          if (cycles >= budget) {
            // the budget's preemption: the machine's own output ends the
            // slice — it consumes nothing, so the world's messages stay
            // queued, and it stands as the next slice's boundary, so
            // outstanding work buys a fresh slice while a pure trap loop
            // goes honestly idle. The model knows nothing at the
            // preemption; the trace tells it on its next compile.
            preempt(state, "budget_exhausted", {
              cycles,
              hint: "the turn spent its whole slice without a halt; the machine idles until the world writes — next slice, conclude with what stands",
            })
            continue
          }
          await processor.step(state)
          backoff = backoffFloor // a served cycle resets the ladder
        } catch (error) {
          // §5 advancement law: the arbiter chose another writer — the
          // loser re-reads the tape, and this look is the re-read
          if (error instanceof WriteConflict) continue
          // the console interrupt: the operator pulled the wire — the
          // turn is discarded, the next look reads the watchdog the port committed
          if (error instanceof TurnAborted) {
            policy.tap?.("turn_interrupted", {})
            continue
          }
          // the page fault: answered with the window truncation; an
          // irreducible overflow falls through to the carrier backoff so
          // nothing hot-loops
          if (error instanceof ContextOverflow && truncateWindow(state)) continue
          // the machine check: the carrier failed or hung — no completion
          // exists, so nothing commits on the tape (transport noise never
          // pollutes the record); the machine always runs — the retry
          // backs off to a cap and the log says why
          policy.tap?.(error instanceof ContextOverflow ? "context_overflow_irreducible" : "carrier_fault", {
            hint: String(error).slice(0, 200),
            backoffMs: backoff,
          })
          await new Promise<void>((wake) => setTimeout(wake, backoff))
          backoff = Math.min(backoff * 2, 60_000)
        }
      }
    } finally {
      // cleared on the way out, synchronously with the return — no caller
      // can hold a finished run as the one in flight
      active = false
      inflight = undefined
    }
  }

  const drain = (): Promise<void> => {
    if (inflight !== undefined) {
      kicked = true
      return inflight
    }
    const running = run()
    if (active) inflight = running
    return running
  }

  const activate = (tape: Pick<WatchableTape, "watch">): (() => void) =>
    tape.watch(() => {
      queueMicrotask(() => {
        drain().catch((error: unknown) => policy.tap?.("drain_failed", { hint: String(error).slice(0, 300) }))
      })
    })

  return { drain, activate }
}
