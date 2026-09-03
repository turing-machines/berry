import { Address } from "./address.ts"

const HEADER = 4
const ADDRESS_BYTES = 32

const same = (left: Uint8Array, right: Uint8Array): boolean => left.length === right.length && left.every((byte, at) => byte === right[at])

const canonicalEdges = (edges: Iterable<Address>): readonly Address[] => {
  const unique = new Map<string, Address>()
  for (const edge of edges) unique.set(edge.toString(), edge)
  return Object.freeze([...unique.values()].sort(Address.compare))
}

/** One immutable memory value: uninterpreted bytes and graph edges. */
export class Block {
  readonly address: Address
  readonly edges: readonly Address[]
  readonly #data: Uint8Array

  private constructor(address: Address, data: Uint8Array, edges: readonly Address[]) {
    this.address = address
    this.#data = data.slice()
    this.edges = edges
    Object.freeze(this)
  }

  static create(data: Uint8Array, edges: Iterable<Address> = []): Block {
    const ordered = canonicalEdges(edges)
    const encoded = Block.encode(data, ordered)
    return new Block(Address.hash(encoded), data, ordered)
  }

  static decode(address: Address, encoded: Uint8Array): Block {
    if (!Address.hash(encoded).equals(address)) throw new Error(`block bytes do not hash to ${address}`)
    if (encoded.length < HEADER) throw new Error("block is truncated")
    const count = new DataView(encoded.buffer, encoded.byteOffset, HEADER).getUint32(0)
    const body = HEADER + count * ADDRESS_BYTES
    if (body > encoded.length) throw new Error("block edge table is truncated")
    const edges = Array.from({ length: count }, (_, at) => Address.parse(
      [...encoded.subarray(HEADER + at * ADDRESS_BYTES, HEADER + (at + 1) * ADDRESS_BYTES)]
        .map((byte) => byte.toString(16).padStart(2, "0")).join(""),
    ))
    const ordered = canonicalEdges(edges)
    if (ordered.length !== edges.length || ordered.some((edge, at) => !edge.equals(edges[at] as Address))) throw new Error("block edges are not a canonical set")
    return new Block(address, encoded.slice(body), ordered)
  }

  data(): Uint8Array {
    return this.#data.slice()
  }

  bytes(): Uint8Array {
    return Block.encode(this.#data, this.edges)
  }

  static encode(data: Uint8Array, edges: readonly Address[]): Uint8Array {
    if (edges.length > 0xffffffff) throw new Error("block has too many edges")
    const out = new Uint8Array(HEADER + edges.length * ADDRESS_BYTES + data.length)
    new DataView(out.buffer).setUint32(0, edges.length)
    for (const [at, edge] of edges.entries()) out.set(edge.bytes(), HEADER + at * ADDRESS_BYTES)
    out.set(data, HEADER + edges.length * ADDRESS_BYTES)
    return out
  }

  equals(other: Block): boolean {
    return this.address.equals(other.address) && same(this.bytes(), other.bytes())
  }
}
