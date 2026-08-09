import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { canonicalJsonText } from "../../core/codec.ts"
import type { LlmContext, LlmPart } from "../../ports/llm.ts"

/**
 * THE OUTBOUND PROJECTION: Berry context to the provider's wire, and
 * nothing else. It reconstructs each PASS as the provider saw the model
 * produce it — the assistant text, the call batch and the continuation
 * carry are ONE assistant message, because that is the message the wire
 * contract says to hand back unmodified. Results follow in call order,
 * and Berry BlockIds supply reconstructed wire correlation. Split from
 * the stream reader because the two change for different reasons: this
 * file grows when CONTEXT parts grow; the reader changes when providers
 * mutate their chunk shapes.
 */
type WireMessage = { [k: string]: JsonValue }

const partText = (part: LlmPart, redact: (text: string) => string): JsonValue => {
  switch (part.kind) {
    case "text":
      return { type: "text", text: part.text }
    case "json":
      return { type: "text", text: canonicalJsonText(part.value) }
    case "structured":
      return { type: "text", text: `[${part.block}]\n${canonicalJsonText(part.view)}` }
    case "descriptor":
      return {
        type: "text",
        text: `[blob block ${part.block}: ${part.mediaType}, ${part.size} bytes — address this block id]`,
      }
    case "media": {
      // Modality lives at the wire: images ride the provider's vision
      // channel; textual media decodes as text; other binary states itself
      // honestly instead of pretending to be an image.
      if (part.mediaType.startsWith("image/")) {
        const base64 = Buffer.from(part.bytes).toString("base64")
        return { type: "image_url", image_url: { url: `data:${part.mediaType};base64,${base64}` } }
      }
      if (part.mediaType.startsWith("text/") || part.mediaType === "application/json") {
        try {
          const text = redact(new TextDecoder("utf-8", { fatal: true }).decode(part.bytes))
          return { type: "text", text: `[${part.mediaType} block ${part.block}]\n${text}` }
        } catch {
          // Mislabeled binary falls through to the descriptor line.
        }
      }
      return {
        type: "text",
        text: `[media block ${part.block}: ${part.mediaType}, ${part.bytes.byteLength} bytes — binary content, not projectable as text]`,
      }
    }
  }
}

export const wireMessages = (context: LlmContext, redact: (text: string) => string): readonly WireMessage[] => {
  const messages: WireMessage[] = []
  for (const entry of context.system) {
    messages.push({ role: "system", content: entry })
  }
  // One pass, one assistant message. Assistant text followed directly by
  // calls IS one pass — the tape orders a pass's blocks adjacently — so
  // the text is held until the flush that knows whether calls joined it.
  let pendingText: string | undefined
  let pendingCalls: { id: string; type: "function"; function: { name: string; arguments: string } }[] = []
  let pendingCarry: JsonValue | undefined
  const flushAssistant = (): void => {
    if (pendingText === undefined && pendingCalls.length === 0) return
    const assistant: WireMessage = { role: "assistant", content: pendingText ?? null }
    if (pendingCalls.length > 0) {
      assistant["tool_calls"] = pendingCalls as unknown as JsonValue
      // The carry rides only a batch: a pass without calls is never
      // continued, and a provider handed reasoning beside no call would
      // read it as this pass's own.
      if (isJsonObject(pendingCarry)) {
        for (const key of Object.keys(pendingCarry)) assistant[key] = pendingCarry[key]!
      }
    }
    messages.push(assistant)
    pendingText = undefined
    pendingCalls = []
    pendingCarry = undefined
  }
  for (const message of context.messages) {
    switch (message.role) {
      case "system":
      case "user": {
        flushAssistant()
        messages.push({ role: message.role, content: message.parts.map((part) => partText(part, redact)) as unknown as JsonValue })
        break
      }
      case "assistant": {
        flushAssistant()
        pendingText = message.parts
          .map((part) => {
            const wire = partText(part, redact)
            return isJsonObject(wire) && wire["type"] === "text" ? String(wire["text"]) : "[media]"
          })
          .join("\n")
        break
      }
      case "tool_call": {
        pendingCalls.push({
          id: message.call,
          type: "function",
          function: { name: message.tool, arguments: canonicalJsonText(message.input) },
        })
        pendingCarry ??= message.carry
        break
      }
      case "tool_result": {
        flushAssistant()
        const media = message.media?.map((part) => partText(part, redact))
        messages.push({
          role: "tool",
          tool_call_id: message.call,
          content:
            media === undefined
              ? canonicalJsonText(message.rendered)
              : ([{ type: "text", text: canonicalJsonText(message.rendered) }, ...media] as unknown as JsonValue),
        })
        break
      }
    }
  }
  flushAssistant()
  return messages
}

