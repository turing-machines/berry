import { Address } from "./address.ts"
import { Block } from "./block.ts"
import { closure } from "./graph.ts"
import type { Memory } from "./memory.ts"

const U32 = 4
const MAX_U32 = 0xffffffff

const parse = (bytes: Uint8Array) => {
  if (bytes.length === 0) throw new Error("bundle is empty")
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let cursor = 0
  const blocks: Block[] = []
  const standing = new Map<string, Block>()
  while (cursor < bytes.length) {
    if (cursor + U32 > bytes.length) throw new Error("bundle is truncated")
    const size = view.getUint32(cursor)
    cursor += U32
    if (cursor + size > bytes.length) throw new Error("bundle block is truncated")
    const encoded = bytes.subarray(cursor, cursor + size)
    const block = Block.decode(encoded)
    cursor += size
    const key = block.address.toString()
    if (standing.has(key)) throw new Error(`bundle repeats block ${block.address}`)
    for (const edge of block.edges) if (!standing.has(edge.toString())) throw new Error(`bundle block precedes edge ${edge}`)
    blocks.push(block)
    standing.set(key, block)
  }
  const root = blocks.at(-1)!.address

  const expected = closure({ get: (address) => standing.get(address.toString()) }, root)
  if (expected.length !== blocks.length) throw new Error("bundle contains blocks outside the root closure")
  if (!Address.same(expected.map((block) => block.address), blocks.map((block) => block.address))) throw new Error("bundle block order is not canonical")
  return Object.freeze({ root, blocks: Object.freeze(blocks) })
}

/** The canonical bytes of one rooted, finite graph closure. */
export type Bundle = Uint8Array

export const exportBundle = (memory: Memory, root: Address): Bundle => {
  const encoded = closure(memory, root).map((block) => block.bytes())
  for (const bytes of encoded) if (bytes.length > MAX_U32) throw new Error("bundle block exceeds u32")
  const size = encoded.reduce((sum, bytes) => sum + U32 + bytes.length, 0)
  const out = new Uint8Array(size)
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

export const importBundle = (memory: Memory, bundle: Bundle): Address => {
  const decoded = parse(bundle)
  for (const block of decoded.blocks) {
    // A bundle's block stands at its own address or not at all: a memory that changes bytes on the way in (the
    // guard marking a secret the text carried) leaves the root's edges pointing at nothing, so the import refuses
    // whole and says why, instead of a descriptor whose reading later finds an edge that does not stand.
    const stored = memory.append(block.data(), block.edges)
    if (!stored.equals(block.address)) throw new Error(`bundle block ${block.address} was not stored as given: its bytes changed on the way in (a secret the guard marked, which a bundle may not carry)`)
  }
  return decoded.root
}
