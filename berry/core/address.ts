import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import { fault } from "./fault.ts"
import type { BlockId } from "./codec.ts"
import { blockIdFromText } from "./codec.ts"
import type { RefName } from "./names.ts"
import { refNameFrom } from "./names.ts"

/**
 * BlockAddress (§8.1): `{ block }` pins an exact block; `{ ref }` follows
 * committed RefState. A head name is never a BlockAddress (§2.7), and there
 * is no universal string resolver — the two forms are the whole type.
 */
export type BlockAddress =
  | Readonly<{ block: BlockId }>
  | Readonly<{ ref: RefName }>

export const decodeBlockAddress = (value: JsonValue, path: string): BlockAddress => {
  if (isJsonObject(value)) {
    const keys = Object.keys(value)
    if (keys.length === 1 && keys[0] === "block" && typeof value["block"] === "string") {
      return { block: blockIdFromText(value["block"]) }
    }
    if (keys.length === 1 && keys[0] === "ref" && typeof value["ref"] === "string") {
      return { ref: refNameFrom(value["ref"]) }
    }
  }
  throw fault("address_invalid", { path, expected: "{ block } | { ref }", observed: typeof value })
}
