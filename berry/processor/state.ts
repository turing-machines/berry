import type { Chain } from "./chain.ts"
import type { Registers } from "./registers.ts"

/** What a look derives and a cycle sees: the chain's facts beside the
 * register file — the architectural state (§5), the operand of every
 * step and the view every decision of the loop reads. */
export type State = Readonly<{
  chain: Chain
  registers: Registers
}>
