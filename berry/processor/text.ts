import { decodeUtf8 } from "../utils/utf8.ts"
import type { Block } from "../memory/block.ts"

export const decodeText = (block: Block): string => {
  return decodeUtf8(block.data())
}
