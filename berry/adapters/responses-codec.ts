import type { FunctionTool, Response, ResponseInputItem } from "openai/resources/responses/responses"
import { dataUrl, extension } from "../utils/media.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { decodeUtf8 } from "../utils/utf8.ts"
import { decodeJson, encodeJson, jsonObject, jsonText, type Json } from "../utils/json.ts"
import { decodeBase64, encodeBase64 } from "../utils/base64.ts"
import type { Context, ContextMessage, Generation, GenerationItem, MessagePart } from "../model.ts"
import { addressLabel, addressClosing, bareContent, contextContent, invocationMetadata, toolDescription, type AddressFormat } from "../model.ts"
import { shortened, shortSpellings } from "../utils/reference-text.ts"

export type ResponsesIdentity = Readonly<{ model: string; endpoint: string; provider: "openai" | "openrouter"; vision?: boolean; pdf?: boolean }>

/** A failure the provider reported inside a 200 response body, with its code. */
export class ResponsesError extends Error {
  readonly code: string
  constructor(model: string, code: string) {
    super(`${model} Responses error: ${code}`)
    this.code = code
  }
}
const continuationMediaType = "application/vnd.berry.responses+json"

/** Admission includes schemas, media and the complete native continuation. */
export const assertRequestBytes = (request: unknown, maximum: number): void => {
  const size = Buffer.byteLength(JSON.stringify(request))
  if (size > maximum) throw new Error(`model request exceeds ${maximum} bytes (${size} bytes); the complete history is retained`)
}

const nativeContent = (parts: readonly MessagePart[], provider: ResponsesIdentity["provider"], vision = true, pdf = false): string | Json[] => {
  if (parts.every(part => part.kind === "text")) return parts.map(part => part.text).join("\n")
  return parts.flatMap((part): Json[] => {
    if (part.kind === "text") return [{ type: "input_text", text: part.text }]
    const label = { type: "input_text", text: part.mediaType }
    if (part.mediaType === "text/plain" || part.mediaType === "application/json") return [label, { type: "input_text", text: decodeUtf8(part.data) }]
    if (part.mediaType === "application/pdf" && !pdf) return [{ type: "input_text", text: `${label.text} (${part.data.length} bytes; this model endpoint does not accept native PDF input. The complete file is stored at the address above, but its contents are not shown. Use file tools to materialize its bytes and choose a suitable document parser.)` }]
    // a text-only model gets the label alone: the bytes stand in Memory, the router would refuse the request
    if (!vision && (part.mediaType.startsWith("image/") || part.mediaType.startsWith("video/"))) return [{ type: "input_text", text: `${label.text} (${part.data.length} bytes; this model takes no image input, so the bytes are not shown)` }]
    // no detail field: the MiniMax host behind the router answers an image part carrying detail with an empty response (measured 2026-09-07)
    if (part.mediaType.startsWith("image/")) return [label, { type: "input_image", image_url: dataUrl(part) }]
    if (provider === "openrouter" && part.mediaType.startsWith("audio/")) return [label, { type: "input_audio", input_audio: { data: encodeBase64(part.data), format: extension(part.mediaType) } }]
    if (provider === "openrouter" && part.mediaType.startsWith("video/")) return [label, { type: "input_video", video_url: dataUrl(part) }]
    return [label, { type: "input_file", file_data: dataUrl(part), filename: `${part.address}.${extension(part.mediaType)}` }]
  })
}

const text = (value: Json | undefined, name: string): string => {
  if (typeof value !== "string") throw new Error(`Responses ${name} is not text`)
  return value
}

/** Whole in structure, mended in flavor: an argument is read only once its structure closed, every object, array and
 * string it opened ended, since a cut argument repairs into a whole one that says something else, a truncated file
 * written in silence; a closed structure in a provider's flavor (bare words, single quotes) is then repaired. */
const parsedArguments = (value: Json | undefined): Json => {
  const parsed = parseJson(text(value, "arguments")) as Json
  encodeJson(parsed)
  return parsed
}

const whole = (source: string): boolean => {
  let depth = 0
  let quote: string | undefined
  let opened = false
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at] as string
    if (quote !== undefined) {
      if (char === "\\") at += 1
      else if (char === quote) quote = undefined
    } else if (char === '"' || char === "'") quote = char
    else if (char === "{" || char === "[") { depth += 1; opened = true }
    else if (char === "}" || char === "]") depth -= 1
  }
  return opened && depth === 0 && quote === undefined
}

// MiniMax's router can split the end of a reasoning/tool turn into output_text
// messages followed by a standalone closing delimiter (staging, 2026-09-13).
// Recognize only that complete native envelope; never strip markers from prose.
const reasoningEnvelope = (output: readonly Json[], identity: ResponsesIdentity): boolean => {
  if (identity.provider !== "openrouter" || !identity.model.startsWith("minimax/")) return false
  const items = output.map(value => jsonObject(value, "Responses output item"))
  const first = items[0], last = items.at(-1)
  if (first?.["type"] !== "reasoning" || first["format"] !== "unknown" || !Array.isArray(first["content"]) ||
    !first["content"].some(value => jsonObject(value, "reasoning content")["type"] === "reasoning_text")) return false
  if (last?.["type"] !== "message" || last["role"] !== "assistant" || !Array.isArray(last["content"]) || last["content"].length !== 1) return false
  const closing = jsonObject(last["content"][0]!, "reasoning delimiter")
  if (closing["type"] !== "output_text" || closing["text"] !== "</think>") return false
  let calling = false
  for (const item of items.slice(1, -1)) {
    if (item["type"] === "function_call") calling = true
    else if (calling || item["type"] !== "message" || item["role"] !== "assistant" || !Array.isArray(item["content"]) ||
      !item["content"].every(value => jsonObject(value, "reasoning tail")["type"] === "output_text")) return false
  }
  return calling
}

const outputItems = (output: readonly Json[], incomplete: Readonly<Record<string, Json>>[], identity: ResponsesIdentity): GenerationItem[] => {
  const hidden = reasoningEnvelope(output, identity)
  return output.flatMap((value): GenerationItem[] => {
  const item = jsonObject(value, "Responses output item")
  if (item["type"] === "reasoning") return []
  if (hidden && item["type"] === "message") return []
  if (item["type"] === "function_call") {
    let args: Json
    try {
      if (!whole(text(item["arguments"], "arguments"))) throw new Error("Responses argument structure is incomplete")
      args = parsedArguments(item["arguments"])
    } catch {
      incomplete.push(item)
      return []
    }
    const tool = text(item["name"], "function name")
    if (tool === "" || text(item["call_id"], "call ID") === "") throw new Error("Responses function call has an empty name or ID")
    return [{ kind: "call", tool, arguments: args }]
  }
  if (item["type"] === "image_generation_call") {
    const result = text(item["result"], "image result")
    const match = /^data:([^;,]+);base64,(.*)$/.exec(result)
    return [{ kind: "data", mediaType: match?.[1] ?? `image/${typeof item["output_format"] === "string" ? item["output_format"] : "png"}`, data: decodeBase64(match?.[2] ?? result) }]
  }
  if (item["type"] !== "message" || item["role"] !== "assistant" || !Array.isArray(item["content"])) throw new Error(`unsupported Responses output item: ${item["type"]}`)
  return item["content"].map(part => {
    const content = jsonObject(part, "Responses message content")
    if (content["type"] === "output_text") return { kind: "text", text: text(content["text"], "output text") }
    if (content["type"] === "refusal") return { kind: "text", text: text(content["refusal"], "refusal") }
    throw new Error(`unsupported Responses output content: ${content["type"]}`)
  })
})
}

const contentSignature = (parts: readonly (MessagePart | GenerationItem)[], spelling: (text: string) => string): string => jsonText(parts.flatMap((part): Json[] => {
  if (part.kind === "call") return []
  if (part.kind === "data") return [{ kind: "data", mediaType: part.mediaType, data: encodeBase64(part.data) }]
  const text = spelling(bareContent(part.text))
  return text.trim() === "" ? [] : [{ kind: "text", text }]
}))

const replay = (message: Extract<ContextMessage, { role: "assistant" }>, identity: ResponsesIdentity | undefined, visible: readonly string[]): readonly Json[] | undefined => {
  if (identity === undefined || message.continuation?.mediaType !== continuationMediaType) return undefined
  const saved = jsonObject(decodeJson(message.continuation.data), "Responses continuation")
  if (saved["model"] !== identity.model || saved["endpoint"] !== identity.endpoint || saved["provider"] !== identity.provider) return undefined
  const output = saved["output"]
  if (!Array.isArray(output)) throw new Error("Responses continuation output is invalid")
  const incomplete: Readonly<Record<string, Json>>[] = []
  const projected = outputItems(output, incomplete, identity)
  if (incomplete.length > 0) return undefined
  // Source-label removal and visible reference spelling are presentation laws,
  // not edits to the accepted generation. They must not discard its reasoning.
  const spellings = shortSpellings(visible)
  const spelling = (text: string): string => shortened(spellings, text)
  if (contentSignature(projected, spelling) !== contentSignature(message.content, spelling)) return undefined
  const calls = projected.filter(item => item.kind === "call")
  if (calls.length !== (message.calls?.length ?? 0) || calls.some((call, slot) => call.tool !== message.calls?.[slot]?.tool || spelling(jsonText(call.arguments)) !== spelling(jsonText(message.calls[slot]!.args)))) return undefined
  return output
}

/** Prefix visible native content with a separate part: original text, citation offsets,
 * phases and opaque reasoning remain untouched. Several native messages are views of one value. */
const addressedReplay = (output: readonly Json[], message: Extract<ContextMessage, { role: "assistant" }>, provider: ResponsesIdentity["provider"], vision: boolean, pdf: boolean, visible: readonly string[], format: AddressFormat): readonly Json[] => {
  if (message.address === undefined) return output
  let at = 0
  return output.flatMap((value): Json[] => {
    const item = jsonObject(value, "Responses item")
    if (item["type"] === "image_generation_call") {
      // Retain the provider act; present its generated bytes through the same addressed media path as other content.
      const part = message.content[at++]!
      return [item, { type: "message", role: "assistant", content: nativeContent(contextContent({ role: "assistant", address: message.address!, content: [part] }, visible, format), provider, vision, pdf) }]
    }
    if (item["type"] !== "message" || !Array.isArray(item["content"])) return [item]
    at += item["content"].length
    const part = (text: string): Json => ({ type: "output_text", text, annotations: [] })
    return [{ ...item, content: [part(`${addressLabel(message.address!, visible, format)}\n`), ...item["content"], ...(format === "xml" ? [part(`\n${addressClosing(format)}`)] : [])] }]
  })
}

export const responsesInput = (context: Context, identity?: ResponsesIdentity, format: AddressFormat = "line"): ResponseInputItem[] => {
  const input: ResponseInputItem[] = []
  const provider = identity?.provider ?? "openai"
  const vision = identity?.vision ?? true
  const pdf = identity?.pdf ?? false
  const pending = new Map<string, Readonly<{ id: string; metadata: string | undefined }>>()
  const ids = new Set<string>()
  let nextCall = 0
  for (const message of context.messages) {
    if (message.role === "tool") {
      const call = pending.get(message.call)
      if (call === undefined) throw new Error(`tool result has no pending provider call: ${message.call}`)
      pending.delete(message.call)
      const content = contextContent(message, context.addresses, format)
      const receipt = call.metadata === undefined ? content : [{ kind: "text" as const, text: call.metadata }, ...content]
      input.push({ type: "function_call_output", call_id: call.id, output: nativeContent(receipt, provider, vision, pdf) } as ResponseInputItem)
      continue
    }
    if (pending.size > 0) throw new Error(`${message.role} message precedes completion of a provider tool-call batch`)
    if (message.role !== "assistant") {
      const content = nativeContent(contextContent(message, context.addresses, format), provider, vision, pdf)
      const tail = input.at(-1)
      // A fresh sample annotates this decision, not a new operator turn. Keep
      // native tool continuation intact and never change the standing receipt.
      if (message.role === "user" && "observation" in message && message.observation === true && tail !== undefined &&
        (tail.type === "function_call_output" || (tail.type === "message" && tail.role === "user"))) {
        const field = tail.type === "function_call_output" ? "output" : "content"
        const previous = tail.type === "function_call_output" ? tail.output : tail.content
        const joined = typeof previous === "string" && typeof content === "string"
          ? `${previous}\n\n${content}`
          : [...(typeof previous === "string" ? [{ type: "input_text", text: previous }] : previous),
            ...(typeof content === "string" ? [{ type: "input_text", text: content }] : content)]
        input[input.length - 1] = { ...tail, [field]: joined } as ResponseInputItem
      } else input.push({ type: "message", role: message.role, content } as ResponseInputItem)
      continue
    }
    const continued = replay(message, identity, context.addresses)
    const calls = continued?.map(item => jsonObject(item, "Responses continuation item")).filter(item => item["type"] === "function_call")
    if (continued !== undefined) input.push(...addressedReplay(continued, message, provider, vision, pdf, context.addresses, format) as unknown as ResponseInputItem[])
    else if (message.content.length > 0) input.push({ type: "message", role: "assistant", content: nativeContent(contextContent(message, context.addresses, format), provider, vision, pdf) } as ResponseInputItem)
    for (const [slot, call] of (message.calls ?? []).entries()) {
      let id = calls === undefined ? `call_${nextCall}` : text(calls[slot]?.["call_id"], "call ID")
      nextCall += 1
      if (calls === undefined) while (ids.has(id)) id = `call_${nextCall++}`
      if (ids.has(id) || pending.has(call.id)) throw new Error("Responses history has a duplicate call ID")
      ids.add(id)
      pending.set(call.id, { id, metadata: invocationMetadata(call) })
      if (continued === undefined) input.push({ type: "function_call", call_id: id, name: call.tool, arguments: jsonText(call.args) })
    }
  }
  if (pending.size > 0) throw new Error("provider context has an incomplete tool-call batch")
  return input
}

export const responsesTool = (tool: Context["tools"][number], parameters: Readonly<Record<string, Json>> = tool.parameters, visible: readonly string[] = [], format: AddressFormat = "line"): FunctionTool => ({
  type: "function", name: tool.name, description: toolDescription(tool, visible, format), parameters, strict: false,
})

/** The cut the adapter's own wall makes is spelled as the provider spells its own: an incomplete response with a reason. */
export const GENERATION_WALL = "generation_wall"
export const STREAM_IDLE = "stream_idle"
const causes: Readonly<Record<string, string>> = {
  max_output_tokens: "the output limit cut this generation",
  [GENERATION_WALL]: "the clock's reserve cut this generation whole, hidden reasoning, words and arguments alike, so the return still fits before the deadline",
  [STREAM_IDLE]: "the stream stopped making progress within its idle bound",
}

export const responsesGeneration = (identity: ResponsesIdentity, response: Response): Generation => {
  if (response.error != null) throw new ResponsesError(identity.model, String(response.error.code))
  if (!Array.isArray(response.output)) throw new Error(`${identity.model} returned no Responses output`)
  const cut = response.status === "incomplete" ? response.incomplete_details?.reason : undefined
  const cause = cut === undefined ? undefined : causes[cut]
  if (response.status !== "completed" && cause === undefined) throw new Error(`${identity.model} returned unsupported Responses status: ${response.status}`)
  const output = response.output as unknown as readonly Json[]
  const items = output.map(value => jsonObject(value, "Responses output item"))
  const calls = items.filter(item => item["type"] === "function_call")
  const ids = calls.map(item => text(item["call_id"], "call ID"))
  if (new Set(ids).size !== ids.length) throw new Error("Responses output has duplicate call IDs")
  const continuation = { mediaType: continuationMediaType, data: encodeJson({ ...identity, output }) }
  // The cut call: a call whose argument text did not arrive whole, whatever status the provider spells, delivers no
  // argument, since a cut argument repairs into a whole one that says something else; it is dropped and named. The
  // calls that arrived whole are made: an act the cut did not reach is an act (Codex keeps every completed item).
  const lost: Readonly<Record<string, Json>>[] = []
  const made = outputItems(items, lost, identity)
  // One shared byte allowance, including JSON escaping and metadata. The prefix remains exact UTF-8; it is
  // deliberately not repaired into executable JSON. Omitted calls/bytes are named rather than silently lost.
  const draftLimit = 256 * 1024
  const drafts: Json[] = []
  for (const item of lost) {
    const argument = typeof item["arguments"] === "string" ? item["arguments"] : ""
    const totalBytes = Buffer.byteLength(argument)
    const entry = (end: number): Json => {
      const text = argument.slice(0, end > 0 && /[\uD800-\uDBFF]/.test(argument[end - 1]!) ? end - 1 : end)
      return { tool: String(item["name"] ?? "").slice(0, 256), totalBytes, keptBytes: Buffer.byteLength(text), text }
    }
    const pack = (candidate: Json) => encodeJson({ incomplete: true, totalCalls: lost.length, calls: [...drafts, candidate] })
    if (pack(entry(0)).length > draftLimit) break
    let low = 0, high = argument.length
    while (low < high) { const mid = Math.ceil((low + high) / 2); if (pack(entry(mid)).length <= draftLimit) low = mid; else high = mid - 1 }
    drafts.push(entry(low))
  }
  const calling = made.filter(item => item.kind === "call").length
  const loss = lost.map(item => `${typeof item["name"] === "string" && item["name"] !== "" ? item["name"] : "a tool"} at ${(typeof item["arguments"] === "string" ? item["arguments"] : "").length} characters of its argument`).join(", ")
  // The cut names its channel: a cut that reached nothing visible was hidden reasoning to the limit, and the road
  // is to decide and act; a cut that reached words or a call names them and the road of parts (circuit-fibsqrt
  // 2026-09-09: five generations of 250 s each reasoned to the output limit, the rejection naming only calls).
  const visible = made.some(item => item.kind !== "call")
  const outputTokens = response.usage?.output_tokens
  const reasoning = response.usage?.output_tokens_details?.reasoning_tokens
  const channel = cut !== "max_output_tokens" || visible || calling > 0 || lost.length > 0 ? ""
    : `, all of it hidden reasoning${typeof outputTokens === "number" ? ` (${outputTokens} tokens)` : ""}, nothing visible said: decide in a few sentences, then act, the call or the words`
  const road = channel !== "" ? "" : lost.length > 0 ? "; reuse the retained draft where useful and make the next call shorter with the tools this frame holds" : calling > 0 ? "; make a call shorter with the tools this frame holds" : `${typeof reasoning === "number" && reasoning > 0 ? ` after ${reasoning} tokens of hidden reasoning` : ""}; say less, or write the content in parts`
  const limit = cause === undefined && lost.length === 0 ? undefined
    : `${cause ?? "a tool call's argument text did not arrive whole (status completed)"}${calling > 0 ? ` after ${calling} complete call${calling === 1 ? "" : "s"}, which ${calling === 1 ? "is" : "are"} made` : ""}${lost.length === 0 ? "" : `; the call to ${loss} was not executed; its received argument text is retained as a bounded draft`}${channel}${road}`
  return Object.freeze({
    items: Object.freeze(made),
    finishReason: calling > 0 ? "tool" : limit !== undefined ? "limit" : "stop",
    ...(limit === undefined ? {} : { limit, cause: cut ?? "argument_cut" }),
    ...(lost.length === 0 ? {} : { draft: encodeJson({ incomplete: true, totalCalls: lost.length, calls: drafts }) }),
    continuation,
  })
}
