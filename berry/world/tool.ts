import type { Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import type { ToolRequest } from "../processor/processor.ts"
import type { ToolDefinition } from "../processor/compile.ts"

export type ToolInvocation = ToolRequest

export interface Tool {
  readonly definition: ToolDefinition
  invoke(args: Json, signal?: AbortSignal, invocation?: ToolInvocation): Promise<Content>
  committed?(invocation: ToolInvocation): void
  abandoned?(invocation: ToolInvocation): void
}

export class ToolAnswer {
  readonly content: Content
  readonly #request: ToolRequest
  readonly #tool: Tool | undefined
  #settled = false

  constructor(request: ToolRequest, content: Content, tool?: Tool) {
    this.#request = request
    this.content = content
    this.#tool = tool
  }

  commit(): void {
    if (this.#settled) return
    this.#settled = true
    this.#tool?.committed?.(this.#request)
  }

  abandon(): void {
    if (this.#settled) return
    this.#settled = true
    this.#tool?.abandoned?.(this.#request)
  }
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

  async answer(request: ToolRequest, signal?: AbortSignal): Promise<ToolAnswer> {
    if (signal?.aborted === true) throw new DOMException("tool bundle interrupted", "AbortError")
    const tool = this.#tools.get(request.tool)
    if (tool === undefined) {
      return new ToolAnswer(request, [{ kind: "json", value: { ok: false, error: { code: "tool_absent", message: `no tool named ${request.tool}` } } }])
    }
    try {
      const content = await this.#interruptible(tool.invoke(request.args, signal, request), signal)
      signal?.throwIfAborted()
      return new ToolAnswer(request, content, tool)
    } catch (error) {
      signal?.throwIfAborted()
      return new ToolAnswer(request, [{
        kind: "json",
        value: { ok: false, error: { code: "tool_failed", message: error instanceof Error ? error.message : "tool failed" } },
      }])
    }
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
