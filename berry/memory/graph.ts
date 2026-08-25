import { Address } from "./address.ts"
import { Blob } from "./blob.ts"
import { Block, BlockCodec, BlockDraft } from "./block.ts"
import type { Entry } from "./memory.ts"
import { Memory, MemoryFault } from "./memory.ts"

const unique = (addresses: Iterable<Address>): readonly Address[] => {
  const out: Address[] = []
  for (const address of addresses) if (!out.some((held) => held.equals(address))) out.push(address)
  return Object.freeze(out)
}

/** One finite vertex selection in deterministic parent-before-child order. */
export class GraphSet {
  readonly entries: readonly Entry[]
  readonly #addresses: ReadonlySet<string>

  constructor(entries: Iterable<Entry>) {
    const held = [...entries]
    const names = new Set<string>()
    for (const entry of held) {
      if (names.has(entry.address.value)) throw new Error(`graph vertex occurs twice: ${entry.address}`)
      names.add(entry.address.value)
    }
    this.entries = Object.freeze(held)
    this.#addresses = names
    if (new.target === GraphSet) Object.freeze(this)
  }

  contains(address: Address): boolean {
    return this.#addresses.has(address.value)
  }

  get addresses(): readonly Address[] {
    return Object.freeze(this.entries.map((entry) => entry.address))
  }
}

/** The finite down-set named by an ordered root set. */
export class Closure extends GraphSet {
  readonly roots: readonly Address[]

  constructor(roots: Iterable<Address>, entries: Iterable<Entry>) {
    super(entries)
    const supplied = [...roots]
    this.roots = unique(supplied)
    if (this.roots.length !== supplied.length) throw new Error("closure root occurs twice")
    for (const root of this.roots) if (!this.contains(root)) throw new Error(`closure root is absent: ${root}`)
    const standing = new Set<string>()
    const byAddress = new Map(this.entries.map((entry) => [entry.address.value, entry] as const))
    const blocks = new BlockCodec()
    for (const entry of this.entries) {
      const bytes = entry instanceof Blob
        ? entry.bytes()
        : blocks.encode(new BlockDraft(entry.body, entry.provenance, entry.parents))
      const domain = entry instanceof Blob ? "blob" : "block"
      if (!Address.derive(domain, bytes).equals(entry.address)) throw new Error(`closure entry violates its address: ${entry.address}`)
      if (entry.size !== bytes.length) throw new Error(`closure entry has a false size: ${entry.address}`)
      if (entry instanceof Block) {
        for (const parent of entry.parents) if (!standing.has(parent.value)) throw new Error(`closure Block precedes parent ${parent}`)
      }
      standing.add(entry.address.value)
    }
    const reachable = new Set<string>()
    const visit = (address: Address): void => {
      if (reachable.has(address.value)) return
      reachable.add(address.value)
      const entry = byAddress.get(address.value)
      if (entry instanceof Block) for (const parent of entry.parents) visit(parent)
    }
    for (const root of this.roots) visit(root)
    if (reachable.size !== this.entries.length) throw new Error("closure contains an entry unreachable from its roots")
    Object.freeze(this)
  }
}

/** Structural algebra of the backwards-addressed immutable DAG (§5). */
export class Graph {
  readonly #memory: Memory

  constructor(memory: Memory) {
    this.#memory = memory
  }

  /** The local edge relation. Blobs have no outgoing references. */
  parents(address: Address): readonly Address[] {
    const entry = this.#entry(address)
    return entry instanceof Block ? entry.parents : []
  }

  /** ↓roots, ordered so every referenced entry precedes its referrer. */
  closure(roots: Iterable<Address>): Closure {
    const named = unique(roots)
    return new Closure(named, this.#walk(named, new Set()).entries)
  }

  /** Whether target belongs to ↓root. */
  reachable(root: Address, target: Address): boolean {
    return this.closure([root]).contains(target)
  }

  /** ↓heads \\ ↓bases. The result is a range, not generally a down-set. */
  difference(heads: Iterable<Address>, bases: Iterable<Address>): GraphSet {
    const excluded = new Set(this.closure(bases).addresses.map((address) => address.value))
    return this.#walk(unique(heads), excluded)
  }

  /** Maximal elements among the supplied addresses. */
  tips(addresses: Iterable<Address>): readonly Address[] {
    const candidates = unique(addresses)
    if (candidates.length === 0) return []
    const namedAsParent = new Set<string>()
    for (const entry of this.closure(candidates).entries) {
      if (!(entry instanceof Block)) continue
      for (const parent of entry.parents) namedAsParent.add(parent.value)
    }
    return Object.freeze(candidates.filter((address) => !namedAsParent.has(address.value)))
  }

  /** Maximal common ancestors; a general DAG may have zero, one, or many. */
  meet(left: Address, right: Address): readonly Address[] {
    const leftClosure = this.closure([left])
    const common = this.closure([right]).addresses.filter((address) => leftClosure.contains(address))
    return this.tips(common)
  }

  #walk(roots: readonly Address[], excluded: ReadonlySet<string>): GraphSet {
    const entries: Entry[] = []
    const seen = new Set<string>()
    const stack: Array<{ entry: Entry; next: number }> = []
    const enter = (address: Address): void => {
      if (seen.has(address.value) || excluded.has(address.value)) return
      seen.add(address.value)
      const entry = this.#entry(address)
      stack.push({ entry, next: 0 })
    }
    for (const root of roots) {
      enter(root)
      while (stack.length > 0) {
        const frame = stack[stack.length - 1] as { entry: Entry; next: number }
        const parent = frame.entry instanceof Block ? frame.entry.parents[frame.next] : undefined
        if (parent !== undefined) {
          frame.next += 1
          enter(parent)
        } else {
          stack.pop()
          entries.push(frame.entry)
        }
      }
    }
    return new GraphSet(entries)
  }

  #entry(address: Address): Entry {
    const entry = this.#memory.inspect(address)
    if (entry === undefined) throw new MemoryFault("parents_missing", `graph reaches absent address ${address}`)
    return entry
  }

}
