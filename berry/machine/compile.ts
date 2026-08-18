import type { Hash, Json } from "../tape/hash.ts"
import type { Content } from "../tape/block.ts"
import { contentOfBody } from "../tape/block.ts"
import type { BlockReader, HeadState } from "./fold.ts"

/**
 * The compiler (§4): microcode. A pure, byte-deterministic function of the
 * tape and the head's operands — the same tip and boot base compile to a
 * byte-equal context, twice (§12.3). The fold walks the trace from tip back
 * to `after` (the visibility cursor) or to the boot block; pending inputs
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

export const compile = (read: BlockReader, state: HeadState): Context => {
  // the standing part: the system declaration's pinned contents
  const system: Json[] = []
  if (state.config.system !== undefined) {
    system.push(jsonOfContent(contentOf(read, state.config.system)))
  }
  // §8: machine state projects into the context as a mapped region — the
  // model reads the device's registers by ordinary fetch; data, never
  // instructions. Order is the fold's own, so the projection is as
  // deterministic as the tape.
  if (state.bindings.size > 0 || Object.keys(state.config).length > 0) {
    const registers = {
      machine: {
        bindings: Object.fromEntries([...state.bindings].map(([name, pin]) => [name, pin as string])),
        ...(state.config.system === undefined ? {} : { system: state.config.system as string }),
        ...(state.config.model === undefined ? {} : { model: state.config.model as string }),
        ...(state.config.after === undefined ? {} : { after: state.config.after as string }),
        ...(state.config.tools === undefined ? {} : { tools: [...state.config.tools] }),
      },
    }
    system.push([{ kind: "json", value: registers }] as unknown as Json)
  }

  // the window: walk the trace tip → back until `after` or the boot block
  const window: Json[] = []
  let cursor: Hash | undefined = state.tip
  while (cursor !== undefined) {
    if (state.config.after !== undefined && cursor === state.config.after) break
    const block = read(cursor)
    if (block === undefined) break
    const body = block.body
    if (body.kind === "boot") break
    if (body.kind === "output") {
      window.push({
        role: "assistant",
        stop: body.completion.stop,
        content: jsonOfContent(body.completion.content),
        ...(body.completion.call === undefined ? {} : { call: body.completion.call as unknown as Json }),
      })
      // inputs this cycle consumed ride as data parents past parents[0];
      // pushed newest-first so the global reverse restores their order
      for (const parent of [...block.parents.slice(1)].reverse()) {
        const consumed = read(parent)
        if (consumed !== undefined && consumed.body.kind === "input") {
          window.push({ role: "user", content: jsonOfContent(consumed.body.content) })
        }
      }
    } else if (body.kind === "result") {
      window.push({ role: "result", call: body.call as string, content: jsonOfContent(body.content) })
    }
    cursor = block.parents[0]
  }
  window.reverse()

  // pending inputs enter at the end, oldest first
  const pending = state.inputQueue.map((id): Json => ({ role: "user", content: jsonOfContent(contentOf(read, id)) }))

  return {
    system,
    messages: [...window, ...pending],
    ...(state.config.tools === undefined ? {} : { tools: [...state.config.tools] }),
  }
}
