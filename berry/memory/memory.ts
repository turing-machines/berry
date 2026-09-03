import { Address } from "./address.ts"
import { Block } from "./block.ts"

export interface Storage {
  read(address: Address): Uint8Array | undefined
  write(address: Address, bytes: Uint8Array): void
}

/** The verified partial function Address ⇀ Block. */
export class Memory {
  readonly #storage: Storage

  constructor(storage: Storage) {
    this.#storage = storage
  }

  append(data: Uint8Array, edges: Iterable<Address>): Address {
    const block = new Block(data, edges)
    for (const edge of block.edges) {
      if (this.get(edge) === undefined) throw new Error(`edge does not stand: ${edge}`)
    }
    const standing = this.#storage.read(block.address)
    if (standing !== undefined) {
      const observed = Block.decode(block.address, standing)
      if (!observed.equals(block)) throw new Error(`different bytes stand at ${block.address}`)
      return block.address
    }
    this.#storage.write(block.address, block.bytes())
    const written = this.#storage.read(block.address)
    if (written === undefined || !Block.decode(block.address, written).equals(block)) throw new Error(`storage did not preserve ${block.address}`)
    return block.address
  }

  get(address: Address): Block | undefined {
    const bytes = this.#storage.read(address)
    return bytes === undefined ? undefined : Block.decode(address, bytes)
  }
}
