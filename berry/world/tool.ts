import type { Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import type { ToolRequest, Processor } from "../processor/processor.ts"
import type { ToolDefinition } from "../processor/compile.ts"

export interface Tool {
  readonly definition: ToolDefinition
  invoke(args: Json, signal?: AbortSignal): Promise<Content>
}

/** Processor records a tool bundle; outside calls run concurrently, then
 * Processor commits every answer in the model's stable slot order. */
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

  async service(processor: Processor, requests: readonly ToolRequest[], signal?: AbortSignal): Promise<void> {
    if (signal?.aborted === true) throw new DOMException("tool bundle interrupted", "AbortError")
    const invoke = async (request: ToolRequest): Promise<Content> => {
      const tool = this.#tools.get(request.tool)
      if (tool === undefined) return [{ kind: "json", value: { ok: false, error: { code: "tool_absent", message: `no tool named ${request.tool}` } } }]
      try {
        return await tool.invoke(request.args, signal)
      } catch (error) {
        if (signal?.aborted === true) throw error
        return [{
          kind: "json",
          value: { ok: false, error: { code: "tool_failed", message: error instanceof Error ? error.message : "tool failed" } },
        }]
      }
    }
    const answers = await this.#interruptible(Promise.all(requests.map(invoke)), signal)
    signal?.throwIfAborted()
    processor.complete(requests, answers)
  }

  async #interruptible<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal === undefined) return pending
    if (signal.aborted) throw new DOMException("tool bundle interrupted", "AbortError")
    let rejectInterrupt: ((reason: DOMException) => void) | undefined
    const interrupted = new Promise<never>((_resolve, reject) => { rejectInterrupt = reject })
    const interrupt = (): void => rejectInterrupt?.(new DOMException("tool bundle interrupted", "AbortError"))
    signal.addEventListener("abort", interrupt, { once: true })
    if (signal.aborted) interrupt()
    try {
      return await Promise.race([pending, interrupted])
    } finally {
      signal.removeEventListener("abort", interrupt)
    }
  }
}
