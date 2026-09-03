import type { Block } from "../memory/block.ts"

export const decodeText = (block: Block): string => {
  const decoder = new TextDecoder("utf-8", { fatal: true })
  return decoder.decode(block.data())
}
