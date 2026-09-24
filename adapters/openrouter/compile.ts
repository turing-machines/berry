import type { Address } from "../../machine/history/address.ts"
import type { Block } from "../../machine/history/block.ts"
import { canonicalOrUndefined, canonicalText, type Json } from "../../machine/history/canonical.ts"
import { SESSION_SOURCE } from "../../machine/runner/events.ts"
import { readText, Tool } from "../../machine/components/tool.ts"
import { materialize, type Context } from "../../machine/compile/context.ts"

/** Where a request goes: the exact wire id, never an alias or a canonical slug, and the preferred upstreams.
 * `strict` asks the upstream to enforce a structured output's schema exactly. */
export type Route = Readonly<{ wire: string; order?: readonly string[]; allowFallbacks?: boolean; strict?: boolean }>

/** A tool without an `input_schema` is offered one optional text parameter, because a native tool takes an object. */
const TEXT_PARAMETERS: Json = { type: "object", properties: { text: { type: "string" } } }

/** A block as a chat message carries it: canonical JSON as its text, UTF-8 text as itself, anything else as a
 * label, since the target takes only text here and must never receive raw bytes. */
export const render = (block: Block): string => {
  const value = canonicalOrUndefined(block.data())
  if (value !== undefined) return typeof value === "string" ? value : canonicalText(value)
  return readText(block) ?? `[${block.dataSize} bytes of binary content at ${block.address}]`
}

/** The model's own arguments as it sent them: parsed ones in canonical form, unparsable ones verbatim. */
const argumentsText = (block: Block): string => {
  const value = canonicalOrUndefined(block.data())
  return value === undefined ? readText(block) ?? "" : canonicalText(value)
}

/** Stage 3: a vendor-neutral context becomes an OpenRouter Chat Completions request. The same context always
 * yields the same request, so consecutive steps share their prefix and the prompt cache can hit. */
export const chatRequest = (read: (address: Address) => Block | undefined, context: Context, route: Route): Json => {
  const need = (address: Address): Block => {
    const block = read(address)
    if (block === undefined) throw new Error(`the context names absent block ${address}`)
    return block
  }
  const tools = context.tools.map(address => Tool.decode(need(address)))
  const structured = context.outputSchema !== undefined && tools.length === 0
  const instructions = [
    ...(context.instructions === undefined ? [] : [render(need(context.instructions))]),
    // With tools offered, a structured output cannot be enforced natively, so its schema travels in the instruction.
    ...(context.outputSchema !== undefined && !structured ? [`Your final answer must be JSON matching this schema: ${canonicalText(context.outputSchema)}`] : []),
  ].filter(part => part.length > 0)
  const messages: Json[] = instructions.length === 0 ? [] : [{ role: "system", content: instructions.join("\n\n") }]
  for (const item of materialize(read, context.items)) {
    if (item.kind === "user") {
      const content = render(need(item.content))
      // A started session's ending names the session it came from, so the model knows which task answered.
      messages.push({ role: "user", content: item.source?.startsWith(SESSION_SOURCE) === true ? canonicalText({ session: item.source.slice(SESSION_SOURCE.length), ended: content }) : content })
    }
    else if (item.kind === "assistant") {
      messages.push({
        role: "assistant",
        content: item.text ?? null,
        ...(item.calls.length === 0 ? {} : { tool_calls: item.calls.map(call => ({ id: call.id, type: "function", function: { name: call.name, arguments: argumentsText(need(call.arguments)) } })) }),
      })
    } else {
      const content = item.content === undefined ? "" : render(need(item.content))
      messages.push({ role: "tool", tool_call_id: item.callId, content: item.status === "completed" ? content : canonicalText({ status: item.status, detail: content }) })
    }
  }
  return {
    model: route.wire,
    messages,
    ...(tools.length === 0 ? {} : { tools: tools.map(tool => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.inputSchema ?? TEXT_PARAMETERS } })) }),
    ...(structured ? { response_format: { type: "json_schema", json_schema: { name: "answer", strict: route.strict ?? false, schema: context.outputSchema! } } } : {}),
    ...(context.effort === undefined ? {} : { reasoning: { effort: context.effort } }),
    provider: { ...(route.order === undefined ? {} : { order: [...route.order] }), allow_fallbacks: route.allowFallbacks ?? true, require_parameters: true },
  }
}
