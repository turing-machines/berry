import type { JsonValue } from "../core/json.ts"
import type { Bytes } from "../core/codec.ts"
import { CODEC } from "../core/codec.ts"
import type { ModelEvent, ModelUsage } from "../ports/model.ts"

/**
 * Output decoding (§17): the ordered ModelEvent stream folds into one
 * pass — text, assembled calls, media units, the continuation carry
 * and the provider-stated usage. The token ticks stay observation's,
 * transient (§10.10); the terminal usage is BOTH observation's live
 * word and the pass's settlement fact — it stamps the leading model
 * block's provenance and feeds the Meter. After the adapter the fold
 * is a fold (§10.17): no transform happens here.
 */
export type DecodedCall = Readonly<{
  tool: string
  input: JsonValue
  /** §17 Priors 5: identical consecutive calls collapse into the first
   * carrying the count. */
  repeated: number
}>

export type DecodedPass = Readonly<{
  text: string
  calls: readonly DecodedCall[]
  media: readonly Readonly<{ mediaType: string; bytes: Bytes }>[]
  carry: JsonValue | null
  /** §10.10: the provider's own word for this pass, null when unstated. */
  usage: ModelUsage | null
}>

/**
 * A model may stream a call's input as fragments; assembly joins them and
 * reads the JSON. A string husk holding exactly one JSON object IS that
 * object (§17 Priors 2): a call's input contract always demands an
 * object, so the double-encoded arguments a constrained emitter produces
 * have one lawful reading — a live model stringified a whole bash input
 * (47 KB of it) and the raw husk rode to the program, which refused with
 * its own fault after the spawn was already burned. Input that never
 * parses stays the raw string — the call commits decodable, and the
 * refusal teaches (§14.6, §17 Priors 3) instead of the whole pass dying.
 */
const assembleInput = (fragments: readonly string[]): JsonValue => {
  const text = fragments.join("")
  if (text.trim().length === 0) return {}
  try {
    const parsed = JSON.parse(text) as JsonValue
    if (typeof parsed !== "string") return parsed
    try {
      const inner = JSON.parse(parsed) as JsonValue
      return typeof inner === "object" && inner !== null && !Array.isArray(inner) ? inner : parsed
    } catch {
      return parsed
    }
  } catch {
    return text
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
  let carry: JsonValue | null = null
  let usage: ModelUsage | null = null
  const media: Readonly<{ mediaType: string; bytes: Bytes }>[] = []
  const fragments = new Map<number, { tool: string; parts: string[] }>()
  const order: number[] = []

  for await (const event of events) {
    switch (event.kind) {
      case "text":
        text += event.delta
        break
      case "progress":
        break // adapter heartbeat: aliveness without invented answer content
      case "retry":
        break // the carrier's in-stream retry statement — observation mirrors it; never part of the decoded pass
      case "reasoning":
        break // §10.10: the token tick is observation's, transient — never part of the decoded pass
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
        usage = event.usage // §10.10: the pass's settlement fact, beside observation's live copy
        break
    }
  }

  const calls: DecodedCall[] = []
  for (const index of order) {
    const fragment = fragments.get(index)
    if (fragment === undefined) continue
    const input = assembleInput(fragment.parts)
    const last = calls[calls.length - 1]
    if (last !== undefined && last.tool === fragment.tool && canonicalOf(last.input) === canonicalOf(input)) {
      calls[calls.length - 1] = { ...last, repeated: last.repeated + 1 } // §17 Priors 5
      continue
    }
    calls.push({ tool: fragment.tool, input, repeated: 1 })
  }

  return { text, calls, media, carry, usage }
}
