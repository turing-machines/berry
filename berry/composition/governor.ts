import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { readEvent } from "../processor/record.ts"
import { predecessor } from "../processor/registers.ts"
import { EMPTY_GENERATION_REASON } from "../processor/processor.ts"
import { decodeJson, isJsonObject } from "../utils/json.ts"

export type Effort = Readonly<{ tier: "sharp" | "calm"; reason: "opening" | "trouble" | "routine" | "spiral"; spirals: number }>

/** Whether a result is the machine's own spelling of a refused invocation: a value that is exactly {error}. */
const refused = (memory: Memory, value: Address): boolean => {
  const block = memory.get(value)
  if (block === undefined) return false
  try {
    const held = decodeJson(block.data())
    return isJsonObject(held) && Object.keys(held).length === 1 && typeof held["error"] === "string"
  } catch { return false }
}

/** THE EFFORT GOVERNOR (cpufreq canon: the performance state follows the observed load in both directions, with
 * hysteresis; the processor stays timeless and economy stays composition policy). Each generation is judged fresh
 * from the record at the registers' head:
 * - a spiral, a rejected generation that carried nothing, whether the output limit cut it or hidden reasoning
 *   ended it, calms the next 2^(k-1) generations after the k-th spiral on the line, whatever else stands: hidden
 *   reasoning off (or at the endpoint's floor) so the model is pushed to act, the output budget whole, since
 *   visible work is never what spiralled;
 * - the opening of a line, before any output, shapes the plan: sharp;
 * - trouble, an invocation the machine refused or a generation it rejected among what arrived since the last
 *   output, means the cheap path just failed: sharp;
 * - a routine continuation, the model acting and its acts landing, rides the calm wire. */
export const effort = (memory: Memory, head: Address): Effort => {
  let spirals = 0
  let produced = 0
  let opened = false
  let trouble = false
  let cursor: Address | undefined = head
  let event = readEvent(memory, cursor)
  for (;;) {
    if (event.kind === "rejection" && event.reason === EMPTY_GENERATION_REASON) spirals += 1
    else if (event.kind === "output" || event.kind === "return" || event.kind === "rejection") {
      if (spirals === 0) produced += 1
      if (event.kind === "rejection" && !opened) trouble = true
      else opened = true
    } else if (event.kind === "result" && !opened && refused(memory, event.value)) trouble = true
    cursor = predecessor(memory, event)
    if (cursor === undefined) break
    event = readEvent(memory, cursor)
  }
  if (spirals > 0 && produced < 2 ** (spirals - 1)) return { tier: "calm", reason: "spiral", spirals }
  if (!opened) return { tier: "sharp", reason: "opening", spirals: 0 }
  if (trouble) return { tier: "sharp", reason: "trouble", spirals: 0 }
  return { tier: "calm", reason: "routine", spirals: 0 }
}
