import { decodeHex, encodeHex } from "../utils/hex.ts"
import { createHash } from "node:crypto"

export const ADDRESS_BYTES = 32
const ADDRESS_PATTERN = `^[0-9a-f]{${ADDRESS_BYTES * 2}}$`
const TEXT = new RegExp(ADDRESS_PATTERN)

/** A SHA-256 value. Text is only its boundary notation. */
export class Address {
  readonly #bytes: Uint8Array
  /** Its notation, rendered once: an address is spelled on every map lookup. */
  #text: string | undefined

  constructor(bytes: Uint8Array) {
    if (bytes.length !== ADDRESS_BYTES) throw new Error(`an address is ${ADDRESS_BYTES} bytes`)
    this.#bytes = Uint8Array.from(bytes)
    Object.freeze(this)
  }

  static hash(bytes: Uint8Array): Address {
    return new Address(createHash("sha256").update(bytes).digest())
  }

  static parse(text: string): Address {
    if (!TEXT.test(text)) throw new Error(`invalid address: ${text}`)
    return new Address(decodeHex(text))
  }

  static compare(left: Address, right: Address): number {
    const a = left.#bytes
    const b = right.#bytes
    for (let at = 0; at < ADDRESS_BYTES; at += 1) {
      const order = (a[at] as number) - (b[at] as number)
      if (order !== 0) return order
    }
    return 0
  }

  static same(left: readonly Address[], right: readonly Address[]): boolean {
    return left.length === right.length && left.every((value, at) => value.equals(right[at] as Address))
  }

  bytes(): Uint8Array {
    return this.#bytes.slice()
  }

  equals(other: Address): boolean {
    return Address.compare(this, other) === 0
  }

  toString(): string {
    return this.#text ??= encodeHex(this.#bytes)
  }
}
