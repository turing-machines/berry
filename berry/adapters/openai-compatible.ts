import { dataUrl, extension } from "../utils/media.ts"
import { decodeUtf8 } from "../utils/utf8.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { encodeJson, jsonText, type Json } from "../utils/json.ts"
import { decodeBase64, encodeBase64 } from "../utils/base64.ts"
import type {
  ChatCompletion,
  ChatCompletionContentPart,
  ChatCompletionMessageParam,
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionTool,
} from "openai/resources/chat/completions"
import type { Context, FinishReason, Generation, GenerationItem, MessagePart, ToolDefinition } from "../processor/model.ts"

type DataPart = Extract<MessagePart, { kind: "data" }>
type DataPartEncoder = (part: DataPart) => ChatCompletionContentPart
type MessageOptions = Readonly<{ dataPart?: DataPartEncoder; replayAssistantData?: boolean }>

/** Admission covers the complete wire body, including schemas and media encoding. */
export const assertRequestBytes = (request: ChatCompletionCreateParamsNonStreaming, maximum: number): void => {
  const size = Buffer.byteLength(JSON.stringify(request))
  if (size > maximum) throw new Error(`model request exceeds ${maximum} bytes (${size} bytes); the complete history is retained`)
}

export const openAIDataPart = (part: DataPart): ChatCompletionContentPart => {
  if (part.mediaType === "text/plain" || part.mediaType === "application/json") {
    return { type: "text", text: decodeUtf8(part.data) }
  }
  const encoded = encodeBase64(part.data)
  if (part.mediaType.startsWith("image/")) return { type: "image_url", image_url: { url: dataUrl(part) } }
  if (part.mediaType.startsWith("audio/")) {
    const format = extension(part.mediaType)
    if (format !== "wav" && format !== "mp3") throw new Error(`OpenAI Chat does not accept ${part.mediaType} audio input`)
    return { type: "input_audio", input_audio: { data: encoded, format } } as ChatCompletionContentPart
  }
  return { type: "file", file: { file_data: `data:${part.mediaType};base64,${encoded}`, filename: `${part.address}.${extension(part.mediaType)}` } }
}

const nativeContent = (parts: readonly MessagePart[], dataPart: DataPartEncoder): string | ChatCompletionContentPart[] => {
  if (parts.every((part) => part.kind === "text")) return parts.map((part) => part.text).join("\n")
  return parts.flatMap((part): ChatCompletionContentPart[] => part.kind === "text"
    ? [{ type: "text", text: part.text }]
    : [{ type: "text", text: `data ${part.address} ${part.mediaType}` }, dataPart(part)])
}

const toolContent = (message: Extract<Context["messages"][number], { role: "tool" }>): string => {
  const part = message.content.length === 1 ? message.content[0] : undefined
  if (part?.kind === "data" && part.mediaType === "application/json" && message.address === `sha256:${part.address}`) {
    return jsonText({ address: message.address, value: parseJson(decodeUtf8(part.data)) as Json })
  }
  const content = message.content.map((part) => part.kind === "text" ? part.text
    : part.mediaType === "text/plain" || part.mediaType === "application/json" ? decodeUtf8(part.data)
    : `data ${part.address} ${part.mediaType}`).join("\n")
  return jsonText({ address: message.address, content })
}

export const compatibleMessages = (context: Context, options: MessageOptions = {}): ChatCompletionMessageParam[] => {
  const encodeData = options.dataPart ?? openAIDataPart
  const messages: ChatCompletionMessageParam[] = [{ role: "system", content: context.system }]
  const callIds = new Map<string, string>()
  const pending = new Set<string>()
  let nextCall = 0
  for (const message of context.messages) {
    if (message.role === "user") {
      if (pending.size > 0) throw new Error("user message precedes completion of a provider tool-call batch")
      messages.push({ role: "user", content: nativeContent(message.content, encodeData) })
      continue
    }
    if (message.role === "tool") {
      const id = callIds.get(message.call)
      if (id === undefined) throw new Error(`tool result has no provider call: ${message.call}`)
      if (!pending.delete(message.call)) throw new Error(`provider tool call has more than one result: ${message.call}`)
      messages.push({ role: "tool", tool_call_id: id, content: toolContent(message) })
      continue
    }
    if (pending.size > 0) throw new Error("assistant message precedes completion of a provider tool-call batch")
    const content = nativeContent(message.content, encodeData)
    if (typeof content !== "string" && options.replayAssistantData !== true) throw new Error("OpenAI Chat cannot replay assistant binary content")
    if (message.calls === undefined) {
      messages.push({ role: "assistant", content } as ChatCompletionMessageParam)
      continue
    }
    messages.push({
      role: "assistant",
      content: message.content.length === 0 ? null : content,
      tool_calls: message.calls.map((call) => {
        const id = `call_${nextCall}`
        nextCall += 1
        callIds.set(call.id, id)
        pending.add(call.id)
        return { id, type: "function", function: { name: call.tool, arguments: jsonText(call.args) } }
      }),
    } as ChatCompletionMessageParam)
  }
  if (pending.size > 0) throw new Error("provider context has an incomplete tool-call batch")
  return messages
}

export const compatibleTool = (tool: ToolDefinition, parameters: Readonly<Record<string, Json>> = tool.parameters): ChatCompletionTool => ({
  type: "function",
  // Omission has meaning (for example write_file takes text OR from). Router
  // defaults must not normalize optional operands into required placeholders.
  function: { name: tool.name, description: tool.description, parameters, strict: false },
})

const parsedArguments = (value: unknown, model: string): Json => {
  if (typeof value !== "string") throw new Error(`${model} returned non-text arguments`)
  let parsed: unknown
  try {
    parsed = parseJson(value)
  } catch {
    throw new Error(`${model} returned invalid JSON arguments`)
  }
  encodeJson(parsed as Json)
  return parsed as Json
}

export const parseDataUrl = (value: unknown, model: string): Extract<GenerationItem, { kind: "data" }> => {
  if (typeof value !== "string") throw new Error(`${model} returned non-text binary data`)
  const matched = /^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(value)
  if (matched === null) throw new Error(`${model} returned binary data outside a base64 data URL`)
  const [, mediaType, encoded] = matched
  return { kind: "data", data: decodeBase64(encoded as string), mediaType: mediaType as string }
}

export const compatibleGeneration = (model: string, completion: ChatCompletion): Generation => {
  const choice = completion.choices[0]
  if (choice === undefined) throw new Error(`${model} returned no choice`)
  const items: GenerationItem[] = []
  if (choice.message.content !== null && choice.message.content !== "") items.push({ kind: "text", text: choice.message.content })
  for (const call of choice.message.tool_calls ?? []) {
    if (call.type !== "function") throw new Error(`${model} returned unsupported custom tool call`)
    if (call.function.name === "") throw new Error(`${model} returned an unnamed tool call`)
    items.push({ kind: "call", tool: call.function.name, arguments: parsedArguments(call.function.arguments, model) })
  }
  const reasons: Readonly<Record<string, FinishReason>> = {
    stop: "stop",
    tool_calls: "tool",
    length: "limit",
  }
  const finishReason = choice.finish_reason === null ? undefined : reasons[choice.finish_reason]
  if (finishReason === undefined) throw new Error(`${model} returned unsupported finish reason: ${JSON.stringify(choice.finish_reason)}`)
  return Object.freeze({ items: Object.freeze(items), finishReason })
}
