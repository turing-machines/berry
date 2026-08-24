import type { Content } from "../memory/block.ts"
import { Address } from "../memory/address.ts"
import type { Json } from "../memory/codec.ts"

const TOKEN = /#[0-9a-f]{12}(?:[0-9a-f]{52})?/g
const LOCAL = /^#?([0-9a-f]{12}|[0-9a-f]{64})$/
const CANONICAL = /^sha256:([0-9a-f]{64})$/

const localWord = (value: string): string | undefined => {
  const local = LOCAL.exec(value)
  if (local?.[1] !== undefined) return `#${local[1]}`
  const canonical = CANONICAL.exec(value)
  return canonical?.[1] === undefined ? undefined : `#${canonical[1]}`
}

/** A finite relocation table. The model names memory only through this table. */
export class AddressTable {
  readonly #byAddress: ReadonlyMap<string, Address>
  readonly #byValue: ReadonlyMap<string, string>

  constructor(addresses: Iterable<Address>) {
    const unique = [...new Map([...addresses].map((address) => [address.value, address])).values()].sort((left, right) => left.value.localeCompare(right.value))
    const prefixes = new Map<string, Address[]>()
    for (const address of unique) {
      const short = `#${address.digest.slice(0, 12)}`
      const held = prefixes.get(short) ?? []
      held.push(address)
      prefixes.set(short, held)
    }

    const byAddress = new Map<string, Address>()
    const byValue = new Map<string, string>()
    for (const address of unique) {
      const short = `#${address.digest.slice(0, 12)}`
      const word = (prefixes.get(short)?.length ?? 0) === 1 ? short : `#${address.digest}`
      byAddress.set(word, address)
      byValue.set(address.value, word)
    }
    this.#byAddress = byAddress
    this.#byValue = byValue
  }

  get table(): ReadonlyMap<string, Address> {
    return this.#byAddress
  }

  addressOf(address: Address): string {
    const word = this.#byValue.get(address.value)
    if (word === undefined) throw new Error(`address: ${address} is not visible`)
    return word
  }

  resolve(word: string): Address | undefined {
    const local = localWord(word)
    if (local === undefined) return undefined
    if (local.length === 65) {
      const shown = this.#byValue.get(`sha256:${local.slice(1)}`)
      return shown === undefined ? undefined : this.#byAddress.get(shown)
    }
    return this.#byAddress.get(local)
  }

  /** Known address words become typed edges; guesses remain mere text. */
  references(value: Json | Content): readonly Address[] {
    const out: Address[] = []
    const push = (address: Address): void => {
      if (!out.some((held) => held.equals(address))) out.push(address)
    }
    const visit = (held: unknown): void => {
      if (typeof held === "string") {
        const exact = this.resolve(held)
        if (exact !== undefined) push(exact)
        for (const match of held.matchAll(TOKEN)) {
          const hash = this.resolve(match[0])
          if (hash !== undefined) push(hash)
        }
        return
      }
      if (Array.isArray(held)) {
        for (const item of held) visit(item)
        return
      }
      if (typeof held === "object" && held !== null) for (const item of Object.values(held)) visit(item)
    }
    visit(value)
    return out
  }

  assertVisibleReferences(value: Json): void {
    const visit = (held: Json): void => {
      if (typeof held === "string") {
        const exact = localWord(held)
        if (exact !== undefined && this.resolve(held) === undefined) throw new Error(`address ${held} is not visible`)
        for (const match of held.matchAll(TOKEN)) {
          if (this.resolve(match[0]) === undefined) throw new Error(`address ${match[0]} is not visible`)
        }
      } else if (Array.isArray(held)) {
        for (const item of held) visit(item)
      } else if (typeof held === "object" && held !== null) {
        for (const item of Object.values(held)) visit(item)
      }
    }
    visit(value)
  }

  /** Operands are capabilities, not prose: every address-shaped operand must resolve. */
  operand(value: unknown): Address {
    if (typeof value !== "string" || localWord(value) === undefined) throw new Error("an operand must be one visible address")
    const hash = this.resolve(value)
    if (hash === undefined) throw new Error(`address ${value} is not visible`)
    return hash
  }

  /** Durable prose cannot smuggle a future capability into a later window. */
  text(text: string): string {
    return text.replace(TOKEN, (token) => (this.resolve(token) === undefined ? `address-like(${token.slice(1)})` : token))
  }

  /** Resolve an address recorded in a call from the typed parents of that call. */
  static recorded(address: unknown, parents: readonly Address[]): Address | undefined {
    if (typeof address !== "string") return undefined
    const local = localWord(address)
    if (local === undefined) return undefined
    const digest = local.slice(1)
    const matches = parents.filter((held) => held.digest.startsWith(digest))
    return matches.length === 1 ? matches[0] : undefined
  }
}
