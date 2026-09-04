import type {
  ChatCompletion,
  ChatCompletionContentPart,
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions"
import { encodeJson, jsonText, type Json } from "../processor/json.ts"
import type { Context, FinishReason, Generation, GenerationItem, MessagePart, ToolDefinition } from "../processor/model.ts"

type DataPart = Extract<MessagePart, { kind: "data" }>
type DataPartEncoder = (part: DataPart) => ChatCompletionContentPart
type MessageOptions = Readonly<{ dataPart?: DataPartEncoder; replayAssistantData?: boolean }>

export const base64 = (data: Uint8Array): string => Buffer.from(data).toString("base64")

export const extension = (mediaType: string): string => {
  const known: Readonly<Record<string, string>> = {
    "application/pdf": "pdf",
    "audio/mpeg": "mp3",
    "audio/mp4": "m4a",
    "audio/wav": "wav",
    "image/jpeg": "jpg",
    "image/png": "png",
    "video/mp4": "mp4",
  }
  return known[mediaType] ?? mediaType.split("/")[1]?.replace(/[^a-zA-Z0-9]/g, "") ?? "bin"
}

export const dataUrl = (part: DataPart): string => `data:${part.mediaType};base64,${base64(part.data)}`

export const openAIDataPart = (part: DataPart): ChatCompletionContentPart => {
  const encoded = base64(part.data)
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

const contentText = (parts: readonly MessagePart[]): string => parts.map((part) => part.kind === "text" ? part.text : `data ${part.address} ${part.mediaType}`).join("\n")

export const compatibleMessages = (context: Context, options: MessageOptions = {}): ChatCompletionMessageParam[] => {
  const encodeData = options.dataPart ?? openAIDataPart
  const argument = context.argument.json === undefined
    ? `reference ${context.argument.address}`
    : `${jsonText(context.argument.json)}\nargument address ${context.argument.address}`
  const system = `${context.system}\n\n---\nargument ${argument}`
  const messages: ChatCompletionMessageParam[] = [{ role: "system", content: system }]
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
      messages.push({ role: "tool", tool_call_id: id, content: jsonText({ content: contentText(message.content), value: message.value }) })
      continue
    }
    if (pending.size > 0) throw new Error("assistant message precedes completion of a provider tool-call batch")
    if (message.calls === undefined) {
      const content = nativeContent(message.content, encodeData)
      if (typeof content !== "string" && options.replayAssistantData !== true) throw new Error("OpenAI Chat cannot replay assistant binary content")
      messages.push({ role: "assistant", content } as ChatCompletionMessageParam)
      continue
    }
    const content = nativeContent(message.content, encodeData)
    if (typeof content !== "string" && options.replayAssistantData !== true) throw new Error("OpenAI Chat cannot replay assistant binary content")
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
  function: { name: tool.name, description: tool.description, parameters },
})

const parsedArguments = (value: unknown, model: string): Json => {
  if (typeof value !== "string") throw new Error(`${model} returned non-text arguments`)
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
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
  const decoded = Buffer.from(encoded as string, "base64")
  if (decoded.toString("base64") !== encoded) throw new Error(`${model} returned non-canonical base64 data`)
  return { kind: "data", data: new Uint8Array(decoded), mediaType: mediaType as string }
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
