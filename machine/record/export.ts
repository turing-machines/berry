import type { Address } from "./address.ts"
import { Block } from "./block.ts"
import { closure, type Reader } from "./graph.ts"

const U32 = 4
const MAX_U32 = 0xffffffff

/** An export: a self-verifying byte stream of one root and every block it reaches, each target before
 * any block that names it, the root last. Each block is a u32be length followed by its canonical bytes. */
export const exportClosure = (reader: Reader, root: Address): Uint8Array => {
  const encoded = closure(reader, root).map(block => block.bytes())
  for (const bytes of encoded) if (bytes.length > MAX_U32) throw new Error("an exported block exceeds u32")
  const out = new Uint8Array(encoded.reduce((sum, bytes) => sum + U32 + bytes.length, 0))
  const view = new DataView(out.buffer)
  let cursor = 0
  for (const bytes of encoded) {
    view.setUint32(cursor, bytes.length)
    cursor += U32
    out.set(bytes, cursor)
    cursor += bytes.length
  }
  return out
}

/** Reads an export whole or refuses it whole: a block out of order, a dangling edge, a repeated or
 * shunned block, bytes past the end, or any block the root does not reach. */
export const importClosure = (bytes: Uint8Array, shunned: (address: Address) => boolean = () => false): Readonly<{ root: Address; blocks: readonly Block[] }> => {
  if (bytes.length === 0) throw new Error("an export is empty")
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const blocks: Block[] = []
  const standing = new Map<string, Block>()
  let cursor = 0
  while (cursor < bytes.length) {
    if (cursor + U32 > bytes.length) throw new Error("an export is truncated")
    const size = view.getUint32(cursor)
    cursor += U32
    if (cursor + size > bytes.length) throw new Error("an exported block is truncated")
    const block = Block.decode(bytes.subarray(cursor, cursor + size))
    cursor += size
    const key = block.address.toString()
    if (shunned(block.address)) throw new Error(`an export carries shunned block ${block.address}`)
    if (standing.has(key)) throw new Error(`an export repeats block ${block.address}`)
    for (const edge of block.edges) if (!standing.has(edge.toString())) throw new Error(`exported block ${block.address} precedes its edge ${edge}`)
    blocks.push(block)
    standing.set(key, block)
  }
  const root = blocks.at(-1)!.address
  const expected = closure({ get: address => standing.get(address.toString()) }, root)
  if (expected.length !== blocks.length) throw new Error("an export carries blocks its root does not reach")
  if (expected.some((block, at) => !block.address.equals(blocks[at]!.address))) throw new Error("an export's block order is not canonical")
  return Object.freeze({ root, blocks: Object.freeze(blocks) })
}
