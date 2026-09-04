import type {
  ChatCompletion,
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions"
import { encodeJson, type Json } from "../processor/json.ts"
import type { Context, FinishReason, Generation, GenerationItem, ToolDefinition } from "../processor/model.ts"

export const jsonText = (value: Json): string => new TextDecoder().decode(encodeJson(value))

export const compatibleMessages = (context: Context): ChatCompletionMessageParam[] => {
  const system = context.argument === undefined ? context.system : `${context.system}\n\n---\nargument ${jsonText(context.argument)}`
  const messages: ChatCompletionMessageParam[] = [{ role: "system", content: system }]
  const callIds = new Map<string, string>()
  const pending = new Set<string>()
  let nextCall = 0
  for (const message of context.messages) {
    if (message.role === "user") {
      if (pending.size > 0) throw new Error("user message precedes completion of a provider tool-call batch")
      messages.push(message)
      continue
    }
    if (message.role === "tool") {
      const id = callIds.get(message.call)
      if (id === undefined) throw new Error(`tool result has no provider call: ${message.call}`)
      if (!pending.delete(message.call)) throw new Error(`provider tool call has more than one result: ${message.call}`)
      messages.push({ role: "tool", tool_call_id: id, content: jsonText({ content: message.content, value: message.value }) })
      continue
    }
    if (pending.size > 0) throw new Error("assistant message precedes completion of a provider tool-call batch")
    if (message.calls === undefined) {
      messages.push(message)
      continue
    }
    messages.push({
      role: "assistant",
      content: message.content === "" ? null : message.content,
      tool_calls: message.calls.map((call) => {
        const id = `call_${nextCall}`
        nextCall += 1
        callIds.set(call.id, id)
        pending.add(call.id)
        return { id, type: "function", function: { name: call.tool, arguments: jsonText(call.args) } }
      }),
    })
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
    function_call: "tool",
    length: "limit",
  }
  const finishReason = choice.finish_reason === null ? undefined : reasons[choice.finish_reason]
  if (finishReason === undefined) throw new Error(`${model} returned unsupported finish reason: ${JSON.stringify(choice.finish_reason)}`)
  return Object.freeze({ items: Object.freeze(items), finishReason })
}
