import { Address } from "./address.ts"
import { Block } from "./block.ts"
import { closure } from "./graph.ts"
import type { Memory } from "./memory.ts"

const MAGIC = new Uint8Array([0x42, 0x52, 0x59, 0x42, 0x01])
const ADDRESS_BYTES = 32
const U32 = 4
const MAX_U32 = 0xffffffff

const same = (left: Uint8Array, right: Uint8Array): boolean => left.length === right.length && left.every((byte, at) => byte === right[at])
const addressFrom = (bytes: Uint8Array): Address => Address.parse([...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join(""))

type Decoded = Readonly<{ root: Address; blocks: readonly Block[] }>

const parse = (bytes: Uint8Array): Decoded => {
  if (bytes.length < MAGIC.length + ADDRESS_BYTES + U32 || !same(bytes.subarray(0, MAGIC.length), MAGIC)) throw new Error("not a bundle")
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let cursor = MAGIC.length
  const root = addressFrom(bytes.subarray(cursor, cursor + ADDRESS_BYTES))
  cursor += ADDRESS_BYTES
  const count = view.getUint32(cursor)
  cursor += U32
  const blocks: Block[] = []
  const standing = new Set<string>()
  for (let at = 0; at < count; at += 1) {
    if (cursor + ADDRESS_BYTES + U32 > bytes.length) throw new Error("bundle is truncated")
    const address = addressFrom(bytes.subarray(cursor, cursor + ADDRESS_BYTES))
    cursor += ADDRESS_BYTES
    const size = view.getUint32(cursor)
    cursor += U32
    if (cursor + size > bytes.length) throw new Error("bundle block is truncated")
    const block = Block.decode(address, bytes.subarray(cursor, cursor + size))
    cursor += size
    const key = address.toString()
    if (standing.has(key)) throw new Error(`bundle repeats block ${address}`)
    for (const edge of block.edges) if (!standing.has(edge.toString())) throw new Error(`bundle block precedes edge ${edge}`)
    blocks.push(block)
    standing.add(key)
  }
  if (cursor !== bytes.length) throw new Error("bundle has trailing bytes")
  if (blocks.length === 0 || !blocks.at(-1)?.address.equals(root)) throw new Error("bundle root is not its final block")

  const reached = new Set<string>()
  const expected: Address[] = []
  const byAddress = new Map(blocks.map((block) => [block.address.toString(), block]))
  const visit = (address: Address): void => {
    const key = address.toString()
    if (reached.has(key)) return
    const block = byAddress.get(key)
    if (block === undefined) throw new Error(`bundle omits block ${address}`)
    reached.add(key)
    for (const edge of block.edges) visit(edge)
    expected.push(address)
  }
  visit(root)
  if (reached.size !== blocks.length) throw new Error("bundle contains blocks outside the root closure")
  if (!Address.same(expected, blocks.map((block) => block.address))) throw new Error("bundle block order is not canonical")
  return Object.freeze({ root, blocks: Object.freeze(blocks) })
}

/** The canonical byte form of one rooted, finite graph closure. */
export class Bundle {
  readonly #bytes: Uint8Array

  private constructor(bytes: Uint8Array) {
    this.#bytes = bytes.slice()
    Object.freeze(this)
  }

  static export(memory: Memory, root: Address): Bundle {
    const blocks = closure(memory, [root]).blocks
    if (blocks.length > MAX_U32) throw new Error("bundle has too many blocks")
    const encoded = blocks.map((block) => block.bytes())
    for (const bytes of encoded) if (bytes.length > MAX_U32) throw new Error("bundle block exceeds u32")
    const size = MAGIC.length + ADDRESS_BYTES + U32 + encoded.reduce((sum, bytes) => sum + ADDRESS_BYTES + U32 + bytes.length, 0)
    const out = new Uint8Array(size)
    const view = new DataView(out.buffer)
    let cursor = 0
    out.set(MAGIC, cursor)
    cursor += MAGIC.length
    out.set(root.bytes(), cursor)
    cursor += ADDRESS_BYTES
    view.setUint32(cursor, blocks.length)
    cursor += U32
    for (const [at, block] of blocks.entries()) {
      const bytes = encoded[at] as Uint8Array
      out.set(block.address.bytes(), cursor)
      cursor += ADDRESS_BYTES
      view.setUint32(cursor, bytes.length)
      cursor += U32
      out.set(bytes, cursor)
      cursor += bytes.length
    }
    return new Bundle(out)
  }

  static decode(bytes: Uint8Array): Bundle {
    parse(bytes)
    return new Bundle(bytes)
  }

  bytes(): Uint8Array {
    return this.#bytes.slice()
  }

  import(memory: Memory): Address {
    const decoded = parse(this.#bytes)
    for (const block of decoded.blocks) {
      const address = memory.append(block.data(), block.edges)
      if (!address.equals(block.address)) throw new Error(`import changed block address ${block.address}`)
    }
    return decoded.root
  }
}
