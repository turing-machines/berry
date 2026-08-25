import { Address } from "./address.ts"
import { Blob } from "./blob.ts"
import { Block, BlockCodec, type BlockDraft } from "./block.ts"

/** Physical persistence has no graph semantics. Memory verifies every byte
 * that crosses this boundary (§5). */
export interface ByteStorage {
  read(address: Address): Uint8Array | undefined
  write(address: Address, bytes: Uint8Array): void
}

export type Entry = Block | Blob

export class MemoryFault extends Error {
  readonly code: "parents_missing" | "address_clash" | "read_law" | "wrong_kind"

  constructor(code: "parents_missing" | "address_clash" | "read_law" | "wrong_kind", message: string) {
    super(message)
    this.code = code
  }
}

/** In-process implementation of the byte port. Copies preserve the same
 * distrust boundary as a durable or remote implementation. */
export class VolatileStorage implements ByteStorage {
  readonly #bytes = new Map<string, Uint8Array>()

  read(address: Address): Uint8Array | undefined {
    return this.#bytes.get(address.value)?.slice()
  }

  write(address: Address, bytes: Uint8Array): void {
    if (!this.#bytes.has(address.value)) this.#bytes.set(address.value, bytes.slice())
  }
}

/** The verified partial function sigma : Address ⇀ (Block | Blob) (§5). */
export class Memory {
  readonly #storage: ByteStorage
  readonly #blocks = new BlockCodec()

  constructor(storage: ByteStorage) {
    this.#storage = storage
  }

  static volatile(): Memory {
    return new Memory(new VolatileStorage())
  }

  /** APPEND for Blocks. Identity and every edge are derived from the
   * frozen envelope; all referenced vertices must already stand. */
  append(draft: BlockDraft): Address {
    for (const parent of draft.parents) {
      if (!this.contains(parent)) throw new MemoryFault("parents_missing", `memory parent does not stand: ${parent}`)
    }
    const bytes = this.#blocks.encode(draft)
    const address = Address.derive("block", bytes)
    this.#commit(address, bytes)
    return address
  }

  /** GET for Blocks. A Blob is not a Block; absence remains an ordinary
   * partial-function result. */
  get(address: Address): Block | undefined {
    const entry = this.inspect(address)
    return entry instanceof Block ? entry : undefined
  }

  contains(address: Address): boolean {
    return this.inspect(address) !== undefined
  }

  /** APPEND for an opaque Blob. Domain separation prevents equal canonical
   * block bytes and Blob bytes from sharing identity. */
  appendBlob(bytes: Uint8Array): Address {
    const blob = new Blob(bytes)
    this.#commit(blob.address, blob.bytes())
    return blob.address
  }

  /** GET for one opaque Blob. */
  getBlob(address: Address): Blob {
    const entry = this.inspect(address)
    if (entry === undefined) throw new MemoryFault("wrong_kind", `no entry stands at ${address}`)
    if (!(entry instanceof Blob)) throw new MemoryFault("wrong_kind", `${address} names a Block, not a Blob`)
    return entry
  }

  /** One verified observation for graph traversal and transport. */
  inspect(address: Address): Entry | undefined {
    const bytes = this.#storage.read(address)
    if (bytes === undefined) return undefined
    if (Address.derive("block", bytes).equals(address)) {
      try {
        return this.#blocks.decode(address, bytes)
      } catch (error) {
        throw new MemoryFault("read_law", error instanceof Error ? error.message : `invalid block at ${address}`)
      }
    }
    const blob = new Blob(bytes)
    if (blob.address.equals(address)) return blob
    throw new MemoryFault("read_law", `bytes do not hash to ${address}`)
  }

  #commit(address: Address, bytes: Uint8Array): void {
    const standing = this.#storage.read(address)
    if (standing !== undefined) {
      if (!Memory.#same(standing, bytes)) throw new MemoryFault("address_clash", `different bytes stand at ${address}`)
      return
    }
    this.#storage.write(address, bytes.slice())
    const written = this.#storage.read(address)
    if (written === undefined || !Memory.#same(written, bytes)) throw new MemoryFault("read_law", `storage did not preserve ${address}`)
  }

  static #same(left: Uint8Array, right: Uint8Array): boolean {
    if (left.length !== right.length) return false
    for (let at = 0; at < left.length; at += 1) if (left[at] !== right[at]) return false
    return true
  }
}
