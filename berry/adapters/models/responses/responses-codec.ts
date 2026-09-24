import type { FunctionTool, Response, ResponseInputItem } from "openai/resources/responses/responses"
import { ResponsesDialect } from "./responses-dialect.ts"
import type { ResponsesMediaOptions } from "./responses-media.ts"
import { parseJson } from "../../../utils/parse-json.cjs"
import { decodeJson, encodeJson, jsonObject, jsonText, jsonStructureComplete, type Json } from "../../../utils/json.ts"
import { decodeBase64, encodeBase64 } from "../../../utils/base64.ts"
import type { Context, ContextMessage, Generation, GenerationItem, MessagePart } from "../../../model.ts"
import { addressLabel, addressClosing, bareContent, contextContent, invocationMetadata, toolDescription, type AddressFormat } from "../../../model.ts"
import { shortened, shortSpellings } from "../../../utils/reference-text.ts"
import { assertRequestBytes, GENERATION_WALL, STREAM_IDLE, cutCauses, cutWords, lostCallsDraft, type LostCall } from "../generation-cuts.ts"

export type ResponsesIdentity = Readonly<{ provider: string; model: string; endpoint: string } & ResponsesMediaOptions>

/** A failure the provider reported inside a 200 response body, with its code. */
export class ResponsesError extends Error {
  readonly code: string
  constructor(model: string, code: string) {
    super(`${model} Responses error: ${code}`)
    this.code = code
  }
}
const continuationMediaType = "application/vnd.berry.responses+json"

export { assertRequestBytes, GENERATION_WALL, STREAM_IDLE }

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

const outputItems = (output: readonly Json[], incomplete: Readonly<Record<string, Json>>[], dialect: ResponsesDialect): GenerationItem[] => {
  const shown = dialect.text(output)
  return output.flatMap((value): GenerationItem[] => {
    const item = jsonObject(value, "Responses output item")
    if (item["type"] === "reasoning") return []
    if (item["type"] === "function_call") {
      let args: Json
      try {
        if (!jsonStructureComplete(text(item["arguments"], "arguments"))) throw new Error("Responses argument structure is incomplete")
        args = dialect.decode(text(item["name"], "function name"), parsedArguments(item["arguments"]))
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
    return item["content"].flatMap((part): GenerationItem[] => {
      const content = jsonObject(part, "Responses message content")
      if (content["type"] === "output_text") {
        const word = shown.get(content)!
        return word.trim() === "" ? [] : [{ kind: "text", text: word }]
      }
      if (content["type"] === "refusal") return [{ kind: "text", text: text(content["refusal"], "refusal") }]
      throw new Error(`unsupported Responses output content: ${content["type"]}`)
    })
  })
}

const contentSignature = (parts: readonly (MessagePart | GenerationItem)[], spelling: (text: string) => string): string => jsonText(parts.flatMap((part): Json[] => {
  if (part.kind === "call") return []
  if (part.kind === "data") return [{ kind: "data", mediaType: part.mediaType, data: encodeBase64(part.data) }]
  // The record admits words without their surrounding whitespace; the provider's own output keeps it.
  const text = spelling(bareContent(part.text)).trim()
  return text === "" ? [] : [{ kind: "text", text }]
}))

/** The provider's output as the record admitted it: each part's visible words without their surrounding whitespace,
 * whatever the dialect hides before them (a thinking block) kept, and citation offsets moved with the words. Replayed
 * raw, a margin the model wrote teaches the next turn a longer one (Stan staging trace 2026-09-23: the chat's replies
 * opened with 0, then 2, then up to 25 newlines). */
const admittedOutput = (output: readonly Json[], dialect: ResponsesDialect): readonly Json[] => {
  const shown = dialect.text(output)
  // The margin is the words' as a whole, as the Processor admits them: the first visible part loses what precedes
  // its words, the last what follows them, and a break between parts stays.
  const spoken = [...shown].filter(([, word]) => word.trim() !== "").map(([part]) => part)
  return output.map(value => {
    const item = jsonObject(value, "Responses item")
    if (item["type"] !== "message" || !Array.isArray(item["content"])) return value
    return { ...item, content: item["content"].map(value => {
      const part = jsonObject(value, "Responses message content"), word = shown.get(part)
      if (part["type"] !== "output_text" || typeof part["text"] !== "string" || word === undefined || !part["text"].endsWith(word)) return value
      const first = spoken[0] === value, last = spoken.at(-1) === value
      const kept = first && last ? word.trim() : first ? word.trimStart() : last ? word.trimEnd() : word
      if (kept === word) return value
      const hidden = part["text"].length - word.length, lead = first ? word.length - word.trimStart().length : 0
      const text = part["text"].slice(0, hidden) + kept
      const annotations = Array.isArray(part["annotations"]) ? part["annotations"].flatMap((held): Json[] => {
        const note = jsonObject(held, "Responses annotation")
        if (typeof note["start_index"] !== "number" || typeof note["end_index"] !== "number") return [held]
        const shift = (at: number): number => at < hidden ? at : Math.max(hidden, at - lead)
        const from = shift(note["start_index"]), to = Math.min(shift(note["end_index"]), text.length)
        return to <= from ? [] : [{ ...note, start_index: from, end_index: to }]
      }) : undefined
      return { ...part, text, ...(annotations === undefined ? {} : { annotations }) }
    }) }
  })
}

const replay = (message: Extract<ContextMessage, { role: "assistant" }>, identity: ResponsesIdentity | undefined, visible: readonly string[], dialect: ResponsesDialect): readonly Json[] | undefined => {
  if (identity === undefined || message.continuation?.mediaType !== continuationMediaType) return undefined
  const saved = jsonObject(decodeJson(message.continuation.data), "Responses continuation")
  if (saved["model"] !== identity.model || saved["endpoint"] !== identity.endpoint || saved["provider"] !== identity.provider) return undefined
  const output = saved["output"]
  if (!Array.isArray(output)) throw new Error("Responses continuation output is invalid")
  const incomplete: Readonly<Record<string, Json>>[] = []
  const projected = outputItems(output, incomplete, dialect)
  if (incomplete.length > 0) return undefined
  // Source-label removal and visible reference spelling are presentation laws,
  // not edits to the accepted generation. They must not discard its reasoning.
  const spellings = shortSpellings(visible)
  const spelling = (text: string): string => shortened(spellings, text)
  if (contentSignature(projected, spelling) !== contentSignature(message.content, spelling)) return undefined
  const calls = projected.filter(item => item.kind === "call")
  if (calls.length !== (message.calls?.length ?? 0) || calls.some((call, slot) => call.tool !== message.calls?.[slot]?.tool || spelling(jsonText(call.arguments)) !== spelling(jsonText(message.calls[slot]!.args)))) return undefined
  return admittedOutput(output, dialect)
}

/** Prefix visible native content with a separate part: original text, citation offsets,
 * phases and opaque reasoning remain untouched. Several native messages are views of one value. */
const addressedReplay = (output: readonly Json[], message: Extract<ContextMessage, { role: "assistant" }>, identity: ResponsesIdentity, visible: readonly string[], format: AddressFormat, dialect: ResponsesDialect): readonly Json[] => {
  if (message.address === undefined) return output
  const shown = dialect.text(output)
  let at = 0
  return output.flatMap((value): Json[] => {
    const item = jsonObject(value, "Responses item")
    if (item["type"] === "image_generation_call") {
      // Retain the provider act; present its generated bytes through the same addressed media path as other content.
      const part = message.content[at++]!
      return [item, { type: "message", role: "assistant", content: dialect.media(identity).input(contextContent({ role: "assistant", address: message.address!, content: [part] }, visible, format)) }]
    }
    if (item["type"] !== "message" || !Array.isArray(item["content"])) return [item]
    const count = item["content"].filter(value => {
      const part = jsonObject(value, "Responses message content")
      return part["type"] === "refusal" || (shown.get(part)?.trim() ?? "") !== ""
    }).length
    at += count
    if (count === 0) return [item] // Never inject source labels into hidden protocol text.
    const part = (text: string): Json => ({ type: "output_text", text, annotations: [] })
    return [{ ...item, content: [part(`${addressLabel(message.address!, visible, format)}\n`), ...item["content"], ...(format === "xml" ? [part(`\n${addressClosing(format)}`)] : [])] }]
  })
}

export const responsesInput = (context: Context, identity?: ResponsesIdentity, format: AddressFormat = "line", dialect: ResponsesDialect = new ResponsesDialect()): ResponseInputItem[] => {
  const input: ResponseInputItem[] = []
  const media = dialect.media(identity ?? {})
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
      input.push({ type: "function_call_output", call_id: call.id, output: media.input(receipt) } as ResponseInputItem)
      continue
    }
    if (pending.size > 0) throw new Error(`${message.role} message precedes completion of a provider tool-call batch`)
    if (message.role !== "assistant") {
      const content = media.input(contextContent(message, context.addresses, format))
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
    const continued = replay(message, identity, context.addresses, dialect)
    const calls = continued?.map(item => jsonObject(item, "Responses continuation item")).filter(item => item["type"] === "function_call")
    // A host that numbers its calls afresh in every response repeats an ID the history already holds (DeepInfra and
    // Sail Research on deepseek-v4-flash, 2026-09-24: 4 of 12 catalog probes died on the next request). The ID is the
    // wire's alone: a repeated one is named anew, the call and its output alike, and a history without repeats is
    // sent as it was, so the cached prefix stands.
    const assigned: string[] = []
    for (const [slot, call] of (message.calls ?? []).entries()) {
      let id = calls === undefined ? `call_${nextCall}` : text(calls[slot]?.["call_id"], "call ID")
      nextCall += 1
      while (ids.has(id)) id = `call_${nextCall++}`
      if (pending.has(call.id)) throw new Error("Responses history has a duplicate call ID")
      ids.add(id)
      assigned.push(id)
      pending.set(call.id, { id, metadata: invocationMetadata(call) })
    }
    if (continued !== undefined) {
      let at = 0
      const named = continued.map(value => { const item = jsonObject(value, "Responses continuation item"); return item["type"] === "function_call" && at < assigned.length ? { ...item, call_id: assigned[at++]! } : value })
      input.push(...addressedReplay(named, message, identity!, context.addresses, format, dialect) as unknown as ResponseInputItem[])
    } else {
      if (message.content.length > 0) input.push({ type: "message", role: "assistant", content: media.input(contextContent(message, context.addresses, format)) } as ResponseInputItem)
      for (const [slot, call] of (message.calls ?? []).entries()) input.push({ type: "function_call", call_id: assigned[slot]!, name: call.tool, arguments: jsonText(dialect.encode(call.tool, call.args)) })
    }
  }
  if (pending.size > 0) throw new Error("provider context has an incomplete tool-call batch")
  return input
}

export const responsesTool = (tool: Context["tools"][number], parameters: Readonly<Record<string, Json>> = tool.parameters, visible: readonly string[] = [], format: AddressFormat = "line"): FunctionTool => ({
  type: "function", name: tool.name, description: toolDescription(tool, visible, format), parameters, strict: false,
})

export const responsesGeneration = (identity: ResponsesIdentity, response: Response, dialect: ResponsesDialect = new ResponsesDialect()): Generation => {
  if (response.error != null) throw new ResponsesError(identity.model, String(response.error.code))
  if (!Array.isArray(response.output)) throw new Error(`${identity.model} returned no Responses output`)
  const cut = response.status === "incomplete" ? response.incomplete_details?.reason : undefined
  const cause = cut === undefined ? undefined : cutCauses[cut]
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
  const incomplete: Readonly<Record<string, Json>>[] = []
  const made = outputItems(items, incomplete, dialect)
  dialect.media(identity).validateOutput(made)
  const lost: LostCall[] = incomplete.map(item => ({ tool: typeof item["name"] === "string" ? item["name"] : "", argument: typeof item["arguments"] === "string" ? item["arguments"] : "" }))
  const calling = made.filter(item => item.kind === "call").length
  const limit = cutWords({ cut, calling, lost, visible: made.some(item => item.kind !== "call"), outputTokens: response.usage?.output_tokens, reasoningTokens: response.usage?.output_tokens_details?.reasoning_tokens })
  return Object.freeze({
    items: Object.freeze(made),
    finishReason: calling > 0 ? "tool" : limit !== undefined ? "limit" : "stop",
    ...(limit === undefined ? {} : { limit, cause: cut ?? "argument_cut" }),
    ...(lost.length === 0 ? {} : { draft: lostCallsDraft(lost) }),
    continuation,
  })
}
