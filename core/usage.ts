import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import type { BlockId } from "./codec.ts"
import type { Block } from "./block.ts"
import { GRAPH_PARENT_UNKNOWN, MODEL_KIND } from "./block.ts"
import { fault } from "./fault.ts"

/**
 * Usage accounting (§10.10): the pass stamp is evidence in the record —
 * one stamp per pass on its leading model block — and every account is
 * a DERIVED fold over that evidence, never stored state, exactly as a
 * balance is in §21 Economy. Two scopes, two folds: a trajectory's
 * cost walks first-parents (what did this line of work burn — a
 * spawned worker's bill), a record's cost scans every block (what does
 * this store hold — the line total a boot seeds a Meter from). The
 * reader is total: a non-stamp block, a foreign provenance kind or a
 * malformed stamp reads as no stamp, so imported evidence stays inert
 * until a caller chooses to count it.
 */
export type PassStamp = Readonly<{
  model: Readonly<{ provider: string; model: string }>
  usage: Readonly<{ input: number; output: number; reasoning: number | null }> | null
}>

export type ModelTotals = Readonly<{
  passes: number
  /** Stamped passes whose provider stated no usage — visible absence,
   * never a silent zero. */
  unstated: number
  input: number
  output: number
  reasoning: number
}>

export type UsageTotals = ModelTotals & Readonly<{ models: Readonly<{ [ref: string]: ModelTotals }> }>

const finite = (value: JsonValue | undefined): value is number => typeof value === "number" && Number.isFinite(value)

/** The total stamp reader: the §10.10 shape or nothing. */
export const readPassStamp = (block: Block): PassStamp | undefined => {
  if (block.provenance.kind !== MODEL_KIND) return undefined
  const data = block.provenance.data
  if (!isJsonObject(data)) return undefined
  const model = data["model"]
  if (!isJsonObject(model) || typeof model["provider"] !== "string" || typeof model["model"] !== "string") return undefined
  const usage = data["usage"]
  if (usage === null) return { model: { provider: model["provider"], model: model["model"] }, usage: null }
  if (!isJsonObject(usage) || !finite(usage["input"]) || !finite(usage["output"])) return undefined
  const reasoning = usage["reasoning"] ?? null
  if (reasoning !== null && !finite(reasoning)) return undefined
  return {
    model: { provider: model["provider"], model: model["model"] },
    usage: { input: usage["input"], output: usage["output"], reasoning },
  }
}

const EMPTY: ModelTotals = { passes: 0, unstated: 0, input: 0, output: 0, reasoning: 0 }

const add = (totals: ModelTotals, stamp: PassStamp): ModelTotals => ({
  passes: totals.passes + 1,
  unstated: totals.unstated + (stamp.usage === null ? 1 : 0),
  input: totals.input + (stamp.usage?.input ?? 0),
  output: totals.output + (stamp.usage?.output ?? 0),
  reasoning: totals.reasoning + (stamp.usage?.reasoning ?? 0),
})

const fold = (stamps: Iterable<PassStamp>): UsageTotals => {
  let total: ModelTotals = EMPTY
  const models: { [ref: string]: ModelTotals } = {}
  for (const stamp of stamps) {
    total = add(total, stamp)
    const ref = `${stamp.model.provider}:${stamp.model.model}`
    models[ref] = add(models[ref] ?? EMPTY, stamp)
  }
  return { ...total, models }
}

/** A trajectory's cost: stamps along the first-parent path from `tip`. */
export const foldTrajectoryUsage = (reader: (id: BlockId) => Block | undefined, tip: BlockId): UsageTotals =>
  fold(
    (function* () {
      let cursor: BlockId | undefined = tip
      while (cursor !== undefined) {
        const block = reader(cursor)
        if (block === undefined) throw fault(GRAPH_PARENT_UNKNOWN, { parent: cursor }) // §5.3: a hole in the chain is a storage fault, never a cheaper trajectory
        const stamp = readPassStamp(block)
        if (stamp !== undefined) yield stamp
        cursor = block.parents[0]
      }
    })(),
  )

/** A record's cost: every stamp the store holds, each counted once —
 * branches share history, so a per-head sum would double-count and a
 * flat scan cannot. */
export const foldRecordUsage = (blocks: Iterable<Block>): UsageTotals =>
  fold(
    (function* () {
      for (const block of blocks) {
        const stamp = readPassStamp(block)
        if (stamp !== undefined) yield stamp
      }
    })(),
  )
