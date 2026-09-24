import { createHash } from "node:crypto"

export const ADDRESS_BYTES = 32
const TEXT = new RegExp(`^[0-9a-f]{${ADDRESS_BYTES * 2}}$`)
const DIGITS = "0123456789abcdef"

/** A SHA-256 value. Text is only its boundary notation; comparison is by bytes. */
export class Address {
  readonly #bytes: Uint8Array
  /** Rendered once: an address is spelled on every map lookup. */
  #text: string | undefined

  constructor(bytes: Uint8Array) {
    if (bytes.length !== ADDRESS_BYTES) throw new Error(`an address is ${ADDRESS_BYTES} bytes`)
    this.#bytes = Uint8Array.from(bytes)
  }

  static hash(bytes: Uint8Array): Address {
    return new Address(createHash("sha256").update(bytes).digest())
  }

  static parse(text: string): Address {
    if (!TEXT.test(text)) throw new Error(`invalid address: ${text}`)
    const bytes = new Uint8Array(ADDRESS_BYTES)
    for (let at = 0; at < ADDRESS_BYTES; at++) bytes[at] = Number.parseInt(text.slice(at * 2, at * 2 + 2), 16)
    return new Address(bytes)
  }

  static compare(left: Address, right: Address): number {
    for (let at = 0; at < ADDRESS_BYTES; at++) {
      const order = left.#bytes[at]! - right.#bytes[at]!
      if (order !== 0) return order
    }
    return 0
  }

  /** Equality of two optional addresses, where absence equals only absence. */
  static same(left: Address | undefined, right: Address | undefined): boolean {
    return left === undefined || right === undefined ? left === right : left.equals(right)
  }

  bytes(): Uint8Array {
    return this.#bytes.slice()
  }

  equals(other: Address): boolean {
    return Address.compare(this, other) === 0
  }

  toString(): string {
    if (this.#text !== undefined) return this.#text
    let text = ""
    for (const byte of this.#bytes) text += DIGITS[byte >> 4]! + DIGITS[byte & 15]!
    return this.#text = text
  }
}
