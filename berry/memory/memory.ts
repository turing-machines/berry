import { errorMessage } from "../utils/errors.cjs"
import { observeSafely } from "../utils/observation.ts"
import { Address } from "./address.ts"
import { Block } from "./block.ts"

export interface ByteStorage {
  read(address: Address): Uint8Array | undefined
  write(address: Address, bytes: Uint8Array): void
}

export type MemoryTrace =
  | Readonly<{ kind: "memory.get"; address: string; outcome: "absent" }>
  | Readonly<{ kind: "memory.get"; address: string; outcome: "standing"; dataBytes: number; edges: number }>
  | Readonly<{ kind: "memory.append"; address: string; outcome: "existing" | "written"; dataBytes: number; edges: number }>
  | Readonly<{ kind: "memory.fault"; operation: "append" | "get"; address: string; reason: string }>

export type MemoryObserver = (event: MemoryTrace) => void


/** The verified partial function Address ⇀ Block. */
export class Memory {
  readonly #storage: ByteStorage
  readonly #observe: MemoryObserver | undefined

  constructor(storage: ByteStorage, observe?: MemoryObserver) {
    this.#storage = storage
    this.#observe = observeSafely(observe)
  }

  /** The storage and observer this memory stands over, for a view of the same record: the guard's, whose append
   * redacts. A view is another Memory over the same bytes, never a second record. */
  get storage(): ByteStorage { return this.#storage }
  get observer(): MemoryObserver | undefined { return this.#observe }

  append(data: Uint8Array, edges: Iterable<Address>): Address {
    const block = new Block(data, edges)
    const bytes = block.bytes()
    const address = block.address
    try {
      for (const edge of block.edges) {
        if (this.get(edge) === undefined) throw new Error(`edge does not stand: ${edge}`)
      }
      const standing = this.#storage.read(address)
      if (standing !== undefined) {
        const observed = Block.decode(standing)
        if (!observed.address.equals(address)) throw new Error(`block bytes do not hash to ${address}`)
        if (!observed.equals(block)) throw new Error(`different bytes stand at ${address}`)
        this.#observe?.({ kind: "memory.append", address: address.toString(), outcome: "existing", dataBytes: data.length, edges: block.edges.length })
        return address
      }
      this.#storage.write(address, bytes)
      const written = this.#storage.read(address)
      if (written === undefined) throw new Error(`storage did not preserve ${address}`)
      const observed = Block.decode(written)
      if (!observed.equals(block)) throw new Error(`storage did not preserve ${address}`)
      this.#observe?.({ kind: "memory.append", address: address.toString(), outcome: "written", dataBytes: data.length, edges: block.edges.length })
      return address
    } catch (error) {
      this.#observe?.({ kind: "memory.fault", operation: "append", address: address.toString(), reason: errorMessage(error) })
      throw error
    }
  }

  get(address: Address): Block | undefined {
    try {
      const bytes = this.#storage.read(address)
      if (bytes === undefined) {
        this.#observe?.({ kind: "memory.get", address: address.toString(), outcome: "absent" })
        return undefined
      }
      const block = Block.decode(bytes)
      if (!block.address.equals(address)) throw new Error(`block bytes do not hash to ${address}`)
      this.#observe?.({ kind: "memory.get", address: address.toString(), outcome: "standing", dataBytes: block.dataSize, edges: block.edges.length })
      return block
    } catch (error) {
      this.#observe?.({ kind: "memory.fault", operation: "get", address: address.toString(), reason: errorMessage(error) })
      throw error
    }
  }
}
