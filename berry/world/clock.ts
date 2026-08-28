import type { Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import type { ToolDefinition } from "../processor/port.ts"
import type { Tool } from "./tool.ts"
import { toolArguments } from "./tool.ts"

export interface ClockSource {
  now(): Date
}

export class Clock implements Tool {
  readonly definition: ToolDefinition = {
    name: "clock",
    description: "Read the machine clock.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  }
  readonly #source: ClockSource

  constructor(source: ClockSource) {
    this.#source = source
  }

  invoke(args: Json): Promise<Content> {
    toolArguments(this.definition, args)
    return Promise.resolve([{ kind: "json", value: { ok: true, time: this.#source.now().toISOString() } }])
  }
}
