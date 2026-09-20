import { continuationCalls } from "../processor/continuation.ts"
import type { Memory } from "../memory/memory.ts"
import { Address } from "../memory/address.ts"
import type { ToolDefinition } from "../model.ts"
import { contextDescriptorAt, toolDefinition, toolDefinitionData } from "../processor/context-descriptor.ts"
import { Block } from "../memory/block.ts"
import { decodeJson } from "../utils/json.ts"
import { parseReference } from "../processor/references.ts"

/** Every connected tool referenced by a context must have its exact host contract. */
export class ContextBindings {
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
      if (block === undefined) throw new Error(`context block is absent: ${address}`)
      pending.push(...block.edges)
      const descriptor = contextDescriptorAt(this.#memory, address)
      const calls = continuationCalls(descriptor?.on_stop).map(node => parseReference(node.call, "continuation call"))
      for (const target of [...descriptor?.tools ?? [], ...calls]) {
        if (contextDescriptorAt(this.#memory, target) !== undefined || this.#offered.has(target.toString())) continue
        const definition = toolDefinition(decodeJson(this.#memory.get(target)!.data()), "context tool")
        missing.add(`${definition.name} (${target.toString().slice(0, 12)})`)
      }
    }
    if (missing.size) throw Object.assign(new Error(`Machine context requires unavailable tool definitions: ${[...missing].join(", ")}. Install a runtime with matching tool contracts.`), { code: "runtime_incompatible" })
  }
}
