import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { readEvent } from "../processor/record.ts"
import { predecessor } from "../processor/registers.ts"
import { EMPTY_GENERATION_REASON } from "../processor/processor.ts"

/** THE EFFORT GOVERNOR (cpufreq canon: the performance state follows the observed load; the processor stays
 * timeless and economy stays composition policy). Each generation is judged fresh from the record at the
 * registers' head: the number of trailing rejections that were reasoning spirals, generations that carried
 * nothing, whether the output limit cut them or hidden reasoning ended them. One or more means the next generation
 * runs calm: hidden reasoning off (or at the endpoint's floor) and a bounded output, so a spiral costs a fraction of
 * the budget and the model is pushed to act. A generation that produced anything, or any other event, ends the calm. */
export const spiralDepth = (memory: Memory, head: Address): number => {
  let depth = 0
  let cursor: Address | undefined = head
  let event = readEvent(memory, cursor)
  if (event.kind === "observation") {
    cursor = predecessor(memory, event)
    if (cursor === undefined) return 0
    event = readEvent(memory, cursor)
  }
  while (event.kind === "rejection" && event.reason === EMPTY_GENERATION_REASON) {
    depth += 1
    cursor = predecessor(memory, event)
    if (cursor === undefined) break
    event = readEvent(memory, cursor)
  }
  return depth
}

/** The output bound of a calm generation. */
export const CALM_OUTPUT = 8_192
