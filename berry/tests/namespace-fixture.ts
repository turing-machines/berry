import { Address } from "../memory/address.ts"
import type { Content } from "../memory/block.ts"
import { BlockDraft } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import type { Json } from "../memory/codec.ts"
import type { Memory } from "../memory/memory.ts"
import { Tree } from "../memory/tree.ts"
import type { ToolDefinition } from "../processor/port.ts"

export class NamespaceFixture {
  readonly memory: Memory
  readonly namespace: Address
  readonly system: Address
  readonly entries: Readonly<Record<string, Address>>

  private constructor(memory: Memory, namespace: Address, system: Address, entries: Readonly<Record<string, Address>>) {
    this.memory = memory
    this.namespace = namespace
    this.system = system
    this.entries = entries
  }

  static create(memory: Memory, systemText: string, extra: Readonly<Record<string, Content>> = {}): NamespaceFixture {
    const entries: Record<string, Address> = { "system.md": memory.append(BlockDraft.data([{ kind: "text", text: systemText }], "world")) }
    for (const [name, content] of Object.entries(extra)) entries[name] = memory.append(BlockDraft.data(content, "world"))
    const namespace = new Tree(Object.entries(entries).map(([label, address]) => ({ label, address }))).write(memory)
    return new NamespaceFixture(memory, namespace, entries["system.md"] as Address, entries)
  }

  tag(tools: readonly ToolDefinition[] = [], model = "model", argument?: Content): Address {
    const origin = this.memory.append(BlockDraft.data([], "world"))
    const table = this.memory.append(BlockDraft.data([{ kind: "json", value: { tools: tools as unknown as Json } }], "world"))
    const argumentBlock = argument === undefined ? undefined : this.memory.append(BlockDraft.data(argument, "world"))
    return this.memory.append(BlockDraft.data([
      { kind: "json", value: { system: this.system.value, namespace: this.namespace.value, tools: table.value, model, ...(argumentBlock === undefined ? {} : { argument: argumentBlock.value }) } },
      { kind: "block", block: this.system },
      { kind: "block", block: this.namespace },
      { kind: "block", block: table },
      ...(argumentBlock === undefined ? [] : [{ kind: "block" as const, block: argumentBlock }]),
    ], "world", [origin]))
  }

  export(): Bundle {
    return Bundle.export(this.memory, [this.namespace])
  }
}
