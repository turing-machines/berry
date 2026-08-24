import type { Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import type { ToolRequest, Processor } from "../processor/processor.ts"
import type { ToolDefinition } from "../processor/compile.ts"

export interface Tool {
  readonly definition: ToolDefinition
  invoke(args: Json, signal?: AbortSignal): Promise<Content>
}

/** Processor records tool requests; this object routes their answers. */
export class Tools {
  readonly #tools: ReadonlyMap<string, Tool>

  constructor(tools: readonly Tool[]) {
    const held = new Map<string, Tool>()
    for (const tool of tools) {
      if (held.has(tool.definition.name)) throw new Error(`tool ${tool.definition.name} is connected twice`)
      held.set(tool.definition.name, tool)
    }
    this.#tools = held
  }

  get definitions(): readonly ToolDefinition[] {
    return [...this.#tools.values()].map((tool) => tool.definition)
  }

  async service(processor: Processor, request: ToolRequest, signal?: AbortSignal): Promise<void> {
    const tool = this.#tools.get(request.tool)
    const content: Content = tool === undefined
      ? [{ kind: "json", value: { ok: false, error: { code: "tool_absent", message: `no tool named ${request.tool}` } } }]
      : await tool.invoke(request.args, signal).catch((error: unknown): Content => [{
          kind: "json",
          value: { ok: false, error: { code: "tool_failed", message: error instanceof Error ? error.message : "tool failed" } },
        }])
    processor.complete(request, content)
  }
}
