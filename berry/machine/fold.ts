import type { Hash } from "../tape/hash.ts"
import type { Tape } from "../tape/tape.ts"
import type { Block, HeadId, Name } from "../tape/block.ts"
import { CONFIG_PINS, decodeBlock } from "../tape/block.ts"

/**
 * The fold (§5): everything the machine knows about a head folds out of the
 * head's own trace. HeadState is a return type — a second truth has nowhere
 * to live. Erase every materialization and refolding one tape restores the
 * machine bit-for-bit (§12.2).
 */

export type HeadState = Readonly<{
  tip: Hash
  status: "open" | "closed"
  inputQueue: readonly Hash[]
  bindings: ReadonlyMap<Name, Hash>
  config: Readonly<{
    system?: Hash
    model?: Hash
    after?: Hash
    tools?: readonly Name[]
  }>
}>

export type BlockReader = (hash: Hash) => Block | undefined

/** The fold reads and scans; the writing port is out of its type reach —
 * §10.1 confinement of the one := extends to every derivation. */
export type Scannable = Pick<Tape, "scan">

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

type Mutable = {
  tip?: Hash
  status: "open" | "closed"
  inputQueue: Hash[]
  consumed: Set<string>
  bindings: Map<Name, Hash>
  config: { system?: Hash; model?: Hash; after?: Hash; tools?: Name[] }
}

/** The trap a result answers: read through its own output block. */
const callOf = (read: BlockReader, resultCall: Hash): Readonly<{ tool: Name; args: unknown }> | undefined => {
  const output = read(resultCall)
  if (output === undefined || output.body.kind !== "output") return undefined
  return output.body.completion.call
}

/** The one application of a standing name (§7): whether it arrives in a
 * boot block or a recorded bind result, a reserved name configures and any
 * other name binds — one road into the state. */
const applyBind = (state: Mutable, name: string, bound: Hash | null, tools?: readonly Name[]): void => {
  if (name === "tools") {
    if (tools !== undefined) state.config.tools = [...tools]
    return
  }
  if ((CONFIG_PINS as readonly string[]).includes(name)) {
    if (bound === null) delete state.config[name as "system" | "model" | "after"]
    else state.config[name as "system" | "model" | "after"] = bound
    return
  }
  if (bound === null) state.bindings.delete(name)
  else state.bindings.set(name, bound)
}

/**
 * One scan pass over the tape derives one head whole. Blocks of the head in
 * tape order; the boot block is the fold's base case; bind results re-bind;
 * an answered close-trap closes; inputs not yet drawn into the trace are the
 * queue.
 */
export const foldHead = (tape: Scannable, read: BlockReader, head: HeadId): HeadState | undefined => {
  const state: Mutable = { status: "open", inputQueue: [], consumed: new Set(), bindings: new Map(), config: {} }
  const inputs: Hash[] = []
  let seen = false
  for (const hash of tape.scan()) {
    const block = read(hash)
    if (block === undefined || block.head !== head) continue
    seen = true
    const body = block.body
    if (body.kind === "input") {
      inputs.push(block.id)
      continue
    }
    if (body.kind === "boot") {
      // restart does not exist (§7), in the reader too: the first boot is
      // the base case; any later boot block is inert
      if (state.tip !== undefined) continue
      state.tip = block.id
      for (const [name, bound] of Object.entries(body.bindings)) applyBind(state, name, bound as unknown as Hash)
      for (const pin of CONFIG_PINS) {
        const held = body.config[pin]
        if (held !== undefined) applyBind(state, pin, held)
      }
      if (body.config.tools !== undefined) applyBind(state, "tools", null, body.config.tools)
      continue
    }
    if (body.kind === "output" || body.kind === "result") {
      // the trajectory is the chain (§5): a block extends the trace only
      // from its edge — an unchained or forked write is inert to the fold
      if (state.tip === undefined || block.parents[0] !== state.tip) continue
      state.tip = block.id
      // only an output draws inputs into the turn; a result's parents are
      // its call and data pins — they deliver nothing and consume nothing
      if (body.kind === "output") for (const parent of block.parents) state.consumed.add(parent as string)
      if (body.kind === "result") {
        const call = callOf(read, body.call)
        if (call?.tool === "bind") {
          const record = body.content.find((part) => part.kind === "json")
          if (record !== undefined && record.kind === "json" && typeof record.value === "object" && record.value !== null && !Array.isArray(record.value)) {
            const named = record.value as { [key: string]: unknown }
            if ("fault" in named) continue // a fault teaches; it re-binds nothing
            const name = named["name"]
            const bound = named["block"]
            const mask = named["tools"]
            if (typeof name === "string" && (bound === null || typeof bound === "string")) {
              applyBind(
                state,
                name,
                bound === null ? null : (bound as Hash),
                Array.isArray(mask) ? mask.filter((held): held is Name => typeof held === "string") : undefined,
              )
            }
          }
        }
        if (call?.tool === "close") {
          // the pair closes only the head it names (or its own head when it
          // names none): a foreign close never closes the asker — the same
          // answered pair rides both traces, but only one is the target
          const named =
            typeof call.args === "object" && call.args !== null && !Array.isArray(call.args)
              ? (call.args as { [key: string]: unknown })["head"]
              : undefined
          if (named === undefined || named === "" || named === (head as string)) state.status = "closed"
        }
      }
    }
    // unknown kinds: inert (§3 forward compatibility)
  }
  if (!seen || state.tip === undefined) return undefined
  return {
    tip: state.tip,
    status: state.status,
    inputQueue: inputs.filter((id) => !state.consumed.has(id as string)),
    bindings: state.bindings,
    config: {
      ...(state.config.system === undefined ? {} : { system: state.config.system }),
      ...(state.config.model === undefined ? {} : { model: state.config.model }),
      ...(state.config.after === undefined ? {} : { after: state.config.after }),
      ...(state.config.tools === undefined ? {} : { tools: [...state.config.tools] }),
    },
  }
}

/** Every head the tape has seen, in first-appearance order. */
export const listHeads = (tape: Scannable, read: BlockReader): readonly HeadId[] => {
  const out: HeadId[] = []
  for (const hash of tape.scan()) {
    const block = read(hash)
    if (block !== undefined && !out.includes(block.head)) out.push(block.head)
  }
  return out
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
 * its tip is an output whose completion traps and no result names it.
 */
export const unansweredTrap = (read: BlockReader, state: HeadState): Hash | undefined => {
  const tip = read(state.tip)
  if (tip === undefined || tip.body.kind !== "output") return undefined
  return tip.body.completion.stop === "trap" ? tip.id : undefined
}
