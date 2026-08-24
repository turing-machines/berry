import { Address } from "../memory/address.ts"
import type { Content } from "../memory/block.ts"
import { BlockDraft } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import type { Json } from "../memory/codec.ts"
import type { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../processor/compile.ts"

export class ImageFixture {
  readonly memory: Memory
  readonly image: Address
  readonly system: Address
  readonly entries: Readonly<Record<string, Address>>

  private constructor(memory: Memory, image: Address, system: Address, entries: Readonly<Record<string, Address>>) {
    this.memory = memory
    this.image = image
    this.system = system
    this.entries = entries
  }

  static create(memory: Memory, systemText: string, extra: Readonly<Record<string, Content>> = {}): ImageFixture {
    const entries: Record<string, Address> = { "system.md": memory.append(BlockDraft.data([{ kind: "text", text: systemText }], "world")) }
    for (const [name, content] of Object.entries(extra)) entries[name] = memory.append(BlockDraft.data(content, "world"))
    const image = memory.append(BlockDraft.data([
      { kind: "json", value: { image: Object.fromEntries(Object.entries(entries).map(([name, address]) => [name, address.value])) } },
      ...Object.values(entries).map((block) => ({ kind: "block" as const, block })),
    ], "world"))
    return new ImageFixture(memory, image, entries["system.md"] as Address, entries)
  }

  tag(tools: readonly ToolDefinition[] = [], model = "model"): Address {
    const table = this.memory.append(BlockDraft.data([{ kind: "json", value: { tools: tools as unknown as Json } }], "world"))
    return this.memory.append(BlockDraft.data([
      { kind: "json", value: { system: this.system.value, image: this.image.value, tools: table.value, model } },
      { kind: "block", block: this.system },
      { kind: "block", block: this.image },
      { kind: "block", block: table },
    ], "world"))
  }

  bundle(): Bundle {
    return Bundle.capture(this.memory, [this.image])
  }
}
