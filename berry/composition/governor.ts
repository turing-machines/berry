import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { readEvent } from "../processor/record.ts"
import { decodeJson, isJsonObject } from "../utils/json.ts"

/** The wall governor: composition policy over the record, timeless in the processor. The effort switch after a
 * spiral is gone (2026-09-09): two benchmarked results put lower effort at more overthinking, not less, and a
 * request-field change is a cache miss on both edges; the rejection's own words ask for short reasoning, and the
 * wall stands above the measured pace. */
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

/** The wall policy: the share of the remaining clock one generation may spend on hidden reasoning, its ceiling,
 * and the return's constant reserve, all in milliseconds. */
export type WallPolicy = Readonly<{ reasoningShare: number; reasoningCeilingMs: number; returnReserveMs: number }>

/** The walls of one generation under a clock. Hidden reasoning is bounded by the share of what remains, under
 * the ceiling, and never below the machine's median generation (the wall stands above the pace: a wall under the
 * ordinary generation fells every generation as the clock runs down). The whole generation ends before the
 * reserve, the constant plus one generation at the measured pace, and the last generation, admitted within the
 * reserve, at the clock itself. */
export const walls = (remainingMs: number, medianMs: number, policy: WallPolicy): Readonly<{ reasoningWallMs: number; generationWallMs: number }> => {
  const reserve = policy.returnReserveMs + medianMs
  return {
    reasoningWallMs: Math.max(1, Math.round(Math.max(Math.min(policy.reasoningShare * remainingMs, policy.reasoningCeilingMs), medianMs))),
    generationWallMs: Math.max(1, Math.round(remainingMs <= reserve ? remainingMs : remainingMs - reserve)),
  }
}
