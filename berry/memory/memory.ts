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
    const bytes = block.bytes()
    const address = Address.hash(bytes)
    for (const edge of block.edges) {
      if (this.get(edge) === undefined) throw new Error(`edge does not stand: ${edge}`)
    }
    const standing = this.#storage.read(address)
    if (standing !== undefined) {
      const observed = Block.decode(standing)
      if (!observed.address.equals(address)) throw new Error(`block bytes do not hash to ${address}`)
      if (!observed.equals(block)) throw new Error(`different bytes stand at ${address}`)
      return address
    }
    this.#storage.write(address, bytes)
    const written = this.#storage.read(address)
    if (written === undefined) throw new Error(`storage did not preserve ${address}`)
    const observed = Block.decode(written)
    if (!observed.equals(block)) throw new Error(`storage did not preserve ${address}`)
    return address
  }

  get(address: Address): Block | undefined {
    const bytes = this.#storage.read(address)
    if (bytes === undefined) return undefined
    const block = Block.decode(bytes)
    if (!block.address.equals(address)) throw new Error(`block bytes do not hash to ${address}`)
    return block
  }
}
