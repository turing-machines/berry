import type { Hash } from "../tape/hash.ts"
import type { Chain } from "./chain.ts"
import type { Registers } from "./registers.ts"

/** What a look derives: the chain's facts beside a register file — the
 * architectural state (§5), the ground of every decision the loop reads. */
export type State = Readonly<{
  chain: Chain
  registers: Registers
}>

/** THE COMPLETE CONFIGURATION (Turing 1936: the instantaneous
 * description that determines the next step): everything one cycle
 * needs, whole — the state, the bank row that runs, the context tag the
 * cycle's records wear, and the queue slice a settled turn draws. The
 * step takes it as its ONE operand and chooses nothing; the loop
 * derives it on the bare road, or completes the dispatcher's pick with
 * the row's registers on the scheduled road. */
export type View = Readonly<{
  chain: Chain
  registers: Registers
  /** the bank row ("" — the base thread) */
  thread: string
  /** the context tag this cycle's records wear; absent — the untagged stream */
  spawn?: Hash
  /** the queue slice a settled turn draws — its context's own mail alone */
  consume: readonly Hash[]
}>
