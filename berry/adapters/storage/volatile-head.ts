import type { HeadStorage } from "../../machine.ts"
import type { Address } from "../../memory/address.ts"

/** In-process selected-head persistence. */
export class VolatileHead implements HeadStorage {
  #address: Address | undefined

  read(): Address | undefined {
    return this.#address
  }

  compareExchange(expected: Address | undefined, replacement: Address): boolean {
    const equal = expected === undefined ? this.#address === undefined : this.#address?.equals(expected) === true
    if (!equal) return false
    this.#address = replacement
    return true
  }
}
