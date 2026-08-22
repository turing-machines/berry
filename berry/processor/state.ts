import type { Hash } from "../tape/hash.ts"
import type { Chain } from "./chain.ts"
import type { Registers } from "./registers.ts"

/**
 * THE COMPLETE CONFIGURATION (§4) — Turing 1936: the instantaneous
 * description, what determines the next step. The step takes it whole and
 * chooses nothing; whoever composed it chose.
 *
 *   chain      the spine's facts as the composer saw them
 *   registers  the file the cycle runs with — the step writes its
 *              outcomes HERE (the processor's own file on the bare road;
 *              the scheduler's own file for a thread it runs)
 *   tag        the label the cycle's records will wear; absent — the
 *              untagged stream
 *   selected   what the cycle SEES — the window's selection; absent —
 *              the contiguous window
 *
 * The queue slice is NOT a field: it is derivable — a settled turn draws
 * `queueSliceOf(chain.inputQueue, tag)` on this very snapshot, so the
 * slice law has one point of application, the step. The selection is not
 * derivable here (attribution is the upper floor's law) and so is a field:
 * "what the cycle sees" is part of the instantaneous description with
 * Turing himself (the m-configuration plus the scanned tape). A separate
 * selection seam would be sugar.
 */
export type Configuration = Readonly<{
  chain: Chain
  registers: Registers
  tag?: Hash
  selected?: ReadonlySet<Hash>
}>

/** The architectural state — a PROJECTION of the configuration, never a
 * twin type: the spine plus the processor's own file. Drift between the
 * two shapes is unrepresentable. */
export type State = Pick<Configuration, "chain" | "registers">
