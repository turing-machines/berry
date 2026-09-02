import { Address } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Graph } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"
import { Lineage } from "./lineage.ts"

/** The exact local grammar of a processor-minted frame entry. The entry is
 * the child's initial head and stable frame identity; this record only names
 * the call slot that caused the fork. Graph authentication remains
 * Processor's responsibility. */
export const forkOf = (block: Block): Readonly<{ call: string; at: number }> | undefined => {
  if (block.provenance !== "processor" || block.body.kind !== "output") return undefined
  const { status, items, continuation, usage } = block.body
  if (status !== "completed" || items.length !== 2 || continuation !== undefined || usage !== undefined) return undefined
  const [part, call] = items
  if (call?.kind !== "call" || call.tool !== "call") return undefined
  if (part?.kind !== "json" || !CanonicalCodec.isRecord(part.value) || Object.keys(part.value).length !== 1) return undefined
  const fork = part.value["fork"]
  if (!CanonicalCodec.isRecord(fork) || Object.keys(fork).length !== 2) return undefined
  if (typeof fork["call"] !== "string" || !Number.isSafeInteger(fork["at"]) || (fork["at"] as number) < 0) return undefined
  return { call: fork["call"], at: fork["at"] as number }
}

/** The nearest processor-minted frame entry on one selected primary line.
 * A returned child head already authenticates this relation; storing the
 * frame again on the caller's return would be a second account of one fact. */
export const frameOf = (memory: Memory, graph: Graph, head: Address): Address | undefined => {
  try {
    return new Lineage(memory, graph, head).blocks.findLast((block) => forkOf(block) !== undefined)?.address
  } catch (error) {
    if (!(error instanceof Error)) throw error
    throw new Error(error.message.replace(/^(?:the )?lineage/, "frame lineage"))
  }
}
