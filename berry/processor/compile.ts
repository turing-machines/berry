import type { Hash, Json } from "../tape/hash.ts"
import type { Content } from "../tape/block.ts"
import { contentOfBody } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Chain } from "./chain.ts"
import { walkWindow } from "./chain.ts"
import type { Registers } from "./registers.ts"
import { projectRegisters } from "./registers.ts"
import { columnOf } from "./resolve.ts"

/**
 * The compiler (§4): microcode. A pure, byte-deterministic function of the
 * tape, the register file and the monitor's optional address selection —
 * the same operands compile to a byte-equal context, twice (§12.3). The
 * walk goes from the tip back to `after` (the visibility cursor) or to the
 * chain's base; a selection projects its context's non-contiguous segments,
 * and pending inputs enter at the end.
 */

export type Context = Readonly<{
  system: readonly Json[]
  messages: readonly Json[]
  /** The mask (§5): which trap-table entries project onto the wire; absent
   * means the whole table projects. Enforcement stays in the step — the
   * projection is a courtesy the fault backstops. */
  tools?: readonly string[]
}>

// Content parts are exact Json shapes; the canonical serializer sorts keys
const jsonOfContent = (content: Content): Json => content as unknown as Json

const contentOf = (read: BlockReader, hash: Hash): Content => {
  const block = read(hash)
  return block === undefined ? [] : contentOfBody(block.body)
}

export const compile = (read: BlockReader, chain: Chain, registers: Registers, selected?: ReadonlySet<Hash>): Context => {
  // the constant part: the system declaration's pinned contents
  const system: Json[] = []
  if (registers.system !== undefined) {
    system.push(jsonOfContent(contentOf(read, registers.system)))
  }
  // §8: the register file projects into the context as a mapped region —
  // the model reads the device's registers by ordinary fetch; data, never
  // instructions.
  const { bindings, control, mask } = projectRegisters(registers)
  if (Object.keys(bindings).length > 0 || Object.keys(control).length > 0 || mask !== undefined) {
    const region = { processor: { bindings, ...control, ...(mask === undefined ? {} : { tools: mask }) } }
    system.push([{ kind: "json", value: region }] as unknown as Json)
  }

  // THE ADDRESS COLUMN: every window message wears its record's short id
  // — twelve hex of the digest, the git/docker canon — so the compiled
  // context reads as ADDRESSED memory (the listing's left margin, the
  // debugger's address column), not a transcript: any id is an operand
  // (load it, bind it, hand it to any block-taking tool), and the model
  // quotes by reference instead of copying. The tape carries only full
  // addresses; the reader restores the abbreviation, and the column's
  // width is the addressing law's own (resolve.columnOf). The system
  // region stays unstamped — the constant prefix is content alone.

  // the window, rendered newest-first and reversed whole: the inputs an
  // output drew ride behind it so the global reverse restores their order
  const window: Json[] = []
  for (const { block, drawn } of walkWindow(read, chain.tip, registers.after)) {
    if (selected !== undefined && !selected.has(block.id)) continue
    const body = block.body
    if (body.kind === "output") {
      window.push({
        id: columnOf(block.id),
        role: "assistant",
        stop: body.completion.stop,
        content: jsonOfContent(body.completion.content),
        ...(body.completion.call === undefined ? {} : { call: body.completion.call as unknown as Json }),
        ...(body.completion.calls === undefined ? {} : { calls: body.completion.calls as unknown as Json }),
      })
      for (const parent of [...drawn].filter((held) => selected === undefined || selected.has(held)).reverse()) {
        window.push({ id: columnOf(parent), role: "user", content: jsonOfContent(contentOf(read, parent)) })
      }
    } else if (body.kind === "result") {
      window.push({
        id: columnOf(block.id),
        role: "result",
        call: body.call as string,
        content: jsonOfContent(body.content),
        ...(body.at === undefined ? {} : { at: body.at }),
      })
    }
  }
  window.reverse()

  // pending inputs enter at the end, oldest first
  const pending = chain.inputQueue
    .filter((id) => selected === undefined || selected.has(id))
    .map((id): Json => ({ id: columnOf(id), role: "user", content: jsonOfContent(contentOf(read, id)) }))

  return {
    system,
    messages: [...window, ...pending],
    ...(mask === undefined ? {} : { tools: mask }),
  }
}
