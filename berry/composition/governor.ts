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
