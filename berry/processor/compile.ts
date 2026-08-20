import type { Hash, Json } from "../tape/hash.ts"
import type { Content } from "../tape/block.ts"
import { contentOfBody } from "../tape/block.ts"
import type { BlockReader, State } from "./fold.ts"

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
  if (registers.bindings.size > 0 || registers.system !== undefined || registers.model !== undefined || registers.after !== undefined || registers.tools !== undefined) {
    const region = {
      processor: {
        bindings: Object.fromEntries([...registers.bindings].map(([name, pin]) => [name, pin as string])),
        ...(registers.system === undefined ? {} : { system: registers.system as string }),
        ...(registers.model === undefined ? {} : { model: registers.model as string }),
        ...(registers.after === undefined ? {} : { after: registers.after as string }),
        ...(registers.tools === undefined ? {} : { tools: [...registers.tools] }),
      },
    }
    system.push([{ kind: "json", value: region }] as unknown as Json)
  }

  // the window: walk the chain tip → back until `after` or the base
  const window: Json[] = []
  let cursor: Hash | undefined = state.chain.tip
  while (cursor !== undefined) {
    if (registers.after !== undefined && cursor === registers.after) break
    const block = read(cursor)
    if (block === undefined) break
    const body = block.body
    if (body.kind === "output") {
      window.push({
        role: "assistant",
        stop: body.completion.stop,
        content: jsonOfContent(body.completion.content),
        ...(body.completion.call === undefined ? {} : { call: body.completion.call as unknown as Json }),
        ...(body.completion.calls === undefined ? {} : { calls: body.completion.calls as unknown as Json }),
      })
      // inputs this cycle consumed ride as parents; pushed newest-first so
      // the global reverse restores their order. The chain continues only
      // through an output/result parent — the base's parents are inputs.
      let next: Hash | undefined
      const drawn: Hash[] = []
      for (const parent of block.parents) {
        const held = read(parent)
        if (held === undefined) continue
        if (next === undefined && (held.body.kind === "output" || held.body.kind === "result")) {
          next = parent
        } else if (held.body.kind === "input") {
          drawn.push(parent)
        }
      }
      for (const parent of drawn.reverse()) {
        window.push({ role: "user", content: jsonOfContent(contentOf(read, parent)) })
      }
      cursor = next
      continue
    }
    if (body.kind === "result") {
      window.push({
        role: "result",
        call: body.call as string,
        content: jsonOfContent(body.content),
        ...(body.at === undefined ? {} : { at: body.at }),
      })
      cursor = block.parents[0]
      continue
    }
    break // the chain's base reaches non-chain material: the walk ends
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
