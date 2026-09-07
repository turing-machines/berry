import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { readEvent } from "../processor/record.ts"
import { predecessor } from "../processor/registers.ts"
import { EMPTY_GENERATION_REASON } from "../processor/processor.ts"

/** THE EFFORT GOVERNOR (cpufreq canon: the performance state follows the observed load with hysteresis; the
 * processor stays timeless and economy stays composition policy). Each generation is judged fresh from the record
 * at the registers' head. A spiral is a rejected generation that carried nothing, whether the output limit cut it
 * or hidden reasoning ended it. After the k-th spiral on the line the next 2^(k-1) generations run calm: hidden
 * reasoning off (or at the endpoint's floor) and a bounded output, so a spiral costs a fraction of the budget and
 * the model is pushed to act. One spiral calms one generation; a line that spirals, acts and spirals again earns a
 * longer calm each time instead of paying a spiral for every act. Returns the spiral count while the calm holds,
 * else 0. */
export const spiralDepth = (memory: Memory, head: Address): number => {
  let spirals = 0
  let produced = 0
  let cursor: Address | undefined = head
  let event = readEvent(memory, cursor)
  for (;;) {
    if (event.kind === "rejection" && event.reason === EMPTY_GENERATION_REASON) spirals += 1
    else if (spirals === 0 && (event.kind === "output" || event.kind === "return" || event.kind === "rejection")) produced += 1
    cursor = predecessor(memory, event)
    if (cursor === undefined) break
    event = readEvent(memory, cursor)
  }
  return spirals > 0 && produced < 2 ** (spirals - 1) ? spirals : 0
}

/** The output bound of a calm generation. */
export const CALM_OUTPUT = 8_192
