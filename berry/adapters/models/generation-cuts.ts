import { encodeJson, type Json } from "../../utils/json.ts"

/** Admission includes schemas, media and the complete native continuation. */
export const assertRequestBytes = (request: unknown, maximum: number): void => {
  const size = Buffer.byteLength(JSON.stringify(request))
  if (size > maximum) throw new Error(`model request exceeds ${maximum} bytes (${size} bytes); the complete history is retained`)
}

/** The cut the adapter's own wall makes is spelled as a provider spells its own: an incomplete response with a reason. */
export const GENERATION_WALL = "generation_wall"
export const STREAM_IDLE = "stream_idle"
export const cutCauses: Readonly<Record<string, string>> = {
  max_output_tokens: "the output limit cut this generation",
  [GENERATION_WALL]: "the clock's reserve cut this generation whole, hidden reasoning, words and arguments alike, so the return still fits before the deadline",
  // The idle wall counts the wire's bytes, keep-alives included, so its fall is a dead connection and says nothing of
  // what was being written; the words used to blame the generation's length (2026-09-19: four generations cut while
  // the provider wrote an argument were each told to say less).
  [STREAM_IDLE]: "the provider's connection went silent, no bytes within the idle bound: nothing was wrong with what was being written",
}

/** A call whose argument text did not arrive whole: it delivers no argument, since a cut argument repairs into a
 * whole one that says something else; it is dropped and named, its text kept as a bounded draft. */
export type LostCall = Readonly<{ tool: string; argument: string }>

const DRAFT_LIMIT = 256 * 1024

/** The lost calls' argument text as a bounded draft: one shared byte allowance, including JSON escaping and metadata.
 * The prefix remains exact UTF-8; it is deliberately not repaired into executable JSON. Omitted calls and bytes are
 * named rather than silently lost. */
export const lostCallsDraft = (lost: readonly LostCall[]): Uint8Array => {
  const drafts: Json[] = []
  for (const item of lost) {
    const argument = item.argument
    const totalBytes = Buffer.byteLength(argument)
    const entry = (end: number): Json => {
      const text = argument.slice(0, end > 0 && /[\uD800-\uDBFF]/.test(argument[end - 1]!) ? end - 1 : end)
      return { tool: item.tool.slice(0, 256), totalBytes, keptBytes: Buffer.byteLength(text), text }
    }
    const pack = (candidate: Json) => encodeJson({ incomplete: true, totalCalls: lost.length, calls: [...drafts, candidate] })
    if (pack(entry(0)).length > DRAFT_LIMIT) break
    let low = 0, high = argument.length
    while (low < high) { const mid = Math.ceil((low + high) / 2); if (pack(entry(mid)).length <= DRAFT_LIMIT) low = mid; else high = mid - 1 }
    drafts.push(entry(low))
  }
  return encodeJson({ incomplete: true, totalCalls: lost.length, calls: drafts })
}

/** The words of a cut, for the rejection that teaches: what cut it, what was still made, what was lost, and the road.
 * The cut names its channel: a cut that reached nothing visible was hidden reasoning to the limit, and the road is to
 * decide and act; a cut that reached words or a call names them and the road of parts (circuit-fibsqrt 2026-09-09:
 * five generations of 250 s each reasoned to the output limit, the rejection naming only calls). */
export const cutWords = (facts: Readonly<{ cut: string | undefined; calling: number; lost: readonly LostCall[]; visible: boolean; outputTokens?: number | undefined; reasoningTokens?: number | undefined }>): string | undefined => {
  const { cut, calling, lost, visible } = facts
  const cause = cut === undefined ? undefined : cutCauses[cut]
  if (cause === undefined && lost.length === 0) return undefined
  const loss = lost.map(item => `${item.tool !== "" ? item.tool : "a tool"} at ${item.argument.length} characters of its argument`).join(", ")
  const channel = cut !== "max_output_tokens" || visible || calling > 0 || lost.length > 0 ? ""
    : `, all of it hidden reasoning${typeof facts.outputTokens === "number" ? ` (${facts.outputTokens} tokens)` : ""}, nothing visible said: decide in a few sentences, then act, the call or the words`
  const road = channel !== "" ? "" : cut === STREAM_IDLE && lost.length === 0 ? "; generate it again as it was" : lost.length > 0 ? "; reuse the retained draft where useful and make the next call shorter with the tools this frame holds" : calling > 0 ? "; make a call shorter with the tools this frame holds" : `${typeof facts.reasoningTokens === "number" && facts.reasoningTokens > 0 ? ` after ${facts.reasoningTokens} tokens of hidden reasoning` : ""}; say less, or write the content in parts`
  return `${cause ?? "a tool call's argument text did not arrive whole (status completed)"}${calling > 0 ? ` after ${calling} complete call${calling === 1 ? "" : "s"}, which ${calling === 1 ? "is" : "are"} made` : ""}${lost.length === 0 ? "" : `; the call to ${loss} was not executed; its received argument text is retained as a bounded draft`}${channel}${road}`
}
