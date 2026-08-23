import type { Hash, Json } from "../tape/hash.ts"
import type { Block, Content } from "../tape/block.ts"
import { callsOf, contentOfBody } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import { SET, operandOf } from "./tools.ts"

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
 * nothing at the top; `env` — THE ENVIRONMENT (SECD's E): the record that
 * holds the executor's own state — what it carries across a move of the
 * cursor (the queue, the results, what stands done, by address) — or
 * nothing until it sets one. Between steps the executor holds nothing
 * (E3): its words are gone with the window they stood in, and a move
 * drops the stretch that held them; the environment is the one register
 * the executor writes and the machine keeps — the process's saved
 * context, shown at the top of every window (compile) under the input,
 * wherever the base stands. A child under a closed call starts with none;
 * the return restores the caller's.
 *
 * Registers as nodes: every output record carries base, frame and env,
 * and the record is the head — so the snapshot of a computation is one
 * name and restore reads it (T3, P§5.2). A `set` result between two
 * outputs moves the base and the env before the next output records
 * them; restore replays those results, so the register file is a function
 * of the store at every moment (T13).
 */
export type Registers = Readonly<{ head: Hash; base: Hash; tag: Hash; frame: Hash | undefined; env: Hash | undefined }>

/** THE REGISTER NAMES — the symbols the executor may write in place of an
 * address: a register's name stands for its value at the moment of the
 * write (the assembler's `$`, git's HEAD; MOV base, head): `head` is the
 * step's own record — the turn being written, which has no spelled
 * address yet — the others the file the step compiled under. */
export const REGISTER_NAMES = ["head", "base", "tag", "frame", "env"] as const
export type RegisterName = (typeof REGISTER_NAMES)[number]
export const isRegisterName = (value: unknown): value is RegisterName => typeof value === "string" && (REGISTER_NAMES as readonly string[]).includes(value)
/** The value a register's name stands for, under a step whose record is `record`. */
export const registerNamed = (name: RegisterName, registers: Registers, record: Hash): Hash | undefined => (name === "head" ? record : registers[name])

/** The head write — the one non-monotone transition, the step's commit point. */
export const commit = (registers: Registers, head: Hash): Registers => ({ ...registers, head })

/** The snapshot of a computation is its head's name (T3). */
export const snapshot = (registers: Registers): Hash => registers.head

/** names(R): the registers' names — the initial substitution of the
 * visible set (Miller Lemma 3): a record may name them as parents. */
export const namesOf = (registers: Registers): readonly Hash[] =>
  [registers.head, registers.base, registers.tag, ...(registers.frame === undefined ? [] : [registers.frame]), ...(registers.env === undefined ? [] : [registers.env])]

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
 * the nearest output record (it carries base, frame, env, tag), then
 * re-apply the `set` results that followed it; before any output the
 * computation stands at its genesis — the tag the inputs wear is base
 * and tag — and the genesis block itself is its own base and tag.
 *
 * A `set` result NAMES WHAT THE EXECUTOR NAMED (the base's operand, the
 * env record — in that order, the base's block first when both were
 * written); the base's position is recomputed the way the loop computed
 * it — positionOf under the head the step compiled under (the call
 * record's parents[0]) and the base the call record carries — so the
 * answer speaks the executor's terms and the register file stays a
 * function of the store.
 */
export const registersOf = (read: BlockReader, head: Hash): Registers => {
  const after: Hash[] = [] // the results between the head and the last output, newest first
  let tag: Hash | undefined // the computation's tag, read off the first record met — an input before any output names it
  for (const block of spineOf(read, head)) {
    if (block.body.kind === "output") {
      let base = block.body.base
      let env = block.body.env
      // replay the results after the output: a `set` result moves the base and the env
      for (const id of after.reverse()) {
        const result = read(id)
        if (result === undefined || result.body.kind !== "result") continue
        const call = read(result.body.call)
        if (call === undefined || call.body.kind !== "output") continue
        const use = callsOf(call.body.completion)[result.body.at ?? 0]
        if (use?.tool !== SET) continue
        const written = setOf(read, call, use.args, contentOfBody(result.body))
        if (written.base !== undefined) base = written.base
        if (written.env !== undefined) env = written.env
      }
      return { head, base, tag: block.body.tag, frame: block.body.frame, env }
    }
    if (block.body.kind === "result" || block.body.kind === "input") {
      tag ??= block.body.tag
      after.push(block.id)
    }
  }
  // no output yet: the computation stands at its genesis — the tag block is base and tag (a head that is the genesis itself names itself)
  return { head, base: tag ?? head, tag: tag ?? head, frame: undefined, env: undefined }
}

/** The registers a `set` result wrote, read off the call's operands and the pair's blocks: the base's block stands first
 * when the call wrote `base`, the env's last when it wrote `env`; the base is the POSITION of the named block. */
const setOf = (read: BlockReader, call: Block, args: Json, content: Content): Readonly<{ base?: Hash; env?: Hash }> => {
  if (call.body.kind !== "output") return {}
  const blocks = content.flatMap((part) => (part.kind === "block" ? [part.block] : []))
  const asked = operandOf(args, "base")
  const wroteBase = asked !== undefined
  const wroteEnv = operandOf(args, "env") !== undefined
  const named = wroteBase ? blocks[0] : undefined
  // the position as the loop computed it — under the head the step compiled under (the call record's parents[0]) and the
  // base the record carries; `head` as the operand is the call record itself
  const position = named === undefined ? undefined : asked === "head" ? call.id : positionOf(read, call.parents[0] as Hash, call.body.base, named)
  const env = wroteEnv ? blocks[wroteBase ? 1 : 0] : undefined
  return { ...(position === undefined ? {} : { base: position }), ...(env === undefined ? {} : { env }) }
}
