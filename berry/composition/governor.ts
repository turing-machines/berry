import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { GenerationOptions } from "../model.ts"
import { readEvent } from "../processor/record.ts"
import { predecessor } from "../processor/registers.ts"
import { spiralReason } from "../processor/processor.ts"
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

/** The effort governor (cpufreq canon: the performance state follows the observed load with hysteresis; the
 * processor stays timeless and economy stays composition policy). Each generation is judged fresh from the record
 * at the registers' head. The model decides its own hidden reasoning on the way: a routine continuation, the
 * opening of a line and trouble, a refused invocation or a rejected generation since the last output, all run
 * at the configured default, and the reason is only spelled for the log. Measured 2026-09-07 on minimax-m3 (round 9k): reduced effort on every routine
 * made qemu seven times faster and turned every judgment-heavy task into a blind loop, hbox 28 → 183 steps, ocaml
 * 64 → 256, cython's package-wide search skipped; the model's own judgment of when to think beat the heuristic.
 * The governor intervenes only where the record shows that judgment failed: a spiral, a rejected generation that
 * delivered nothing, whether the output limit cut it or hidden reasoning ended it, reduces effort until the next
 * receipt has landed on the line: hidden reasoning off (or at the endpoint's floor) so the model is pushed to act,
 * the output budget whole, since visible work is never what spiralled. Calm until a receipt: a call made is not yet
 * an act observed; the calm holds until the computer has answered, so a spiral cannot recur at full price on the
 * generation after the one that acted. Repeated spirals hold longer, doubling to a ceiling of four receipts, since
 * a run of spirals must not hold a whole task's ending at no reasoning. */
const CALM_CEILING = 4

export const effort = (memory: Memory, head: Address): Effort => {
  let spirals = 0
  let produced = 0
  let opened = false
  let trouble = false
  let cursor: Address | undefined = head
  let event = readEvent(memory, cursor)
  for (;;) {
    if (event.kind === "rejection" && spiralReason(event.reason)) spirals += 1
    else if (event.kind === "output" || event.kind === "return" || event.kind === "rejection") {
      if (event.kind === "rejection" && !opened) trouble = true
      else opened = true
    } else if (event.kind === "result") {
      if (spirals === 0) produced += 1
      if (!opened && refused(memory, event.value)) trouble = true
    }
    cursor = predecessor(memory, event)
    if (cursor === undefined) break
    event = readEvent(memory, cursor)
  }
  // Hysteresis with a ceiling: one receipt after the first spiral, two after the second, four from the third on,
  // never more (dna-assembly 2026-09-08: unbounded doubling held eight receipts calm to the end; a single receipt
  // let seven walls fire in thirty-seven generations).
  if (spirals > 0 && produced < Math.min(2 ** (spirals - 1), CALM_CEILING)) return { reasoningEffort: "none", reason: "spiral", spirals }
  if (!opened) return { reason: "opening", spirals: 0 }
  if (trouble) return { reason: "trouble", spirals: 0 }
  return { reason: "routine", spirals: 0 }
}

/** the gauge is read back: the median generation the observation at the head states, in milliseconds, when it
 * states one; the record is the one measure of this machine's pace. */
export const pace = (memory: Memory, head: Address): number | undefined => {
  const event = readEvent(memory, head)
  if (event.kind !== "observation") return undefined
  const block = memory.get(event.value)
  if (block === undefined) return undefined
  try {
    const sample = decodeJson(block.data())
    const run = isJsonObject(sample) ? sample["run"] : undefined
    const held = isJsonObject(run) ? run["pace"] : undefined
    const median = isJsonObject(held) ? held["medianMs"] : undefined
    return typeof median === "number" && Number.isFinite(median) ? median : undefined
  } catch { return undefined }
}
