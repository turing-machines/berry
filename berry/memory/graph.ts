import { Address } from "./address.ts"
import type { Block } from "./block.ts"
import type { MemoryEntry } from "./memory.ts"
import { Memory, MemoryFault } from "./memory.ts"

export class MemoryClosure {
  readonly roots: readonly Address[]
  readonly entries: readonly MemoryEntry[]
  readonly #addresses: ReadonlySet<string>

  constructor(roots: readonly Address[], entries: readonly MemoryEntry[]) {
    this.roots = [...roots]
    this.entries = [...entries]
    this.#addresses = new Set(entries.map((entry) => entry.address.value))
    Object.freeze(this.roots)
    Object.freeze(this.entries)
    Object.freeze(this)
  }

  has(address: Address): boolean {
    return this.#addresses.has(address.value)
  }
}

/** Structural queries over Merkle memory. No query enumerates the store. */
export class MemoryGraph {
  readonly #memory: Memory

  constructor(memory: Memory) {
    this.#memory = memory
  }

  closure(roots: readonly Address[], below: ReadonlySet<string> = new Set()): MemoryClosure {
    const entries: MemoryEntry[] = []
    const seen = new Set<string>()
    const stack: Array<{ entry: MemoryEntry; block: Block | undefined; next: number }> = []
    const enter = (address: Address): void => {
      if (seen.has(address.value) || below.has(address.value)) return
      seen.add(address.value)
      const entry = this.#memory.entry(address)
      if (entry === undefined) throw new MemoryFault("parents_missing", `closure reaches absent address ${address}`)
      const block = entry.domain === "record" ? this.#memory.read(address) : undefined
      stack.push({ entry, block, next: 0 })
    }
    for (const root of roots) {
      enter(root)
      while (stack.length > 0) {
        const frame = stack[stack.length - 1] as { entry: MemoryEntry; block: Block | undefined; next: number }
        const parent = frame.block?.parents[frame.next]
        if (parent !== undefined) {
          frame.next += 1
          enter(parent)
        } else {
          stack.pop()
          entries.push(frame.entry)
        }
      }
    }
    return new MemoryClosure(roots, entries)
  }

  range(base: readonly Address[], head: readonly Address[]): MemoryClosure {
    const below = new Set(this.closure(base).entries.map((entry) => entry.address.value))
    for (const address of base) below.add(address.value)
    return this.closure(head, below)
  }

  tips(addresses: readonly Address[]): readonly Address[] {
    const namedAsParent = new Set<string>()
    for (const entry of this.closure(addresses).entries) {
      if (entry.domain !== "record") continue
      const block = this.#memory.read(entry.address)
      if (block !== undefined) for (const parent of block.parents) namedAsParent.add(parent.value)
    }
    const out: Address[] = []
    for (const address of addresses) {
      if (!namedAsParent.has(address.value) && !out.some((held) => held.equals(address))) out.push(address)
    }
    return out
  }

  meet(left: Address, right: Address): readonly Address[] {
    const ofLeft = new Set(this.closure([left]).entries.map((entry) => entry.address.value))
    const common = this.closure([right]).entries.map((entry) => entry.address).filter((address) => ofLeft.has(address.value))
    return this.tips(common)
  }
}
