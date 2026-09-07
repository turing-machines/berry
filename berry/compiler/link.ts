import { edgeSet } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"

/** A relocation emits the resolved Address as 32 bytes, as its u32be index in the canonical edge set, or as the
 * textual reference spelling the Model boundary reads (`sha256:` and 64 lowercase hex digits). */
type Relocation = Readonly<{
  symbol: string
  value: "address" | "index" | "reference"
}>

const REFERENCE_PREFIX = "sha256:"
const encoder = new TextEncoder()

export type RelocatableBlock = Readonly<{
  data: readonly (Uint8Array | Relocation)[]
  edges: readonly string[]
}>

export type RelocatableGraph = Readonly<{
  root: string
  blocks: ReadonlyMap<string, RelocatableBlock>
}>

const concatenate = (parts: readonly Uint8Array[]): Uint8Array => {
  const data = new Uint8Array(parts.reduce((size, part) => size + part.length, 0))
  let offset = 0
  for (const part of parts) {
    data.set(part, offset)
    offset += part.length
  }
  return data
}

const indexBytes = (index: number): Uint8Array => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, index)
  return bytes
}

/** Resolve a symbolic dependency DAG, append it bottom-up, and return its root. */
export const link = (memory: Memory, graph: RelocatableGraph): Address => {
  const linked = new Map<string, Address>()
  const active = new Set<string>()

  const visit = (symbol: string): Address => {
    const standing = linked.get(symbol)
    if (standing !== undefined) return standing
    if (active.has(symbol)) throw new Error(`content-addressed graph cannot contain a dependency cycle at ${symbol}`)
    const source = graph.blocks.get(symbol)
    if (source === undefined) throw new Error(`unresolved symbol: ${symbol}`)
    if (new Set(source.edges).size !== source.edges.length) throw new Error(`${symbol}: duplicate edge symbol`)

    active.add(symbol)
    const resolved = new Map(source.edges.map((edge) => [edge, visit(edge)]))
    const edges = edgeSet(resolved.values())
    const indices = new Map(edges.map((address, index) => [address.toString(), index]))
    const data = concatenate(source.data.map((part) => {
      if (part instanceof Uint8Array) return part
      const address = resolved.get(part.symbol)
      if (address === undefined) throw new Error(`${symbol}: relocation names no edge ${part.symbol}`)
      if (part.value === "address") return address.bytes()
      if (part.value === "reference") return encoder.encode(`${REFERENCE_PREFIX}${address}`)
      const index = indices.get(address.toString())
      if (index === undefined) throw new Error(`${symbol}: resolved edge has no index ${part.symbol}`)
      return indexBytes(index)
    }))
    const address = memory.append(data, edges)
    linked.set(symbol, address)
    active.delete(symbol)
    return address
  }

  return visit(graph.root)
}
