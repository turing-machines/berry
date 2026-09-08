import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { GenerationOptions } from "../model.ts"
import { readEvent } from "../processor/record.ts"
import { predecessor } from "../processor/registers.ts"
import { EMPTY_GENERATION_REASON } from "../processor/processor.ts"
import { decodeJson, isJsonObject } from "../utils/json.ts"

export type Effort = GenerationOptions & Readonly<{ reason: "opening" | "trouble" | "routine" | "spiral"; spirals: number }>

/** Whether a result is the machine's own spelling of a refused invocation: a value that is exactly {error}. */
const refused = (memory: Memory, value: Address): boolean => {
  const block = memory.get(value)
  if (block === undefined) return false
  try {
    const held = decodeJson(block.data())
    return isJsonObject(held) && Object.keys(held).length === 1 && typeof held["error"] === "string"
  } catch { return false }
}

/** THE EFFORT GOVERNOR (cpufreq canon: the performance state follows the observed load with hysteresis; the
 * processor stays timeless and economy stays composition policy). Each generation is judged fresh from the record
 * at the registers' head. The model decides its own hidden reasoning on the way: a routine continuation, the
 * opening of a line and trouble, a refused invocation or a rejected generation since the last output, all run
 * at the configured default, and the reason is only spelled for the log. Measured 2026-09-07 on minimax-m3 (round 9k): reduced effort on every routine
 * made qemu seven times faster and turned every judgment-heavy task into a blind loop, hbox 28 → 183 steps, ocaml
 * 64 → 256, cython's package-wide search skipped; the model's own judgment of when to think beat the heuristic.
 * The governor intervenes only where the record shows that judgment failed: a spiral, a rejected generation that
 * carried nothing, whether the output limit cut it or hidden reasoning ended it, reduces effort for the next 2^(k-1) generations
 * after the k-th spiral on the line: hidden reasoning off (or at the endpoint's floor) so the model is pushed to
 * act, the output budget whole, since visible work is never what spiralled. */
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
  if (spirals > 0 && produced < 2 ** (spirals - 1)) return { reasoningEffort: "none", reason: "spiral", spirals }
  if (!opened) return { reason: "opening", spirals: 0 }
  if (trouble) return { reason: "trouble", spirals: 0 }
  return { reason: "routine", spirals: 0 }
}
