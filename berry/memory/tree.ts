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
    if (block.body.kind !== "data") throw new Error("tree must be a data block")
    const [manifest, ...parts] = block.body.content
    const json = new CanonicalCodec()
    if (manifest?.kind !== "json" || !json.isRecord(manifest.value) || Object.keys(manifest.value).length !== 1) {
      throw new Error("tree manifest is invalid")
    }
    const table = manifest.value["tree"]
    if (!json.isRecord(table)) throw new Error("tree manifest is invalid")
    const labels = Object.keys(table).sort(compare)
    if (labels.length !== parts.length) throw new Error("tree manifest does not name every part")
    const positions = new Set<number>()
    const entries: TreeEntry[] = []
    for (const [order, label] of labels.entries()) {
      if (label === "") throw new Error("tree label must not be empty")
      const position = table[label]
      if (!Number.isSafeInteger(position) || (position as number) < 1 || (position as number) > parts.length) {
        throw new Error(`tree label ${label} has an invalid part position`)
      }
      const at = position as number
      if (positions.has(at)) throw new Error(`tree part ${at} is named more than once`)
      if (at !== order + 1) throw new Error(`tree label ${label} is not in canonical part position`)
      positions.add(at)
      const part = block.body.content[at]
      if (part?.kind !== "block") throw new Error(`tree label ${label} does not name a block part`)
      entries.push({ label, address: part.block })
    }
    if (positions.size !== parts.length) throw new Error("tree manifest does not name every part")
    const expectedParents: Address[] = []
    for (const entry of entries) {
      if (!expectedParents.some((held) => held.equals(entry.address))) expectedParents.push(entry.address)
    }
    if (expectedParents.length !== block.parents.length || expectedParents.some((held, at) => !held.equals(block.parents[at] as Address))) {
      throw new Error("tree parents differ from its entries")
    }
    return new Tree(entries)
  }

  static of(block: Block | undefined): Tree | undefined {
    if (block?.body.kind !== "data") return undefined
    const manifest = block.body.content[0]
    const json = new CanonicalCodec()
    if (manifest?.kind !== "json" || !json.isRecord(manifest.value) || manifest.value["tree"] === undefined) return undefined
    return Tree.from(block)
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
    const table: Record<string, number> = {}
    for (const [at, entry] of this.entries.entries()) table[entry.label] = at + 1
    return BlockDraft.data([
      { kind: "json", value: { tree: table } },
      ...this.entries.map((entry) => ({ kind: "block" as const, block: entry.address })),
    ], provenance)
  }

  write(memory: Memory, provenance: Provenance = "world"): Address {
    return memory.append(this.draft(provenance))
  }
}
