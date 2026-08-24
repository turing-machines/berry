import { createHash } from "node:crypto"

export type MemoryDomain = "record" | "leaf"

const FORM = /^sha256:[0-9a-f]{64}$/
const TAG: Readonly<Record<MemoryDomain, number>> = { leaf: 0x00, record: 0x01 }

/** The content address of one immutable memory entry. */
export class Address {
  readonly value: string

  private constructor(value: string) {
    this.value = value
    Object.freeze(this)
  }

  static parse(value: string): Address {
    if (!FORM.test(value)) throw new Error(`invalid memory address: ${value}`)
    return new Address(value)
  }

  static derive(domain: MemoryDomain, bytes: Uint8Array): Address {
    const digest = createHash("sha256").update(new Uint8Array([TAG[domain]])).update(bytes).digest("hex")
    return new Address(`sha256:${digest}`)
  }

  get digest(): string {
    return this.value.slice("sha256:".length)
  }

  equals(other: Address): boolean {
    return this.value === other.value
  }

  toString(): string {
    return this.value
  }

  toJSON(): string {
    return this.value
  }
}
