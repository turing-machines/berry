import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { isJsonObject, type Json } from "../utils/json.ts"
import { executeIndependent, type IndependentExecution, type ExecutionWorld } from "./execution.ts"

/** Domain readers interpret ordinary structured returns; they do not define execution subclasses. */
export const answers = <A>(execution: IndependentExecution, parse: (value: Record<string, Json>) => A | undefined): A | undefined => {
  const data = execution.ending()?.data
  return isJsonObject(data) ? parse(data) : undefined
}

export const classify = async <A>(memory: Memory, world: ExecutionWorld, target: Address, state: Json, parse: (value: Record<string, Json>) => A | undefined, timeoutMs: number, signal?: AbortSignal): Promise<A | undefined> =>
  answers(await executeIndependent(memory, world, target, state, timeoutMs, signal), parse)

export const noul = (answers: Record<string, Json>, name: string): number | undefined => {
  const held = answers[name]
  return isJsonObject(held) && typeof held["noul"] === "number" && Number.isFinite(held["noul"]) && held["noul"] >= 0 && held["noul"] <= 1 ? held["noul"] : undefined
}

export const score = (answers: Record<string, Json>, name: string): number | undefined => {
  const held = answers[name]
  return isJsonObject(held) && typeof held["score"] === "number" && Number.isFinite(held["score"]) ? held["score"] : undefined
}
