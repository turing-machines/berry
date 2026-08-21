import type { Hash, Json } from "../tape/hash.ts"
import type { Draft } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Chain } from "./chain.ts"
import type { Registers, RegisterWrite } from "./registers.ts"

/**
 * THE POLICY (§6, §13; Hydra 1975: policy apart from mechanism) — what
 * the composition installs into the processor, the way OS/360 installed
 * its vectors and timer values into the machine: the supervisor's
 * decisions at the points of choice — the slice (STIMER — how many
 * cycles a turn may spend before the supervisor preempts it), the idle
 * act (the end-of-task exit routine — what runs when nothing is runnable),
 * the backoff (how the machine retries a carrier that failed) — and its
 * ear, the telemetry (where the faults the tape must not carry are heard).
 * The MECHANISM stays the processor's: the loop that looks and steps,
 * the preemption it commits, the page fault it answers by truncating the
 * window, the wake the tape's append gives it. A processor
 * with no policy runs on the defaults — a lawful machine with no
 * supervisor; a test's machine is exactly that.
 */

/** The idle act (§13; OS/360 end-of-task, 1964): when the loop finds no
 * pending work, the configured program may rule the idle
 * unearned and act — the classical exit routine that runs when a program
 * falls off its end. It derives from what the machine already shows and
 * returns one commit's worth of drafts and register writes; undefined
 * is true idle. The machine knows nothing of its reasons. */
export type IdleAct = Readonly<{ appends: readonly Draft[]; writes?: readonly RegisterWrite[] }>
export type MachineView = Readonly<{
  read: BlockReader
  chain: Chain
  registers: Registers
  /** The viewing thread's context (its spawn tag) when the dispatcher
   * named one — the window selector projects THAT context's records;
   * absent is the untagged stream (the base thread, today's law). */
  spawn?: Hash
}>

export type IdleHook = (view: MachineView) => IdleAct | undefined | Promise<IdleAct | undefined>

/** A monitor-installed context projection: the processor still compiles
 * the one chain, while the program above it selects which recorded
 * addresses belong to the current context. Undefined keeps the bare
 * processor's contiguous-window semantics. */
export type WindowSelector = (view: MachineView) => ReadonlySet<Hash> | undefined

/** One thread the dispatcher chose to run: the bank row, the context tag
 * its output wears (absent = the untagged stream), the queue slice a
 * settled turn draws, and the writes that materialize an absent row from
 * its image on the tape. */
export type Run = Readonly<{
  thread: string
  spawn?: Hash
  consume: readonly Hash[]
  init?: readonly RegisterWrite[]
}>

/** What the dispatcher sees at one look: the one chain, the two read
 * ports, and the rows the bank currently hosts. */
export type DispatchView = Readonly<{
  read: BlockReader
  scan: () => Iterable<Hash>
  chain: Chain
  threads: readonly string[]
}>

/** THE DISPATCHER'S VERDICT at one look (§13; OS/360 MVT, 1967): at most
 * one cycle to run — width 1, the multiprogramming rung; overlapped
 * completions (SMP) are the named next step — plus zero or more acts to
 * commit (an attached thread's end-of-task return: the dispatcher's own
 * domain, exactly where OS/360 kept end-of-task processing) and ended
 * threads whose rows drop. Undefined is true idle. */
export type Dispatch = Readonly<{
  run?: Run
  acts?: readonly IdleAct[]
  drop?: readonly string[]
}>

export type Dispatcher = (view: DispatchView) => Dispatch | undefined | Promise<Dispatch | undefined>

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

/** The telemetry (the era's word — the SDKs' trace processors, OTel's
 * GenAI spans): what the tape must not carry (transport noise,
 * irreducible faults, a drain that threw) still reaches the log — the
 * composition hands a logger here, and may fan it into the transient.
 * Never a decision: the supervisor's ear, not its choice. */
export type Telemetry = (fault: string, detail: { readonly [key: string]: Json }) => void

export type Policy = Readonly<{
  /** The supervisor's slice (§13, 1964): the most cycles one turn may
   * spend before the loop preempts it (default 64). */
  budget?: number
  /** The idle act — the monitor's, the world's, or none. */
  idle?: IdleHook
  /** The current context's records — monitor policy, never a core atom. */
  window?: WindowSelector
  /** The dispatcher (§13, MVT): which thread's cycle runs next, which
   * ended threads return and drop. Absent: the bare machine — one thread,
   * today's law. */
  dispatch?: Dispatcher
  telemetry?: Telemetry
  /** The carrier backoff's floor (the legacy failure ladder's redo rung):
   * doubles to a cap, resets on a served cycle (default 1000 ms). */
  backoffMs?: number
}>
