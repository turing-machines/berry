import { Address } from "./address.ts"

/** One immutable content-addressed byte value (§5). */
export class Blob {
  readonly address: Address
  readonly #bytes: Uint8Array

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes.slice()
    this.address = Address.derive("blob", this.#bytes)
    Object.freeze(this)
  }

  get size(): number {
    return this.#bytes.length
  }

  bytes(): Uint8Array {
    return this.#bytes.slice()
  }
}
