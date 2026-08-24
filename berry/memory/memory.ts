import { Address } from "./address.ts"
import type { MemoryDomain } from "./address.ts"
import { Block, BlockCodec, BlockDraft } from "./block.ts"

export interface ByteStorage {
  read(address: Address): Uint8Array | undefined
  write(address: Address, bytes: Uint8Array): void
  has(address: Address): boolean
}

export type MemoryEntry = Readonly<{ domain: MemoryDomain; address: Address; bytes: Uint8Array }>

export class MemoryFault extends Error {
  readonly code: "parents_missing" | "address_clash" | "read_law" | "wrong_kind"

  constructor(code: "parents_missing" | "address_clash" | "read_law" | "wrong_kind", message: string) {
    super(message)
    this.code = code
  }
}

export class VolatileStorage implements ByteStorage {
  readonly #bytes = new Map<string, Uint8Array>()

  read(address: Address): Uint8Array | undefined {
    return this.#bytes.get(address.value)?.slice()
  }

  write(address: Address, bytes: Uint8Array): void {
    if (!this.#bytes.has(address.value)) this.#bytes.set(address.value, bytes.slice())
  }

  has(address: Address): boolean {
    return this.#bytes.has(address.value)
  }
}

/** Merkle memory. This object alone enforces its addressing and closure laws. */
export class Memory {
  readonly #storage: ByteStorage
  readonly #blocks = new BlockCodec()

  constructor(storage: ByteStorage) {
    this.#storage = storage
  }

  static volatile(): Memory {
    return new Memory(new VolatileStorage())
  }

  append(draft: BlockDraft): Address {
    for (const parent of draft.parents) {
      if (!this.has(parent)) throw new MemoryFault("parents_missing", `memory parent does not stand: ${parent}`)
    }
    const bytes = this.#blocks.encode(draft)
    const address = Address.derive("record", bytes)
    this.#write(address, bytes)
    return address
  }

  read(address: Address): Block | undefined {
    const bytes = this.#storage.read(address)
    if (bytes === undefined) return undefined
    if (!Address.derive("record", bytes).equals(address)) {
      if (Address.derive("leaf", bytes).equals(address)) return undefined
      throw new MemoryFault("read_law", `bytes do not hash to ${address}`)
    }
    try {
      return this.#blocks.decode(address, bytes)
    } catch (error) {
      throw new MemoryFault("read_law", error instanceof Error ? error.message : `invalid block at ${address}`)
    }
  }

  has(address: Address): boolean {
    return this.entry(address) !== undefined
  }

  writeBytes(bytes: Uint8Array): Address {
    const address = Address.derive("leaf", bytes)
    this.#write(address, bytes)
    return address
  }

  readBytes(address: Address): Uint8Array {
    const bytes = this.#storage.read(address)
    if (bytes === undefined) throw new MemoryFault("wrong_kind", `no bytes stand at ${address}`)
    if (!Address.derive("leaf", bytes).equals(address)) {
      if (Address.derive("record", bytes).equals(address)) throw new MemoryFault("wrong_kind", `${address} names a record, not bytes`)
      throw new MemoryFault("read_law", `bytes do not hash to ${address}`)
    }
    return bytes.slice()
  }

  entry(address: Address): MemoryEntry | undefined {
    const bytes = this.#storage.read(address)
    if (bytes === undefined) return undefined
    if (Address.derive("record", bytes).equals(address)) return { domain: "record", address, bytes: bytes.slice() }
    if (Address.derive("leaf", bytes).equals(address)) return { domain: "leaf", address, bytes: bytes.slice() }
    throw new MemoryFault("read_law", `bytes do not hash to ${address}`)
  }

  #write(address: Address, bytes: Uint8Array): void {
    const standing = this.#storage.read(address)
    if (standing !== undefined) {
      if (!this.#same(standing, bytes)) throw new MemoryFault("address_clash", `different bytes stand at ${address}`)
      return
    }
    this.#storage.write(address, bytes.slice())
    const written = this.#storage.read(address)
    if (written === undefined || !this.#same(written, bytes)) throw new MemoryFault("read_law", `storage did not preserve ${address}`)
  }

  #same(left: Uint8Array, right: Uint8Array): boolean {
    if (left.length !== right.length) return false
    for (let at = 0; at < left.length; at += 1) if (left[at] !== right[at]) return false
    return true
  }
}
