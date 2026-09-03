import type { Logger } from "../infra/log.ts"
import type { Protocol, ReasoningEffort } from "../model/catalog.ts"
import { encodeJson, isJsonObject, type Json } from "../processor/json.ts"
import type { Context, FinishReason, Generation, GenerationItem, Model, ToolDefinition } from "../processor/model.ts"

type Fetch = typeof globalThis.fetch

export type ChatModelOptions = Readonly<{
  protocol: Protocol
  key: string
  model: string
  endpoint?: string
  maxOutput: number
  temperature?: number
  reasoningEffort?: ReasoningEffort
  upstream?: readonly string[]
  maxAttempts: number
  timeoutMs: number
  retryDelayMs: number
  fetch: Fetch
  log?: Logger
}>

type WireCall = Readonly<{
  function?: Readonly<{ name?: unknown; arguments?: unknown }>
}>

type WireChoice = Readonly<{
  message?: Readonly<{ content?: unknown; tool_calls?: readonly WireCall[] }>
  finish_reason?: unknown
}>

type WireResponse = Readonly<{ choices?: readonly WireChoice[]; error?: unknown }>

class ResponseFailure extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const jsonText = (value: Json): string => new TextDecoder().decode(encodeJson(value))

const callId = (id: string | undefined): string => {
  if (id === undefined) throw new Error("tool result has no call id")
  return `call_${id.replace(":", "_")}`
}

const messages = (context: Context): readonly object[] => {
  const system = context.argument === undefined ? context.system : `${context.system}\n\n---\nargument ${jsonText(context.argument)}`
  const out: object[] = [{ role: "system", content: system }]
  for (const message of context.messages) {
    if (message.role === "assistant") {
      out.push({
        role: "assistant",
        content: message.content === "" && message.calls !== undefined ? null : message.content,
        ...(message.calls === undefined ? {} : {
          tool_calls: message.calls.map((call) => ({
            id: callId(call.id),
            type: "function",
            function: { name: call.tool, arguments: jsonText(call.arguments) },
          })),
        }),
      })
    } else if (message.role === "tool") {
      out.push({ role: "tool", tool_call_id: callId(message.call), content: message.content })
    } else {
      out.push({ role: "user", content: message.content })
    }
  }
  // MiniMax's chat ABI refuses a system-only request. This carrier word is
  // not a Processor input and is never committed to Memory.
  if (out.length === 1) out.push({ role: "user", content: "Begin." })
  return out
}

const TYPES = ["null", "boolean", "number", "string", "array", "object"] as const

const valueType = (value: Json): string =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "number" && Number.isInteger(value) ? "integer" : typeof value

const schemaTypes = (schema: Json): readonly string[] => {
  if (!isJsonObject(schema)) return TYPES
  if (typeof schema["type"] === "string") return [schema["type"]]
  if (Array.isArray(schema["type"])) return schema["type"].filter((value): value is string => typeof value === "string")
  return TYPES
}

/** Some OpenRouter upstreams require an explicit type on every schema node. */
const explicitSchema = (schema: Json): Json => {
  if (Array.isArray(schema)) return schema.map(explicitSchema)
  if (!isJsonObject(schema)) return schema
  const out: { [key: string]: Json } = Object.fromEntries(Object.entries(schema).map(([name, value]) => [name, explicitSchema(value)]))
  if (out["type"] !== undefined) return out
  let types: readonly string[]
  if (out["const"] !== undefined) types = [valueType(out["const"])]
  else if (Array.isArray(out["enum"])) types = out["enum"].map(valueType)
  else if (Array.isArray(out["anyOf"])) types = out["anyOf"].flatMap(schemaTypes)
  else if (out["properties"] !== undefined || out["additionalProperties"] !== undefined) types = ["object"]
  else if (out["items"] !== undefined) types = ["array"]
  else types = TYPES
  const unique = [...new Set(types)]
  out["type"] = unique.length === 1 ? unique[0] as string : unique
  return out
}

const wireTool = (tool: ToolDefinition, protocol: Protocol): object => ({
  type: "function",
  function: {
    name: tool.name,
    description: tool.description,
    parameters: protocol === "openrouter" ? explicitSchema(tool.parameters) : tool.parameters,
  },
})

const parsedArguments = (value: unknown, name: string): Json => {
  if (typeof value !== "string") throw new Error(`${name} returned non-text arguments`)
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error(`${name} returned invalid JSON arguments`)
  }
  encodeJson(parsed as Json)
  return parsed as Json
}

const generation = (model: string, body: WireResponse): Generation => {
  const choice = body.choices?.[0]
  if (choice === undefined) throw new Error(`${model} returned no choice: ${JSON.stringify(body).slice(0, 300)}`)
  const message = choice?.message
  if (message === undefined) throw new Error(`${model} returned no message`)
  const items: GenerationItem[] = []
  if (typeof message.content === "string" && message.content !== "") items.push({ kind: "text", text: message.content })
  for (const call of message.tool_calls ?? []) {
    const name = call.function?.name
    if (typeof name !== "string" || name === "") throw new Error(`${model} returned an unnamed tool call`)
    items.push({ kind: "call", tool: name, arguments: parsedArguments(call.function?.arguments, model) })
  }
  const reasons: Readonly<Record<string, FinishReason>> = {
    stop: "stop",
    tool_calls: "tool",
    function_call: "tool",
    length: "limit",
  }
  const finishReason = typeof choice.finish_reason === "string" ? reasons[choice.finish_reason] : undefined
  if (finishReason === undefined) throw new Error(`${model} returned unsupported finish reason: ${JSON.stringify(choice.finish_reason)}`)
  return Object.freeze({ items: Object.freeze(items), finishReason })
}

const delay = (milliseconds: number, signal?: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  if (signal?.aborted === true) {
    reject(signal.reason)
    return
  }
  const timer = setTimeout(done, milliseconds)
  function done(): void {
    signal?.removeEventListener("abort", abort)
    resolve()
  }
  function abort(): void {
    clearTimeout(timer)
    reject(signal?.reason)
  }
  signal?.addEventListener("abort", abort, { once: true })
})

const retryable = (error: unknown): boolean =>
  error instanceof ResponseFailure
    ? error.status === 408 || error.status === 409 || error.status === 429 || error.status >= 500
    : error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError")

const endpoint = (options: ChatModelOptions): string =>
  options.endpoint ?? (options.protocol === "openrouter" ? "https://openrouter.ai/api/v1" : "https://api.openai.com/v1")

/** One OpenAI-compatible wire adapter for the Processor Model port. */
export class ChatModel implements Model {
  readonly #options: ChatModelOptions
  readonly #fetch: Fetch

  constructor(options: ChatModelOptions) {
    if (options.key === "") throw new Error("model key is empty")
    if (options.model === "") throw new Error("model name is empty")
    if (!Number.isSafeInteger(options.maxOutput) || options.maxOutput <= 0) throw new Error("maxOutput must be a positive integer")
    if (!Number.isSafeInteger(options.maxAttempts) || options.maxAttempts <= 0) throw new Error("maxAttempts must be a positive integer")
    if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0) throw new Error("timeoutMs must be a positive integer")
    if (!Number.isSafeInteger(options.retryDelayMs) || options.retryDelayMs < 0) throw new Error("retryDelayMs must be a non-negative integer")
    this.#options = options
    this.#fetch = options.fetch
  }

  async generate(context: Context, signal?: AbortSignal): Promise<Generation> {
    const options = this.#options
    const request = {
      model: options.model,
      messages: messages(context),
      tools: context.tools.map((tool) => wireTool(tool, options.protocol)),
      ...(options.protocol === "openrouter" ? { max_tokens: options.maxOutput } : { max_completion_tokens: options.maxOutput }),
      ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
      ...(options.reasoningEffort === undefined ? {} : options.protocol === "openrouter" ? { reasoning: { effort: options.reasoningEffort } } : { reasoning_effort: options.reasoningEffort }),
      ...(options.protocol !== "openrouter" || options.upstream === undefined ? {} : { provider: { order: options.upstream, allow_fallbacks: false } }),
    }
    for (let attempt = 1; attempt <= options.maxAttempts; attempt += 1) {
      signal?.throwIfAborted()
      const timeout = new AbortController()
      const timer = setTimeout(() => timeout.abort(new DOMException("model request timed out", "TimeoutError")), options.timeoutMs)
      const requestSignal = signal === undefined ? timeout.signal : AbortSignal.any([signal, timeout.signal])
      const started = Date.now()
      try {
        const response = await this.#fetch(`${endpoint(options)}/chat/completions`, {
          method: "POST",
          signal: requestSignal,
          headers: { authorization: `Bearer ${options.key}`, "content-type": "application/json" },
          body: JSON.stringify(request),
        })
        const text = await response.text()
        let body: WireResponse
        try {
          body = JSON.parse(text) as WireResponse
        } catch {
          throw new ResponseFailure(response.status, `${options.model} returned non-JSON data`)
        }
        if (!response.ok) throw new ResponseFailure(response.status, `${options.model} wire ${response.status}: ${JSON.stringify(body.error ?? body).slice(0, 300)}`)
        const result = generation(options.model, body)
        options.log?.info("generate", { model: options.model, attempt, ms: Date.now() - started, finishReason: result.finishReason })
        return result
      } catch (error) {
        if (signal?.aborted === true) throw signal.reason
        if (attempt >= options.maxAttempts || !retryable(error)) throw error
        const wait = Math.min(options.retryDelayMs * 2 ** (attempt - 1), 30_000)
        options.log?.warn("retry", { model: options.model, attempt, wait, reason: error instanceof Error ? error.message : String(error) })
        await delay(wait, signal)
      } finally {
        clearTimeout(timer)
      }
    }
    throw new Error("unreachable model attempt boundary")
  }
}
