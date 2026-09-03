import { createHash } from "node:crypto"

const BYTES = 32
const TEXT = /^[0-9a-f]{64}$/

const hex = (bytes: Uint8Array): string => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")

const unhex = (text: string): Uint8Array => {
  if (!TEXT.test(text)) throw new Error(`invalid address: ${text}`)
  return Uint8Array.from({ length: BYTES }, (_, at) => Number.parseInt(text.slice(at * 2, at * 2 + 2), 16))
}

/** A SHA-256 value. Text is only its boundary notation. */
export class Address {
  readonly #bytes: Uint8Array

  private constructor(bytes: Uint8Array) {
    if (bytes.length !== BYTES) throw new Error(`an address is ${BYTES} bytes`)
    this.#bytes = bytes.slice()
    Object.freeze(this)
  }

  static hash(bytes: Uint8Array): Address {
    return new Address(createHash("sha256").update(bytes).digest())
  }

  static parse(text: string): Address {
    return new Address(unhex(text))
  }

  static of(value: unknown): Address | undefined {
    if (typeof value !== "string") return undefined
    try { return Address.parse(value) } catch { return undefined }
  }

  static compare(left: Address, right: Address): number {
    const a = left.#bytes
    const b = right.#bytes
    for (let at = 0; at < BYTES; at += 1) {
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

  toJSON(): string {
    return this.toString()
  }
}
