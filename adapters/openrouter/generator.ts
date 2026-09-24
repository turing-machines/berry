import { Block } from "../../machine/history/block.ts"
import { canonicalBytes, isJsonObject, type Json } from "../../machine/history/canonical.ts"
import type { Amounts } from "../../machine/control/budget.ts"
import type { Executor, Invocation, Performed } from "../../machine/control/ports.ts"
import { textBlock } from "../../machine/components/tool.ts"
import { decodeContext, itemBlock, type ToolCall } from "../../machine/compile/context.ts"
import { chatRequest, type Route } from "./compile.ts"

export type OpenRouterOptions = Readonly<{
  /** The key, handed over by the assembly; it never enters the history or a context. */
  key: string
  route: Route
  fetch?: typeof fetch
  endpoint?: string
}>

const json = (value: Json): Block => new Block(canonicalBytes(value), [])

/** The model's arguments as a block: parsed JSON in canonical form, or the raw text when it does not parse,
 * so admission can refuse it with a reason the model reads. Empty arguments mean an empty object. */
const argumentsBlock = (raw: unknown): Block => {
  const text = typeof raw === "string" ? raw : ""
  if (text.trim() === "") return json({})
  try {
    return json(JSON.parse(text) as Json)
  } catch {
    return textBlock(text)
  }
}

const count = (value: unknown): number | undefined => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined

/** Usage under the OpenTelemetry GenAI names (`gen_ai.usage.*`), as the router reports it. Cost is kept in
 * micro-dollars so it stays an integer. */
const usage = (reported: unknown): Amounts => {
  if (!isJsonObject(reported)) return {}
  const prompt = isJsonObject(reported["prompt_tokens_details"]) ? reported["prompt_tokens_details"] : {}
  const completion = isJsonObject(reported["completion_tokens_details"]) ? reported["completion_tokens_details"] : {}
  const cost = typeof reported["cost"] === "number" && reported["cost"] >= 0 ? Math.round(reported["cost"] * 1_000_000) : undefined
  const units: Array<[string, number | undefined]> = [
    ["input_tokens", count(reported["prompt_tokens"])],
    ["cache_read.input_tokens", count(prompt["cached_tokens"])],
    ["cache_write.input_tokens", count(prompt["cache_write_tokens"])],
    ["output_tokens", count(reported["completion_tokens"])],
    ["reasoning.output_tokens", count(completion["reasoning_tokens"])],
    ["cost.usd_micro", cost],
  ]
  return Object.fromEntries(units.filter((unit): unit is [string, number] => unit[1] !== undefined))
}

/** A generator served through OpenRouter Chat Completions. Generating changes nothing in the world, so the
 * call is a read and may be performed again under the same key. */
export class OpenRouterGenerator implements Executor {
  readonly delivery = "at-least-once"
  readonly effect = "read"
  readonly #key: string
  readonly #route: Route
  readonly #fetch: typeof fetch
  readonly #endpoint: string

  constructor(options: OpenRouterOptions) {
    this.#key = options.key
    this.#route = options.route
    this.#fetch = options.fetch ?? fetch
    this.#endpoint = options.endpoint ?? "https://openrouter.ai/api/v1"
  }

  async perform(invocation: Invocation): Promise<Performed> {
    const argument = invocation.read(invocation.argument)
    if (argument === undefined) throw new Error(`the context ${invocation.argument} stands nowhere`)
    const body = chatRequest(invocation.read, decodeContext(argument), this.#route)
    const response = await this.#fetch(`${this.#endpoint}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.#key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: invocation.signal,
    })
    const text = await response.text()
    let parsed: Json | undefined
    try {
      parsed = JSON.parse(text) as Json
    } catch {
      parsed = undefined
    }
    const choice = isJsonObject(parsed) && Array.isArray(parsed["choices"]) ? parsed["choices"][0] : undefined
    // The router can report an error inside a 200 response, at the top or on the choice.
    const error = !isJsonObject(parsed) ? text.slice(0, 4000) : parsed["error"] ?? (isJsonObject(choice) ? choice["error"] : undefined)
    if (!response.ok || error !== undefined || !isJsonObject(choice) || !isJsonObject(choice["message"])) {
      const failure = json({ status: response.status, error: error ?? "the response holds no answer" })
      return { status: "failed", value: failure.address, blocks: [failure], usage: usage(isJsonObject(parsed) ? parsed["usage"] : undefined) }
    }
    const message = choice["message"]
    const reply = parsed as { readonly [key: string]: Json }
    const blocks: Block[] = []
    const calls: ToolCall[] = (Array.isArray(message["tool_calls"]) ? message["tool_calls"] : []).flatMap(call => {
      if (!isJsonObject(call) || !isJsonObject(call["function"])) return []
      const args = argumentsBlock(call["function"]["arguments"])
      blocks.push(args)
      return [{ id: String(call["id"]), name: String(call["function"]["name"]), arguments: args.address }]
    })
    const content = message["content"]
    const reported = (field: string): string | undefined => typeof reply[field] === "string" ? reply[field] : undefined
    const answer = itemBlock({
      kind: "assistant",
      text: typeof content === "string" && content.length > 0 ? content : undefined,
      calls,
      finishReason: typeof choice["finish_reason"] === "string" ? choice["finish_reason"] : "unknown",
      // What served the call, as the response reports it.
      model: reported("model"),
      provider: reported("provider"),
    })
    return { status: "completed", value: answer.address, blocks: [...blocks, answer], usage: usage(reply["usage"]) }
  }
}
