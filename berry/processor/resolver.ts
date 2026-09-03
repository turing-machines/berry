import type { Content } from "../memory/block.ts"
import { blocksOf } from "../memory/block.ts"
import { Address } from "../memory/address.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"

/** The one traversal every reference law shares: visit each string leaf of
 * an argument tree or content value; only the leaf rule differs. */
export const eachString = (value: unknown, leaf: (held: string) => void): void => {
  if (typeof value === "string") leaf(value)
  else if (Array.isArray(value)) for (const item of value) eachString(item, leaf)
  else if (typeof value === "object" && value !== null) for (const item of Object.values(value)) eachString(item, leaf)
}

/** The one lexical spelling of an address token inside prose. Exact operand
 * grammar remains `LOCAL | CANONICAL`; this scanner only finds whole tokens. */
export const ADDRESS_TOKEN = /#[0-9a-f]{64}(?![0-9a-f])|#[0-9a-f]{12}(?![0-9a-f])|sha256:[0-9a-f]{64}(?![0-9a-f])/g

/** The short designation: the twelve-hex prefix under the local mark. */
const shortWord = (address: Address): string => `#${address.digest.slice(0, 12)}`

/** The road back, stated in the refusal itself: a designation that left
 * the bounded window is not gone, and the fault must not read as loss
 * (a live model met "is not visible" for a label it had used and turned
 * to guessing instead of re-establishing). */
const RECOVERY = "only the current window's exact labels and written # addresses resolve; a departed value must be re-read by a standing address or re-admitted through its source"
const MARKDOWN_TARGET = /!?\[[^\]\r\n]*\]\((?:payload\s+)?([^()\s]+)\)/g
const LOCAL = /^#([0-9a-f]{12}|[0-9a-f]{64})$/
const BARE_DIGEST = /^(?:[0-9a-f]{12}|[0-9a-f]{64})$/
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
  /** designations two values claim: occupied, never decorated into another */
  readonly #ambiguous: ReadonlySet<string>
  readonly #byValue: ReadonlyMap<string, string>
  readonly #addressSyntax: ReadonlyMap<string, Address>

  constructor(addresses: Iterable<Address>, bindings: Iterable<readonly [string, Address]> = []) {
    const heldBindings = [...bindings]
    const unique = [...new Map([...addresses, ...heldBindings.map(([, address]) => address)].map((address) => [address.value, address])).values()]
      .sort((left, right) => left.value < right.value ? -1 : left.value > right.value ? 1 : 0)
    const prefixes = new Map<string, Address[]>()
    for (const address of unique) {
      const short = shortWord(address)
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
      const short = shortWord(address)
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
    this.#byDesignation = resolved
    this.#ambiguous = new Set([...candidates].flatMap(([designation, values]) => values.length === 1 ? [] : [designation]))
    this.#byValue = byValue
    this.#addressSyntax = addressSyntax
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
      const suffix = content.slice(at + 1)
      const values = blocksOf(suffix)
      if (suffix.length !== labels.length || values.length !== labels.length) continue
      return labels.map((label, index) => ({ label, address: values[index] as Address }))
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

  /** A word resolves as written, or — THE DECORATED LABEL — as a visible
   * label under the local mark or a leading `./`: `#research.md` and
   * `./research.md` name what `research.md` names, because the mark is the
   * model's own prior for "this is a reference" and a decoration is not a
   * different name (a live model was refused a program it had named). */
  resolve(word: string): Address | undefined {
    const local = localWord(word)
    if (local !== undefined) return this.#addressSyntax.get(local)
    const exact = this.#byDesignation.get(word)
    if (exact !== undefined || this.#ambiguous.has(word)) return exact
    const undecorated = this.#byDesignation.get(this.#undecorated(word) ?? "")
    if (undecorated !== undefined) return undecorated
    // THE BARE DIGEST: a 12- or 64-hex word without its mark names the
    // visible address whose digest it is — the mark is the window's own
    // decoration, and a model that drops it named the same value (a live
    // model stored a returned head as `76f6d030356c` and was refused)
    return BARE_DIGEST.test(word) ? this.#addressSyntax.get(`#${word}`) : undefined
  }

  #undecorated(word: string): string | undefined {
    if (word.startsWith("#")) return word.slice(1)
    if (word.startsWith("./")) return word.slice(2)
    return undefined
  }

  /** A marked label — `#shared-terminal` — is a reference in an argument
   * tree exactly when the bare label is visible; an unmarked label stays a
   * value, so a written filename never becomes a typed edge by accident. */
  #markedLabel(held: string): boolean {
    return held.startsWith("#") && localWord(held) === undefined && this.#byDesignation.has(held.slice(1))
  }

  /** THE WORDS OF A STRING that are references: the whole string when it is
   * an address or a marked label, else each whitespace-delimited word that
   * is one — the program tokens of a command line (`#shared-terminal
   * --title x`). Prose words stay values. */
  #referenceWords(held: string): readonly string[] {
    if (localWord(held) !== undefined || this.#markedLabel(held)) return [held]
    return held.split(/\s+/).filter((word) => localWord(word) !== undefined || this.#markedLabel(word))
  }

  #argumentReferenceScan(value: Json): Readonly<{ references: ReadonlyMap<string, Address>; invisible: readonly string[] }> {
    const references = new Map<string, Address>()
    const invisible: string[] = []
    eachString(value, (held) => {
      for (const word of this.#referenceWords(held)) {
        const address = this.resolve(word)
        if (address === undefined) invisible.push(word)
        else references.set(word, address)
      }
    })
    return { references, invisible }
  }

  /** Json has one universal reference form: an address or a visible label
   * under the local mark, standing as a whole string or as a whole word in
   * one. Every other string remains a value. The returned relation is
   * local to one argument tree and exposes no unused window capability. */
  argumentReferences(value: Json): ReadonlyMap<string, Address> {
    return this.#argumentReferenceScan(value).references
  }

  /** Validation and recording share one scan but have different terminal
   * laws: validation refuses an invisible explicit address while recording
   * retains every independently visible sibling reference. */
  assertArgumentReferences(value: Json): void {
    const invisible = this.#argumentReferenceScan(value).invisible[0]
    if (invisible !== undefined) throw new Error(`address ${invisible} is not visible — ${RECOVERY}`)
  }

  references(value: Json | Content): readonly Address[] {
    const out: Address[] = []
    eachString(value, (held) => {
      const exact = this.resolve(held)
      if (exact !== undefined) out.push(exact)
      for (const word of this.#referenceWords(held)) {
        const marked = this.resolve(word)
        if (marked !== undefined) out.push(marked)
      }
      for (const match of held.matchAll(MARKDOWN_TARGET)) {
        const target = match[1]
        if (target === undefined) continue
        const address = this.resolve(target)
        if (address !== undefined) out.push(address)
      }
      for (const match of held.matchAll(ADDRESS_TOKEN)) {
        const hash = this.resolve(match[0])
        if (hash !== undefined) out.push(hash)
      }
    })
    return Address.unique(out)
  }

  assertVisibleReferences(value: Json): void {
    eachString(value, (held) => {
      if (localWord(held) !== undefined && this.resolve(held) === undefined) throw new Error(`address ${held} is not visible`)
      for (const match of held.matchAll(ADDRESS_TOKEN)) {
        if (this.resolve(match[0]) === undefined) throw new Error(`address ${match[0]} is not visible`)
      }
    })
  }

  operand(value: unknown): Address {
    if (typeof value !== "string" || value === "") throw new Error("an operand must be one visible designation")
    const address = this.resolve(value) ?? this.#embedded(value)
    if (address === undefined) {
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
        throw new Error(`designation ${value} is a URL, not a memory address — an operand is a visible label or a written # address`)
      }
      if (value.includes("/")) throw new Error(`designation ${value} is not visible — no visible binding is a prefix of this path; ${RECOVERY}`)
      if (BARE_DIGEST.test(value)) throw new Error(`designation ${value} reads as an address digest, but no visible address bears it — copy the # address exactly as the window shows it; ${RECOVERY}`)
      throw new Error(`designation ${value} is not visible — ${RECOVERY}`)
    }
    return address
  }

  /** THE WINDOW'S OWN SPELLING read back: a designation that is prose around
   * exactly one visible address token — `payload #e914…`, `#e914… (text/plain,
   * 110311 bytes)` — names that address; the words are the label the window
   * itself printed beside it (a live model copied a payload stub whole and
   * was refused the value it pointed at). Two tokens name nothing: the
   * operand would be a guess. */
  #embedded(value: string): Address | undefined {
    // a string shaped as JSON is a smuggled structure, not prose: reading
    // its one token would silently drop the selection it tried to carry
    if (/^\s*[[{]/.test(value)) return undefined
    const tokens = [...new Set([...value.matchAll(ADDRESS_TOKEN)].map((match) => match[0]))]
    if (tokens.length !== 1) return undefined
    return this.resolve(tokens[0] as string)
  }

  /** A designation spelled as a path under one visible binding selects
   * inside that Tree: the longest visible binding is the root and the
   * remaining segments are its labels — graph selection through an admitted
   * capability, never a file-system lookup (a live model wrote the file's
   * workspace path after admitting its directory, the prior every file
   * tool teaches, and met "not visible" for a value standing in view). */
  locate(value: unknown): Readonly<{ address: Address; path: readonly string[] }> {
    if (typeof value === "string" && value.includes("/") && this.resolve(value) === undefined) {
      let root: string | undefined
      for (const designation of this.#byDesignation.keys()) {
        if (value.startsWith(`${designation}/`) && (root === undefined || designation.length > root.length)) root = designation
      }
      if (root !== undefined) {
        return { address: this.#byDesignation.get(root) as Address, path: value.slice(root.length + 1).split("/").filter((label) => label !== "") }
      }
    }
    return { address: this.operand(value), path: [] }
  }

  /** THE RECORDED REFERENCES of one argument tree: every address spelling
   * in it — a whole string, a Markdown target, an embedded token — read
   * against the typed parents that recorded it. A historically invariant
   * reading: no window, no policy. A spelling no parent records uniquely
   * yields undefined — the tree was never committed as it stands. */
  static recordedReferences(value: Json, parents: readonly Address[]): readonly Address[] | undefined {
    const out: Address[] = []
    let unrecorded = false
    eachString(value, (held) => {
      const spellings = [held, ...[...held.matchAll(MARKDOWN_TARGET)].map((match) => match[1]), ...[...held.matchAll(ADDRESS_TOKEN)].map((match) => match[0])]
      for (const spelling of spellings) {
        if (spelling === undefined || localWord(spelling) === undefined) continue
        const address = Resolver.recorded(spelling, parents)
        if (address === undefined) unrecorded = true
        else out.push(address)
      }
    })
    return unrecorded ? undefined : Address.unique(out)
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
