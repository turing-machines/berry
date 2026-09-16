import { Memory } from "../memory/memory.ts"
import type { Address } from "../memory/address.ts"
import type { Generation } from "../model.ts"
import type { Tool } from "../processor/invocation.ts"
import type { Redactor } from "../utils/redact.ts"

/** A view of the record whose append redacts: every block a tool writes through it holds the marks of the secrets it
 * would have held, and nothing else changes: the same storage, the same reads, the same addresses for untouched
 * bytes. A tool never sees the record another way, so no tool can invent its own door. */
export class GuardedMemory extends Memory {
  readonly #redactor: Pick<Redactor, "bytes">
  constructor(memory: Memory, redactor: Pick<Redactor, "bytes">) {
    super(memory.storage, memory.observer)
    this.#redactor = redactor
  }
  override append(data: Uint8Array, edges: Iterable<Address>): Address {
    return super.append(this.#redactor.bytes(data), edges)
  }
}

const guarded = new WeakMap<Tool, Tool>()

/** A tool behind the guard: it executes over the guarded record, and a fault it raises carries the marks, never the
 * values. The same tool is the same guarded tool, so a binding keyed by the tool holds. */
export const guardTool = (redactor: Pick<Redactor, "bytes" | "error">, tool: Tool): Tool => {
  let held = guarded.get(tool)
  if (held !== undefined) return held
  const views = new WeakMap<Memory, GuardedMemory>()
  const view = (memory: Memory): Memory => {
    let held = views.get(memory)
    if (held === undefined) { held = new GuardedMemory(memory, redactor); views.set(memory, held) }
    return held
  }
  held = {
    definition: tool.definition,
    ...(tool.connection === undefined ? {} : { connection: tool.connection }),
    ...(tool.connects === undefined ? {} : { connects: tool.connects }),
    execute: async (memory, invocation, signal) => {
      try { return await tool.execute(view(memory), invocation, signal) }
      catch (error) { throw redactor.error(error) }
    },
    ...(tool.window === undefined ? {} : { window: (args, resultBytes) => tool.window!(args, resultBytes) }),
  }
  guarded.set(tool, held)
  return held
}

export const guardTools = (redactor: Pick<Redactor, "bytes" | "error">, tools: readonly Tool[]): readonly Tool[] => tools.map(tool => guardTool(redactor, tool))

/** A generation's words and the arguments of its calls, redacted before the record holds them: a model that echoes
 * a key its provider showed it, or one it read before the guard stood, writes the mark. */
export const guardGeneration = (redactor: Pick<Redactor, "text" | "json">, generation: Generation): Generation => {
  let changed = false
  const items = generation.items.map(item => {
    if (item.kind === "text") { const text = redactor.text(item.text); if (text !== item.text) { changed = true; return { ...item, text } } return item }
    if (item.kind === "call") { const args = redactor.json(item.arguments); if (args !== item.arguments) { changed = true; return { ...item, arguments: args } } return item }
    return item
  })
  return changed ? { ...generation, items } : generation
}
