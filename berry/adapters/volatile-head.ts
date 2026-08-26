import { Address } from "../memory/address.ts"
import type { HeadPort } from "../processor/processor.ts"

/** Ephemeral implementation of the Processor head port. */
export class VolatileHead implements HeadPort {
  #address: Address | undefined

  read(): Address | undefined {
    return this.#address
  }

  write(address: Address): void {
    this.#address = address
  }
}
