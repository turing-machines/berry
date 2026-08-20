import type { Hash, Json } from "../tape/hash.ts"
import type { Block, Content } from "../tape/block.ts"
import { contentOfBody } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { State } from "./fold.ts"
import { projectRegisters } from "./registers.ts"

/**
 * The compiler (§4): microcode. A pure, byte-deterministic function of the
 * tape and the register file — the same tip and registers compile to a
 * byte-equal context, twice (§12.3). The walk goes from the tip back to
 * `after` (the visibility cursor) or to the chain's base; pending inputs
 * enter at the end.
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

/** One frame of the window: a chain block and, for an output, the
 * inputs that cycle consumed — in the parents' own order. */
export type WindowFrame = Readonly<{ block: Block; drawn: readonly Hash[] }>

/**
 * THE WINDOW WALK, spelled once: from the tip back until `after` (the
 * visibility cursor) or the chain's base, newest frame first. An output
 * continues the chain only through an output/result parent and draws
 * its input parents; a result continues through its first parent; the
 * walk ends where the chain reaches non-chain material. The compiler
 * renders these frames; the eviction program keeps exactly their
 * bytes (§9) — one walk, so the working set cannot drift from the
 * window the compile reads.
 */
export const walkWindow = (read: BlockReader, tip: Hash | undefined, after: Hash | undefined): readonly WindowFrame[] => {
  const frames: WindowFrame[] = []
  let cursor = tip
  while (cursor !== undefined && cursor !== after) {
    const block = read(cursor)
    if (block === undefined) break
    if (block.body.kind === "output") {
      let next: Hash | undefined
      const drawn: Hash[] = []
      for (const parent of block.parents) {
        const held = read(parent)
        if (held === undefined) continue
        if (next === undefined && (held.body.kind === "output" || held.body.kind === "result")) next = parent
        else if (held.body.kind === "input") drawn.push(parent)
      }
      frames.push({ block, drawn })
      cursor = next
    } else if (block.body.kind === "result") {
      frames.push({ block, drawn: [] })
      cursor = block.parents[0]
    } else {
      break // the chain's base reaches non-chain material: the walk ends
    }
  }
  return frames
}

export const compile = (read: BlockReader, state: State): Context => {
  const registers = state.registers
  // the standing part: the system declaration's pinned contents
  const system: Json[] = []
  if (registers.system !== undefined) {
    system.push(jsonOfContent(contentOf(read, registers.system)))
  }
  // §8: the register file projects into the context as a mapped region —
  // the model reads the device's registers by ordinary fetch; data, never
  // instructions.
  const projected = projectRegisters(registers)
  if (Object.keys(projected.bindings).length > 0 || Object.keys(projected.pins).length > 0) {
    const region = { processor: { bindings: projected.bindings, ...projected.pins } }
    system.push([{ kind: "json", value: region }] as unknown as Json)
  }

  // the window, rendered newest-first and reversed whole: the inputs an
  // output drew ride behind it so the global reverse restores their order
  const window: Json[] = []
  for (const { block, drawn } of walkWindow(read, state.chain.tip, registers.after)) {
    const body = block.body
    if (body.kind === "output") {
      window.push({
        role: "assistant",
        stop: body.completion.stop,
        content: jsonOfContent(body.completion.content),
        ...(body.completion.call === undefined ? {} : { call: body.completion.call as unknown as Json }),
        ...(body.completion.calls === undefined ? {} : { calls: body.completion.calls as unknown as Json }),
      })
      for (const parent of [...drawn].reverse()) {
        window.push({ role: "user", content: jsonOfContent(contentOf(read, parent)) })
      }
    } else if (body.kind === "result") {
      window.push({
        role: "result",
        call: body.call as string,
        content: jsonOfContent(body.content),
        ...(body.at === undefined ? {} : { at: body.at }),
      })
    }
  }
  window.reverse()

  // pending inputs enter at the end, oldest first
  const pending = state.chain.inputQueue.map((id): Json => ({ role: "user", content: jsonOfContent(contentOf(read, id)) }))

  return {
    system,
    messages: [...window, ...pending],
    ...(registers.tools === undefined ? {} : { tools: [...registers.tools] }),
  }
}
