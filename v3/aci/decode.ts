import type { JsonValue } from "../core/json.ts"
import type { LlmEvent } from "../ports/llm.ts"
import type { DecodedCall, DecodedOutput, DecodedPiece } from "./types.ts"

/**
 * Provider-neutral output decoding (§13): fold the ordered LlmEvent stream
 * into one optional assistant content sequence and tool calls in emission
 * order. Transient tokens become durable only when Machine settles blocks.
 *
 * It is a FOLD and nothing else. It briefly checked itself against a copy
 * the adapter sent along, and repaired what that comparison said was
 * missing — machinery that never once fired on a live tape while the loss
 * it was built for went on happening: two accounts derived from the same
 * deltas can only agree. The wire is named by the adapter's own trace, and
 * what settled is on the record; a layer that re-derives its input is not a
 * third witness.
 */
export const foldOutput = async (events: AsyncIterable<LlmEvent>): Promise<DecodedOutput> => {
  const pieces: DecodedPiece[] = []
  const calls: DecodedCall[] = []
  let carry: JsonValue | undefined
  let text = ""

  const flushText = (): void => {
    if (text.length > 0) {
      pieces.push({ kind: "text", text })
      text = ""
    }
  }

  for await (const event of events) {
    switch (event.kind) {
      case "text":
        text += event.delta
        break
      case "media":
        flushText()
        pieces.push({ kind: "media", mediaType: event.mediaType, bytes: event.bytes })
        break
      case "tool_call":
        calls.push({ tool: event.tool, input: event.input })
        break
      case "carry":
        carry = event.value
        break
    }
  }
  flushText()
  return { pieces, calls, ...(carry !== undefined ? { carry } : {}) }
}
