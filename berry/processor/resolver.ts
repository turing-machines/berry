import type { Content } from "../memory/block.ts"
import { Address } from "../memory/address.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"

/** The one traversal every reference law shares: visit each string leaf of
 * an argument tree or content value; only the leaf rule differs. */
const eachString = (value: unknown, leaf: (held: string) => void): void => {
  if (typeof value === "string") leaf(value)
  else if (Array.isArray(value)) for (const item of value) eachString(item, leaf)
  else if (typeof value === "object" && value !== null) for (const item of Object.values(value)) eachString(item, leaf)
}

const TOKEN = /#[0-9a-f]{12}(?:[0-9a-f]{52})?|sha256:[0-9a-f]{64}/g

/** The road back, stated in the refusal itself: a designation that left
 * the bounded window is not gone, and the fault must not read as loss
 * (a live model met "is not visible" for a label it had used and turned
 * to guessing instead of re-establishing). */
const RECOVERY = "only the current window's exact labels and written # addresses resolve; a departed value must be re-read by a standing address or re-admitted through its source"
const MARKDOWN_TARGET = /!?\[[^\]\r\n]*\]\((?:payload\s+)?([^()\s]+)\)/g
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
    const resolved = new Map([...candidates].flatMap(([designation, values]) => values.length === 1 ? [[designation, values[0] as Address]] : []))
    for (const [designation, address] of [...resolved]) {
      if (designation.startsWith("./") || localWord(designation) !== undefined) continue
      const relative = `./${designation}`
      if (!candidates.has(relative)) resolved.set(relative, address)
    }
    this.#byDesignation = resolved
    this.#byValue = byValue
    this.#addressSyntax = addressSyntax
    this.#occupied = new Set(candidates.keys())
  }

  static from(table: ReadonlyMap<string, Address>): Resolver {
    return new Resolver(table.values(), table)
  }

  /** A result may name its trailing typed values without copying addresses
   * into JSON. The ordered declaration and the ordered edges are the whole
   * relation; malformed declarations grant no designation. */
  static bindings(content: Content): readonly Readonly<{ label: string; address: Address }>[] {
    for (const [at, part] of content.entries()) {
      if (part.kind !== "json" || !CanonicalCodec.isRecord(part.value)) continue
      const declared = part.value["bindings"]
      if (!Array.isArray(declared) || declared.some((label) => typeof label !== "string" || label === "")) continue
      const labels = declared as readonly string[]
      if (new Set(labels).size !== labels.length) continue
      const values = content.slice(at + 1)
      if (values.length !== labels.length || values.some((value) => value.kind !== "block")) continue
      return labels.map((label, index) => ({ label, address: (values[index] as Extract<Content[number], { kind: "block" }>).block }))
    }
    return []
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

  /** Json has one universal reference form: a whole string whose spelling is
   * an address. Every other string remains a value. The returned relation is
   * local to one argument tree and exposes no unused window capability. */
  argumentReferences(value: Json): ReadonlyMap<string, Address> {
    const references = new Map<string, Address>()
    eachString(value, (held) => {
      if (localWord(held) === undefined) return
      const address = this.resolve(held)
      if (address === undefined) throw new Error(`address ${held} is not visible — ${RECOVERY}`)
      references.set(held, address)
    })
    return references
  }

  references(value: Json | Content): readonly Address[] {
    const out: Address[] = []
    eachString(value, (held) => {
      const exact = this.resolve(held)
      if (exact !== undefined) out.push(exact)
      for (const match of held.matchAll(MARKDOWN_TARGET)) {
        const target = match[1]
        if (target === undefined) continue
        const address = this.resolve(target)
        if (address !== undefined) out.push(address)
      }
      for (const match of held.matchAll(TOKEN)) {
        const hash = this.resolve(match[0])
        if (hash !== undefined) out.push(hash)
      }
    })
    return Address.unique(out)
  }

  assertVisibleReferences(value: Json): void {
    eachString(value, (held) => {
      if (localWord(held) !== undefined && this.resolve(held) === undefined) throw new Error(`address ${held} is not visible`)
      for (const match of held.matchAll(TOKEN)) {
        if (this.resolve(match[0]) === undefined) throw new Error(`address ${match[0]} is not visible`)
      }
    })
  }

  operand(value: unknown): Address {
    if (typeof value !== "string" || value === "") throw new Error("an operand must be one visible designation")
    const address = this.resolve(value)
    if (address === undefined) {
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
        throw new Error(`designation ${value} is a URL, not a memory address — an operand is a visible label or a written # address`)
      }
      throw new Error(`designation ${value} is not visible — ${RECOVERY}`)
    }
    return address
  }

  text(text: string): string {
    return text.replace(TOKEN, (token) => {
      if (this.resolve(token) !== undefined) return token
      return `address-like(${localWord(token)?.slice(1) ?? token})`
    })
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
