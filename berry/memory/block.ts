import { equalBytes } from "../utils/bytes.ts"
import { Address, ADDRESS_BYTES } from "./address.ts"

const HEADER = 4


export const edgeSet = (edges: Iterable<Address>): readonly Address[] => {
  const unique = new Map<string, Address>()
  for (const edge of edges) unique.set(edge.toString(), edge)
  return Object.freeze([...unique.values()].sort(Address.compare))
}

/** One immutable memory value: uninterpreted bytes and graph edges. */
export class Block {
  readonly edges: readonly Address[]
  readonly #encoded: Uint8Array
  readonly #dataOffset: number
  #address: Address | undefined

  constructor(data: Uint8Array, edges: Iterable<Address>) {
    this.edges = edgeSet(edges)
    if (this.edges.length > 0xffffffff) throw new Error("block has too many edges")
    this.#dataOffset = HEADER + this.edges.length * ADDRESS_BYTES
    this.#encoded = new Uint8Array(this.#dataOffset + data.length)
    new DataView(this.#encoded.buffer).setUint32(0, this.edges.length)
    for (const [at, edge] of this.edges.entries()) this.#encoded.set(edge.bytes(), HEADER + at * ADDRESS_BYTES)
    this.#encoded.set(data, this.#dataOffset)
    Object.freeze(this)
  }

  static decode(encoded: Uint8Array): Block {
    if (encoded.length < HEADER) throw new Error("block is truncated")
    const count = new DataView(encoded.buffer, encoded.byteOffset, HEADER).getUint32(0)
    const body = HEADER + count * ADDRESS_BYTES
    if (body > encoded.length) throw new Error("block edge table is truncated")
    const edges = Array.from({ length: count }, (_, at) => new Address(encoded.subarray(HEADER + at * ADDRESS_BYTES, HEADER + (at + 1) * ADDRESS_BYTES)))
    const block = new Block(encoded.subarray(body), edges)
    if (!Address.same(block.edges, edges)) throw new Error("block edges are not a canonical set")
    return block
  }

  get address(): Address {
    return this.#address ??= Address.hash(this.#encoded)
  }

  get dataSize(): number {
    return this.#encoded.length - this.#dataOffset
  }

  data(): Uint8Array {
    return this.#encoded.slice(this.#dataOffset)
  }

  bytes(): Uint8Array {
    return this.#encoded.slice()
  }

  equals(other: Block): boolean {
    return this === other || equalBytes(this.#encoded, other.#encoded)
  }
}
