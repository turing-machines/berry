import type { Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { ToolDefinition } from "../processor/compile.ts"
import type { Tool } from "./tool.ts"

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
  readonly #json = new CanonicalCodec()

  constructor(source: ClockSource) {
    this.#source = source
  }

  invoke(args: Json): Promise<Content> {
    if (!this.#json.isRecord(args) || Object.keys(args).length !== 0) return Promise.reject(new Error("clock accepts no arguments"))
    return Promise.resolve([{ kind: "json", value: { ok: true, time: this.#source.now().toISOString() } }])
  }
}
