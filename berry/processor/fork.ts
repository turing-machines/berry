import { Address } from "../memory/address.ts"
import type { Block, Call } from "../memory/block.ts"
import { callsOf } from "../memory/block.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Graph } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"
import { Lineage } from "./lineage.ts"
import { Resolver } from "./resolver.ts"

/** The exact local grammar of a processor-minted frame entry. The entry is
 * the child's initial head and stable frame identity; this record only names
 * the call slot that caused the fork. */
export const forkOf = (block: Block): number | undefined => {
  if (block.provenance !== "processor" || block.body.kind !== "output") return undefined
  const { status, items, continuation, usage } = block.body
  if (status !== "completed" || items.length !== 1 || continuation !== undefined || usage !== undefined) return undefined
  const [part] = items
  if (part?.kind !== "json" || !CanonicalCodec.isRecord(part.value) || Object.keys(part.value).length !== 1) return undefined
  const fork = part.value["fork"]
  return Number.isSafeInteger(fork) && (fork as number) >= 0 ? fork as number : undefined
}

/** The frame's complete edge vector, derived from the caller and call. */
export const forkParentsOf = (graph: Graph, caller: Block, call: Call): readonly Address[] | undefined => {
  const parents = graph.parents(caller.address)
  const lead = parents[0]
  if (lead === undefined) return undefined
  const references = Resolver.recordedReferences(call.args, parents)
  return references === undefined ? undefined : Address.unique([lead, caller.address, ...references])
}

/** The call denoted by an authenticated frame entry. The entry stores only
 * its slot; the caller output is the one copy of the call and its arguments. */
export const frameCallOf = (memory: Memory, graph: Graph, block: Block): Call | undefined => {
  const at = forkOf(block)
  if (at === undefined) return undefined
  const callerAddress = block.parents[1]
  if (callerAddress === undefined) return undefined
  const caller = memory.get(callerAddress)
  if (caller?.body.kind !== "output") return undefined
  const call = callsOf(caller.body.items)[at]
  if (call?.tool !== "call") return undefined
  const expected = forkParentsOf(graph, caller, call)
  return expected !== undefined && Address.same(expected, block.parents) ? call : undefined
}

/** The nearest processor-minted frame entry on one selected primary line.
 * A returned child head already authenticates this relation; storing the
 * frame again on the caller's return would be a second account of one fact. */
export const frameOf = (memory: Memory, graph: Graph, head: Address): Address | undefined => {
  try {
    return new Lineage(memory, graph, head).blocks.findLast((block) => frameCallOf(memory, graph, block) !== undefined)?.address
  } catch (error) {
    if (!(error instanceof Error)) throw error
    throw new Error(error.message.replace(/^(?:the )?lineage/, "frame lineage"))
  }
}
