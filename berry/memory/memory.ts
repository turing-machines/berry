import { Address, type MemoryDomain } from "./address.ts"
import { Blob } from "./blob.ts"
import { Block, BlockCodec, type BlockDraft } from "./block.ts"
import { sameBytes } from "./codec.ts"

/** Physical persistence has no graph semantics. Memory verifies every byte
 * that crosses this boundary (§5). */
export interface ByteStorage {
  read(address: Address): Uint8Array | undefined
  /** The domain names what the bytes are, so a medium can frame them without hashing twice. */
  write(address: Address, bytes: Uint8Array, domain: MemoryDomain): void
}

export type Entry = Block | Blob

export class MemoryFault extends Error {
  readonly code: "parents_missing" | "address_clash" | "read_law" | "wrong_kind"

  constructor(code: "parents_missing" | "address_clash" | "read_law" | "wrong_kind", message: string) {
    super(message)
    this.code = code
  }
}

/** The verified partial function sigma : Address ⇀ (Block | Blob) (§5). */
export class Memory {
  readonly #storage: ByteStorage
  readonly #blocks = new BlockCodec()

  constructor(storage: ByteStorage) {
    this.#storage = storage
  }

  /** APPEND for Blocks. Identity and every edge are derived from the
   * frozen envelope; all referenced vertices must already stand. */
  append(draft: BlockDraft): Address {
    for (const parent of draft.parents) {
      if (!this.contains(parent)) throw new MemoryFault("parents_missing", `memory parent does not stand: ${parent}`)
    }
    const bytes = this.#blocks.encode(draft)
    const address = Address.derive("block", bytes)
    this.#commit(address, bytes, "block")
    return address
  }

  /** The address a draft takes — content-addressed, so a draft that already
   * stands answers its standing address before any append. */
  addressOf(draft: BlockDraft): Address {
    return Address.derive("block", this.#blocks.encode(draft))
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
    this.#commit(blob.address, blob.bytes(), "blob")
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

  #commit(address: Address, bytes: Uint8Array, domain: MemoryDomain): void {
    const standing = this.#storage.read(address)
    if (standing !== undefined) {
      if (!sameBytes(standing, bytes)) throw new MemoryFault("address_clash", `different bytes stand at ${address}`)
      return
    }
    this.#storage.write(address, bytes.slice(), domain)
    const written = this.#storage.read(address)
    if (written === undefined || !sameBytes(written, bytes)) throw new MemoryFault("read_law", `storage did not preserve ${address}`)
  }
}
