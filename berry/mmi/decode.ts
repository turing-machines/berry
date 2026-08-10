import type { JsonValue } from "../core/json.ts"
import type { Bytes } from "../core/codec.ts"
import { CODEC } from "../core/codec.ts"
import type { ModelEvent } from "../ports/model.ts"

/**
 * Output decoding (§17): the ordered ModelEvent stream folds into one
 * pass — text, assembled calls, media units, reasoning volume and the
 * continuation carry. After the adapter the fold is a fold (§10.17): no
 * transform happens here.
 */
export type DecodedCall = Readonly<{
  tool: string
  input: JsonValue
  /** §17 Priors 5: identical consecutive calls collapse into the first
   * carrying the count. */
  repeated: number
  /** Enumerated charitable readings applied while assembling (§17 Priors). */
  readings: readonly string[]
}>

export type DecodedPass = Readonly<{
  text: string
  calls: readonly DecodedCall[]
  media: readonly Readonly<{ mediaType: string; bytes: Bytes }>[]
  reasoningVolume: number
  carry: JsonValue | null
}>

/**
 * A model may stream a call's input as fragments; assembly joins them and
 * reads the JSON. Input that never parses stays the raw string — the call
 * commits decodable, and admission refuses it with a fault that teaches
 * (§14.6, §17 Priors 3) instead of the whole pass dying.
 */
const assembleInput = (fragments: readonly string[]): Readonly<{ input: JsonValue; readings: readonly string[] }> => {
  const text = fragments.join("")
  if (text.trim().length === 0) return { input: {}, readings: [] }
  try {
    return { input: JSON.parse(text) as JsonValue, readings: [] }
  } catch {
    return { input: text, readings: ["input_not_json"] }
  }
}

const canonicalOf = (value: JsonValue): string => {
  try {
    return CODEC.text(value)
  } catch {
    return String(value)
  }
}

export const foldPass = async (events: AsyncIterable<ModelEvent>): Promise<DecodedPass> => {
  let text = ""
  let reasoningVolume = 0
  let carry: JsonValue | null = null
  const media: Readonly<{ mediaType: string; bytes: Bytes }>[] = []
  const fragments = new Map<number, { tool: string; parts: string[] }>()
  const order: number[] = []

  for await (const event of events) {
    switch (event.kind) {
      case "text":
        text += event.delta
        break
      case "reasoning":
        reasoningVolume = Math.max(reasoningVolume, event.volume)
        break
      case "call": {
        const existing = fragments.get(event.index)
        if (existing === undefined) {
          fragments.set(event.index, { tool: event.tool, parts: [event.inputDelta] })
          order.push(event.index)
        } else {
          existing.parts.push(event.inputDelta)
        }
        break
      }
      case "media":
        media.push({ mediaType: event.mediaType, bytes: event.bytes })
        break
      case "end":
        carry = event.carry
        break
    }
  }

  const calls: DecodedCall[] = []
  for (const index of order) {
    const fragment = fragments.get(index)
    if (fragment === undefined) continue
    const { input, readings } = assembleInput(fragment.parts)
    const last = calls[calls.length - 1]
    if (last !== undefined && last.tool === fragment.tool && canonicalOf(last.input) === canonicalOf(input)) {
      calls[calls.length - 1] = { ...last, repeated: last.repeated + 1 } // §17 Priors 5
      continue
    }
    calls.push({ tool: fragment.tool, input, repeated: 1, readings })
  }

  return { text, calls, media, reasoningVolume, carry }
}
