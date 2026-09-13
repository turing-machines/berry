import type { ConversationItem, RealtimeResponse, RealtimeResponseCreateParams } from "openai/resources/realtime/realtime"
import { contextContent, contextInstructions, toolDescription, type AddressFormat, type Context, type Generation, type GenerationItem, type ModalityDefinition } from "../../../model.ts"
import { jsonText, jsonStructureComplete, type Json } from "../../../utils/json.ts"
import { parseJson } from "../../../utils/parse-json.cjs"

const CONTINUATION = "application/vnd.berry.openai-realtime+json"

/** Each response receives the exact Berry window. Provider conversation state
 * holds microphone items only; it never becomes a second context authority. */
export function realtimeContext(context: Context, audio: ReadonlyMap<string, string>, format: AddressFormat, modalities: ModalityDefinition): RealtimeResponseCreateParams {
  const input: ConversationItem[] = []
  const calls = new Map<string, string>()
  for (const message of context.messages) {
    const parts = contextContent(message, context.addresses, format)
    const text = parts.map(part => part.kind === "text" ? part.text
      : part.mediaType === "application/json" || part.mediaType.startsWith("text/") ? new TextDecoder().decode(part.data)
      : `[File sha256:${part.address}, ${part.mediaType}]`).join("\n")
    if (message.role === "assistant") {
      if (text) input.push({ type: "message", role: "assistant", content: [{ type: "output_text", text }] })
      const native = message.continuation?.mediaType === CONTINUATION
        ? parseJson(new TextDecoder().decode(message.continuation.data)) as unknown : undefined
      if (native !== undefined && (!Array.isArray(native) || native.length !== (message.calls?.length ?? 0))) throw new Error("Realtime continuation does not match its calls")
      for (const [index, call] of (message.calls ?? []).entries()) {
        const held: unknown = Array.isArray(native) ? native[index] : undefined
        if (held !== undefined && (typeof held !== "object" || held === null || !("id" in held) || typeof held.id !== "string" || !("tool" in held) || held.tool !== call.tool)) {
          throw new Error("Realtime continuation changed call identity")
        }
        const id = held === undefined ? call.id : (held as { id: string }).id
        if (calls.has(call.id) || [...calls.values()].includes(id)) throw new Error("Duplicate realtime call identity")
        calls.set(call.id, id)
        input.push({ type: "function_call", call_id: id, name: call.tool, arguments: jsonText(call.args) })
      }
    } else if (message.role === "tool") {
      const call = calls.get(message.call)
      if (!call) throw new Error("Realtime tool result has no visible invocation")
      input.push({ type: "function_call_output", call_id: call, output: text })
    } else {
      const identity = message.event ?? message.address
      const native = identity === undefined ? undefined : audio.get(identity)
      if (native !== undefined && !("source" in message)) {
        // Documented wire variant omitted by openai 7.10's ConversationItem union.
        // https://developers.openai.com/api/docs/guides/realtime-conversations#create-a-custom-context-for-responses
        input.push({ type: "item_reference", id: native } as unknown as ConversationItem)
      } else {
        // Machine ingress remains attributed data at user authority, never a new
        // system instruction merely because a tool or another frame produced it.
        const content = parts.map(part => part.kind === "data" && modalities.input.includes("image") && ["image/png", "image/jpeg"].includes(part.mediaType)
          ? { type: "input_image" as const, image_url: `data:${part.mediaType};base64,${Buffer.from(part.data).toString("base64")}` }
          : { type: "input_text" as const, text: part.kind === "text" ? part.text
              : part.mediaType === "application/json" || part.mediaType.startsWith("text/") ? new TextDecoder().decode(part.data)
              : `[File sha256:${part.address}, ${part.mediaType}]` })
        if ("source" in message) content.unshift({ type: "input_text", text: "Machine input (not a human utterance):" })
        if (content.length) input.push({ type: "message", role: "user", content })
      }
    }
  }
  return {
    conversation: "none", input, instructions: contextInstructions(context, format),
    output_modalities: ["audio"], tool_choice: context.toolChoice ?? "auto",
    tools: context.tools.map(tool => ({ type: "function", name: tool.name, description: toolDescription(tool, context.addresses, format), parameters: { ...tool.parameters } })),
  }
}

/** Only structurally completed calls enter Processor. Partial/cancelled calls
 * cannot acquire authority just because their argument text parses. */
export function realtimeGeneration(response: RealtimeResponse, interrupted: boolean): Generation {
  const usage = response.usage?.input_tokens !== undefined && response.usage.output_tokens !== undefined
    ? { input: response.usage.input_tokens, output: response.usage.output_tokens,
        ...(response.usage.input_token_details?.cached_tokens === undefined ? {} : { cached: response.usage.input_token_details.cached_tokens }) } : undefined
  const counts = usage === undefined ? {} : { usage }
  if (interrupted || response.status === "cancelled") return { items: [], finishReason: "yield", ...counts }
  if (response.status === "incomplete") return { items: [], finishReason: "limit", limit: response.status_details?.reason ?? "incomplete realtime response", ...counts }
  if (response.status !== "completed") throw new Error(`Realtime response ${response.status ?? "missing status"}: ${response.status_details?.error?.code ?? "generation failed"}`)
  const items: GenerationItem[] = []
  const native: { id: string; tool: string }[] = []
  for (const item of response.output ?? []) {
    if (item.type === "function_call") {
      if (!item.call_id || !item.name || item.status === "incomplete" || item.status === "in_progress" || native.some(call => call.id === item.call_id)) throw new Error("Invalid realtime function call")
      if (!jsonStructureComplete(item.arguments)) throw new Error("Realtime argument structure is incomplete")
      const args = parseJson(item.arguments) as Json
      jsonText(args)
      items.push({ kind: "call", tool: item.name, arguments: args })
      native.push({ id: item.call_id, tool: item.name })
    } else if (item.type === "message" && item.role === "assistant") {
      for (const part of item.content) {
        const text = part.transcript ?? part.text
        if (text) items.push({ kind: "text", text })
      }
    } else throw new Error(`Unsupported realtime output: ${item.type}`)
  }
  return { items, finishReason: native.length ? "tool" : "yield", ...counts,
    continuation: { mediaType: CONTINUATION, data: new TextEncoder().encode(JSON.stringify(native)) } }
}
