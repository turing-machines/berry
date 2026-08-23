import type { Hash } from "../tape/hash.ts"
import type { Block } from "../tape/block.ts"
import { callsOf, contentOfBody } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import { SET_BASE } from "./tools.ts"

/**
 * The register file (P§6): the only mutable state of the processor, and
 * between steps it holds names alone (Rep). `head` — the tip of the
 * computation's chain, the one register whose write commits a step (T6:
 * the tip lives in no node); `base` — the window's cursor, decoupled from
 * the head (T17: two name registers or no universality; T12: the store may
 * grow faster than the window advances); `tag` — the computation's
 * identity, stamped into every record (the ASID: copied and compared,
 * never read); `frame` — the current call record under a closed call
 * (PC T5: K ::= HALT | RET h K, the frame is the call record itself), or
 * nothing at the top.
 *
 * Registers as nodes: every output record carries base and frame, and the
 * record is the head — so the snapshot of a computation is one name and
 * restore reads it (T3, P§5.2). A set_base result between two outputs
 * moves the base before the next output records it; restore replays those
 * results, so the register file is a function of the store at every
 * moment (T13).
 */
export type Registers = Readonly<{ head: Hash; base: Hash; tag: Hash; frame: Hash | undefined }>

/** The head write — the one non-monotone transition, the step's commit point. */
export const commit = (registers: Registers, head: Hash): Registers => ({ ...registers, head })

/** The snapshot of a computation is its head's name (T3). */
export const snapshot = (registers: Registers): Hash => registers.head

/** names(R): the registers' names — the initial substitution of the
 * visible set (Miller Lemma 3): a record may name them as parents. */
export const namesOf = (registers: Registers): readonly Hash[] =>
  [registers.head, registers.base, registers.tag, ...(registers.frame === undefined ? [] : [registers.frame])]

/**
 * THE SPINE — the chain of a computation, walked down from a name along
 * parents[0]: inputs, outputs and results, and the block the chain grows
 * from (the genesis, a data record — the tag), newest first, to `until`
 * (exclusive) or to the root. A record of another kind ends the walk:
 * the genesis is the last block yielded, and the image's records it
 * names are not the chain. The ONE walker — the loop's chain test, the
 * window's argument, restore, replay's chain and lineage all read the
 * spine through here (the chain walk has one home).
 */
export function* spineOf(read: BlockReader, from: Hash, until?: Hash): Iterable<Block> {
  let at: Hash | undefined = from
  while (at !== undefined && at !== until) {
    const block = read(at)
    if (block === undefined) return
    yield block
    if (block.body.kind !== "input" && block.body.kind !== "output" && block.body.kind !== "result") return
    at = block.parents[0]
  }
}

/** Whether a name stands on the spine behind a head. */
export const onSpine = (read: BlockReader, head: Hash, name: Hash): boolean => {
  for (const block of spineOf(read, head)) if (block.id === name) return true
  return false
}

/** THE POSITION OF A NAME ON THE CHAIN: every record has an address, but a place in time — a position among the
 * records of the chain — only the chain's records have; a value hanging off the chain (a stored note, a loaded record)
 * has the position of the chain record that brought it INTO THE WINDOW — the pair that answered the store, the result
 * that loaded it: the EARLIEST record of the stretch (head down to `until`, exclusive) whose parents hold the name, so
 * the cursor set to a value drops the stretch up to where the value entered and keeps what followed — the words that
 * cite it among them. A name of the chain stands for itself; a name no record of the stretch names has no position. */
export const positionOf = (read: BlockReader, head: Hash, until: Hash, name: Hash): Hash | undefined => {
  if (onSpine(read, head, name)) return name
  let earliest: Hash | undefined
  for (const block of spineOf(read, head, until)) if (block.parents.includes(name)) earliest = block.id
  return earliest
}

/**
 * RESTORE — the register file from a head name alone: walk the spine to
 * the nearest output record (it carries base, frame, tag), then re-apply
 * the set_base results that followed it; before any output the
 * computation stands at its genesis — the tag the inputs wear is base
 * and tag — and the genesis block itself is its own base and tag.
 */
export const registersOf = (read: BlockReader, head: Hash): Registers => {
  const after: Hash[] = [] // the results between the head and the last output, newest first
  let tag: Hash | undefined // the computation's tag, read off the first record met — an input before any output names it
  for (const block of spineOf(read, head)) {
    if (block.body.kind === "output") {
      let base = block.body.base
      // replay the results after the output: a set_base result moves the base
      for (const id of after.reverse()) {
        const result = read(id)
        if (result === undefined || result.body.kind !== "result") continue
        const call = read(result.body.call)
        if (call === undefined || call.body.kind !== "output") continue
        const use = callsOf(call.body.completion)[result.body.at ?? 0]
        if (use?.tool !== SET_BASE) continue
        const target = contentOfBody(result.body).find((part) => part.kind === "block")
        if (target?.kind === "block") base = target.block
      }
      return { head, base, tag: block.body.tag, frame: block.body.frame }
    }
    if (block.body.kind === "result" || block.body.kind === "input") {
      tag ??= block.body.tag
      after.push(block.id)
    }
  }
  // no output yet: the computation stands at its genesis — the tag block is base and tag (a head that is the genesis itself names itself)
  return { head, base: tag ?? head, tag: tag ?? head, frame: undefined }
}
