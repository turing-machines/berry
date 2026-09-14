import type { Memory } from "../memory/memory.ts"
import { Address } from "../memory/address.ts"
import type { ToolDefinition } from "../model.ts"
import { contextDescriptorAt, toolDefinition, toolDefinitionData } from "../processor/context-descriptor.ts"
import { Block } from "../memory/block.ts"
import { decodeJson } from "../utils/json.ts"

/** A restored program cannot silently lose the host interfaces it was linked against. */
export class ProgramBindings {
  readonly #memory: Memory
  readonly #offered: ReadonlySet<string>
  constructor(memory: Memory, definitions: Iterable<ToolDefinition>) {
    this.#memory = memory
    this.#offered = new Set([...definitions].map(definition => new Block(toolDefinitionData(definition), []).address.toString()))
  }

  validate(root: Address): void {
    const seen = new Set<string>()
    const pending = [root]
    const missing = new Set<string>()
    while (pending.length) {
      const address = pending.pop()!
      if (seen.has(address.toString())) continue
      seen.add(address.toString())
      const block = this.#memory.get(address)
      if (block === undefined) throw new Error(`program block is absent: ${address}`)
      pending.push(...block.edges)
      const descriptor = contextDescriptorAt(this.#memory, address)
      for (const target of descriptor?.tools ?? []) {
        if (contextDescriptorAt(this.#memory, target) !== undefined || this.#offered.has(target.toString())) continue
        const definition = toolDefinition(decodeJson(this.#memory.get(target)!.data()), "program tool")
        missing.add(`${definition.name} (${target.toString().slice(0, 12)})`)
      }
    }
    if (missing.size) throw Object.assign(new Error(`Saved machine requires unavailable tool definitions: ${[...missing].join(", ")}. Use a compatible runtime or explicitly start a fresh development machine (npm run dev:cloud -- --fresh). Existing graph and files were not migrated.`), { code: "runtime_incompatible" })
  }
}
