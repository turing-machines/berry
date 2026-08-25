import { Address } from "./address.ts"
import type { Block, Provenance } from "./block.ts"
import { BlockDraft } from "./block.ts"
import { CanonicalCodec } from "./codec.ts"
import type { Memory } from "./memory.ts"

export type TreeEntry = Readonly<{ label: string; address: Address }>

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

  /** Parse the extensional pairs separately from their derived canonical
   * order, so an operand boundary can normalize representation (§5, §8). */
  static declaration(content: readonly unknown[]): Readonly<{ labels: readonly string[]; order: readonly number[] }> | undefined {
    const json = new CanonicalCodec()
    const at = content.findIndex((part) => json.isRecord(part) && part["kind"] === "json" && json.isRecord(part["value"]) && Object.hasOwn(part["value"], "tree"))
    if (at < 0) return
    if (at !== 0) throw new Error("tree manifest must be the first content part")
    const [manifest, ...parts] = content
    if (!json.isRecord(manifest) || manifest["kind"] !== "json" || !json.isRecord(manifest["value"]) || Object.keys(manifest["value"]).length !== 1) {
      throw new Error("tree manifest is invalid")
    }
    const table = manifest["value"]["tree"]
    if (!Array.isArray(table) || table.some((label) => typeof label !== "string")) {
      throw new Error("tree manifest must contain one string array")
    }
    const labels = table as readonly string[]
    if (labels.length !== parts.length) throw new Error("tree manifest does not name every part")
    const ordered = labels.map((label, position) => ({ label, position })).sort((left, right) => compare(left.label, right.label))
    for (const [order, entry] of ordered.entries()) {
      const { label } = entry
      if (label === "") throw new Error("tree label must not be empty")
      if (ordered[order - 1]?.label === label) throw new Error(`tree label occurs twice: ${label}`)
      const part = parts[entry.position]
      if (!json.isRecord(part) || part["kind"] !== "block") throw new Error(`tree label ${label} does not name a block part`)
    }
    return { labels, order: ordered.map((entry) => entry.position) }
  }

  /** A `tree` key declares the arrangement; malformed or non-canonical
   * durable declarations never silently degrade to unrelated data. */
  static assertDeclaration(content: readonly unknown[]): void {
    const declaration = Tree.declaration(content)
    if (declaration === undefined) return
    Tree.#assertOrder(declaration)
  }

  static #assertOrder(declaration: Readonly<{ labels: readonly string[]; order: readonly number[] }>): void {
    const displaced = declaration.order.findIndex((position, at) => position !== at)
    if (displaced < 0) return
    throw new Error(`tree label ${declaration.labels[declaration.order[displaced] as number]} is not in canonical order`)
  }

  static #labels(content: readonly unknown[]): readonly string[] {
    const declaration = Tree.declaration(content)
    if (declaration === undefined) throw new Error("tree manifest is invalid")
    Tree.#assertOrder(declaration)
    return declaration.labels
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
