import type { HeadStorage } from "../machine.ts"
import type { Address } from "../memory/address.ts"

/** In-process selected-head persistence. */
export class VolatileHead implements HeadStorage {
  #address: Address | undefined

  read(): Address | undefined {
    return this.#address
  }

  write(address: Address): void {
    this.#address = address
  }
}
