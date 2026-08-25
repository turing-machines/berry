import { Address } from "./address.ts"
import type { Block, Provenance } from "./block.ts"
import { BlockDraft } from "./block.ts"
import { CanonicalCodec } from "./codec.ts"
import type { Json } from "./codec.ts"
import type { Memory } from "./memory.ts"

export type TreeEntry = Readonly<{ label: string; address: Address }>
type DeclarationPart = Readonly<{ kind: string; value?: Json }>

const compare = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0

/** A canonical finite labelled map expressed by one data Block (§5). */
export class Tree {
  readonly entries: readonly TreeEntry[]
  readonly #byLabel: ReadonlyMap<string, Address>

  constructor(entries: Iterable<TreeEntry> = []) {
    const ordered = [...entries].map((entry) => Object.freeze({ label: entry.label, address: entry.address }))
      .sort((left, right) => compare(left.label, right.label))
    const byLabel = new Map<string, Address>()
    for (const entry of ordered) {
      if (entry.label === "") throw new Error("tree label must not be empty")
      if (byLabel.has(entry.label)) throw new Error(`tree label occurs twice: ${entry.label}`)
      byLabel.set(entry.label, entry.address)
    }
    this.entries = Object.freeze(ordered)
    this.#byLabel = byLabel
    Object.freeze(this)
  }

  static from(block: Block): Tree {
    return Tree.#from(block)
  }

  /** A leading `tree` key declares the arrangement; declarations never
   * silently degrade to unrelated data after an operand mistake (§5, §8). */
  static assertDeclaration(content: readonly DeclarationPart[]): void {
    const json = new CanonicalCodec()
    const at = content.findIndex((part) => part.kind === "json" && json.isRecord(part.value) && Object.hasOwn(part.value, "tree"))
    if (at < 0) return
    if (at !== 0) throw new Error("tree manifest must be the first content part")
    Tree.#labels(content)
  }

  static #labels(content: readonly DeclarationPart[]): readonly string[] {
    const [manifest, ...parts] = content
    const json = new CanonicalCodec()
    if (manifest?.kind !== "json" || !json.isRecord(manifest.value) || Object.keys(manifest.value).length !== 1) {
      throw new Error("tree manifest is invalid")
    }
    const table = manifest.value["tree"]
    if (!Array.isArray(table) || table.some((label) => typeof label !== "string")) {
      throw new Error("tree manifest must contain one string array")
    }
    const labels = table as readonly string[]
    if (labels.length !== parts.length) throw new Error("tree manifest does not name every part")
    for (const [order, label] of labels.entries()) {
      if (label === "") throw new Error("tree label must not be empty")
      const prior = labels[order - 1]
      if (prior !== undefined && compare(prior, label) >= 0) throw new Error(`tree label ${label} is not in canonical order`)
      if (parts[order]?.kind !== "block") throw new Error(`tree label ${label} does not name a block part`)
    }
    return labels
  }

  static #from(source: Pick<Block, "body" | "parents">): Tree {
    if (source.body.kind !== "data") throw new Error("tree must be a data block")
    const labels = Tree.#labels(source.body.content)
    const parts = source.body.content.slice(1)
    const entries: TreeEntry[] = []
    for (const [order, label] of labels.entries()) {
      const part = parts[order]
      if (part?.kind !== "block") throw new Error(`tree label ${label} does not name a block part`)
      entries.push({ label, address: part.block })
    }
    const expectedParents: Address[] = []
    for (const entry of entries) {
      if (!expectedParents.some((held) => held.equals(entry.address))) expectedParents.push(entry.address)
    }
    if (expectedParents.length !== source.parents.length || expectedParents.some((held, at) => !held.equals(source.parents[at] as Address))) {
      throw new Error("tree parents differ from its entries")
    }
    return new Tree(entries)
  }

  static of(block: Block | undefined): Tree | undefined {
    if (block?.body.kind !== "data") return undefined
    const manifest = block.body.content[0]
    const json = new CanonicalCodec()
    if (manifest?.kind !== "json" || !json.isRecord(manifest.value) || manifest.value["tree"] === undefined) return undefined
    try {
      return Tree.from(block)
    } catch {
      return undefined
    }
  }

  static at(memory: Memory, root: Address, path: readonly string[]): Address | undefined {
    let cursor = root
    for (const label of path) {
      const block = memory.read(cursor)
      if (block === undefined) return undefined
      const next = Tree.from(block).get(label)
      if (next === undefined) return undefined
      cursor = next
    }
    return cursor
  }

  get(label: string): Address | undefined {
    return this.#byLabel.get(label)
  }

  draft(provenance: Provenance = "world"): BlockDraft {
    return BlockDraft.data([
      { kind: "json", value: { tree: this.entries.map((entry) => entry.label) } },
      ...this.entries.map((entry) => ({ kind: "block" as const, block: entry.address })),
    ], provenance)
  }

  write(memory: Memory, provenance: Provenance = "world"): Address {
    return memory.append(this.draft(provenance))
  }
}
