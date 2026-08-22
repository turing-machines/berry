import type { Hash } from "../tape/hash.ts"
import type { Block, Draft } from "../tape/block.ts"
import { watchdogOf } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Tape } from "../tape/tape.ts"
import type { Chain } from "./chain.ts"
import { cyclesOf, unansweredTrap, walkWindow } from "./chain.ts"
import { ContextOverflow, TurnAborted, WriteConflict } from "./exceptions.ts"
import { faultOf, messageOf } from "./handler.ts"
import type { Dispatch, Dispatcher, Policy } from "./policy.ts"
import { writeRegister } from "./registers.ts"
import type { Configuration, State } from "./state.ts"

/**
 * THE LOOP — the sequencer (§9): the era's agent loop in von Neumann's CC
 * role — WHEN to step, never how. It looks → consults the dispatcher →
 * steps | commits | idles. There is no work list: every look is a refold,
 * and resumption after power-on is the fact of the first look.
 *
 * THE PATH IS ONE. The bare processor is not a second branch but the
 * DEFAULT dispatcher ("runs on the defaults", literally): the hardwired
 * fallback — runnable(chain) ? run the spine with the processor's own file :
 * idle. The loop always consults one dispatcher; installing a policy
 * replaces the default.
 *
 * The loop's mechanics (not choices): preemption by slice — a watchdog
 * output onto the tip, withdrawing nothing; the page fault — a window
 * larger than the model moves the cursor to the middle of the live walk,
 * a watchdog records the act, the turn retries smaller; the carrier's
 * backoff — a failed transport stains no tape, the retry doubles to a
 * ceiling; resched — a look arriving during a pass is one more look, a
 * wake is never lost.
 */

/** What the sequencer drives — the datapath's operations, nothing more. */
export type Datapath = Readonly<{
  read: BlockReader
  scan: Tape["scan"]
  state: () => State
  runnable: (chain: Chain) => boolean
  commit: (drafts: readonly Draft[], expect?: Readonly<{ tip: Hash | undefined }>) => readonly Block[]
  step: (view: Configuration) => Promise<void>
}>

export type Sequencer = Readonly<{ drain: () => Promise<void> }>

const BACKOFF_MS = 1000
const BACKOFF_CEILING = 64

const rest = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export const sequencerOf = (datapath: Datapath, policy: Policy): Sequencer => {
  const telemetry = policy.telemetry ?? (() => undefined)
  // the default dispatcher: the spine with the processor's own file
  const dispatch: Dispatcher =
    policy.dispatch ?? ((state) => (datapath.runnable(state.chain) ? { run: { chain: state.chain, registers: state.registers } } : undefined))
  const base = policy.backoffMs ?? BACKOFF_MS
  let wait = base
  let running: Promise<void> | undefined
  let wake = false

  /** The watchdog's own record: the processor's cut onto the tip it names,
   * withdrawing nothing, wearing the cut cycle's tag. */
  const cut = (view: Configuration, fault: string, detail: Readonly<{ [key: string]: string | number }>): void => {
    datapath.commit([watchdogOf(faultOf(fault, detail).content, "processor", view.chain.tip, [], view.tag)], { tip: view.chain.tip })
    telemetry(fault, detail)
  }

  /** The page fault: halve the live walk — `base` moves to its middle and
   * the act stands recorded; false when nothing is left to halve. */
  const halve = (view: Configuration, observed: string): boolean => {
    const window = [...walkWindow(datapath.read, view.chain.tip, view.registers.base)]
    if (window.length < 2) return false
    const middle = (window[Math.floor(window.length / 2)] as { block: Block }).block.id
    writeRegister(view.registers, { name: "base", block: middle })
    cut(view, "context_overflow", {
      base: middle as string,
      hint: "the window outgrew the model; the visibility cursor moved to the middle of the live walk — everything older stays on the tape, reachable by load and grep",
      observed: observed.slice(0, 200),
    })
    return true
  }

  const pass = async (): Promise<void> => {
    for (;;) {
      wake = false
      const state = datapath.state()
      let view: Configuration | undefined
      try {
        const decision: Dispatch = await dispatch(state)
        if (decision === undefined) {
          if (wake) continue
          return // true idle
        }
        if ("commit" in decision) {
          // a commit moves the medium; one that moves nothing decided nothing — an idle, never a livelock
          const before = datapath.scan().length
          datapath.commit(decision.commit, { tip: state.chain.tip })
          wait = base
          if (datapath.scan().length === before && !wake) return
          continue
        }
        view = decision.run
        // the supervisor's slice bounds the pure model loop; an owed pair is mechanics, never a cycle — it is never cut
        if (policy.budget !== undefined && unansweredTrap(datapath.read, view.chain) === undefined) {
          const cycles = cyclesOf(datapath.read, view.chain)
          if (cycles >= policy.budget) {
            cut(view, "budget_exhausted", { budget: policy.budget, cycles, hint: "the turn burned its whole slice without a halt; the machine idles until the world writes — next slice, conclude with what stands" })
            wait = base
            continue
          }
        }
        await datapath.step(view)
        wait = base // a served cycle resets the carrier's backoff
      } catch (error) {
        if (error instanceof WriteConflict) continue // the arbiter chose another writer: look again
        if (error instanceof TurnAborted) {
          telemetry("turn_interrupted", { observed: error.message.slice(0, 200) })
          continue
        }
        if (error instanceof ContextOverflow && view !== undefined && halve(view, error.message)) continue
        // the carrier (and an irreducible overflow): nothing committed, the log hears why, the retry doubles to the ceiling
        telemetry("carrier_backoff", { observed: messageOf(error).slice(0, 200), waitMs: wait })
        await rest(wait)
        wait = Math.min(wait * 2, base * BACKOFF_CEILING)
      }
    }
  }

  const drain = (): Promise<void> => {
    if (running !== undefined) {
      wake = true // resched: the look is not lost
      return running
    }
    running = pass().finally(() => {
      running = undefined
    })
    return running
  }

  return { drain }
}
