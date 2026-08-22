import type { Hash } from "../tape/hash.ts"
import type { Block } from "../tape/block.ts"
import { callsOf } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Context, Store } from "./compile.ts"
import { compile } from "./compile.ts"
import type { Registers } from "./registers.ts"
import type { ToolDefinition } from "./tools.ts"
import { CALL, permittedOf } from "./tools.ts"
import type { Limits } from "./limits.ts"

/**
 * REPLAY (T13): the configuration is a function of the log; every window
 * the executor ever saw is recomputed from the records without one call
 * to the oracle. The fold walks the chain from the head back to its root
 * along parents[0] and recompiles each step's window from the registers
 * the records carry — the witness of Rep: two runs with equal logs are
 * indistinguishable. REGISTERS AS NODES: the registers before a step are
 * the output record's own fields — head = its parents[0], base, tag and
 * frame as the record wrote them (the step records the file it compiled
 * under; dispatch moves base and frame only after, and the next record
 * carries the move) — so the fold reads each window off one record, no
 * walk, and a closed call's child replays under its own frame.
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

/** THE LINEAGE of a computation: every record it wrote, oldest first —
 * the spine, and where a resume result pairs a closed call, the child's
 * own chain spliced between the call record and the resume (the child
 * ran there; its records hang off the resume as a link, not on the
 * spine). `until` bounds a child's chain at its call record. */
export const lineageOf = (read: BlockReader, head: Hash, until?: Hash): readonly Block[] => {
  const newestFirst: Block[] = []
  let at: Hash | undefined = head
  while (at !== undefined && at !== until) {
    const block = read(at)
    if (block === undefined) break
    newestFirst.push(block)
    if (block.body.kind === "result") {
      const call = read(block.body.call)
      const use = call?.body.kind === "output" ? callsOf(call.body.completion)[block.body.at ?? 0] : undefined
      const value = block.body.content.find((part) => part.kind === "block")
      if (use?.tool === CALL && value?.kind === "block") newestFirst.push(...[...lineageOf(read, value.block, block.body.call)].reverse())
    }
    at = block.parents[0]
  }
  return newestFirst.reverse()
}

export const replay = (store: Store, head: Hash, tools: readonly ToolDefinition[], limits: Limits): readonly Replayed[] => {
  const out: Replayed[] = []
  for (const block of lineageOf(store.read, head)) {
    if (block.body.kind !== "output") continue
    const before = block.parents[0]
    if (before === undefined) continue
    const registers: Registers = { head: before, base: block.body.base, tag: block.body.tag, frame: block.body.frame }
    out.push({ record: block.id, context: compile(store, registers, permittedOf(store.read, tools, registers), limits) })
  }
  return out
}
