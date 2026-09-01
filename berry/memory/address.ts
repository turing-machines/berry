import { createHash } from "node:crypto"

export type MemoryDomain = "block" | "blob"

const FORM = /^sha256:[0-9a-f]{64}$/
const TAG: Readonly<Record<MemoryDomain, number>> = { blob: 0x00, block: 0x01 }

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

  /** The total reader: a canonical spelling's Address, undefined for any
   * other text — the one place a doubtful spelling is tried. */
  static of(text: string): Address | undefined {
    try {
      return Address.parse(text)
    } catch {
      return undefined
    }
  }

  /** First-occurrence unique run — the one dedup law for address lists. */
  static unique(addresses: Iterable<Address>): readonly Address[] {
    const seen = new Set<string>()
    const out: Address[] = []
    for (const address of addresses) {
      if (seen.has(address.value)) continue
      seen.add(address.value)
      out.push(address)
    }
    return Object.freeze(out)
  }

  /** Pointwise equality of two ordered address runs. */
  static same(left: readonly Address[], right: readonly Address[]): boolean {
    return left.length === right.length && left.every((held, at) => held.equals(right[at] as Address))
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
