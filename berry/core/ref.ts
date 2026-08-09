import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import { fault } from "./fault.ts"
import type { BlockId } from "./codec.ts"
import { blockIdFromText } from "./codec.ts"
import type { RefName } from "./names.ts"
import { refNameFrom } from "./names.ts"

/**
 * The `ref` success field of a `sys_ref` result (§8.4): its exact value is
 * the sole source of the applied name and target, applied through
 * `applyRefs` in the same commit (§5.5). A field named `ref` on any other
 * record never moves a Ref (§8.5). Core owns this contract (§17.5).
 */
export type RefRecord = Readonly<{
  name: RefName
  block: BlockId | null
}>

/** Committed Ref state (§8): rebuilt from applied result IDs alone (§5.5). */
export type RefState = Readonly<{
  name: RefName
  block: BlockId
  result: BlockId
}>

export const decodeRefRecord = (value: JsonValue): RefRecord => {
  if (isJsonObject(value)) {
    const keys = Object.keys(value).sort()
    if (keys.length === 2 && keys[0] === "block" && keys[1] === "name" && typeof value["name"] === "string") {
      const block = value["block"]
      if (block === null) return { name: refNameFrom(value["name"]), block: null }
      if (typeof block === "string") return { name: refNameFrom(value["name"]), block: blockIdFromText(block) }
    }
  }
  throw fault("ref_record_invalid", { expected: "{ name, block: BlockId | null }", observed: typeof value })
}
