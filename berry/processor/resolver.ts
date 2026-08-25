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

/** The exact finite projection of capabilities rendered to the model (§7). */
export class Resolver {
  readonly #byDesignation: ReadonlyMap<string, Address>
  readonly #byValue: ReadonlyMap<string, string>
  readonly #addressSyntax: ReadonlyMap<string, Address>
  readonly #occupied: ReadonlySet<string>

  constructor(addresses: Iterable<Address>, bindings: Iterable<readonly [string, Address]> = []) {
    const heldBindings = [...bindings]
    const unique = [...new Map([...addresses, ...heldBindings.map(([, address]) => address)].map((address) => [address.value, address])).values()]
      .sort((left, right) => left.value < right.value ? -1 : left.value > right.value ? 1 : 0)
    const prefixes = new Map<string, Address[]>()
    for (const address of unique) {
      const short = `#${address.digest.slice(0, 12)}`
      const held = prefixes.get(short) ?? []
      held.push(address)
      prefixes.set(short, held)
    }

    const candidates = new Map<string, Address[]>()
    const add = (designation: string, address: Address): void => {
      const values = candidates.get(designation) ?? []
      if (!values.some((held) => held.equals(address))) values.push(address)
      candidates.set(designation, values)
    }
    const byValue = new Map<string, string>()
    const addressSyntax = new Map<string, Address>()
    for (const address of unique) {
      const short = `#${address.digest.slice(0, 12)}`
      const word = (prefixes.get(short)?.length ?? 0) === 1 ? short : `#${address.digest}`
      add(word, address)
      byValue.set(address.value, word)
      addressSyntax.set(`#${address.digest}`, address)
      if (word.length === 13) addressSyntax.set(word, address)
    }
    for (const [designation, address] of heldBindings) {
      if (designation !== "" && localWord(designation) === undefined) add(designation, address)
    }
    this.#byDesignation = new Map([...candidates].flatMap(([designation, values]) => values.length === 1 ? [[designation, values[0] as Address]] : []))
    this.#byValue = byValue
    this.#addressSyntax = addressSyntax
    this.#occupied = new Set(candidates.keys())
  }

  static from(table: ReadonlyMap<string, Address>): Resolver {
    return new Resolver(table.values(), table)
  }

  get table(): ReadonlyMap<string, Address> {
    return this.#byDesignation
  }

  addressOf(address: Address): string {
    const word = this.#byValue.get(address.value)
    if (word === undefined) throw new Error(`address: ${address} is not visible`)
    return word
  }

  resolve(word: string): Address | undefined {
    const local = localWord(word)
    if (local !== undefined) return this.#addressSyntax.get(local)
    const exact = this.#byDesignation.get(word)
    if (exact !== undefined || !word.startsWith("#") || word.length === 1 || this.#occupied.has(word)) return exact
    return this.#byDesignation.get(word.slice(1))
  }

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
      } else if (Array.isArray(held)) {
        for (const item of held) visit(item)
      } else if (typeof held === "object" && held !== null) {
        for (const item of Object.values(held)) visit(item)
      }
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

  operand(value: unknown): Address {
    if (typeof value !== "string" || value === "") throw new Error("an operand must be one visible designation")
    const address = this.resolve(value)
    if (address === undefined) {
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
        throw new Error(`designation ${value} is a URL, not a memory address — an operand is a visible label or a written # address`)
      }
      throw new Error(`designation ${value} is not visible`)
    }
    return address
  }

  text(text: string): string {
    return text.replace(TOKEN, (token) => (this.resolve(token) === undefined ? `address-like(${token.slice(1)})` : token))
  }

  static recorded(address: unknown, parents: readonly Address[]): Address | undefined {
    if (typeof address !== "string") return undefined
    const local = localWord(address)
    if (local === undefined) return undefined
    const digest = local.slice(1)
    const matches = parents.filter((held) => held.digest.startsWith(digest))
    return matches.length === 1 ? matches[0] : undefined
  }
}
