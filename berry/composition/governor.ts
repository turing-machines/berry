import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { readEvent } from "../processor/record.ts"
import { REASONING_WALL_CAUSE, EMPTY_STOP_CAUSE } from "../model.ts"
import { rejectionCause } from "../processor/record.ts"
import { decodeJson, isJsonObject, type Json } from "../utils/json.ts"

/** The wall governor: composition policy over the record, timeless in the processor. The effort switch after a
 * spiral is gone (2026-09-09): two benchmarked results put lower effort at more overthinking, not less, and a
 * request-field change is a cache miss on both edges; the rejection's own words ask for short reasoning, and the
 * wall stands above the measured pace. */
/** the gauge is read back: the median generation the observation at the head states, in milliseconds, when it
 * states one; the record is the one measure of this machine's pace. */
const sampledRun = (memory: Memory, head: Address): Readonly<Record<string, Json>> | undefined => {
  const event = readEvent(memory, head)
  if (event.kind !== "observation") return undefined
  const block = memory.get(event.value)
  if (block === undefined) return undefined
  try {
    const sample = decodeJson(block.data())
    const run = isJsonObject(sample) ? sample["run"] : undefined
    return isJsonObject(run) ? run : undefined
  } catch { return undefined }
}
const sampledNumber = (run: Readonly<Record<string, Json>> | undefined, group: string, field: string): number | undefined => {
  const held = run === undefined ? undefined : run[group]
  const value = isJsonObject(held) ? held[field] : undefined
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}
export const pace = (memory: Memory, head: Address): number | undefined => sampledNumber(sampledRun(memory, head), "pace", "medianMs")
/** The reserve is the machine's, read back from the same observation: one reserve for the gate, the waits and the
 * generation wall (adaptive-rejection-sampler 2026-09-10: the governor reserved 23 s by the pace while the gate
 * reserved 19 s by the return, and a generation admitted at 23 s was cut at 0.6 s). */
export const reserveOf = (memory: Memory, head: Address): number | undefined => sampledNumber(sampledRun(memory, head), "wallClock", "reserveMilliseconds")

/** The wall policy: the share of the remaining clock one generation may spend on hidden reasoning, its ceiling,
 * and the return's constant reserve, all in milliseconds. */
export type WallPolicy = Readonly<{ reasoningShare: number; reasoningCeilingMs: number; returnReserveMs: number }>

/** The walls of one generation under a clock. Hidden reasoning is bounded by the share of what remains, under
 * the ceiling, and never below the machine's median generation (the wall stands above the pace: a wall under the
 * ordinary generation fells every generation as the clock runs down). The whole generation ends before the
 * reserve, the constant plus one generation at the measured pace, and the last generation, admitted within the
 * reserve, at the clock itself. */
export const walls = (remainingMs: number, medianMs: number, reserveMs: number, policy: WallPolicy, wallsBefore = 0): Readonly<{ reasoningWallMs: number; generationWallMs: number; reasoningEffort?: "low" | "none" }> => {
  const afterWall = wallsBefore > 0
  const reserve = reserveMs
  // The wall after a wall stands at half the ceiling: the generation that follows a walled one recovers in 3.5 s
  // median and 59 s at the 90th percentile when it recovers, and spirals again in two of five cases (rounds g, h and
  // the failing set, 2026-09-09: 49 recoveries, 31 second spirals), so the second spiral is cut at half the cost.
  const ceiling = afterWall ? policy.reasoningCeilingMs / 2 : policy.reasoningCeilingMs
  // After a wall the request changes, not only its words: the next generation is asked at low reasoning effort, and
  // after two walls in a row at none, since the road in the rejection is one a spiralling model does not take by
  // being told (2026-09-09: 19 second spirals in one run, six walls in a row in feal-linear-cryptanalysis, and seven
  // in circuit-fibsqrt at low effort once the half wall stood); an endpoint whose floor is above none clamps.
  return {
    ...(wallsBefore >= 2 ? { reasoningEffort: "none" as const } : afterWall ? { reasoningEffort: "low" as const } : {}),
    reasoningWallMs: Math.max(1, Math.round(Math.max(Math.min(policy.reasoningShare * remainingMs, ceiling), medianMs))),
    generationWallMs: Math.max(1, Math.round(remainingMs <= reserve ? remainingMs : remainingMs - reserve)),
  }
}

/** Whether the generation to come follows a walled one: the frame's last generation event, read past the
 * observation the machine publishes before every generation (and past a base moved by a compaction), is the wall's
 * own rejection. Read at the head itself the check saw the observation and never the rejection, and the wall after
 * a wall never stood (the full run of 2026-09-09: 19 consecutive walls, 0 halved). */
export const wallsInARow = (memory: Memory, head: Address): number => {
  let at = head
  let walls = 0
  for (let steps = 0; steps < 64; steps += 1) {
    const event = readEvent(memory, at)
    if (event.kind === "rejection") {
      // An empty stop is the wall's fact, nothing visible: it continues the chain and the ladder does not reset
      // (regex-chess 2026-09-10: an empty generation after a wall, then a fresh 120 s wall at full effort).
      const cause = rejectionCause(event)
      if (cause !== REASONING_WALL_CAUSE && cause !== EMPTY_STOP_CAUSE) return walls
      walls += 1
    } else if (event.kind !== "observation" && event.kind !== "base") return walls
    at = event.predecessor
  }
  return walls
}
