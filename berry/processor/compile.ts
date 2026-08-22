import type { Hash, Json } from "../tape/hash.ts"
import type { Block } from "../tape/block.ts"
import { contentOfBody } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Chain } from "./chain.ts"
import { walkWindow } from "./chain.ts"
import type { Registers } from "./registers.ts"
import { projectRegisters } from "./registers.ts"
import { columnOf } from "./resolve.ts"

/**
 * COMPILATION — the microcode (§6): the projection of the configuration
 * into the ALU's operand. A pure, byte-deterministic function: the same
 * operands compile to a byte-equal context, always — the conformance
 * invariant a second implementation must match (spec/berry.py does).
 *
 * Each property is a law:
 *   - the window is ADDRESSED MEMORY: every message wears the column `id`
 *     (twelve hex of its own record) — a listing with a left margin, not a
 *     transcript;
 *   - the register file projects as a REGION (data, never instructions);
 *   - the walk is walkWindow (the one), the filter is the configuration's
 *     `selected` — the processor attributes nothing itself: attribution
 *     is the upper floor's program, and the selection arrives as a field
 *     of the instantaneous description;
 *   - the pending inputs enter at the end, under the same filter.
 */
export type Context = Readonly<{ system: readonly Json[]; messages: readonly Json[]; tools?: readonly string[] }>

const userMessage = (read: BlockReader, input: Hash): Json => {
  const block = read(input)
  return { id: columnOf(input), role: "user", content: (block === undefined ? [] : contentOfBody(block.body)) as unknown as Json }
}

const chainMessage = (block: Block): Json => {
  const body = block.body
  if (body.kind === "output") {
    const completion = body.completion
    return {
      id: columnOf(block.id),
      role: "assistant",
      stop: completion.stop,
      content: completion.content as unknown as Json,
      ...(completion.call === undefined ? {} : { call: completion.call as unknown as Json }),
      ...(completion.calls === undefined ? {} : { calls: completion.calls as unknown as Json }),
    }
  }
  if (body.kind === "result") {
    return {
      id: columnOf(block.id),
      role: "result",
      call: body.call as string,
      content: body.content as unknown as Json,
      ...(body.at === undefined ? {} : { at: body.at }),
    }
  }
  return null // the walk yields chain records only
}

export const compile = (read: BlockReader, chain: Chain, registers: Registers, selected?: ReadonlySet<Hash>): Context => {
  const visible = (hash: Hash): boolean => selected === undefined || selected.has(hash)

  // the standing part: the declaration verbatim, then the register region
  const system: Json[] = []
  if (registers.system !== undefined) {
    const declaration = read(registers.system)
    system.push((declaration === undefined ? [] : contentOfBody(declaration.body)) as unknown as Json)
  }
  const { bindings, control, mask } = projectRegisters(registers)
  if (Object.keys(bindings).length > 0 || Object.keys(control).length > 0 || mask !== undefined) {
    system.push([{ kind: "json", value: { processor: { bindings, ...control, ...(mask === undefined ? {} : { tools: mask }) } } }])
  }

  // the window: tip first through the one walk, reversed whole
  const window: Json[] = []
  for (const { block, drawn } of walkWindow(read, chain.tip, registers.base)) {
    if (visible(block.id)) window.push(chainMessage(block))
    for (let at = drawn.length - 1; at >= 0; at -= 1) {
      const input = drawn[at] as Hash
      if (visible(input)) window.push(userMessage(read, input))
    }
  }
  window.reverse()

  // the pending inputs, oldest first, under the same filter
  const pending = chain.inputQueue.filter(visible).map((input) => userMessage(read, input))

  return { system, messages: [...window, ...pending], ...(mask === undefined ? {} : { tools: mask }) }
}
