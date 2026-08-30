import { Address } from "../memory/address.ts"
import { Memory, type ByteStorage } from "../memory/memory.ts"

/** In-process ByteStorage. Copies preserve the same distrust boundary as a
 * durable or remote adapter. */
export class VolatileStorage implements ByteStorage {
  readonly #bytes = new Map<string, Uint8Array>()

  read(address: Address): Uint8Array | undefined {
    return this.#bytes.get(address.value)?.slice()
  }

  write(address: Address, bytes: Uint8Array): void {
    if (!this.#bytes.has(address.value)) this.#bytes.set(address.value, bytes.slice())
  }

  *list(): Iterable<Address> {
    for (const value of this.#bytes.keys()) yield Address.parse(value)
  }
}

export const volatileMemory = (): Memory => new Memory(new VolatileStorage())
