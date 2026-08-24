import type { Block } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import { MemoryGraph } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"

/** The primary-parent chain selected by one head. */
export class Lineage {
  readonly blocks: readonly Block[]
  readonly #graph: MemoryGraph

  constructor(memory: Memory, head: Address) {
    const newest: Block[] = []
    const seen = new Set<string>()
    let cursor: Address | undefined = head
    while (cursor !== undefined) {
      if (seen.has(cursor.value)) throw new Error("the lineage is cyclic")
      seen.add(cursor.value)
      const block = memory.read(cursor)
      if (block === undefined) throw new Error(`lineage reaches absent record ${cursor}`)
      newest.push(block)
      cursor = block.parents[0]
    }
    this.blocks = Object.freeze(newest.reverse())
    this.#graph = new MemoryGraph(memory)
  }

  has(address: Address): boolean {
    return this.blocks.some((block) => block.address.equals(address))
  }

  after(address: Address): readonly Block[] | undefined {
    const at = this.blocks.findIndex((block) => block.address.equals(address))
    return at < 0 ? undefined : this.blocks.slice(at + 1)
  }

  stretch(from: Address, to: Address): readonly Block[] | undefined {
    const start = this.blocks.findIndex((block) => block.address.equals(from))
    const end = this.blocks.findIndex((block) => block.address.equals(to))
    return start < 0 || end < start ? undefined : this.blocks.slice(start, end + 1)
  }

  /** πL(x): the least lineage record whose closure contains x (§7). */
  project(address: Address): Address | undefined {
    const below = new Set<string>()
    for (const block of this.blocks) {
      const delta = this.#graph.closure([block.address], below)
      for (const entry of delta.entries) below.add(entry.address.value)
      if (delta.has(address)) return block.address
    }
    return undefined
  }
}
