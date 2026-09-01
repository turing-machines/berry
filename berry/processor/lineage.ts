import type { Block } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import type { Graph } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"

/** The primary-parent chain selected by one head. */
export class Lineage {
  readonly blocks: readonly Block[]
  readonly #graph: Graph

  constructor(memory: Memory, graph: Graph, head: Address) {
    const newest: Block[] = []
    const seen = new Set<string>()
    let cursor: Address | undefined = head
    while (cursor !== undefined) {
      if (seen.has(cursor.value)) throw new Error("the lineage is cyclic")
      seen.add(cursor.value)
      const block = memory.get(cursor)
      if (block === undefined) throw new Error(`lineage reaches absent Block ${cursor}`)
      newest.push(block)
      cursor = graph.parents(block.address)[0]
    }
    this.blocks = Object.freeze(newest.reverse())
    this.#graph = graph
    Object.freeze(this)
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

  /** πL(x): the least lineage Block whose closure contains x (§7). */
  project(address: Address): Address | undefined {
    let preceding: Address[] = []
    for (const block of this.blocks) {
      const delta = this.#graph.difference([block.address], preceding)
      if (delta.contains(address)) return block.address
      preceding = [block.address]
    }
    return undefined
  }
}
