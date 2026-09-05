import { createHash } from "node:crypto"

export const ADDRESS_BYTES = 32
export const ADDRESS_PATTERN = `^[0-9a-f]{${ADDRESS_BYTES * 2}}$`
const TEXT = new RegExp(ADDRESS_PATTERN)

const HEX = Object.freeze(Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, "0")))

// Address spellings dominate large graph folds; avoid a temporary array and
// repeated number formatting for every observed edge.
const hex = (bytes: Uint8Array): string => {
  let text = ""
  for (const byte of bytes) text += HEX[byte]!
  return text
}

const unhex = (text: string): Uint8Array => {
  if (!TEXT.test(text)) throw new Error(`invalid address: ${text}`)
  return Uint8Array.from({ length: ADDRESS_BYTES }, (_, at) => Number.parseInt(text.slice(at * 2, at * 2 + 2), 16))
}

/** A SHA-256 value. Text is only its boundary notation. */
export class Address {
  readonly #bytes: Uint8Array

  constructor(bytes: Uint8Array) {
    if (bytes.length !== ADDRESS_BYTES) throw new Error(`an address is ${ADDRESS_BYTES} bytes`)
    this.#bytes = bytes.slice()
    Object.freeze(this)
  }

  static hash(bytes: Uint8Array): Address {
    return new Address(createHash("sha256").update(bytes).digest())
  }

  static parse(text: string): Address {
    return new Address(unhex(text))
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
    return hex(this.#bytes)
  }
}
