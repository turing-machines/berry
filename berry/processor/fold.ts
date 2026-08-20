import type { Hash } from "../tape/hash.ts"
import { isJsonRecord } from "../tape/hash.ts"
import type { Tape } from "../tape/tape.ts"
import type { Block, Name } from "../tape/block.ts"
import { decodeBlock } from "../tape/block.ts"
import type { Registers } from "./registers.ts"

/**
 * The fold (§5): the chain's facts derive from the tape — the edge, the
 * terminal, the queue. Nothing else lives here: registers are the
 * processor's own (volatile) state, never a derivation of the medium.
 * Erase the cache and refolding one tape restores the chain bit-for-bit
 * (§12.2).
 */

export type Chain = Readonly<{
  /** The chain's edge; undefined until the first output starts the chain. */
  tip?: Hash
  status: "open" | "closed"
  inputQueue: readonly Hash[]
}>

/** What a cycle sees: the chain's facts plus the register file. */
export type State = Readonly<{
  chain: Chain
  registers: Registers
}>

export type BlockReader = (hash: Hash) => Block | undefined

export const readerOf = (tape: Pick<Tape, "read">): BlockReader => {
  return (hash) => {
    let bytes: Uint8Array
    try {
      bytes = tape.read(hash)
    } catch {
      return undefined
    }
    return decodeBlock(hash, bytes)
  }
}

/** The trap a result answers: read through its own output block. */
const callOf = (read: BlockReader, resultCall: Hash): Readonly<{ tool: Name; args: unknown }> | undefined => {
  const output = read(resultCall)
  if (output === undefined || output.body.kind !== "output") return undefined
  return output.body.completion.call
}

/**
 * One scan pass over the tape derives the chain whole. The first output
 * starts the chain; outputs and results extend it only from its edge — an
 * unchained or forked write is inert. An answered close-trap is the
 * terminal. Inputs not yet drawn into the trace are the queue; standing
 * data (kind "data") is inert until fetched — it never queues.
 *
 * The fold reads and scans; the writing port is out of its type reach —
 * §10.1 confinement of the one := extends to every derivation.
 */
export const foldChain = (tape: Pick<Tape, "scan">, read: BlockReader): Chain => {
  let tip: Hash | undefined
  let status: "open" | "closed" = "open"
  const inputs: Hash[] = []
  const consumed = new Set<string>()
  for (const hash of tape.scan()) {
    const block = read(hash)
    if (block === undefined) continue
    const body = block.body
    if (body.kind === "input") {
      inputs.push(block.id)
      continue
    }
    if (body.kind === "output" || body.kind === "result") {
      // the trajectory is the chain (§5): the first output is the base
      // case; after that a block extends the trace only from its edge
      if (tip === undefined) {
        if (body.kind !== "output") continue // a result cannot start a chain
      } else if (block.parents[0] !== tip) {
        continue
      }
      tip = block.id
      // only an output draws inputs into the turn; a result's parents are
      // its call and data pins — they deliver nothing and consume nothing
      if (body.kind === "output") for (const parent of block.parents) consumed.add(parent as string)
      if (body.kind === "result" && callOf(read, body.call)?.tool === "close") {
        // a fault teaches; it closes nothing — only a clean pair is the terminal
        const record = body.content.find((part) => part.kind === "json")
        const faulted = record?.kind === "json" && isJsonRecord(record.value) && "fault" in record.value
        if (!faulted) status = "closed"
      }
    }
    // data and unknown kinds: inert (§3 forward compatibility)
  }
  return {
    ...(tip === undefined ? {} : { tip }),
    status,
    inputQueue: inputs.filter((id) => !consumed.has(id as string)),
  }
}

/** The slice's burn (§13 budgets): model cycles since the turn's last
 * boundary — a halt output, or the supervisor's own cut (a machine-
 * provenance watchdog) — walking the chain back from the tip. Derived,
 * never counted: the supervisor's clock is the tape. */
export const burnOf = (read: BlockReader, chain: Chain): number => {
  let cycles = 0
  let cursor = chain.tip
  while (cursor !== undefined) {
    const block = read(cursor)
    if (block === undefined) break
    if (block.body.kind === "output") {
      const stop = block.body.completion.stop
      if (stop === "halt") break
      if (stop === "watchdog" && block.provenance === "processor") break
      cycles += 1
    }
    cursor = block.parents[0]
  }
  return cycles
}

/** The reach (§2.1): the transitive closure of one root — every record
 * its subgraph holds. The unit of exchange reads and lands by this set. */
export const reach = (read: BlockReader, root: Hash): ReadonlySet<Hash> => {
  const held = new Set<Hash>()
  const queue: Hash[] = [root]
  while (queue.length > 0) {
    const cursor = queue.pop() as Hash
    if (held.has(cursor)) continue
    held.add(cursor)
    const block = read(cursor)
    if (block !== undefined) for (const parent of block.parents) queue.push(parent)
  }
  return held
}

/**
 * The pairing law's reader (§3): the trace ends on an unanswered trap when
 * its tip is an output whose completion traps and no result names it —
 * the dangling output itself comes back, ready to pair.
 */
export const unansweredTrap = (read: BlockReader, chain: Chain): Block | undefined => {
  if (chain.tip === undefined) return undefined
  const tip = read(chain.tip)
  if (tip === undefined || tip.body.kind !== "output") return undefined
  return tip.body.completion.stop === "trap" ? tip : undefined
}
