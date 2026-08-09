import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"

/**
 * WHAT THE PROVIDER MUST BE HANDED BACK to continue a pass across a tool
 * call. Interleaved models put their plan on the reasoning channel, and
 * the wire contract (OpenRouter: preserving reasoning across tool calls)
 * says the assistant message that reconstructs the batch must carry that
 * reasoning back UNMODIFIED — the sequence of blocks exactly as the model
 * produced it. A continuation without it starts from the model's visible
 * words alone: a live tape paid 26k re-derived reasoning tokens and a
 * turn that contradicted its own announced ask.
 *
 * The assembler reads the same deltas the aliveness reader sees, but keeps
 * the provider's own STRUCTURE: `reasoning_details` items are collected in
 * arrival order, consecutive fragments of one block (same type, id and
 * index) concatenate their string fields, and later fragments contribute
 * fields the earlier ones lacked (a signature arrives on the last delta).
 * A provider that speaks only the plain-text spellings gets its text back
 * as the string form the same contract admits. Nothing here is durable:
 * the value lives exactly as long as Machine carries it.
 */
type CarryItem = { [k: string]: JsonValue }

/** The fields that stream as fragments and reassemble by concatenation. */
const STREAMED_FIELDS = ["text", "summary", "data"] as const

const sameBlock = (last: CarryItem, next: CarryItem): boolean =>
  last["type"] === next["type"] && (last["id"] ?? null) === (next["id"] ?? null) && (last["index"] ?? null) === (next["index"] ?? null)

export class CarryAssembler {
  private readonly items: CarryItem[] = []
  private text = ""

  /** One provider delta: structured details when present, else the plain
   * spellings — never both, or one thought would be carried twice. */
  push(delta: Readonly<{ [k: string]: unknown }>): void {
    const details = delta["reasoning_details"]
    if (Array.isArray(details)) {
      for (const item of details) {
        if (!isJsonObject(item as JsonValue)) continue
        this.add({ ...(item as CarryItem) })
      }
      return
    }
    for (const key of ["reasoning", "reasoning_content", "thinking"]) {
      const value = delta[key]
      if (typeof value === "string" && value.length > 0) {
        this.text += value
        return
      }
      if (isJsonObject(value as JsonValue)) {
        const inner = (value as CarryItem)["text"]
        if (typeof inner === "string" && inner.length > 0) {
          this.text += inner
          return
        }
      }
    }
  }

  private add(next: CarryItem): void {
    const last = this.items[this.items.length - 1]
    if (last === undefined || !sameBlock(last, next)) {
      this.items.push(next)
      return
    }
    for (const field of STREAMED_FIELDS) {
      const tail = next[field]
      if (typeof tail !== "string") continue
      const head = last[field]
      last[field] = typeof head === "string" ? head + tail : tail
      delete next[field]
    }
    // A later fragment completes the block it belongs to; it never
    // overwrites what an earlier one already said.
    for (const key of Object.keys(next)) {
      if (last[key] === undefined) last[key] = next[key]!
    }
  }

  /** The value to hand back, in the shape the wire contract admits:
   * structured details when the provider spoke them, plain text otherwise,
   * nothing when the pass never reasoned. */
  value(): JsonValue | undefined {
    if (this.items.length > 0) return { reasoning_details: this.items as unknown as JsonValue }
    if (this.text.length > 0) return { reasoning: this.text }
    return undefined
  }
}
