import type { Hash } from "../tape/hash.ts"
import type { Block } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Context, Store } from "./compile.ts"
import { compile } from "./compile.ts"
import { registersOf } from "./registers.ts"
import type { ToolDefinition } from "./tools.ts"
import type { Limits } from "./limits.ts"
import type { Policy } from "./policy.ts"

/**
 * REPLAY (T13): the configuration is a function of the log; every window
 * the executor ever saw is recomputed from the records without one call
 * to the oracle. The fold walks the chain from the head back to its root
 * along parents[0] and recompiles each step's window from the registers
 * the records carry — the witness of Rep: two runs with equal logs are
 * indistinguishable, and the registers before each step are exactly what
 * restore reads from the record before it.
 */
export type Replayed = Readonly<{ record: Hash; context: Context }>

/** THE CHAIN of a computation: from its head back to its genesis along
 * parents[0] — the spine every record leads with — read genesis-first. */
export const chainOf = (read: BlockReader, head: Hash): readonly Block[] => {
  const chain: Block[] = []
  let at: Hash | undefined = head
  while (at !== undefined) {
    const block = read(at)
    if (block === undefined) break
    chain.push(block)
    at = block.parents[0]
  }
  return chain.reverse()
}

export const replay = (store: Store, head: Hash, tools: readonly ToolDefinition[], policy: Policy, limits: Limits): readonly Replayed[] => {
  const out: Replayed[] = []
  for (const block of chainOf(store.read, head)) {
    if (block.body.kind !== "output") continue
    const before = block.parents[0]
    if (before === undefined) continue
    out.push({ record: block.id, context: compile(store, registersOf(store.read, before), tools, policy.compile, limits) })
  }
  return out
}
