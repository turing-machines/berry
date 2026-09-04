import type { Block } from "../memory/block.ts"

const decoder = new TextDecoder("utf-8", { fatal: true })

export const decodeText = (block: Block): string => {
  return decoder.decode(block.data())
}
